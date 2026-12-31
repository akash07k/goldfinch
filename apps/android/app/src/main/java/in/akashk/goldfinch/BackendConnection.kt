package `in`.akashk.goldfinch

import android.util.Log
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient

class BackendConnection(
    private val scope: CoroutineScope,
    private val client: OkHttpClient,
    initialSelectionWarning: Boolean = false,
    saveSelectionWarning: (Boolean) -> Unit = {},
    private val onSelected: (String, ConversationTarget) -> Unit = { _, _ -> },
    private val onConnected: (String) -> Unit = {},
    private val onFeedback: (FeedbackEvent) -> Unit = {},
) {
    private val mutableState = MutableStateFlow(ConnectionState(selectionWarning = if (initialSelectionWarning) SELECTION_UNCERTAIN else null))
    private val warningStore = SelectionWarningStore(initialSelectionWarning, saveSelectionWarning)
    val state = mutableState.asStateFlow()
    private var connection: Job? = null
    @Volatile private var api: BackendApi? = null
    @Volatile private var lease: String? = null
    private var saved: ConversationTarget? = null
    @Volatile private var opening = false
    private var refreshAfterOpen: ConversationOwner? = null
    private val selectionRequests = AtomicLong()
    private val transcriptPages = TranscriptPages(scope, mutableState, { api }, { lease }, { opening })
    private var restorePending = false
    private var latestDiscovery: Discovery? = null
    private val feedback = FeedbackTracker(onFeedback)
    private var feedbackEndpoint: String? = null
    private val notificationDelivery = NotificationDelivery(
        scope,
        send = { endpoint, draft ->
            val backend = api
            val controller = lease
            check(backend != null && controller != null && state.value.connected && backend.endpoint == endpoint) {
                "Connect to the notification backend before sending."
            }
            withContext(Dispatchers.IO) { backend.appendNotification(controller, draft) }
        },
    )
    private val notificationStore = NotificationStore(
        scope,
        loadHistory = { endpoint, lease -> notificationRequest(endpoint, lease, BackendApi::notifications) },
        loadPending = { endpoint, lease -> notificationRequest(endpoint, lease, BackendApi::pendingNotifications) },
        loadStatus = { endpoint, lease -> notificationRequest(endpoint, lease, BackendApi::notificationWriteFailures) },
    )
    val notifications = notificationStore.state
    val notificationDeliveryState = notificationDelivery.state

    fun connect(endpoint: String, previous: ConversationTarget?) {
        val backend = try {
            BackendApi(endpoint, client)
        } catch (error: IllegalArgumentException) {
            mutableState.update { it.copy(error = error.message) }
            return
        }

        val old = connection
        old?.cancel()
        notificationDelivery.setConnected(null)
        notificationStore.setConnected(backend.endpoint, null)
        api = backend
        saved = previous
        refreshAfterOpen = null
        restorePending = previous?.sessionFile != null
        latestDiscovery = null
        lease = null
        mutableState.update { current ->
            ConnectionState(
                status = "Connecting",
                endpoint = backend.endpoint,
                sessionId = previous?.sessionId,
                sessionStatus = previous?.sessionId?.let { "Restoring" },
                selectionWarning = current.withInterruptedSelection().selectionWarning,
                transcriptActivity = current.transcriptActivity,
            )
        }
        startConnection(backend, old)
    }

    private fun startConnection(backend: BackendApi, previous: Job?) {
        connection = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            withContext(NonCancellable) { previous?.join() }
            coroutineContext.ensureActive()
            if (feedbackEndpoint != backend.endpoint) { feedback.resetBackend(); feedbackEndpoint = backend.endpoint }
            reconnect(backend)
        }
    }

    fun open(target: ConversationTarget) = open(target, userInitiated = true)

    private fun open(target: ConversationTarget, userInitiated: Boolean) {
        val currentApi = api
        val currentLease = lease
        if (currentApi == null || currentLease == null || !state.value.connected || opening) {
            mutableState.update { it.copy(error = "Wait for the connection and session switch to finish.") }
            return
        }
        opening = true
        val selectionId = selectionRequests.incrementAndGet().toString()
        mutableState.update {
            it.copy(
                error = null,
                sessionStatus = "Opening",
                awaitingSelectionId = selectionId,
                awaitingUserSelection = userInitiated,
                conversationSynced = false,
                conversation = it.conversation?.copy(loadingOlder = false, olderRequestId = null),
            )
        }
        warningStore.sync(state)
        scope.launch {
            try {
                val id = withContext(Dispatchers.IO) { currentApi.open(currentLease, target, selectionId) }
                if (lease == currentLease && api === currentApi) {
                    mutableState.update {
                        if (it.awaitingSelectionId != selectionId) it
                        else it.copy(
                            sessionId = id, sessionStatus = "starting",
                            conversation = null, conversationSynced = false,
                        )
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (lease == currentLease && api === currentApi) {
                    mutableState.update {
                        val rejected = error is BackendException && error.definitelyNotStarted()
                        val awaiting = it.awaitingSelectionId == selectionId
                        it.copy(
                            error = error.message ?: "Cannot open the conversation.",
                            awaitingSelectionId = if (awaiting && rejected) null else it.awaitingSelectionId,
                            awaitingUserSelection = if (awaiting && rejected) false else it.awaitingUserSelection,
                            selectionWarning = if (awaiting && !rejected)
                                SELECTION_UNCERTAIN else it.selectionWarning,
                            sessionStatus = if (!awaiting) it.sessionStatus
                                else if (rejected) "Selection not started" else "Selection uncertain",
                        )
                    }
                    warningStore.sync(state)
                }
            } finally {
                opening = false
                val refreshOwner = refreshAfterOpen.also { refreshAfterOpen = null }
                if (refreshOwner != null && api === currentApi && lease == currentLease &&
                    state.value.awaitingSelectionId == null && !state.value.conversationSynced) refresh(refreshOwner)
                latestDiscovery?.let(::restoreFrom)
            }
        }
    }

    fun disconnect() {
        connection?.cancel()
        lease = null
        api = null
        refreshAfterOpen = null
        mutableState.update {
            it.withInterruptedSelection().copy(connected = false, conversationSynced = false, awaitingSelectionId = null, awaitingUserSelection = false, conversation = it.conversation?.copy(loadingOlder = false, olderRequestId = null))
        }
        notificationDelivery.setConnected(null)
        notificationStore.setConnected(null, null)
        feedback.disconnect()
    }

    fun refreshNotifications() = notificationStore.refresh()

    suspend fun removeNotification(id: String) = notificationMutation("Notification cleared.", "Notification clear may not have completed.") { backend, controller -> backend.removeNotification(controller, id) }

    suspend fun clearNotifications() = notificationMutation("Notification history cleared.", "Notification history clear may not have completed.") { backend, controller -> backend.clearNotifications(controller) }

    fun recordNotification(kind: NotificationKind, message: String, sessionId: String? = null,
        endpoint: String = state.value.endpoint ?: throw IllegalStateException("Connect to a backend before recording a notification.")) =
        notificationDelivery.record(endpoint, NotificationDraft(NotificationSource.Frontend, kind, message, sessionId))

    fun recordNotificationResult(success: String, failure: String?) = recordNotification(if (failure == null) NotificationKind.Success else NotificationKind.Error, failure ?: success)

    fun refresh(owner: ConversationOwner) {
        val backend = api ?: return
        val current = state.value
        if (backend.endpoint != owner.endpoint || current.sessionId != owner.sessionId || !current.connected) return
        if (opening) {
            refreshAfterOpen = owner
            return
        }
        if (current.awaitingSelectionId != null) return
        val old = connection
        old?.cancel()
        lease = null
        mutableState.update {
            it.withInterruptedSelection().copy(
                status = "Reconnecting", connected = false, conversationSynced = false, awaitingSelectionId = null, awaitingUserSelection = false,
                conversation = it.conversation?.copy(loadingOlder = false, olderRequestId = null),
            )
        }
        startConnection(backend, old)
    }

    fun reloadTranscript(owner: ConversationOwner) {
        if (state.value.endpoint != owner.endpoint || state.value.sessionId != owner.sessionId) return
        mutableState.update { it.withInterruptedSelection().copy(conversation = null, conversationSynced = false, awaitingSelectionId = null, awaitingUserSelection = false) }
        val backend = api ?: return
        val old = connection
        old?.cancel()
        lease = null
        mutableState.update { it.copy(status = "Reconnecting", connected = false) }
        startConnection(backend, old)
    }

    fun loadOlder(owner: ConversationOwner) = transcriptPages.older(owner)
    fun loadNewer(owner: ConversationOwner) = transcriptPages.newer(owner)
    fun showLatest(owner: ConversationOwner) = transcriptPages.latest(owner)

    suspend fun send(owner: ConversationOwner, text: String, mode: SendMode) = supervisorScope {
        val backend = api
        val controller = lease
        check(
            backend != null && controller != null && state.value.connected &&
                state.value.conversationSynced && backend.endpoint == owner.endpoint &&
                state.value.sessionId == owner.sessionId,
        ) { "The conversation is not connected." }
        val request = async { backend.send(controller, owner.sessionId, text, mode) }
        val watcher = launch {
            state.first {
                !it.connected || !it.conversationSynced || it.endpoint != owner.endpoint ||
                    it.sessionId != owner.sessionId || api !== backend || lease != controller
            }
            request.cancel()
        }
        try {
            request.await()
            if (api !== backend || lease != controller || state.value.sessionId != owner.sessionId) {
                throw IOException("The connection changed while the request was in progress; its outcome may be uncertain.")
            }
        } catch (error: CancellationException) {
            coroutineContext.ensureActive()
            throw IOException("The connection changed while the request was in progress; its outcome may be uncertain.", error)
        } finally {
            watcher.cancel()
        }
    }

    suspend fun stop(owner: ConversationOwner): String? =
        action(owner) { backend, controller -> backend.stop(controller, owner.sessionId) }

    suspend fun recall(owner: ConversationOwner): Int =
        action(owner) { backend, controller -> backend.recall(controller, owner.sessionId) }

    suspend fun claimRecall(owner: ConversationOwner, id: String, review: Boolean): RecallClaim =
        action(owner) { backend, controller -> backend.claimRecall(controller, owner.sessionId, id, review) }

    suspend fun acknowledgeRecall(owner: ConversationOwner, id: String) =
        action(owner) { backend, controller -> backend.acknowledgeRecall(controller, owner.sessionId, id) }

    suspend fun respondInput(owner: ConversationOwner, id: String, value: InputResponseValue) =
        action(owner) { backend, controller -> backend.respondInput(controller, owner.sessionId, id, value) }

    suspend fun respondQuestion(owner: ConversationOwner, submission: QuestionSubmission): QuestionResult {
        require(submission.sessionId == owner.sessionId) { "Invalid question session." }
        return action(owner) { backend, controller -> backend.respondQuestion(controller, submission) }
    }

    suspend fun loadSound(theme: String, cue: String): SoundPayload {
        val backend = api
        val controller = lease
        check(backend != null && controller != null && state.value.connected) {
            "The backend is not connected."
        }
        val sound = withContext(Dispatchers.IO) { backend.sound(controller, theme, cue) }
        check(api === backend && lease == controller && state.value.connected) {
            "The backend connection changed while loading a sound."
        }
        return sound
    }

    private suspend fun <T> action(owner: ConversationOwner, request: (BackendApi, String) -> T): T {
        val backend = api
        val controller = lease
        check(
            backend != null && controller != null && state.value.connected &&
                state.value.conversationSynced && backend.endpoint == owner.endpoint &&
                state.value.sessionId == owner.sessionId,
        ) {
            "The conversation is not connected."
        }
        val result = withContext(Dispatchers.IO) { request(backend, controller) }
        if (api !== backend || lease != controller || state.value.sessionId != owner.sessionId) {
            throw IOException("The connection changed while the request was in progress; its outcome may be uncertain.")
        }
        return result
    }

    suspend fun saveFeedback(settings: FeedbackSettings): FeedbackSettings {
        val backend = api ?: throw IOException("Connect to a backend before saving settings.")
        val controller = lease ?: throw IOException("The backend connection is not ready.")
        val saved = withContext(Dispatchers.IO) { backend.saveFeedback(controller, settings) }
        if (api !== backend || lease != controller) {
            throw IOException(
                "The connection changed while settings were being saved; the result may be uncertain.",
            )
        }
        val next = parseFeedbackSettings(saved)
        feedback.updateSettings(JsonObject(mapOf("feedback" to next.toJson())))
        mutableState.update { it.copy(feedback = feedback.settings()) }
        return next
    }

    private suspend fun reconnect(backend: BackendApi) {
        var wasConnected = false
        while (scope.isActive) {
            var controller: String? = null
            try {
                controller = withContext(Dispatchers.IO) { backend.claimController() }
                lease = controller
                restorePending = saved?.sessionFile != null
                latestDiscovery = null
                coroutineScope {
                    launch(Dispatchers.IO) {
                        while (isActive) {
                            delay(10_000)
                            backend.heartbeat(controller)
                        }
                    }
                    receiveBackendEvents(client, backend, controller, { state.value.sessionId }) { name, data ->
                        when (name) {
                            "foundation-state" -> {
                                val value = withContext(Dispatchers.Default) { Json.parseToJsonElement(data).jsonObject }
                                require(value["type"]?.jsonPrimitive?.content == "foundation-state")
                                require(!value["appVersion"]?.jsonPrimitive?.content.isNullOrBlank())
                                val settings = value["settings"] as? JsonObject
                                    ?: throw IllegalArgumentException("Invalid foundation settings.")
                                feedback.updateSettings(settings)
                                // FeedbackAudio reconciles independently when the screen consumes this state.
                                val identity = value.backendIdentity()
                                val pathStyle = value["pathStyle"]
                                require(pathStyle == null || pathStyle.jsonPrimitive.content in setOf("posix", "windows"))
                                wasConnected = true
                                mutableState.update {
                                    it.copy(
                                        status = "Connected",
                                        connected = true,
                                        error = if (it.conversation == null || it.conversationSynced) null else it.error,
                                        feedback = feedback.settings(),
                                        questionContextExpanded = settings.questionContextExpanded(),
                                        backendIdentity = identity,
                                    )
                                }
                                if (api === backend && lease == controller) onConnected(backend.endpoint)
                                notificationDelivery.setConnected(backend.endpoint)
                                notificationStore.setConnected(backend.endpoint, controller)
                            }
                            "session-discovery" -> {
                                val discovery = withContext(Dispatchers.Default) { parseDiscovery(data) }
                                latestDiscovery = discovery
                                mutableState.update {
                                    it.copy(
                                        directories = discovery.directories,
                                        discoveryError = discovery.errors.takeIf(List<String>::isNotEmpty)?.joinToString("\n"),
                                    )
                                }
                                restoreFrom(discovery)
                            }
                            "conversation-state" -> {
                                val parsed = withContext(Dispatchers.Default) { Json.parseToJsonElement(data).jsonObject }
                                if (updateSession(parsed, backend.endpoint)) feedback.receive(parsed)
                                else feedback.receiveUnselected(parsed)
                            }
                            "conversation-event", "conversation-feedback" -> {
                                val parsed = withContext(Dispatchers.Default) { Json.parseToJsonElement(data).jsonObject }
                                feedback.receive(parsed)
                                if (name == "conversation-event") updateConversation(parsed)
                            }
                            "notification-change" -> notificationStore.changed(history = true)
                            "notification-pending-change" -> notificationStore.changed(pending = true)
                            "notification-error" -> notificationStore.backendWriteFailed()
                            "backend-shutdown" -> throw IOException("The backend is shutting down.")
                        }
                    }
                }
            } catch (error: TimeoutCancellationException) {
                feedback.disconnect()
                mutableState.update { it.copy(error = "The backend event stream stopped responding.") }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                feedback.disconnect()
                mutableState.update { it.copy(error = error.message ?: "Cannot connect to the backend.") }
            } finally {
                feedback.disconnect()
                if (lease == controller) {
                    lease = null
                    if (api === backend) {
                        notificationDelivery.setConnected(null)
                        notificationStore.setConnected(null, null)
                        mutableState.update {
                            it.withInterruptedSelection().copy(
                                status = if (wasConnected) "Reconnecting" else "Connecting",
                                connected = false,
                                conversationSynced = false,
                                awaitingSelectionId = null,
                                awaitingUserSelection = false,
                                conversation = it.conversation?.copy(loadingOlder = false, olderRequestId = null),
                            )
                        }
                    }
                }
                if (controller != null) {
                    withContext(NonCancellable + Dispatchers.IO) {
                        try {
                            backend.release(controller)
                        } catch (error: Exception) {
                            Log.e("Goldfinch", "Cannot release the backend controller", error)
                        }
                    }
                }
            }
            mutableState.update { it.copy(status = if (wasConnected) "Reconnecting" else "Connecting", connected = false) }
            delay(5_000)
        }
    }

    private fun restoreFrom(discovery: Discovery) {
        if (!restorePending || opening || !state.value.connected || lease == null) return
        if (state.value.sessionId != null) {
            restorePending = false
            return
        }
        val target = saved ?: return
        val exists = discovery.directories.any { directory ->
            directory.sessions.any { it.path == target.sessionFile && it.cwd == target.cwd }
        }
        if (exists) {
            restorePending = false
            open(target, userInitiated = false)
        } else if (discovery.errors.isEmpty()) {
            restorePending = false
            mutableState.update { it.copy(error = "The previous session is unavailable.") }
        }
    }

    private suspend fun <T> notificationRequest(endpoint: String, controller: String, action: (BackendApi, String) -> T) =
        withContext(Dispatchers.IO) {
        val backend = api
        check(backend != null && lease == controller && backend.endpoint == endpoint && state.value.connected) {
            "The notification connection changed."
        }
        action(backend, controller)
    }

    private suspend fun notificationMutation(success: String, failure: String, action: (BackendApi, String) -> Unit) {
        val backend = api ?: throw IOException("Connect to a backend before changing notification history.")
        val controller = lease ?: throw IOException("The notification backend is not ready.")
        val sessionId = state.value.sessionId
        check(state.value.connected) { "Connect before changing notification history." }
        try {
            withContext(Dispatchers.IO) { action(backend, controller) }
            if (api !== backend || lease != controller || !state.value.connected)
                throw IOException("The connection changed during the clear; the result may be uncertain.")
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (error !is BackendException || error.status >= 500) {
                notificationStore.refresh(history = true)
            }
            recordNotification(NotificationKind.Error, failure, sessionId, backend.endpoint)
            throw error
        }
        recordNotification(NotificationKind.Success, success, sessionId, backend.endpoint)
        notificationStore.refresh(history = true)
    }

    private suspend fun updateSession(event: JsonObject, endpoint: String): Boolean {
        require(event["type"]?.jsonPrimitive?.content == "conversation-state")
        val selectionId = (event["selectionId"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        val value = event["session"] ?: throw IllegalArgumentException("Invalid conversation state.")
        if (value is JsonNull) {
            var accepted = false
            mutableState.updateOffMain {
                accepted = it.acceptsSessionSnapshot(selectionId)
                if (!accepted) it
                else it.withInterruptedSelection().copy(
                    sessionId = null, sessionStatus = null, conversation = null,
                    conversationSynced = false, awaitingSelectionId = null, awaitingUserSelection = false,
                )
            }
            return accepted
        }
        val session = value.jsonObject
        val id = session["sessionId"]?.jsonPrimitive?.content
        val status = session["status"]?.jsonPrimitive?.content
        require(!id.isNullOrBlank() && status in setOf("starting", "ready", "failed", "closed"))
        if (!state.value.acceptsSessionSnapshot(selectionId)) return false
        val cwd = session["cwd"]?.jsonPrimitive?.content
        val path = session["sessionFile"]?.jsonPrimitive?.content
        val idle = session.conversationBoolean("idle")
        val activity = (session["activity"] as? JsonPrimitive)
            ?.takeIf { it.isString }?.contentOrNull
        val extensionUI = session["extensionUI"] as? JsonObject
        val workingMessage = (extensionUI?.get("workingMessage") as? JsonPrimitive)
            ?.takeIf { it.isString }?.contentOrNull
        val canSend = session["canSend"]?.let { session.conversationBoolean("canSend") } ?: false
        val queues = session["queues"]?.jsonObject
        val steering = queues?.conversationTexts("steering") ?: emptyList()
        val followUp = queues?.conversationTexts("followUp") ?: emptyList()
        val requests = session.requests("inputs", id) + session.requests("questions", id)
        val sessionName = notificationCurrentName(session)
        val sessionNames = notificationBackgroundNames(event)
        val recalls = session.recallReceipts()
        val outcome = session.responseOutcome()
        var accepted = false
        val updated = mutableState.updateOffMain {
            accepted = it.acceptsSessionSnapshot(selectionId)
            if (!accepted) return@updateOffMain it
            val previous = it.conversation?.takeIf { previous -> previous.transcript.sessionId == id }
            val settled = previous != null && outcome != null && outcome.first != previous.outcomeId &&
                (previous.settlementPending || (!it.conversationSynced && !previous.idle))
            val marker = it.transcriptActivity
            val owner = ConversationOwner(requireNotNull(it.endpoint), id)
            val ownerChanged = marker.owner != owner
            val transcript = transcriptSnapshot(session, previous?.transcript)
            val revisionChanged = previous != null && previous.transcript.revision != transcript.revision
            it.copy(
                sessionId = id,
                sessionStatus = status,
                awaitingSelectionId = null,
                awaitingUserSelection = false,
                selectionWarning = if (it.awaitingUserSelection) null else it.selectionWarning,
                conversationSynced = true,
                transcriptActivity = marker.copy(
                    continuity = marker.continuity + if (!it.conversationSynced || ownerChanged) 1 else 0,
                    owner = owner,
                ),
                error = if (!it.conversationSynced && it.sessionStatus != "Selection not started") null else it.error,
                conversation = ConversationState(
                    transcript,
                    idle,
                    activity,
                    workingMessage,
                    canSend,
                    steering,
                    followUp,
                    recalls,
                    (previous?.completionCount ?: 0) + if (settled) 1 else 0,
                    if (settled) requireNotNull(outcome).second else previous?.completionMessage.orEmpty(),
                    outcome?.first ?: previous?.outcomeId,
                    previous?.settlementPending == true && !settled,
                    requests,
                    sessionName = sessionName,
                    sessionNames = sessionNames,
                    loadingOlder = previous?.loadingOlder == true && !revisionChanged,
                    olderError = if (revisionChanged) {
                        if (previous.historyPage != null || previous.loadingOlder)
                            "Transcript history changed. Showing the latest messages."
                        else null
                    } else previous?.olderError,
                    olderRequestId = previous?.olderRequestId?.takeUnless { revisionChanged },
                    historyPage = previous?.historyPage?.takeUnless { revisionChanged },
                ),
            )
        }
        if (accepted) warningStore.sync(state)
        if (!accepted || updated.sessionId != id || updated.conversation?.transcript?.sessionId != id) return false
        if (!cwd.isNullOrBlank()) {
            saved = ConversationTarget(cwd, path?.takeIf(String::isNotBlank), id)
            onSelected(endpoint, saved!!)
        }
        return true
    }

    private suspend fun updateConversation(event: JsonObject) {
        mutableState.updateOffMain { state ->
            val conversation = state.conversation ?: return@updateOffMain state
            val transcript = updateTranscript(conversation.transcript, event)
            val settled =
                event["sessionId"]?.jsonPrimitive?.content == conversation.transcript.sessionId &&
                event["event"]?.jsonObject?.get("type")?.jsonPrimitive?.content == "agent_settled"
            val eventType = event["event"]?.jsonObject?.get("type")?.jsonPrimitive?.content
            val toolActivity =
                event["type"]?.jsonPrimitive?.content == "conversation-event" &&
                state.sessionId == conversation.transcript.sessionId &&
                event["sessionId"]?.jsonPrimitive?.content == conversation.transcript.sessionId &&
                (eventType in setOf("tool_execution_start", "tool_execution_end") ||
                    (eventType in setOf("agent_start", "agent_settled") &&
                        transcript?.tools != conversation.transcript.tools))
            if (transcript == conversation.transcript && !settled && !toolActivity) state
            else {
                val marker = state.transcriptActivity
                val activity = if (toolActivity) {
                    val owner = requireNotNull(marker.owner)
                    check(owner.endpoint == state.endpoint && owner.sessionId == state.sessionId)
                    marker.copy(toolEvents = marker.toolEvents + (owner to ((marker.toolEvents[owner] ?: 0) + 1)))
                } else marker
                state.copy(
                    conversation = conversation.copy(
                        transcript = requireNotNull(transcript),
                        settlementPending = conversation.settlementPending || settled,
                    ),
                    transcriptActivity = activity,
                )
            }
        }
    }
}

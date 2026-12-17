package `in`.akashk.goldfinch

import android.util.Log
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources

data class ConnectionState(
    val status: String = "Disconnected",
    val connected: Boolean = false,
    val error: String? = null,
    val endpoint: String? = null,
    val directories: List<SessionDirectory> = emptyList(),
    val sessionId: String? = null,
    val sessionStatus: String? = null,
    val conversation: ConversationState? = null,
    val conversationSynced: Boolean = false,
)

data class ConversationState(
    val transcript: Transcript,
    val idle: Boolean,
    val canSend: Boolean,
    val steering: List<String>,
    val followUp: List<String>,
    val recalls: List<RecallReceipt>,
    val completionCount: Long = 0,
    val completionMessage: String = "",
    val outcomeId: String? = null,
    val settlementPending: Boolean = false,
    val requests: List<PendingRequest> = emptyList(),
)

data class PendingRequest(val id: String, val method: String, val details: JsonObject)

data class RecallReceipt(
    val id: String,
    val steering: List<String>,
    val followUp: List<String>,
    val uncertain: Boolean,
)

data class ConversationOwner(val endpoint: String, val sessionId: String)

class BackendConnection(
    private val scope: CoroutineScope,
    private val client: OkHttpClient,
    private val onSelected: (ConversationTarget) -> Unit,
) {
    private val mutableState = MutableStateFlow(ConnectionState())
    val state = mutableState.asStateFlow()
    private var connection: Job? = null
    @Volatile private var api: BackendApi? = null
    @Volatile private var lease: String? = null
    private var saved: ConversationTarget? = null
    private var opening = false
    private var restorePending = false

    fun connect(endpoint: String, previous: ConversationTarget?) {
        val backend = try {
            BackendApi(endpoint, client)
        } catch (error: IllegalArgumentException) {
            mutableState.update { it.copy(error = error.message) }
            return
        }
        val old = connection
        old?.cancel()
        api = backend
        saved = previous
        restorePending = previous?.sessionFile != null
        lease = null
        mutableState.value = ConnectionState(
            status = "Connecting",
            endpoint = backend.endpoint,
            sessionId = previous?.sessionId,
            sessionStatus = previous?.sessionId?.let { "Restoring" },
        )
        connection = scope.launch {
            old?.join()
            reconnect(backend)
        }
    }

    fun open(target: ConversationTarget) {
        val currentApi = api
        val currentLease = lease
        if (currentApi == null || currentLease == null || !state.value.connected || opening) {
            mutableState.update { it.copy(error = "Wait for the connection and session switch to finish.") }
            return
        }
        opening = true
        scope.launch {
            mutableState.update { it.copy(error = null, sessionStatus = "Opening") }
            try {
                val id = withContext(Dispatchers.IO) { currentApi.open(currentLease, target) }
                if (lease == currentLease && api === currentApi) {
                    if (state.value.sessionId != id) saved = target.copy(sessionId = id)
                    if (target.sessionFile != null) onSelected(target.copy(sessionId = id))
                    mutableState.update {
                        if (it.sessionId == id) it
                        else it.copy(sessionId = id, sessionStatus = "starting", conversation = null, conversationSynced = false)
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (lease == currentLease && api === currentApi) {
                    mutableState.update {
                        it.copy(error = error.message ?: "Cannot open the conversation.", sessionStatus = null)
                    }
                }
            } finally {
                opening = false
            }
        }
    }

    fun disconnect() {
        connection?.cancel()
        connection = null
        lease = null
        api = null
    }

    fun refresh(owner: ConversationOwner) {
        val backend = api ?: return
        if (backend.endpoint != owner.endpoint || state.value.sessionId != owner.sessionId || !state.value.connected) return
        val old = connection
        old?.cancel()
        lease = null
        mutableState.update { it.copy(status = "Reconnecting", connected = false, conversationSynced = false) }
        connection = scope.launch {
            old?.join()
            reconnect(backend)
        }
    }

    suspend fun send(owner: ConversationOwner, text: String, mode: SendMode) =
        action(owner) { backend, controller -> backend.send(controller, owner.sessionId, text, mode) }

    suspend fun stop(owner: ConversationOwner): String? =
        action(owner) { backend, controller -> backend.stop(controller, owner.sessionId) }

    suspend fun recall(owner: ConversationOwner): Int =
        action(owner) { backend, controller -> backend.recall(controller, owner.sessionId) }

    suspend fun claimRecall(owner: ConversationOwner, id: String, review: Boolean): RecallClaim =
        action(owner) { backend, controller -> backend.claimRecall(controller, owner.sessionId, id, review) }

    suspend fun acknowledgeRecall(owner: ConversationOwner, id: String) =
        action(owner) { backend, controller -> backend.acknowledgeRecall(controller, owner.sessionId, id) }

    suspend fun respondInput(owner: ConversationOwner, id: String, value: String?) =
        action(owner) { backend, controller -> backend.respondInput(controller, owner.sessionId, id, value) }

    suspend fun respondQuestion(owner: ConversationOwner, submission: QuestionSubmission): QuestionResult {
        require(submission.sessionId == owner.sessionId) { "Invalid question session." }
        return action(owner) { backend, controller -> backend.respondQuestion(controller, submission) }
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

    private suspend fun reconnect(backend: BackendApi) {
        var wasConnected = false
        while (scope.isActive) {
            var controller: String? = null
            try {
                controller = withContext(Dispatchers.IO) { backend.claimController() }
                lease = controller
                restorePending = saved?.sessionFile != null
                coroutineScope {
                    launch(Dispatchers.IO) {
                        while (isActive) {
                            delay(10_000)
                            backend.heartbeat(controller)
                        }
                    }
                    receiveEvents(backend, controller) { name, data ->
                        when (name) {
                            "foundation-state" -> {
                                val value = Json.parseToJsonElement(data).jsonObject
                                require(value["type"]?.jsonPrimitive?.content == "foundation-state")
                                require(!value["appVersion"]?.jsonPrimitive?.content.isNullOrBlank())
                                require(value["settings"] is JsonObject)
                                val pathStyle = value["pathStyle"]
                                require(pathStyle == null || pathStyle.jsonPrimitive.content in setOf("posix", "windows"))
                                wasConnected = true
                                mutableState.update { it.copy(status = "Connected", connected = true, error = null) }
                            }
                            "session-discovery" -> {
                                val discovery = parseDiscovery(data)
                                mutableState.update {
                                    it.copy(
                                        directories = discovery.directories,
                                        error = discovery.errors.takeIf(List<String>::isNotEmpty)?.joinToString("\n"),
                                    )
                                }
                                restoreFrom(discovery)
                            }
                            "conversation-state" -> updateSession(data)
                            "conversation-event" -> updateConversation(data)
                            "backend-shutdown" -> throw IOException("The backend is shutting down.")
                        }
                    }
                }
            } catch (error: TimeoutCancellationException) {
                mutableState.update { it.copy(error = "The backend event stream stopped responding.") }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                mutableState.update { it.copy(error = error.message ?: "Cannot connect to the backend.") }
            } finally {
                if (lease == controller) {
                    lease = null
                    if (api === backend) {
                        mutableState.update {
                            it.copy(
                                status = if (wasConnected) "Reconnecting" else "Connecting",
                                connected = false,
                                conversationSynced = false,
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
        if (!restorePending) return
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
            open(target)
        } else if (discovery.errors.isEmpty()) {
            restorePending = false
            mutableState.update { it.copy(error = "The previous session is unavailable.") }
        }
    }

    private suspend fun receiveEvents(
        backend: BackendApi,
        controller: String,
        onEvent: (String, String) -> Unit,
    ) {
        val messages = Channel<Pair<String, String>>(Channel.UNLIMITED)
        val streamClient = client.newBuilder()
            .callTimeout(0, TimeUnit.MILLISECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()
        val source = EventSources.createFactory(streamClient).newEventSource(
            backend.eventRequest(controller, state.value.sessionId),
            object : EventSourceListener() {
                override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                    if (type in setOf("foundation-state", "session-discovery", "conversation-state", "conversation-event", "heartbeat", "backend-shutdown")) {
                        messages.trySend(type!! to data)
                    }
                }

                override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                    messages.close(IOException("The backend event stream failed${response?.let { " (HTTP ${it.code})" } ?: "."}", t))
                }

                override fun onClosed(eventSource: EventSource) {
                    messages.close(IOException("The backend event stream closed."))
                }
            },
        )
        try {
            while (true) {
                val (name, data) = withTimeout(35_000) { messages.receive() }
                onEvent(name, data)
            }
        } finally {
            source.cancel()
            messages.close()
        }
    }

    private fun updateSession(data: String) {
        val event = Json.parseToJsonElement(data).jsonObject
        require(event["type"]?.jsonPrimitive?.content == "conversation-state")
        val value = event["session"] ?: throw IllegalArgumentException("Invalid conversation state.")
        if (value is JsonNull) {
            mutableState.update {
                it.copy(sessionId = null, sessionStatus = null, conversation = null, conversationSynced = false)
            }
            return
        }
        val session = value.jsonObject
        val id = session["sessionId"]?.jsonPrimitive?.content
        val status = session["status"]?.jsonPrimitive?.content
        require(!id.isNullOrBlank() && status in setOf("starting", "ready", "failed", "closed"))
        val cwd = session["cwd"]?.jsonPrimitive?.content
        val path = session["sessionFile"]?.jsonPrimitive?.content
        if (!cwd.isNullOrBlank() && !path.isNullOrBlank()) {
            saved = ConversationTarget(cwd, path, id)
            onSelected(saved!!)
        }
        val idle = session.requiredBoolean("idle")
        val canSend = session["canSend"]?.let { session.requiredBoolean("canSend") } ?: false
        val queues = session["queues"]?.jsonObject
        val steering = queues?.texts("steering") ?: emptyList()
        val followUp = queues?.texts("followUp") ?: emptyList()
        val requests = session.requests("inputs", id) + session.requests("questions", id)
        val recalls = session["recalls"]?.let { value ->
            require(value is JsonArray) { "Invalid conversation recalls." }
            value.map { entry ->
                val receipt = entry as? JsonObject ?: throw IllegalArgumentException("Invalid conversation recall.")
                val id = (receipt["id"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                require(!id.isNullOrBlank()) { "Invalid conversation recall ID." }
                RecallReceipt(id, receipt.texts("steering"), receipt.texts("followUp"), receipt.requiredBoolean("uncertain"))
            }
        } ?: emptyList()
        val outcome = session["responseOutcome"]?.let { value ->
            val result = value as? JsonObject ?: throw IllegalArgumentException("Invalid response outcome.")
            val outcomeId = (result["id"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            require(!outcomeId.isNullOrBlank()) { "Invalid response outcome ID." }
            val message = when ((result["status"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull) {
                "finished" -> "Assistant response complete"
                "stopped" -> "Assistant response stopped"
                "failed" -> "Assistant response failed"
                else -> throw IllegalArgumentException("Invalid response outcome status.")
            }
            outcomeId to message
        }
        mutableState.update {
            val previous = it.conversation?.takeIf { previous -> previous.transcript.sessionId == id }
            val settled = previous != null && outcome != null && outcome.first != previous.outcomeId &&
                (previous.settlementPending || (!it.conversationSynced && !previous.idle))
            it.copy(
                sessionId = id,
                sessionStatus = status,
                conversationSynced = true,
                conversation = ConversationState(
                    transcriptSnapshot(session, it.conversation?.transcript),
                    idle,
                    canSend,
                    steering,
                    followUp,
                    recalls,
                    (previous?.completionCount ?: 0) + if (settled) 1 else 0,
                    if (settled) requireNotNull(outcome).second else previous?.completionMessage.orEmpty(),
                    outcome?.first ?: previous?.outcomeId,
                    previous?.settlementPending == true && !settled,
                    requests,
                ),
            )
        }
    }

    private fun updateConversation(data: String) {
        val event = Json.parseToJsonElement(data).jsonObject
        mutableState.update { state ->
            val conversation = state.conversation ?: return@update state
            val transcript = updateTranscript(conversation.transcript, event)
            val settled =
                event["sessionId"]?.jsonPrimitive?.content == conversation.transcript.sessionId &&
                event["event"]?.jsonObject?.get("type")?.jsonPrimitive?.content == "agent_settled"
            if (transcript == conversation.transcript && !settled) state
            else state.copy(conversation = conversation.copy(
                transcript = requireNotNull(transcript),
                settlementPending = conversation.settlementPending || settled,
            ))
        }
    }
}

private fun JsonObject.requests(key: String, sessionId: String): List<PendingRequest> {
    val value = this[key] ?: return emptyList()
    require(value is JsonArray) { "Invalid conversation requests." }
    return value.map { entry ->
        val request = entry as? JsonObject ?: throw IllegalArgumentException("Invalid conversation request.")
        fun string(name: String): String {
            val text = (request[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            require(!text.isNullOrBlank()) { "Invalid conversation request $name." }
            return text
        }
        val id = string("id")
        val method = string("method")
        require(string("sessionId") == sessionId) { "Invalid conversation request session." }
        require(key != "questions" || method == "question-form") { "Invalid question request." }
        PendingRequest(id, method, request)
    }
}

private fun JsonObject.requiredBoolean(key: String): Boolean {
    val value = this[key] as? JsonPrimitive
    require(value != null && !value.isString) { "Invalid conversation $key." }
    return value.booleanOrNull ?: throw IllegalArgumentException("Invalid conversation $key.")
}

private fun JsonObject.texts(key: String): List<String> {
    val values = this[key] as? JsonArray
        ?: throw IllegalArgumentException("Invalid conversation queue.")
    return values.map {
        val value = it as? JsonPrimitive
        require(value != null && value.isString) { "Invalid conversation queue." }
        value.contentOrNull ?: throw IllegalArgumentException("Invalid conversation queue.")
    }
}

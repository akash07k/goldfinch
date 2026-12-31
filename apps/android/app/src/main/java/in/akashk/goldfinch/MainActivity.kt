package `in`.akashk.goldfinch

import android.Manifest
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import java.io.IOException
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

private val processFeedbackMute = RuntimeFeedbackMute()

class MainActivity : ComponentActivity() {
    private val scope = MainScope()
    private val client = OkHttpClient.Builder().callTimeout(10, TimeUnit.SECONDS).build()
    private val feedbackDisplay = MutableStateFlow(FeedbackDisplay())
    private val feedbackSequence = AtomicInteger()
    private lateinit var connection: BackendConnection
    private lateinit var feedbackAudio: FeedbackAudio

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val preferences = getSharedPreferences("connection", MODE_PRIVATE)
        val connections = ConnectionPreferences(preferences)
        val reportFeedbackError: (String) -> Unit = { error ->
            feedbackDisplay.update {
                it.copy(errorSequence = feedbackSequence.incrementAndGet(), error = error)
            }
        }
        feedbackAudio = FeedbackAudio(
            scope,
            SoundPlayer(
                applicationContext,
                endpoint = { connection.state.value.takeIf { it.connected }?.endpoint },
                load = { theme, cue ->
                    connection.loadSound(theme, cue)
                },
                report = reportFeedbackError,
            ),
            ProgressBags(
                parseProgressThemes(
                    assets.open("feedback-themes.json").bufferedReader().use { it.readText() },
                ),
            ),
            announce = { message ->
                feedbackDisplay.update { FeedbackDisplay(feedbackSequence.incrementAndGet(), message, "") }
            },
            announceProgress = { message, sessionId, activity ->
                feedbackDisplay.update {
                    it.withProgress(feedbackSequence.incrementAndGet(), message, sessionId, activity, connection.state.value)
                }
            },
            report = reportFeedbackError,
            runtimeMute = processFeedbackMute,
        )
        connection = BackendConnection(scope, client, initialSelectionWarning = preferences.getBoolean("selectionWarning", false),
            saveSelectionWarning = { preferences.edit().putBoolean("selectionWarning", it).apply() },
            onSelected = connections::selected, onConnected = connections::connected, onFeedback = feedbackAudio::event)
        val initialEndpoint = connections.endpoint
        setContent {
            MaterialTheme {
                var address by remember { mutableStateOf(initialEndpoint) }
                var addressError by remember { mutableStateOf<String?>(null) }
                var permissionWarning by remember { mutableStateOf<String?>(null) }
                val state by connection.state.collectAsState()
                val feedback by feedbackDisplay.collectAsState()
                val connect = {
                    try {
                        val endpoint = BackendApi(address, client).endpoint
                        val target = connections.target(endpoint)
                        if (endpoint != connection.state.value.endpoint) {
                            feedbackAudio.resetBackend()
                            feedbackDisplay.value = FeedbackDisplay()
                        }
                        addressError = null
                        connection.connect(endpoint, target)
                    } catch (error: IllegalArgumentException) {
                        addressError = error.message
                    }
                }
                val permission = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestPermission(),
                ) { granted ->
                    permissionWarning = if (granted) null
                    else "Local network access was denied. Local backends may be unreachable."
                    connect()
                }
                val startConnect = {
                    val hasPermission =
                        checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) ==
                            PackageManager.PERMISSION_GRANTED
                    if (shouldRequestLocalNetworkPermission(Build.VERSION.SDK_INT, hasPermission)) {
                        permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
                    } else {
                        connect()
                    }
                }
                LaunchedEffect(Unit) {
                    if (initialEndpoint.isNotBlank()) startConnect()
                }
                LaunchedEffect(state.connected, state.feedback) {
                    if (state.connected) feedbackAudio.reconcile(state.feedback)
                }
                LaunchedEffect(state) { feedbackDisplay.update { it.currentFor(state) } }
                Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                    SelectionWarning(state.selectionWarning, Modifier.padding(horizontal = 16.dp))
                    ConnectionScreen(
                        address = address,
                        onAddressChange = { address = it },
                        addressError = addressError,
                        permissionWarning = permissionWarning,
                        state = state,
                        onConnect = startConnect,
                        onOpen = connection::open,
                        connection = connection,
                        feedbackAudio = feedbackAudio,
                        feedbackDisplay = feedback.currentFor(state),
                        announce = { message ->
                            scope.launch { delay(150); feedbackDisplay.update {
                                FeedbackDisplay(feedbackSequence.incrementAndGet(), message, "")
                            } }
                        },
                    )
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        if (::feedbackAudio.isInitialized) feedbackAudio.foreground(true)
    }

    override fun onStop() {
        if (::feedbackAudio.isInitialized) feedbackAudio.foreground(false)
        super.onStop()
    }

    override fun onDestroy() {
        if (::feedbackAudio.isInitialized) feedbackAudio.close()
        connection.disconnect()
        scope.cancel()
        super.onDestroy()
    }
}

@Composable
internal fun SelectionWarning(message: String?, modifier: Modifier = Modifier) {
    message?.let {
        Text(it, modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
    }
}

private object DraftSessions {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val editors = mutableMapOf<ConversationOwner, DraftEditor>()

    fun editor(context: Context, owner: ConversationOwner): DraftEditor =
        editors.getOrPut(owner) {
            val store = DraftStore(context.getSharedPreferences("drafts", Context.MODE_PRIVATE))
            DraftEditor(store, owner.endpoint, owner.sessionId, scope)
        }
}

private object RequestSessions {
    private val sessions = mutableMapOf<ConversationOwner, RequestSession>()
    private var connection: BackendConnection? = null

    fun session(owner: ConversationOwner, backend: BackendConnection, context: Context): RequestSession {
        connection = backend
        val app = context.applicationContext
        val report: (String, Exception) -> Unit = { message, error ->
            if (app.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
                Log.e("GoldfinchAction", actionFailureLog(message, error))
            }
        }
        return sessions.getOrPut(owner) {
            RequestSession(
                owner, DraftSessions.scope,
                sendInput = { id, value ->
                    val active = checkNotNull(connection)
                    withActionDiagnostics(
                        { "Input response" },
                        report,
                    ) { active.respondInput(owner, id, value) }
                },
                sendQuestion = { submission ->
                    val active = checkNotNull(connection)
                    withActionDiagnostics(
                        { "Question response" },
                        report,
                    ) { active.respondQuestion(owner, submission) }
                },
                persistence = QuestionSubmissionStore(
                    context.applicationContext.getSharedPreferences(
                        "question-submissions",
                        Context.MODE_PRIVATE,
                    ),
                ),
            )
        }
    }
}

@Composable
private fun ConnectionScreen(
    address: String,
    onAddressChange: (String) -> Unit,
    addressError: String?,
    permissionWarning: String?,
    state: ConnectionState,
    onConnect: () -> Unit,
    onOpen: (ConversationTarget) -> Unit,
    connection: BackendConnection,
    feedbackAudio: FeedbackAudio,
    feedbackDisplay: FeedbackDisplay,
    announce: (String) -> Unit,
) {
    var cwd by remember { mutableStateOf("") }
    var showSessions by remember { mutableStateOf(false) }
    var showDraftRecovery by remember { mutableStateOf(false) }
    var requestOwner by remember { mutableStateOf<ConversationOwner?>(null) }
    var showNotifications by remember { mutableStateOf(false) }
    var notificationWasOpen by remember { mutableStateOf(false) }
    var requestedRequest by remember { mutableStateOf<Pair<ConversationOwner, RequestKey>?>(null) }
    var notificationNavigationError by remember { mutableStateOf<String?>(null) }
    val notificationFocus = remember { FocusRequester() }
    if (showDraftRecovery) DraftRecoveryDialog { showDraftRecovery = false }
    val notifications by connection.notifications.collectAsState()
    val delivery by connection.notificationDeliveryState.collectAsState()
    val notificationLabel =
        if (notifications.pendingFresh && notifications.pending.isNotEmpty())
            "Notifications (${notifications.pending.size} pending)"
        else "Notifications"
    val openNotifications = {
        notificationNavigationError = null
        connection.refreshNotifications(); showNotifications = true
    }
    LaunchedEffect(showNotifications) {
        if (!showNotifications && notificationWasOpen) notificationFocus.requestFocus()
        notificationWasOpen = showNotifications
    }
    val endpoint = state.endpoint
    val sessionId = state.sessionId
    val openPending: (PendingNotification) -> Unit = { item ->
        val connectedEndpoint = endpoint
        if (!state.connected || connectedEndpoint == null) {
            notificationNavigationError = "Reconnect before opening pending input."
        } else if (item.sessionId == sessionId) {
            notificationNavigationError = null
            requestedRequest = ConversationOwner(connectedEndpoint, item.sessionId) to pendingRequestKey(item)
            requestOwner = requestedRequest?.first
            showSessions = false
            showNotifications = false
        } else if (item.sessionFile != null) {
            notificationNavigationError = null
            val target = ConversationTarget(item.cwd, item.sessionFile, item.sessionId)
            val owner = ConversationOwner(connectedEndpoint, item.sessionId)
            requestedRequest = owner to pendingRequestKey(item)
            requestOwner = owner
            showSessions = false
            showNotifications = false
            onOpen(target)
        } else {
            notificationNavigationError = "This pending session is unavailable."
        }
    }
    val openNotificationSession: (String) -> Unit = { targetSessionId ->
        val target = resolveNotificationTarget(state.directories, targetSessionId)
        notificationNavigationError = when {
            targetSessionId == sessionId -> null
            target == null -> "This notification's session is unavailable."
            else -> null
        }
        if (targetSessionId == sessionId || target != null) {
            requestedRequest = null
            requestOwner = null
            showNotifications = false
            showSessions = false
            if (target != null) onOpen(target)
        }
    }
    if (endpoint != null && sessionId != null && !showSessions) {
        val context = androidx.compose.ui.platform.LocalContext.current
        val owner = remember(endpoint, sessionId) { ConversationOwner(endpoint, sessionId) }
        val editor = remember(owner) { DraftSessions.editor(context.applicationContext, owner) }
        val requestSession = RequestSessions.session(owner, connection, context)
        val recovery = remember(owner, connection) {
            RecallRecovery(
                DraftSessions.scope,
                claim = { id, review -> connection.claimRecall(owner, id, review) },
                restore = editor::restore,
                acknowledge = { id -> connection.acknowledgeRecall(owner, id) },
            )
        }
        var controlBusy by remember(owner) { mutableStateOf(false) }
        var controlError by remember(owner) { mutableStateOf<String?>(null) }
        val reportActionFailure: (String, Exception) -> Unit = { message, error ->
            if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
                Log.e("GoldfinchAction", actionFailureLog(message, error))
            }
        }
        fun runControl(name: String, action: suspend () -> Unit) {
            if (controlBusy) return
            controlBusy = true
            controlError = null
            DraftSessions.scope.launch {
                try {
                    withActionDiagnostics(
                        { name },
                        reportActionFailure,
                        action,
                    )
                    connection.recordNotification(NotificationKind.Success, "$name completed.", owner.sessionId, owner.endpoint)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: IOException) {
                    connection.recordNotification(NotificationKind.Error, "$name may not have completed.", owner.sessionId, owner.endpoint)
                    controlError = "$name may not have completed. Review the refreshed conversation."
                    connection.refresh(owner)
                } catch (error: BackendException) {
                    connection.recordNotification(NotificationKind.Error, "$name failed.", owner.sessionId, owner.endpoint)
                    controlError = "$name may not have completed: ${error.message}"
                    connection.refresh(owner)
                } catch (error: IllegalArgumentException) {
                    connection.recordNotification(NotificationKind.Error, "$name failed.", owner.sessionId, owner.endpoint)
                    controlError = "$name may not have completed. Review the refreshed conversation."
                    connection.refresh(owner)
                } catch (error: IllegalStateException) {
                    connection.recordNotification(NotificationKind.Error, "$name failed.", owner.sessionId, owner.endpoint)
                    controlError = "$name may not have completed. Review the refreshed conversation."
                    connection.refresh(owner)
                } finally {
                    controlBusy = false
                }
            }
        }
        val mute by feedbackAudio.mute.collectAsState()
        ConversationScreen(
            inputState = state,
            onLoadOlder = { connection.loadOlder(owner) },
            onLoadNewer = { connection.loadNewer(owner) },
            onShowLatest = { connection.showLatest(owner) },
            onReloadTranscript = { connection.reloadTranscript(owner) },
            editor = editor,
            recovery = recovery,
            requestSession = requestSession,
            showingRequests = requestOwner == owner,
            initialRequestKey = requestedRequest?.takeIf { it.first == owner }?.second,
            onShowRequests = {
                requestedRequest = null
                requestOwner = owner
            },
            onHideRequests = {
                requestedRequest = null
                requestOwner = null
            },
            controlBusy = controlBusy,
            controlError = controlError,
            feedbackAudio = feedbackAudio,
            feedbackDisplay = feedbackDisplay,
            mute = mute,
            onToggleSoundMute = {
                feedbackAudio.toggleSoundMute()
                announce(if (feedbackAudio.mute.value.soundMuted) "Sounds muted." else "Sounds unmuted.")
            },
            onToggleProgressSpeechMute = {
                feedbackAudio.toggleProgressSpeechMute()
                announce(if (feedbackAudio.mute.value.progressSpeechMuted) "Progress speech muted." else "Progress speech unmuted.")
            },
            onSaveSoundMute = { muted ->
                DraftSessions.scope.launch {
                    runControl("Save sound mute") {
                        val previous = state.feedback
                        feedbackAudio.saved(previous, connection.saveFeedback(previous.copy(soundMuted = muted)))
                        announce(if (muted) "Sounds muted by default." else "Sounds enabled by default.")
                    }
                }
            },
            onSaveProgressSpeechMute = { muted ->
                DraftSessions.scope.launch {
                    runControl("Save progress speech mute") {
                        val previous = state.feedback
                        feedbackAudio.saved(
                            previous,
                            connection.saveFeedback(
                                previous.copy(progressSpeechMuted = muted),
                            ),
                        )
                        announce(if (muted) "Progress speech muted by default." else "Progress speech enabled by default.")
                    }
                }
            },
            onSend = { mode ->
                DraftSessions.scope.launch {
                    val refresh = editor.send(mode) { text, selected ->
                        withActionDiagnostics(
                            { "Send ${selected.wireValue}" },
                            reportActionFailure,
                        ) {
                            connection.send(owner, text, selected)
                        }
                    }
                    if (refresh) connection.refresh(owner)
                }
            },
            onReviewSend = { reviewed ->
                DraftSessions.scope.launch {
                    val current = connection.state.value
                    if (current.connected && current.conversationSynced &&
                        current.endpoint == owner.endpoint && current.sessionId == owner.sessionId &&
                        current.conversation?.transcript === reviewed
                    ) {
                        editor.markSendReviewed()
                    } else {
                        controlError = "The transcript changed. Review the refreshed conversation before sending again."
                    }
                }
            },
            onStop = {
                feedbackAudio.cancelGeneration()
                runControl("Stop") { connection.stop(owner) }
            },
            onRecall = { runControl("Queue recall") { connection.recall(owner) } },
            onSessions = {
                requestedRequest = null
                requestOwner = null
                showSessions = true
            },
            onNotifications = openNotifications,
            notificationLabel = notificationLabel,
            notificationFocus = notificationFocus,
        )
        if (showNotifications) {
            NotificationSheet(
                connected = state.connected,
                currentSessionId = sessionId, conversation = state.conversation,
                directories = state.directories,
                state = notifications,
                delivery = delivery,
                navigationError = notificationNavigationError,
                selectionWarning = state.selectionWarning,
                onOpenPending = openPending,
                onOpenSession = openNotificationSession,
                onRemove = connection::removeNotification,
                onClear = connection::clearNotifications,
                onCopyResult = connection::recordNotificationResult,
                onClose = { showNotifications = false },
            )
        }
        return
    }

    LazyColumn(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Goldfinch", style = MaterialTheme.typography.headlineSmall)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(
                        enabled = state.connected,
                        onClick = openNotifications,
                        modifier = Modifier.focusRequester(notificationFocus),
                    ) {
                        Text(notificationLabel)
                    }
                    AppInfoButton(state, feedbackAudio.mute.collectAsState().value)
                }
                OutlinedTextField(
                    value = address,
                    onValueChange = onAddressChange,
                    label = { Text("Backend address") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    isError = addressError != null,
                )
                Button(onClick = onConnect) { Text("Connect") }
                if (showSessions && sessionId != null) {
                    TextButton(onClick = { showSessions = false }) { Text("Return to conversation") }
                }
                TextButton(onClick = { showDraftRecovery = true }) { Text("Saved local drafts") }
                Text(
                    state.status,
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
                addressError?.let {
                    Text(
                        it,
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                permissionWarning?.let {
                    Text(
                        it,
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                listOfNotNull(state.error, state.discoveryError).forEach {
                    Text(
                        it,
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                OutlinedTextField(
                    value = cwd,
                    onValueChange = { cwd = it },
                    label = { Text("Backend working directory") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(enabled = state.connected && cwd.isNotBlank(), onClick = {
                    requestedRequest = null
                    requestOwner = null
                    showSessions = false
                    onOpen(ConversationTarget(cwd))
                }) { Text("New session") }
            }
        }
        state.directories.forEach { directory ->
            item {
                Row {
                    Text(directory.cwd, modifier = Modifier.weight(1f))
                    TextButton(enabled = state.connected, modifier = Modifier.semantics {
                        contentDescription = "New session in ${directory.cwd}"
                    }, onClick = {
                        requestedRequest = null
                        requestOwner = null
                        showSessions = false
                        onOpen(ConversationTarget(directory.cwd))
                    }) { Text("New") }
                }
            }

            items(directory.sessions, key = { it.path }) { session ->
                TextButton(enabled = state.connected, onClick = {
                    requestedRequest = null
                    requestOwner = null
                    showSessions = false
                    onOpen(ConversationTarget(session.cwd, session.path))
                }) { Text(session.title) }
            }
        }
    }
    if (showNotifications) {
        NotificationSheet(
            connected = state.connected,
            currentSessionId = sessionId, conversation = state.conversation,
            directories = state.directories,
            state = notifications,
            delivery = delivery,
            navigationError = notificationNavigationError,
            selectionWarning = state.selectionWarning,
            onOpenPending = openPending,
            onOpenSession = openNotificationSession,
            onRemove = connection::removeNotification,
            onClear = connection::clearNotifications,
            onCopyResult = connection::recordNotificationResult,
            onClose = { showNotifications = false },
        )
    }
}

internal fun shouldRequestLocalNetworkPermission(sdkInt: Int, hasPermission: Boolean) = sdkInt >= 37 && !hasPermission

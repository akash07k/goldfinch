package `in`.akashk.goldfinch

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.focusable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Tab
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.AnnotatedString
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

internal fun pendingRequestKey(item: PendingNotification) =
    RequestKey(if (item.method == "question") "question-form" else item.method, item.id)

internal fun resolveNotificationTarget(directories: List<SessionDirectory>, sessionId: String): ConversationTarget? =
    directories.asSequence().flatMap { it.sessions.asSequence() }
        .firstOrNull { it.id == sessionId }?.let { ConversationTarget(it.cwd, it.path, it.id) }

internal fun formatNotificationTime(value: String): String = runCatching {
    Instant.parse(value).atZone(ZoneId.systemDefault())
        .format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM))
}.getOrElse { value }

internal fun clearNotificationError(error: Exception): String =
    if (error is BackendException && error.status in 400..499) "Cannot clear notification: ${error.message}"
    else "Notification clear result is uncertain. Refresh history before retrying. ${error.message}"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NotificationSheet(
    connected: Boolean,
    currentSessionId: String?,
    conversation: ConversationState?,
    directories: List<SessionDirectory>,
    state: NotificationState,
    delivery: NotificationDeliveryState,
    navigationError: String?, selectionWarning: String?,
    onOpenPending: (PendingNotification) -> Unit,
    onOpenSession: (String) -> Unit,
    onRemove: suspend (String) -> Unit,
    onClear: suspend () -> Unit,
    onCopyResult: (String, String?) -> Unit = { _, _ -> },
    onClose: () -> Unit,
) {
    val focus = remember { FocusRequester() }; val clipboard = LocalClipboardManager.current; val scope = rememberCoroutineScope()
    val labels = notificationSessionLabels(
        directories, currentSessionId, conversation?.sessionName, conversation?.sessionNames.orEmpty(),
    )
    var selectedTab by remember { mutableIntStateOf(0) }
    val pendingListState = rememberLazyListState()
    val historyListState = rememberLazyListState()
    val history = state.history.asReversed(); var clearing by remember { mutableStateOf(false) }
    var actionError by remember { mutableStateOf<String?>(null) }; var confirmClear by remember { mutableStateOf(false) }
    var focusAfterClear by remember { mutableStateOf<String?>(null) }; var focusHeadingAfterClear by remember { mutableStateOf(false) }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true); LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(focusHeadingAfterClear) {
        if (focusHeadingAfterClear) {
            focus.requestFocus()
            focusHeadingAfterClear = false
        }
    }
    ModalBottomSheet(
        modifier = Modifier.fillMaxHeight(),
        sheetState = sheetState,
        dragHandle = null,
        onDismissRequest = onClose,
    ) {
        Column(
            Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SelectionWarning(selectionWarning)
            Text("\u2501", Modifier.align(Alignment.CenterHorizontally).clearAndSetSemantics {})
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    "Notifications",
                    Modifier.focusRequester(focus).focusable().semantics { heading() },
                    style = MaterialTheme.typography.headlineSmall,
                )
                TextButton(onClick = onClose) { Text("Close") }
            }
            if (!connected) Text("Disconnected. Displayed notification data may be out of date.")
            navigationError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            actionError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            state.error.takeIf(String::isNotBlank)?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            state.backendError.takeIf(String::isNotBlank)?.let {
                if (it != state.error) Text(it, color = MaterialTheme.colorScheme.error)
            }
            if (delivery.queued > 0 || delivery.sending) {
                Text(
                    "Frontend notifications waiting to send: ${delivery.queued}" +
                        if (delivery.sending) " (one sending)." else ".",
                )
            }
            if (delivery.failed > 0) Text("Rejected notifications: ${delivery.failed}.")
            if (delivery.uncertain > 0) {
                Text("Notifications with uncertain save results: ${delivery.uncertain}.")
            }
            if (delivery.overflow > 0) {
                Text("Notifications not retained because the queue was full: ${delivery.overflow}.")
            }
            delivery.message.takeIf(String::isNotBlank)?.let { Text(it) }
            PrimaryTabRow(selectedTabIndex = selectedTab) {
                Tab(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    text = { Text("Pending inputs (${state.pending.size}${if (state.pendingFresh) "" else ", stale"})") },
                )
                Tab(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    text = { Text("History (${history.size}${if (state.historyFresh) "" else ", stale"})") },
                )
            }
            LazyColumn(
                state = if (selectedTab == 0) pendingListState else historyListState,
                modifier = Modifier.fillMaxWidth().weight(1f),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (selectedTab == 0) {
                    item("pending-status") {
                        if (state.pendingLoading) Text("Loading pending inputs.")
                        else if (!state.pendingFresh) Text("Pending inputs are unavailable or out of date.")
                        else if (state.pending.isEmpty()) Text("No pending inputs.")
                    }
                    if (state.pendingFresh && state.pending.isNotEmpty()) {
                        itemsIndexed(state.pending, key = { _, item -> "pending:${item.sessionId}:${item.id}" }) { index, item ->
                            Column(Modifier.fillMaxWidth().focusable().semantics(mergeDescendants = true) {
                                if (connected && (currentSessionId == item.sessionId || item.sessionFile != null)) {
                                    customActions = listOf(CustomAccessibilityAction("Open pending input") { onOpenPending(item); true })
                                }
                            }) {
                                Text("Pending input ${index + 1}: ${item.title.ifBlank { "Input requested" }}", Modifier.semantics { heading() })
                                Text("Method: ${item.method}")
                                Text("Session: ${notificationSessionLabel(labels, item.sessionId)}")
                                Text("Working directory: ${item.cwd}")
                                item.sessionFile?.let { Text("Session file: $it") }
                                val available = currentSessionId == item.sessionId || item.sessionFile != null
                                TextButton(enabled = connected && available, onClick = { onOpenPending(item) }) { Text("Open pending input") }
                                if (!available) Text("This pending session is unavailable.")
                            }
                        }
                    }
                } else {
                    item("history-status") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (state.historyLoading) Text("Loading notification history.")
                            else if (!state.historyFresh) Text("History may be out of date or unavailable.")
                            else if (state.history.isEmpty()) Text("No recorded notifications.")
                            if (state.historyFresh && state.history.isNotEmpty())
                                TextButton(enabled = connected && !clearing, onClick = { confirmClear = true }) { Text("Clear all") }
                        }
                    }
                    itemsIndexed(
                        history,
                        key = { _, item -> "history:${item.id}" },
                    ) { index, item ->
                        val itemFocus = remember(item.id) { FocusRequester() }
                        LaunchedEffect(focusAfterClear, state.historyFresh) {
                            if (focusAfterClear == item.id && state.historyFresh) {
                                itemFocus.requestFocus(); focusAfterClear = null
                            }
                        }
                        val availableSession = item.sessionId?.let {
                            currentSessionId == it || resolveNotificationTarget(directories, it) != null
                        } == true
                        val copy = {
                            try {
                                clipboard.setText(AnnotatedString(item.message)); actionError = null
                                onCopyResult("Notification copied.", null)
                            } catch (error: Exception) {
                                actionError = "Cannot copy notification: ${error.message}"
                                onCopyResult("", "Notification copy failed.")
                            }
                        }
                        val clear = {
                            val neighbour = history.getOrNull(index + 1) ?: history.getOrNull(index - 1)
                            clearing = true; actionError = null
                            scope.launch {
                                try {
                                    onRemove(item.id); focusAfterClear = neighbour?.id
                                    if (neighbour == null) focusHeadingAfterClear = true
                                } catch (error: CancellationException) {
                                    throw error
                                } catch (error: Exception) {
                                    actionError = clearNotificationError(error)
                                } finally { clearing = false }
                            }
                            Unit
                        }
                    Column(Modifier.fillMaxWidth().focusRequester(itemFocus).focusable().semantics(mergeDescendants = true) {
                            customActions = buildList {
                                if (connected && availableSession)
                                    add(CustomAccessibilityAction("Open session for ${item.message}") { onOpenSession(item.sessionId); true })
                                if (!clearing)
                                    add(CustomAccessibilityAction("Copy notification: ${item.message}") { copy(); true })
                                if (connected && state.historyFresh && !clearing)
                                    add(CustomAccessibilityAction("Clear notification: ${item.message}") { clear(); true })
                            }
                        }) {
                        Text("Notification ${index + 1}: ${item.message}", Modifier.semantics { heading() })
                        Text(
                            "${if (item.source == NotificationSource.Backend) "Backend" else "Frontend"} · " +
                                "${if (item.kind == NotificationKind.Input) "Historical input request" else item.kind.wireValue} · " +
                                formatNotificationTime(item.createdAt),
                        )
                        item.sessionId?.let { Text("Session: ${notificationSessionLabel(labels, it)}") }
                        item.sessionId?.let { sessionId ->
                            val available = currentSessionId == sessionId ||
                                resolveNotificationTarget(directories, sessionId) != null
                            TextButton(enabled = connected && available, onClick = { onOpenSession(sessionId) }, modifier = Modifier.semantics { contentDescription = "Open session for ${item.message}" }) { Text("Open session") }
                            if (!available) Text("Session unavailable.")
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(enabled = !clearing, onClick = copy, modifier = Modifier.semantics { contentDescription = "Copy notification: ${item.message}" }) { Text("Copy") }
                            TextButton(enabled = connected && state.historyFresh && !clearing, onClick = clear, modifier = Modifier.semantics { contentDescription = "Clear notification: ${item.message}" }) { Text("Clear") }
                        }
                    }
                    }
                }
            }
            if (confirmClear) {
                AlertDialog(
                    onDismissRequest = { if (!clearing) confirmClear = false },
                    title = { Text("Clear shared notification history?") },
                    text = { Text("This clears notification history for everyone connected to this backend. Pending inputs are not cleared.") },
                    confirmButton = {
                        TextButton(
                            enabled = connected && state.historyFresh && !clearing,
                            onClick = {
                                clearing = true
                                actionError = null
                                scope.launch {
                                    try {
                                        onClear()
                                        confirmClear = false
                                        focusHeadingAfterClear = true
                                    } catch (error: CancellationException) {
                                        throw error
                                    } catch (error: Exception) {
                                        actionError = clearNotificationError(error)
                                    } finally {
                                        clearing = false
                                    }
                                }
                            },
                        ) {
                            Text("Clear shared history")
                        }
                    },
                    dismissButton = { TextButton(enabled = !clearing, onClick = { confirmClear = false }) { Text("Cancel") } },
                )
            }
        }
    }
}

@Composable
fun RequestScreen(
    requestState: RequestState,
    session: RequestSession,
    connected: Boolean,
    feedbackDisplay: FeedbackDisplay,
    transcriptAnnouncement: FeedbackDisplay = FeedbackDisplay(),
    initialRequestKey: RequestKey? = null,
    onBack: () -> Unit,
) {
    val requests = requestState.requests
    var selected by remember(initialRequestKey) { mutableStateOf(initialRequestKey) }
    var confirmation by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    BackHandler(onBack = onBack)
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = onBack) { Text("Back to conversation") }
        FeedbackLive(feedbackDisplay)
        FeedbackLive(transcriptAnnouncement)
        Text("Requests", style = MaterialTheme.typography.headlineSmall)
        RequestSummary(requestState)
        requestState.persistenceError?.let {
            Text(
                it,
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                color = MaterialTheme.colorScheme.error,
            )
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val key = selected
            val work = key?.let { requests[it] }
            if (key == null) {
                if (requests.isEmpty()) Text("No pending requests.")
                requests.forEach { (requestKey, item) ->
                    TextButton(onClick = { selected = requestKey; error = null }) {
                        Text(requestLabel(item.request) + if (item.live) "" else " (submission result)")
                    }
                }
            } else if (work == null) {
                Text(if (connected) "This request is no longer pending." else "Loading this request.")
                TextButton(onClick = { selected = null }) { Text("Other requests") }
            } else {
                TextButton(onClick = { selected = null; error = null }) { Text("Other requests") }
                val request = work.request
                Text(requestLabel(request), style = MaterialTheme.typography.titleLarge)
                val expires = (request.details["expiresAt"] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
                var now by remember(expires) { mutableLongStateOf(System.currentTimeMillis()) }
                LaunchedEffect(expires) {
                    if (expires != null) while (true) {
                        now = System.currentTimeMillis()
                        delay(1_000)
                    }
                }
                if (expires != null) Text("Time remaining: ${((expires - now).coerceAtLeast(0) + 999) / 1000} seconds")
                val enabled = connected && !work.working && !work.inputSubmitted && work.attempt == null &&
                    (expires == null || expires > now)
                if (!connected) {
                    Text(
                        "Reconnect before answering.",
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
                if (expires != null && expires <= now) Text("This request has expired.")
                when {
                    request.method == "select" -> {
                        val options = try {
                            selectionOptions(request)
                        } catch (failure: IllegalArgumentException) {
                            null
                        }
                        if (options == null) {
                            Text("This selection request could not be displayed. Use the web frontend.")
                        } else {
                            Column(Modifier.selectableGroup()) {
                                options.forEachIndexed { index, option ->
                                    val selected = work.selectedOption == index
                                    Row(
                                        Modifier.fillMaxWidth().selectable(
                                            selected = selected,
                                            enabled = enabled,
                                            role = Role.RadioButton,
                                            onClick = { session.setSelection(key, index) },
                                        ),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        RadioButton(
                                            selected = selected,
                                            onClick = null,
                                            enabled = enabled,
                                            modifier = Modifier.semantics {
                                                contentDescription =
                                                    if (option.isEmpty()) "Empty option ${index + 1}" else option
                                            },
                                        )
                                        Text(option.ifEmpty { "Empty option ${index + 1}" })
                                    }
                                }
                            }
                            Button(
                                enabled = enabled && work.selectedOption != null,
                                onClick = { session.answerSelect(key) },
                            ) { Text("Select") }
                            TextButton(
                                enabled = enabled,
                                onClick = {
                                    if (work.selectedOption == null) session.cancelRequest(key)
                                    else confirmation = "select-cancel"
                                },
                            ) { Text("Cancel request") }
                        }
                    }
                    request.method == "confirm" -> {
                        val message = (request.details["message"] as? JsonPrimitive)
                            ?.takeIf { it.isString }?.contentOrNull
                        if (message == null) {
                            Text("This confirmation request could not be displayed. Use the web frontend.")
                        } else {
                            Text(message)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(enabled = enabled, onClick = { session.answerConfirm(key, true) }) {
                                    Text("Yes")
                                }
                                Button(enabled = enabled, onClick = { session.answerConfirm(key, false) }) {
                                    Text("No")
                                }
                                TextButton(enabled = enabled, onClick = { session.cancelRequest(key) }) {
                                    Text("Cancel request")
                                }
                            }
                        }
                    }
                    request.method == "project-trust" -> {
                        val parent = try {
                            projectTrustParent(request)
                        } catch (failure: IllegalArgumentException) {
                            null
                        }
                        val malformed = "parent" in request.details && parent == null
                        if (malformed) {
                            Text("This project trust request could not be displayed. Use the web frontend.")
                        } else {
                            Text(
                                "Trust permits project-provided instructions and tools. It is not a sandbox.",
                            )
                            ProjectTrustChoice(
                                label = "Trust this project",
                                consequence =
                                    "Saves trust for future sessions in this directory and descendants without a nearer saved decision.",
                                enabled = enabled,
                            ) { session.answerProjectTrust(key, ProjectTrustResponse.Trust) }
                            ProjectTrustChoice(
                                label = "Do not trust this project",
                                consequence =
                                    "Saves distrust for future sessions in this directory and descendants without a nearer saved decision.",
                                enabled = enabled,
                            ) { session.answerProjectTrust(key, ProjectTrustResponse.Deny) }
                            ProjectTrustChoice(
                                label = "Trust this session only",
                                consequence = "Trusts this session without saving a directory decision.",
                                enabled = enabled,
                            ) { session.answerProjectTrust(key, ProjectTrustResponse.TrustSession) }
                            ProjectTrustChoice(
                                label = "Do not trust this session only",
                                consequence = "Denies this session without saving a directory decision.",
                                enabled = enabled,
                            ) { session.answerProjectTrust(key, ProjectTrustResponse.DenySession) }
                            parent?.let {
                                ProjectTrustChoice(
                                    label = "Trust parent folder",
                                    consequence =
                                        "Saves parent trust as an inherited default for $it; existing nearer decisions, including those in sibling projects, stay unchanged, and this project's saved decision is cleared.",
                                    enabled = enabled,
                                ) { session.answerProjectTrust(key, ProjectTrustResponse.TrustParent) }
                            }
                            Text(
                                "Back to conversation leaves this request unanswered.",
                                Modifier.semantics { contentDescription = "Back to conversation leaves this project trust request unanswered." },
                            )
                        }
                    }
                    request.method == "question-form" -> {
                        val form = remember(request.details) {
                            try {
                                QuestionForm.parse(request.details.getValue("form") as JsonObject)
                                    .also { it.initialDraft() }
                            } catch (failure: IllegalArgumentException) {
                                null
                            } catch (failure: NoSuchElementException) {
                                null
                            } catch (failure: ClassCastException) {
                                null
                            }
                        }
                        if (form != null) {
                            Text(form.message)
                            form.context?.let { Text(it) }
                            val draft = work.draft ?: form.initialDraft()
                            QuestionFields(form, draft, enabled) { name, entry ->
                                session.setDraft(key, draft + (name to entry))
                                error = null
                            }
                            Button(enabled = enabled, onClick = {
                                try {
                                    session.answerQuestion(key, form.response(draft))
                                    error = null
                                } catch (failure: IllegalArgumentException) {
                                    error = failure.message
                                }
                            }) { Text("Submit answers") }
                            TextButton(enabled = enabled, onClick = { confirmation = "declined" }) { Text("Decline question") }
                            TextButton(enabled = enabled, onClick = { confirmation = "cancelled" }) { Text("Cancel question") }
                        } else Text("This question form could not be displayed. Use the web frontend.")
                    }
                    request.method == "editor" || (request.method == "input" && "mcpAuthorizationUrl" !in request.details) -> {
                        val initial = (request.details["prefill"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull.orEmpty()
                        val placeholder = (request.details["placeholder"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                        val text = work.input ?: initial
                        OutlinedTextField(
                            value = text,
                            onValueChange = { session.setInput(key, it) },
                            label = { Text("Response") },
                            placeholder = placeholder?.let { hint -> { Text(hint) } },
                            enabled = enabled,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Button(enabled = enabled, onClick = { session.answerInput(key, text) }) { Text("Submit response") }
                        TextButton(enabled = enabled, onClick = { confirmation = "input-cancel" }) { Text("Cancel request") }
                    }
                    else -> Text("Handle this request in the web frontend. It will not be answered here.")
                }
                error?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error) }
                work.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
                if (work.retry) {
                    Button(enabled = connected && !work.working, onClick = { session.retryQuestion(key) }) { Text("Retry same submission") }
                } else if (work.attempt != null && !work.working && work.notice != null) {
                    TextButton(onClick = { session.dismiss(key); selected = null }) { Text("Done") }
                }
            }
        }
    }
    val action = confirmation
    val key = selected
    if (action != null && key != null) {
        AlertDialog(
            onDismissRequest = { confirmation = null },
            title = { Text(if (action == "declined") "Decline question?" else "Cancel request?") },
            text = { Text("This sends a response and ends the request.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmation = null
                    if (action == "input-cancel" || action == "select-cancel") session.cancelRequest(key)
                    else session.answerQuestion(key, buildJsonObject { put("outcome", action) })
                }) { Text("Confirm") }
            },
            dismissButton = { TextButton(onClick = { confirmation = null }) { Text("Keep request") } },
        )
    }
}

@Composable
private fun ProjectTrustChoice(
    label: String,
    consequence: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Column {
        Button(
            enabled = enabled,
            onClick = onClick,
            modifier = Modifier.semantics { contentDescription = "$label. $consequence" },
        ) { Text(label) }
        Text(consequence)
    }
}

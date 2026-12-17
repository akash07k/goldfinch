package `in`.akashk.goldfinch

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp

internal class TranscriptFollow {
    private var wasScrolling = false
    private var follow = true

    fun update(scrolling: Boolean, canScrollForward: Boolean): Boolean {
        if (scrolling || wasScrolling) follow = !canScrollForward
        wasScrolling = scrolling
        return follow
    }
}

@Composable
fun ConversationScreen(
    state: ConnectionState,
    editor: DraftEditor,
    recovery: RecallRecovery,
    requestSession: RequestSession,
    controlBusy: Boolean,
    controlError: String?,
    onSend: (SendMode) -> Unit,
    onReviewSend: () -> Unit,
    onStop: () -> Unit,
    onRecall: () -> Unit,
    onSessions: () -> Unit,
) {
    val conversation = state.conversation
    val draftState by editor.state.collectAsState()
    val recoveryState by recovery.state.collectAsState()
    val requests by requestSession.state.collectAsState()
    var showingRequests by remember(state.sessionId) { mutableStateOf(false) }
    LaunchedEffect(state.conversationSynced, conversation?.requests) {
        if (state.conversationSynced && conversation != null) requestSession.observe(conversation.requests)
    }
    var selected by remember(state.sessionId) { mutableStateOf<ConversationMessage?>(null) }
    var reviewId by remember(state.sessionId) { mutableStateOf<String?>(null) }
    LaunchedEffect(state.conversationSynced, conversation?.recalls) {
        if (state.conversationSynced && conversation != null) recovery.observe(conversation.recalls)
    }
    val listState = rememberLazyListState()
    var follow by remember(state.sessionId) { mutableStateOf(true) }
    val transcriptFollow = remember(state.sessionId) { TranscriptFollow() }
    LaunchedEffect(listState, transcriptFollow) {
        snapshotFlow { listState.isScrollInProgress to listState.canScrollForward }.collect { (scrolling, canScroll) ->
            follow = transcriptFollow.update(scrolling, canScroll)
        }
    }
    var lastCompletion by remember(state.sessionId) { mutableStateOf(conversation?.completionCount ?: 0) }
    var completion by remember(state.sessionId) { mutableStateOf("") }
    LaunchedEffect(conversation?.idle, conversation?.completionCount) {
        if (conversation?.idle == false) completion = ""
        val count = conversation?.completionCount ?: 0
        if (count > lastCompletion) completion = conversation?.completionMessage.orEmpty()
        lastCompletion = count
    }
    if (showingRequests) {
        RequestScreen(requests, requestSession, state.connected && state.conversationSynced) {
            showingRequests = false
        }
        return
    }
    val reviewed = recoveryState.review.find { it.id == reviewId }
    if (reviewed != null) {
        RecallReviewScreen(
            receipt = reviewed,
            busy = reviewed.id in recoveryState.processing || !state.connected || !state.conversationSynced,
            error = recoveryState.error,
            onRestore = { recovery.recover(reviewed) },
            onBack = { reviewId = null },
        )
        return
    }
    selected?.let { message ->
        val latest = if (conversation?.idle == true) {
            try {
                conversationMessages(conversation.transcript).find { it.id == message.id } ?: message
            } catch (error: IllegalArgumentException) {
                MessageScreen(message, completion, error.message) { selected = null }
                return
            }
        } else message
        MessageScreen(latest, completion) { selected = null }
        return
    }

    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        TextButton(onClick = onSessions) { Text("Sessions") }
        Text(state.status)
        Text(completion, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        val requestSummary = if (requests.isEmpty()) "" else "${requests.size} request(s) or submission result(s)"
        Text(requestSummary, Modifier.semantics {
            contentDescription = requestSummary
            liveRegion = LiveRegionMode.Polite
        })
        if (requests.isNotEmpty()) {
            TextButton(onClick = { showingRequests = true }) { Text("Open requests (${requests.size})") }
        }
        state.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        controlError?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        recoveryState.error?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        recoveryState.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        if (conversation == null) {
            Text("Conversation ${state.sessionStatus.orEmpty()}")
            return@Column
        }
        val messages = try {
            conversationMessages(conversation.transcript)
        } catch (error: IllegalArgumentException) {
            Text(error.message ?: "Cannot display the conversation.", color = MaterialTheme.colorScheme.error)
            return@Column
        }
        val count = messages.size + conversation.steering.size + conversation.followUp.size
        val canControl = state.connected && state.conversationSynced && !controlBusy
        LaunchedEffect(messages, conversation.steering, conversation.followUp) {
            if (follow && count > 0) listState.scrollToItem(count - 1, Int.MAX_VALUE)
        }
        LazyColumn(state = listState, modifier = Modifier.weight(1f).fillMaxWidth()) {
            itemsIndexed(messages, key = { _, message -> "message:${message.id}" }) { _, message ->
                MessageItem(message, onOpen = { selected = message })
            }
            itemsIndexed(conversation.steering, key = { index, _ -> "steering:$index" }) { index, text ->
                MessageItem(
                    ConversationMessage("steering:$index", MessageRole.User, text, emptyList()),
                    label = "Pending steering",
                    onOpen = { selected = ConversationMessage("steering:$index", MessageRole.User, text, emptyList()) },
                    onRecallAll = onRecall.takeIf { canControl },
                )
            }
            itemsIndexed(conversation.followUp, key = { index, _ -> "follow-up:$index" }) { index, text ->
                MessageItem(
                    ConversationMessage("follow-up:$index", MessageRole.User, text, emptyList()),
                    label = "Pending follow-up",
                    onOpen = { selected = ConversationMessage("follow-up:$index", MessageRole.User, text, emptyList()) },
                    onRecallAll = onRecall.takeIf { canControl },
                )
            }
        }
        if (recoveryState.review.isNotEmpty()) {
            TextButton(onClick = { reviewId = recoveryState.review.first().id }) {
                Text("Review recalled messages (${recoveryState.review.size})")
            }
        }
        val draft = draftState.draft
        OutlinedTextField(
            value = draft?.text.orEmpty(),
            onValueChange = editor::edit,
            enabled = draft != null && !draftState.working,
            label = { Text("Message") },
            maxLines = 5,
            modifier = Modifier.fillMaxWidth(),
        )
        draftState.error?.let {
            Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
        }
        if (draft?.uncertainSend == true) {
            Text(
                "The previous message may have been sent. Review the refreshed conversation before sending again.",
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
            TextButton(
                enabled = state.connected && state.conversationSynced && !draftState.working,
                onClick = onReviewSend,
            ) { Text("I reviewed the conversation") }
        }
        val canSend = state.connected && state.conversationSynced && conversation.canSend &&
            draft != null && !draftState.working && !draft.uncertainSend && draft.text.isNotBlank()
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(enabled = canSend, onClick = { onSend(SendMode.Steer) }) {
                Text(if (conversation.idle) "Send" else "Steer")
            }
            if (!conversation.idle) {
                Button(enabled = canSend, onClick = { onSend(SendMode.FollowUp) }) { Text("Follow-up") }
                Button(enabled = canControl, onClick = onStop) { Text("Stop") }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MessageItem(
    message: ConversationMessage,
    label: String = if (message.role == MessageRole.User) "You" else "Assistant",
    onOpen: () -> Unit,
    onRecallAll: (() -> Unit)? = null,
) {
    val clipboard = LocalClipboardManager.current
    var menuOpen by remember { mutableStateOf(false) }
    val canCopy = message.role == MessageRole.Assistant
    val copy = { clipboard.setText(AnnotatedString(message.markdown)) }
    val preview = remember(message.markdown) { messagePreview(message.markdown) }
    val tools = message.tools.joinToString(", ") { tool ->
        val status = when (tool.status) {
            ToolStatus.Running -> "running"
            ToolStatus.Success -> "finished"
            ToolStatus.Error -> "failed"
            null -> "status unknown"
        }
        "${tool.name}: $status"
    }
    Column(
        Modifier.fillMaxWidth()
            .combinedClickable(onClick = onOpen, onLongClick = if (canCopy || onRecallAll != null) ({ menuOpen = true }) else null)
            .semantics(mergeDescendants = true) {
                onClick(label = "Open message") { onOpen(); true }
                customActions = buildList {
                    if (canCopy) add(CustomAccessibilityAction("Copy response as Markdown") { copy(); true })
                    if (onRecallAll != null) add(CustomAccessibilityAction("Recall all queued messages") { onRecallAll(); true })
                }
            }
            .padding(vertical = 12.dp),
    ) {
        Text(label, style = MaterialTheme.typography.labelLarge)
        Text(preview)
        if (tools.isNotEmpty()) Text(tools, style = MaterialTheme.typography.labelMedium)
        message.errors.forEach { Text(it, color = MaterialTheme.colorScheme.error) }
        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            if (canCopy) {
                DropdownMenuItem(text = { Text("Copy response as Markdown") }, onClick = {
                    copy()
                    menuOpen = false
                })
            }
            if (onRecallAll != null) {
                DropdownMenuItem(text = { Text("Recall all queued messages") }, onClick = {
                    onRecallAll()
                    menuOpen = false
                })
            }
        }
    }
}

@Composable
private fun RecallReviewScreen(
    receipt: RecallReceipt,
    busy: Boolean,
    error: String?,
    onRestore: () -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp)) {
        TextButton(onClick = onBack) { Text("Back to conversation") }
        Text("Review recalled messages", style = MaterialTheme.typography.headlineSmall)
        if (receipt.uncertain) {
            Text("The queue may not have been cleared. Check the conversation before restoring these messages.")
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            receipt.steering.forEach { Text("Steering: $it") }
            receipt.followUp.forEach { Text("Follow-up: $it") }
        }
        error?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        Button(enabled = !busy, onClick = onRestore) { Text("Restore to draft") }
    }
}

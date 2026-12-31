package `in`.akashk.goldfinch

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun ConversationScreen(
    inputState: ConnectionState,
    editor: DraftEditor,
    recovery: RecallRecovery,
    requestSession: RequestSession,
    feedbackAudio: FeedbackAudio,
    feedbackDisplay: FeedbackDisplay,
    mute: FeedbackMuteState,
    onToggleSoundMute: () -> Unit,
    onToggleProgressSpeechMute: () -> Unit,
    onSaveSoundMute: (Boolean) -> Unit,
    onSaveProgressSpeechMute: (Boolean) -> Unit,
    showingRequests: Boolean,
    initialRequestKey: RequestKey?,
    onShowRequests: () -> Unit,
    onHideRequests: () -> Unit,
    controlBusy: Boolean,
    controlError: String?,
    onSend: (SendMode) -> Unit,
    onReviewSend: (Transcript) -> Unit,
    onStop: () -> Unit,
    onRecall: () -> Unit,
    onSessions: () -> Unit,
    onNotifications: () -> Unit,
    onLoadOlder: () -> Unit,
    onLoadNewer: () -> Unit,
    onShowLatest: () -> Unit,
    onReloadTranscript: () -> Unit,
    notificationLabel: String,
    notificationFocus: FocusRequester,
) {
    val pipeline = remember(inputState.endpoint, inputState.sessionId) { TranscriptPresentation() }
    val latestState by rememberUpdatedState(inputState)
    var presentation by remember(inputState.endpoint, inputState.sessionId) {
        mutableStateOf(PresentedTranscript(inputState, null))
    }
    var transcriptAnnouncement by remember(inputState.sessionId) { mutableStateOf(FeedbackDisplay()) }
    LaunchedEffect(inputState.endpoint, inputState.sessionId) {
        snapshotFlow { latestState }.conflate().collect { snapshot ->
            val next = withContext(Dispatchers.Default) { pipeline.present(snapshot) }
            presentation = next
            if (next.announcements.isNotEmpty()) {
                transcriptAnnouncement = transcriptAnnouncement.copy(
                    sequence = transcriptAnnouncement.sequence + 1,
                    message = next.announcements.joinToString(" "),
                    error = "",
                )
            }
        }
    }
    val state = presentation.state
    val conversation = state.conversation
    val connected = state.connected && state.conversationSynced &&
        inputState.connected && inputState.conversationSynced &&
        inputState.sessionId == state.sessionId && inputState.endpoint == state.endpoint
    val draftState by editor.state.collectAsState()
    val recoveryState by recovery.state.collectAsState()
    val requestState by requestSession.state.collectAsState()
    val requests = requestState.requests
    val countdownAnnouncement = key(state.endpoint, state.sessionId) {
        rememberRequestWarnings(requests, state.feedback.inputWarningSeconds, connected)
    }
    val projected = presentation.result?.getOrNull()
    val projectionCurrent = presentation.result != null &&
        sameProjectionBoundary(inputState.conversation?.displayedTranscript, conversation?.displayedTranscript)
    val transcriptError = presentation.errorFor(inputState)
    LaunchedEffect(transcriptAnnouncement.sequence) {
        if (transcriptAnnouncement.message.isEmpty()) return@LaunchedEffect
        kotlinx.coroutines.delay(1_000)
        transcriptAnnouncement = transcriptAnnouncement.copy(message = "")
    }
    val editorFocus = remember(state.sessionId) { FocusRequester() }
    LaunchedEffect(state.conversationSynced, conversation?.requests) {
        if (state.conversationSynced && conversation != null) requestSession.observe(conversation.requests)
    }
    var selected by remember(state.sessionId) { mutableStateOf<MessageSelection?>(null) }
    var reviewId by remember(state.sessionId) { mutableStateOf<String?>(null) }
    LaunchedEffect(showingRequests, reviewId, selected) {
        if (transcriptAnnouncement.message.isNotEmpty()) {
            transcriptAnnouncement = transcriptAnnouncement.copy(message = "")
        }
    }
    LaunchedEffect(state.conversationSynced, conversation?.recalls) {
        if (state.conversationSynced && conversation != null) recovery.observe(conversation.recalls)
    }
    val listState = rememberLazyListState()
    val listScope = rememberCoroutineScope()
    var follow by remember(state.endpoint, state.sessionId) { mutableStateOf(true) }
    var newActivity by remember(state.endpoint, state.sessionId) { mutableStateOf(TranscriptActivity.None) }
    val transcriptFollow = remember(state.endpoint, state.sessionId) { TranscriptFollow() }
    LaunchedEffect(listState, transcriptFollow) {
        snapshotFlow { listState.isScrollInProgress to listState.canScrollForward }.collect { (scrolling, canScroll) ->
            follow = transcriptFollow.update(scrolling, canScroll)
        }
    }
    LaunchedEffect(conversation?.transcript, connected, follow, state.transcriptActivity) {
        newActivity = transcriptFollow.observe(
            conversation?.transcript,
            connected,
            state.transcriptActivity,
        )
    }
    var lastCompletion by remember(state.sessionId) { mutableStateOf(conversation?.completionCount ?: 0) }
    var completion by remember(state.sessionId) { mutableStateOf("") }
    LaunchedEffect(conversation?.idle, conversation?.completionCount) {
        if (conversation?.idle == false) completion = ""
        val count = conversation?.completionCount ?: 0
        if (count > lastCompletion) completion = conversation?.completionMessage.orEmpty()
        lastCompletion = count
    }
    LaunchedEffect(
        connected,
        state.sessionStatus,
        state.sessionId,
        conversation?.idle,
        conversation?.activity,
        conversation?.workingMessage,
        state.feedback,
    ) {
        feedbackAudio.conversation(
            connected = connected,
            working = connected &&
                state.sessionStatus == "ready" &&
                conversation?.idle == false,
            sessionId = state.sessionId,
            activity = conversation?.activity,
            workingMessage = conversation?.workingMessage,
            settings = state.feedback,
        )
    }
    DisposableEffect(state.sessionId) {
        onDispose {
            feedbackAudio.conversation(
                connected = false,
                working = false,
                sessionId = null,
                activity = null,
                workingMessage = null,
                settings = state.feedback,
            )
        }
    }
    if (showingRequests) {
        RequestScreen(
            requestState,
            requestSession,
            connected,
            feedbackDisplay,
            transcriptAnnouncement,
            countdownAnnouncement,
            initialRequestKey,
            state.questionContextExpanded,
            state.feedback.inputCountdown,
        ) {
            onHideRequests()
        }
        return
    }
    val reviewed = recoveryState.review.find { it.id == reviewId }
    if (reviewed != null) {
        RecallReviewScreen(
            receipt = reviewed,
            busy = reviewed.id in recoveryState.processing || !connected,
            error = recoveryState.error,
            requestState = requestState,
            feedbackDisplay = feedbackDisplay,
            transcriptAnnouncement = transcriptAnnouncement,
            countdownAnnouncement = countdownAnnouncement,
            onRestore = { recovery.recover(reviewed) },
            onBack = { reviewId = null },
        )
        return
    }
    selected?.let { selection ->
        val message = selection.message
        val segmentId = selection.segmentId
        if (transcriptError != null) {
            MessageScreen(
                message,
                completion,
                requestState,
                feedbackDisplay,
                transcriptError,
                segmentId,
                transcriptAnnouncement,
                countdownAnnouncement,
            ) {
                selected = null
            }
            return
        }
        val latest = selection.resolve(projected)
        MessageScreen(
            latest ?: message,
            completion,
            requestState,
            feedbackDisplay,
            error = when {
                selection is MessageSelection.Transcript && !projectionCurrent -> "Updating response details."
                latest == null -> "Response details may be out of date. Return to the conversation and reopen this response."
                else -> null
            },
            initialSegmentId = segmentId,
            transcriptAnnouncement = transcriptAnnouncement,
            countdownAnnouncement = countdownAnnouncement,
        ) {
            selected = null
        }
        return
    }
    BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp)) {
        val compactHeight = maxHeight < 400.dp
        Column(
            Modifier.fillMaxSize()
                .verticalScroll(rememberScrollState(), enabled = compactHeight) // Retain focus across keyboard resizes.
                .heightIn(max = if (compactHeight) Dp.Infinity else maxHeight),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            var moreOpen by remember(state.sessionId) { mutableStateOf(false) }
            val feedbackLabels = feedbackMenuLabels(state.feedback, mute)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = onSessions) { Text("Sessions") }
                TextButton(
                    enabled = state.connected,
                    onClick = onNotifications,
                    modifier = Modifier.focusRequester(notificationFocus),
                ) {
                    Text(notificationLabel)
                }
                AppInfoButton(state, mute)
                Box {
                    TextButton(
                        onClick = { moreOpen = true },
                        modifier = Modifier.semantics { contentDescription = "More options" },
                    ) {
                        Text("\u22ee")
                    }
                    DropdownMenu(expanded = moreOpen, onDismissRequest = { moreOpen = false }) {
                        DropdownMenuItem(
                            text = { Text(feedbackLabels.sound) },
                            enabled = mute.loaded,
                            onClick = {
                                onToggleSoundMute()
                                moreOpen = false
                            },
                        )
                        DropdownMenuItem(
                            text = {
                                Text(feedbackLabels.progressSpeech)
                            },
                            enabled = mute.loaded,
                            onClick = {
                                onToggleProgressSpeechMute()
                                moreOpen = false
                            },
                        )
                        DropdownMenuItem(
                            text = {
                                Text(feedbackLabels.soundDefault)
                            },
                            enabled = state.connected && !controlBusy,
                            onClick = {
                                onSaveSoundMute(!state.feedback.soundMuted)
                                moreOpen = false
                            },
                        )
                        DropdownMenuItem(
                            text = {
                                Text(feedbackLabels.progressSpeechDefault)
                            },
                            enabled = state.connected && !controlBusy,
                            onClick = {
                                onSaveProgressSpeechMute(!state.feedback.progressSpeechMuted)
                                moreOpen = false
                            },
                        )
                    }
                }
            }
            FeedbackLive(feedbackDisplay)
            FeedbackLive(transcriptAnnouncement)
            FeedbackLive(countdownAnnouncement)
            Text(state.status, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            Text(completion, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            conversation?.workingMessage?.takeIf(String::isNotBlank)?.let {
                Text(it)
            }
            RequestSummary(requestState)
            if (requests.isNotEmpty()) {
                TextButton(onClick = onShowRequests) {
                    Text("Open requests (${requests.size})")
                }
            }
            listOfNotNull(state.error, state.discoveryError).forEach {
                Text(
                    it,
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = MaterialTheme.colorScheme.error,
                )
            }
            if (state.error != null && conversation != null) {
                TextButton(onClick = onReloadTranscript) { Text("Reload latest transcript") }
            }
            controlError?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
            recoveryState.error?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
            recoveryState.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
            if (conversation == null) {
                Text("Conversation ${state.sessionStatus.orEmpty()}")
                return@Column
            }
            if (transcriptError != null) {
                Text(
                    transcriptError,
                    color = MaterialTheme.colorScheme.error,
                )
                TextButton(onClick = onReloadTranscript) { Text("Reload latest transcript") }
                return@Column
            }
            if (!projectionCurrent) Text("Updating transcript")
            val messageItems = projected?.rows ?: emptyList()
            val liveItem = projected?.liveRow
            val hasOlderControl = conversation.displayedTranscript.hasOlder ||
                conversation.historyPage != null || conversation.olderError != null
            val count = messageItems.size + (if (liveItem != null) 1 else 0) +
                conversation.steering.size + conversation.followUp.size + if (hasOlderControl) 1 else 0
            val canControl = connected && !controlBusy
            LaunchedEffect(messageItems, liveItem, conversation.steering, conversation.followUp) {
                if (follow && count > 0) listState.scrollToItem(count - 1, Int.MAX_VALUE)
            }
            val transcriptSize = if (compactHeight) Modifier.height(160.dp) else Modifier.weight(1f)
            LazyColumn(state = listState, modifier = transcriptSize.fillMaxWidth()) {
                if (hasOlderControl) item(key = "older-transcript") {
                    TranscriptHistoryControls(
                        conversation, canControl && projectionCurrent,
                        onOlder = { transcriptFollow.pause(); follow = false; onLoadOlder() },
                        onNewer = onLoadNewer,
                        onLatest = { onShowLatest(); transcriptFollow.resume(); follow = true },
                        onReload = onReloadTranscript,
                    )
                }
                itemsIndexed(messageItems, key = { _, item -> item.id }) { _, item ->
                    MessageItem(
                        item.message,
                        label = item.label,
                        markdown = item.markdown,
                        tools = item.tools,
                        errors = item.errors,
                        onOpen = { selected = MessageSelection.Transcript(item.message, item.segment?.id) },
                    )
                }
                if (liveItem != null) item(key = liveItem.id) {
                    MessageItem(
                        liveItem.message,
                        label = liveItem.label,
                        markdown = liveItem.markdown,
                        tools = liveItem.tools,
                        errors = liveItem.errors,
                        onOpen = { selected = MessageSelection.Transcript(liveItem.message, liveItem.segment?.id) },
                    )
                }
                itemsIndexed(conversation.steering, key = { index, _ -> "steering:$index" }) { index, text ->
                    MessageItem(
                        ConversationMessage("steering:$index", MessageRole.User, text, emptyList()),
                        label = "Pending steering",
                        onOpen = {
                            selected = MessageSelection.Pending(
                                ConversationMessage("steering:$index", MessageRole.User, text, emptyList()),
                            )
                        },
                        onRecallAll = onRecall.takeIf { canControl },
                    )
                }
                itemsIndexed(conversation.followUp, key = { index, _ -> "follow-up:$index" }) { index, text ->
                    MessageItem(
                        ConversationMessage("follow-up:$index", MessageRole.User, text, emptyList()),
                        label = "Pending follow-up",
                        onOpen = {
                            selected = MessageSelection.Pending(
                                ConversationMessage("follow-up:$index", MessageRole.User, text, emptyList()),
                            )
                        },
                        onRecallAll = onRecall.takeIf { canControl },
                    )
                }
            }
            if (!follow && count > 0) {
                TextButton(onClick = {
                    onShowLatest()
                    transcriptFollow.resume()
                    follow = true
                    listScope.launch { listState.scrollToItem(count - 1, Int.MAX_VALUE) }
                }) {
                    Text(
                        when (newActivity) {
                            TranscriptActivity.New -> "New activity available. Return to latest activity"
                            TranscriptActivity.Uncertain -> "Activity may have changed. Return to latest activity"
                            TranscriptActivity.None -> "Return to latest activity"
                        },
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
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
                enabled = draft != null,
                readOnly = draftState.working,
                label = { Text("Message") },
                maxLines = 5,
                modifier = Modifier.fillMaxWidth().focusRequester(editorFocus),
            )
            draftState.error?.let {
                Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
            }
            if (draft?.uncertainSend == true && !draftState.working) {
                Text(
                    "The previous message may have been sent. Review the refreshed conversation before sending again.",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
                TextButton(
                    enabled = !draftState.working && presentation.canReviewSend(inputState),
                    onClick = { onReviewSend(conversation.transcript) },
                ) { Text("I reviewed the conversation") }
            }
            val canSend = connected && conversation.canSend && inputState.conversation?.canSend == true &&
                draft != null && !draftState.working && !draft.uncertainSend && draft.text.isNotBlank()
            val currentIdle = inputState.conversation?.idle ?: conversation.idle
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(enabled = canSend, onClick = {
                    editorFocus.requestFocus()
                    onSend(SendMode.Steer)
                }) {
                    Text(if (currentIdle) "Send" else "Steer")
                }
                if (!currentIdle) {
                    Button(enabled = canSend, onClick = {
                        editorFocus.requestFocus()
                        onSend(SendMode.FollowUp)
                    }) { Text("Follow-up") }
                    Button(enabled = canControl, onClick = {
                        editorFocus.requestFocus()
                        onStop()
                    }) { Text("Stop") }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MessageItem(
    message: ConversationMessage,
    label: String = if (message.role == MessageRole.User) "You" else "Assistant",
    markdown: String = message.markdown,
    tools: List<MessageTool> = message.tools,
    errors: List<String> = message.errors,
    onOpen: () -> Unit,
    onRecallAll: (() -> Unit)? = null,
) {
    val clipboard = LocalClipboardManager.current
    var menuOpen by remember { mutableStateOf(false) }
    val copy = { copyMessageText(markdown) { clipboard.setText(AnnotatedString(it)) } }
    val copyLabel = if (message.role == MessageRole.Assistant) {
        "Copy response text as Markdown (without steps or errors)"
    } else {
        "Copy message as Markdown"
    }
    val preview = remember(markdown) { messagePreview(markdown) }
    val toolText = tools.joinToString(", ") { tool ->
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
            .combinedClickable(onClick = onOpen, onLongClick = { menuOpen = true })
            .semantics(mergeDescendants = true) {
                onClick(label = "Open message") { onOpen(); true }
                customActions = buildList {
                    if (markdown.isNotBlank()) add(CustomAccessibilityAction(copyLabel) { copy() })
                    if (onRecallAll != null) add(CustomAccessibilityAction("Recall all queued messages") { onRecallAll(); true })
                }
            }
            .padding(vertical = 12.dp),
    ) {
        Text(
            label,
            Modifier.semantics { heading() },
            style = MaterialTheme.typography.labelLarge,
        )
        Text(preview)
        if (toolText.isNotEmpty()) Text(toolText, style = MaterialTheme.typography.labelMedium)
        errors.forEach { Text(it, color = MaterialTheme.colorScheme.error) }
        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            DropdownMenuItem(
                text = { Text(copyLabel) },
                enabled = markdown.isNotBlank(),
                onClick = {
                    copy()
                    menuOpen = false
                },
            )
            if (onRecallAll != null) {
                DropdownMenuItem(text = { Text("Recall all queued messages") }, onClick = {
                    onRecallAll()
                    menuOpen = false
                })
            }
        }
    }
}

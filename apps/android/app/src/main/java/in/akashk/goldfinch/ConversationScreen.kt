package `in`.akashk.goldfinch

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp

@Composable
fun ConversationScreen(state: ConnectionState, onSessions: () -> Unit) {
    val conversation = state.conversation
    var selected by remember(state.sessionId) { mutableStateOf<ConversationMessage?>(null) }
    val listState = rememberLazyListState()
    var follow by remember(state.sessionId) { mutableStateOf(true) }
    LaunchedEffect(listState) {
        snapshotFlow { listState.isScrollInProgress to listState.canScrollForward }.collect { (scrolling, canScroll) ->
            if (scrolling) follow = !canScroll
        }
    }
    var lastCompletion by remember(state.sessionId) { mutableStateOf(conversation?.completionCount ?: 0) }
    var completion by remember(state.sessionId) { mutableStateOf("") }
    LaunchedEffect(conversation?.idle, conversation?.completionCount) {
        if (conversation?.idle == false) completion = ""
        val count = conversation?.completionCount ?: 0
        if (count > lastCompletion) completion = "Assistant response complete"
        lastCompletion = count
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
        state.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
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
                )
            }
            itemsIndexed(conversation.followUp, key = { index, _ -> "follow-up:$index" }) { index, text ->
                MessageItem(
                    ConversationMessage("follow-up:$index", MessageRole.User, text, emptyList()),
                    label = "Pending follow-up",
                    onOpen = { selected = ConversationMessage("follow-up:$index", MessageRole.User, text, emptyList()) },
                )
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
    val description = (listOf(label, preview, tools) + message.errors).filter(String::isNotBlank).joinToString(". ")
    Column(
        Modifier.fillMaxWidth()
            .combinedClickable(onClick = onOpen, onLongClick = if (canCopy) ({ menuOpen = true }) else null)
            .clearAndSetSemantics {
                contentDescription = description
                onClick(label = "Open message") { onOpen(); true }
                if (canCopy) customActions = listOf(CustomAccessibilityAction("Copy response as Markdown") {
                    copy()
                    true
                })
            }
            .padding(vertical = 12.dp),
    ) {
        Text(label, style = MaterialTheme.typography.labelLarge)
        Text(preview)
        if (tools.isNotEmpty()) Text(tools, style = MaterialTheme.typography.labelMedium)
        message.errors.forEach { Text(it, color = MaterialTheme.colorScheme.error) }
        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            DropdownMenuItem(text = { Text("Copy response as Markdown") }, onClick = {
                copy()
                menuOpen = false
            })
        }
    }
}

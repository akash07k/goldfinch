package `in`.akashk.goldfinch

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.focusable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.m3.Markdown

@Composable
fun MessageScreen(
    message: ConversationMessage,
    completion: String,
    requestState: RequestState,
    feedbackDisplay: FeedbackDisplay,
    error: String? = null,
    initialSegmentId: String? = null,
    transcriptAnnouncement: FeedbackDisplay = FeedbackDisplay(),
    countdownAnnouncement: FeedbackDisplay = FeedbackDisplay(),
    onBack: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    val segmentFocus = remember(message.id, message.segments.map(MessageSegment::id)) {
        message.segments.associate { it.id to FocusRequester() }
    }
    val segmentScroll = remember(message.id, message.segments.map(MessageSegment::id)) {
        message.segments.associate { it.id to BringIntoViewRequester() }
    }
    var activeId by remember(message.id, initialSegmentId) {
        mutableStateOf(initialSegmentId ?: message.segments.lastOrNull()?.id)
    }
    val activeSegment = message.segments.indexOfFirst { it.id == activeId }
        .takeIf { it >= 0 } ?: message.segments.lastIndex.coerceAtLeast(0)
    var showSteps by remember(message.id, activeId) { mutableStateOf(false) }
    LaunchedEffect(message.id, activeId) {
        val selectedId = message.segments.getOrNull(activeSegment)?.id
        val selected = selectedId?.let(segmentFocus::get)
        if (selectedId != null && selected != null) {
            segmentScroll.getValue(selectedId).bringIntoView()
            selected.requestFocus()
        }
    }
    BackHandler(onBack = onBack)
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        TextButton(onClick = onBack) { Text("Back to conversation") }
        FeedbackLive(feedbackDisplay)
        FeedbackLive(transcriptAnnouncement)
        FeedbackLive(countdownAnnouncement)
        Text(completion, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        RequestSummary(requestState)
        error?.let {
            Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
        }
        detailErrors(message, message.segments.getOrNull(activeSegment))
            .forEach { Text(it, color = MaterialTheme.colorScheme.error) }
        Text(
            if (message.role == MessageRole.User) "You" else "Assistant",
            style = MaterialTheme.typography.headlineSmall,
        )
        Column(
            Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (message.role == MessageRole.Assistant && message.segments.isNotEmpty()) {
                listOfNotNull(message.segments.getOrNull(activeSegment)).forEach { segment ->
                    key(segment.id) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                segment.title + if (segment.streaming) ", in progress" else "",
                                Modifier
                                    .focusRequester(segmentFocus.getValue(segment.id))
                                    .focusable()
                                    .bringIntoViewRequester(segmentScroll.getValue(segment.id))
                                    .semantics { heading() },
                                style = MaterialTheme.typography.titleLarge,
                            )
                            val text = segment.copyText()
                            if (text.isNotEmpty()) {
                                Markdown(
                                    content = text,
                                    modifier = Modifier.fillMaxWidth(),
                                    loading = { Text("Loading response", modifier = it) },
                                    error = {
                                        Text(
                                            "Could not display this response.",
                                            modifier = it,
                                            color = MaterialTheme.colorScheme.error,
                                        )
                                    },
                                )
                            }
                            val activities = segment.parts.filter { it.kind != PartKind.Text }
                            if (activities.isNotEmpty()) {
                                TextButton(onClick = { showSteps = !showSteps }) {
                                    Text(if (showSteps) "Hide steps" else "Show steps (${activities.size})")
                                }
                                if (showSteps) Column(
                                    Modifier.semantics {
                                        collectionInfo = CollectionInfo(activities.size, 1)
                                    },
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text("Response activity", style = MaterialTheme.typography.titleSmall)
                                    activities.forEachIndexed { index, part ->
                                        when (part.kind) {
                                            PartKind.Thinking -> Text(
                                                "Reasoning: ${part.text}",
                                                Modifier.semantics {
                                                    collectionItemInfo = CollectionItemInfo(index, 1, 0, 1)
                                                },
                                            )
                                            PartKind.Tool -> {
                                                val tool = requireNotNull(part.tool)
                                                Column(Modifier.semantics {
                                                    collectionItemInfo = CollectionItemInfo(index, 1, 0, 1)
                                                }) {
                                                    Text("${tool.name}: ${tool.status?.name ?: "Unknown"}")
                                                    if (tool.arguments.isNotEmpty()) Text("Arguments: ${tool.arguments}")
                                                    if (tool.result.isNotEmpty()) Text("Result: ${tool.result}")
                                                }
                                            }
                                            PartKind.Text -> Unit
                                        }
                                    }
                                }
                            }
                            TextButton(
                                onClick = {
                                    copyMessageText(text) { clipboard.setText(AnnotatedString(it)) }
                                },
                                enabled = text.isNotBlank(),
                            ) {
                                Text("Copy ${if (segment.extension) "extension" else "response"} text (without steps or errors)")
                            }
                        }
                    }
                }
                if (message.segments.size > 1) {
                    TextButton(
                        onClick = {
                            activeId = message.segments[(activeSegment - 1).coerceAtLeast(0)].id
                        },
                        enabled = activeSegment > 0,
                    ) {
                        Text("Previous response")
                    }
                    TextButton(
                        onClick = {
                            activeId = message.segments[(activeSegment + 1).coerceAtMost(message.segments.lastIndex)].id
                        },
                        enabled = activeSegment < message.segments.lastIndex,
                    ) {
                        Text("Next response")
                    }
                    TextButton(
                        onClick = {
                            activeId = message.segments.last().id
                        },
                    ) {
                        Text("Latest response")
                    }
                }
            } else {
                Markdown(
                    content = message.markdown,
                    modifier = Modifier.fillMaxWidth(),
                    loading = { Text("Loading message", modifier = it) },
                    error = {
                        Text(
                            "Could not display this message.",
                            modifier = it,
                            color = MaterialTheme.colorScheme.error,
                        )
                    },
                )
            }
        }
    }
}

package `in`.akashk.goldfinch

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics

@Composable
internal fun TranscriptHistoryControls(
    conversation: ConversationState,
    enabled: Boolean,
    onOlder: () -> Unit,
    onNewer: () -> Unit,
    onLatest: () -> Unit,
    onReload: () -> Unit,
) {
    Column {
        if (conversation.historyPage != null) {
            Text("Viewing earlier history. Live output and later changes appear in the latest messages.")
        } else {
            Text("Earlier history is not loaded. Copy actions include only the selected loaded response.")
        }
        conversation.olderError?.let {
            Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
            TextButton(onClick = onReload) { Text("Reload latest transcript") }
        }
        if (conversation.displayedTranscript.hasOlder) {
            TextButton(enabled = enabled && !conversation.loadingOlder, onClick = onOlder) {
                Text(if (conversation.loadingOlder) "Loading messages" else "Older messages")
            }
        }
        if (conversation.historyPage != null) {
            TextButton(enabled = enabled && !conversation.loadingOlder, onClick = onNewer) { Text("Newer messages") }
            TextButton(onClick = onLatest) { Text("Latest messages") }
        }
    }
}

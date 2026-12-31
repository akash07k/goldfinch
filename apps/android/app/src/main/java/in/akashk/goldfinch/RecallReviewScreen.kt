package `in`.akashk.goldfinch

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

@Composable
internal fun RecallReviewScreen(
    receipt: RecallReceipt,
    busy: Boolean,
    error: String?,
    requestState: RequestState,
    feedbackDisplay: FeedbackDisplay,
    transcriptAnnouncement: FeedbackDisplay,
    countdownAnnouncement: FeedbackDisplay,
    onRestore: () -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp)) {
        TextButton(onClick = onBack) { Text("Back to conversation") }
        FeedbackLive(feedbackDisplay)
        FeedbackLive(transcriptAnnouncement)
        FeedbackLive(countdownAnnouncement)
        RequestSummary(requestState)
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

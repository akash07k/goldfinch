package `in`.akashk.goldfinch

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics

data class FeedbackDisplay(
    val sequence: Int = 0,
    val message: String = "",
    val error: String = "",
    val progress: FeedbackProgress? = null,
    val errorSequence: Int = sequence,
)

data class FeedbackProgress(val owner: ConversationOwner, val activity: String)

internal fun FeedbackDisplay.currentFor(state: ConnectionState): FeedbackDisplay {
    val progress = progress ?: return this
    val conversation = state.conversation
    val activity = conversation?.activity ?: "working"
    val current = state.connected && state.conversationSynced && state.sessionStatus == "ready" &&
        state.endpoint == progress.owner.endpoint && state.sessionId == progress.owner.sessionId &&
        conversation != null && !conversation.idle &&
        progress.activity == activity &&
        (activity != "waiting" || conversation.requests.isNotEmpty())
    return if (current) this else copy(message = "", progress = null)
}

internal fun FeedbackDisplay.withProgress(
    sequence: Int, message: String, sessionId: String, activity: String, state: ConnectionState,
): FeedbackDisplay {
    val endpoint = state.endpoint ?: return this
    val next = copy(sequence = sequence, message = message, progress = FeedbackProgress(ConversationOwner(endpoint, sessionId), activity))
    return if (next.currentFor(state).progress != null) next else this
}

internal data class FeedbackMenuLabels(
    val sound: String,
    val progressSpeech: String,
    val soundDefault: String,
    val progressSpeechDefault: String,
)

internal fun feedbackMenuLabels(
    feedback: FeedbackSettings,
    mute: FeedbackMuteState,
) = FeedbackMenuLabels(
    sound = if (mute.soundMuted) "Unmute sounds" else "Mute sounds",
    progressSpeech =
        if (mute.progressSpeechMuted) "Unmute progress speech" else "Mute progress speech",
    soundDefault =
        if (feedback.soundMuted) "Enable sounds by default" else "Mute sounds by default",
    progressSpeechDefault =
        if (feedback.progressSpeechMuted) "Enable progress speech by default"
        else "Mute progress speech by default",
)

@Composable
internal fun FeedbackLive(display: FeedbackDisplay) {
    if (display.message.isNotEmpty()) {
        key(display.sequence) {
            Text(
                display.message,
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
    }
    if (display.error.isNotEmpty()) {
        key(display.errorSequence) {
            Text(
                display.error,
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}

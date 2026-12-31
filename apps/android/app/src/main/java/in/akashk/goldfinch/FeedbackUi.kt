package `in`.akashk.goldfinch

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics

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
        key(display.sequence) {
            Text(
                display.error,
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}

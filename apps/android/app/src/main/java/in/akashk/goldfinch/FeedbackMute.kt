package `in`.akashk.goldfinch

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

data class FeedbackMuteState(
    val loaded: Boolean = false,
    val soundMuted: Boolean = false,
    val progressSpeechMuted: Boolean = false,
    val soundSource: String = "persisted",
    val progressSpeechSource: String = "persisted",
)

data class FeedbackMuteOverrides(val sound: Boolean? = null, val progressSpeech: Boolean? = null)

class RuntimeFeedbackMute {
    private val mutableOverrides = MutableStateFlow(FeedbackMuteOverrides())
    val overrides = mutableOverrides.asStateFlow()

    fun sound(muted: Boolean) = mutableOverrides.update { it.copy(sound = muted) }

    fun progressSpeech(muted: Boolean) = mutableOverrides.update { it.copy(progressSpeech = muted) }

    fun saved(previous: FeedbackSettings, saved: FeedbackSettings) {
        mutableOverrides.update {
            it.copy(
                sound = if (previous.soundMuted != saved.soundMuted) null else it.sound,
                progressSpeech =
                    if (previous.progressSpeechMuted != saved.progressSpeechMuted) null else it.progressSpeech,
            )
        }
    }
}

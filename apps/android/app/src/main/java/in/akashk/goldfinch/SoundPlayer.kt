package `in`.akashk.goldfinch

import android.content.Context
import android.media.AudioAttributes
import android.media.SoundPool
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.cancellation.CancellationException

enum class SoundCue(val resourceName: String) {
    Submission("submission"),
    Thinking("thinking"),
    ToolStart("tool_start"),
    ToolFinish("tool_finish"),
    ToolInterrupted("tool_interrupted"),
    Queue("queue"),
    Completion("completion"),
    Stopped("stop"),
    Error("error"),
    Input("input"),
    Generation("generation"),
}

data class LoadedSound(val id: Int, val durationMs: Long)

internal class SoundCache(
    private val endpoint: () -> String?,
    private val discard: (LoadedSound) -> Unit,
) {
    private val sounds = ConcurrentHashMap<Triple<String, String, SoundCue>, LoadedSound>()

    suspend fun load(theme: String, cue: SoundCue, fetch: suspend () -> LoadedSound): LoadedSound {
        val owner = checkNotNull(endpoint()) { "Connect to a backend before playing sounds." }
        val key = Triple(owner, theme, cue)
        sounds[key]?.let { return it }
        val sound = fetch()
        if (endpoint() != owner) {
            discard(sound)
            throw IllegalStateException("The backend changed while loading a sound.")
        }
        sounds[key] = sound
        return sound
    }

    fun clear() = sounds.clear()
}

class PlayingSound(val durationMs: Long, cancel: () -> Unit) : AutoCloseable {
    private val cancelled = AtomicBoolean()
    private val cancel = cancel

    override fun close() {
        if (cancelled.compareAndSet(false, true)) cancel()
    }
}

interface CuePlayer : AutoCloseable {
    suspend fun play(
        sessionId: String,
        theme: String,
        cue: SoundCue,
        register: (PlayingSound) -> Boolean = { true },
    ): PlayingSound
}

class SoundPlayer(
    context: Context,
    endpoint: () -> String?,
    private val load: suspend (String, String) -> SoundPayload,
    private val report: (String) -> Unit = {},
) : CuePlayer {
    private val context = context.applicationContext
    private val audioContext = this.context.createAttributionContext("audio_feedback")
    private val resources = this.context.resources
    private val cacheDirectory = File(this.context.cacheDir, "goldfinch-sounds").apply { mkdirs() }
    private val pool = SoundPool.Builder()
        .setContext(audioContext)
        .setMaxStreams(3)
        .setAudioAttributes(
            AudioAttributes.Builder()
                // TalkBack speech uses this stream's sibling accessibility usage; cues are UI sonification.
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build(),
        )
        .build()
    private val loaded = SoundCache(endpoint) { pool.unload(it.id) }
    private val loading = ConcurrentHashMap<Int, CancellableContinuation<Int>>()
    @Volatile private var closed = false
    private val generatedFiles = ConcurrentHashMap.newKeySet<File>()

    init {
        pool.setOnLoadCompleteListener { _, sampleId, status ->
            loading.remove(sampleId)?.let { continuation ->
                if (status == 0) continuation.resume(sampleId)
                else continuation.resumeWithException(IllegalStateException("Cannot decode sound."))
            }
        }
    }

    override suspend fun play(
        sessionId: String,
        theme: String,
        cue: SoundCue,
        register: (PlayingSound) -> Boolean,
    ): PlayingSound = withContext(Dispatchers.IO) {
        val sound = loadSound(theme, cue)
        if (closed) throw CancellationException("Sound player closed.")
        val stream = pool.play(sound.id, 1f, 1f, 1, 0, 1f)
        if (stream == 0) throw IllegalStateException("Cannot play sound.")
        val playback = PlayingSound(sound.durationMs) { if (!closed) pool.stop(stream) }
        if (!register(playback)) playback.close()
        playback
    }

    override fun close() {
        if (closed) return
        closed = true
        for (continuation in loading.values)
            continuation.cancel(kotlin.coroutines.cancellation.CancellationException("Sound player closed."))
        loading.clear()
        pool.release()
        generatedFiles.forEach(File::delete)
        generatedFiles.clear()
        loaded.clear()
    }

    private suspend fun loadSound(theme: String, cue: SoundCue): LoadedSound {
        return loaded.load(theme, cue) {
            val payload = try {
                withContext(Dispatchers.IO) { load(theme, cueBackendName(cue)) }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (theme == "finch" || theme.isBlank()) SoundPayload(null, null) else throw error
            }
            payload.warning?.let(report)
            val bytes = payload.data
            withContext(Dispatchers.IO) {
                if (bytes != null) loadBytes(theme, cue, bytes)
                else loadBundled(theme, cue)
            }
        }
    }

    private suspend fun loadBytes(theme: String, cue: SoundCue, bytes: ByteArray): LoadedSound {
        val duration = wavDuration(bytes)
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it) }
        val file = File(cacheDirectory, "${safe(theme)}-${cue.resourceName}-$digest.wav")
        if (!file.exists()) file.writeBytes(bytes)
        generatedFiles += file
        val id = suspendCancellableCoroutine<Int> { continuation ->
            val sampleId = pool.load(file.absolutePath, 1)
            loading[sampleId] = continuation
            continuation.invokeOnCancellation { pool.unload(sampleId) }
        }
        return LoadedSound(id, duration)
    }

    private suspend fun loadBundled(theme: String, cue: SoundCue): LoadedSound {
        val resource = bundledResource(cue)
        val bytes = withContext(Dispatchers.IO) {
            resources.openRawResource(resource).use { it.readBytes() }
        }
        val duration = wavDuration(bytes)
        val id = suspendCancellableCoroutine<Int> { continuation ->
            val sampleId = pool.load(audioContext, resource, 1)
            loading[sampleId] = continuation
            continuation.invokeOnCancellation { pool.unload(sampleId) }
        }
        return LoadedSound(id, duration)
    }
}

class FeedbackAudio(
    private val scope: CoroutineScope,
    private val player: CuePlayer,
    private val progress: ProgressBags,
    private val announce: (String) -> Unit,
    private val report: (String) -> Unit,
    private val dispatcher: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.Main,
    private val now: () -> Long = System::currentTimeMillis,
    private val periodicDelay: suspend (Long) -> Unit = { delay(it) },
    private val runtimeMute: RuntimeFeedbackMute = RuntimeFeedbackMute(),
    private val announceProgress: (String, String, String) -> Unit = { message, _, _ -> announce(message) },
) {
    private var generation: Job? = null
    private var periodic: Job? = null
    private val events = Mutex()
    private var foreground = false
    private var generationActive = false
    private var generationSettings = FeedbackSettings()
    private var generationSessionId: String? = null
    private var generationKey: List<Any?>? = null
    private var progressSettings = FeedbackSettings()
    private var progressSessionId: String? = null
    private var progressActive = false
    private var progressActivity = "working"
    private var progressWorkingMessage: String? = null
    private var progressStartedAt: Long? = null
    private var progressMinutes = 0
    private var progressKey: List<Any?>? = null
    private var activeEvent: PlayingSound? = null
    private val eventJobs = mutableSetOf<Job>()
    private var persistedSoundMuted = false
    private var persistedProgressSpeechMuted = false
    private var soundEpoch = 0
    private var progressEpoch = 0
    private var backendEpoch = 0
    private var toolCueEpoch = 0
    private val mutableMute = MutableStateFlow(FeedbackMuteState())
    val mute = mutableMute.asStateFlow()
    private val muteObserver = scope.launch(dispatcher) {
        runtimeMute.overrides.collect { refreshMute() }
    }

    fun settings(settings: FeedbackSettings) {
        persistedSoundMuted = settings.soundMuted
        persistedProgressSpeechMuted = settings.progressSpeechMuted
        refreshMute(loaded = true, invalidate = false)
        updateGeneration()
        updatePeriodic()
    }

    fun toggleSoundMute() {
        runtimeMute.sound(!mutableMute.value.soundMuted)
        refreshMute(loaded = true)
    }

    fun toggleProgressSpeechMute() {
        runtimeMute.progressSpeech(!mutableMute.value.progressSpeechMuted)
        refreshMute(loaded = true)
    }

    fun reconcile(settings: FeedbackSettings) {
        this.settings(settings)
    }

    fun saved(previous: FeedbackSettings, saved: FeedbackSettings) {
        persistedSoundMuted = saved.soundMuted
        persistedProgressSpeechMuted = saved.progressSpeechMuted
        runtimeMute.saved(previous, saved)
        settings(saved)
    }

    private fun refreshMute(loaded: Boolean = mutableMute.value.loaded, invalidate: Boolean = true) {
        val previous = mutableMute.value
        val overrides = runtimeMute.overrides.value
        mutableMute.value = FeedbackMuteState(
            loaded = loaded,
            soundMuted = overrides.sound ?: persistedSoundMuted,
            progressSpeechMuted = overrides.progressSpeech ?: persistedProgressSpeechMuted,
            soundSource = if (overrides.sound == null) "persisted" else "runtime",
            progressSpeechSource =
                if (overrides.progressSpeech == null) "persisted" else "runtime",
        )
        if (previous.soundMuted != mutableMute.value.soundMuted) {
            if (invalidate) {
                soundEpoch++
                activeEvent?.close()
                activeEvent = null
            }
            updateGeneration()
        }
        if (previous.progressSpeechMuted != mutableMute.value.progressSpeechMuted) {
            if (invalidate) progressEpoch++
            updatePeriodic()
        }
    }

    fun event(event: FeedbackEvent) {
        if (
            event.sessionId == generationSessionId &&
            event.kind in setOf(FeedbackKind.Completion, FeedbackKind.Stopped, FeedbackKind.Input)
        ) {
            cancelGeneration()
        }
        if (!event.channel.sound && !event.channel.speech) return
        if (event.kind == FeedbackKind.Input || event.kind == FeedbackKind.Completion) toolCueEpoch++
        val capturedToolCueEpoch = toolCueEpoch
        val capturedBackendEpoch = backendEpoch
        val job = scope.launch(dispatcher) {
            events.withLock {
                if (capturedBackendEpoch != backendEpoch) return@withLock
                if (capturedToolCueEpoch != toolCueEpoch &&
                    !event.channel.speech &&
                    event.kind in setOf(FeedbackKind.ToolStart, FeedbackKind.ToolFinish)
                ) return@withLock
                val soundMuted = mutableMute.value.soundMuted
                val progressState = mutableMute.value.progressSpeechMuted
                val capturedProgressEpoch = progressEpoch
                val sound = event.channel.sound && !soundMuted
                val speech = event.channel.speech &&
                    !(event.kind == FeedbackKind.Thinking && progressState)
                if (sound) {
                    try {
                        val capturedSoundEpoch = soundEpoch
                        if (event.soundOrder == "simultaneous" && speech)
                            announce(event.message)
                        val playback = player.play(
                            event.sessionId,
                            event.soundTheme,
                            feedbackCue(event.kind),
                        ) { started ->
                            if (capturedSoundEpoch != soundEpoch || mutableMute.value.soundMuted) {
                                false
                            } else {
                                activeEvent = started
                                true
                            }
                        }
                        if (capturedSoundEpoch != soundEpoch || mutableMute.value.soundMuted) {
                            if (
                                event.soundOrder == "sound-first" &&
                                speech &&
                                event.kind != FeedbackKind.Thinking
                            ) announce(event.message)
                            return@withLock
                        }
                        delay(playback.durationMs)
                        playback.close()
                        activeEvent = null
                        if (event.soundOrder == "sound-first" && event.kind != FeedbackKind.Thinking) {
                            if (
                                speech
                            ) announce(event.message)
                        } else if (
                            event.soundOrder == "sound-first" &&
                            event.kind == FeedbackKind.Thinking &&
                            speech &&
                            capturedProgressEpoch == progressEpoch &&
                            !mutableMute.value.progressSpeechMuted
                        ) {
                            announce(event.message)
                        }
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        if (
                            event.soundOrder == "sound-first" &&
                            speech &&
                            (event.kind != FeedbackKind.Thinking ||
                                capturedProgressEpoch == progressEpoch &&
                                !mutableMute.value.progressSpeechMuted)
                        )
                            announce(event.message)
                        report(error.message ?: "Cannot play sound.")
                    }
                } else if (speech) {
                    announce(event.message)
                }
            }
        }
        eventJobs += job
        job.invokeOnCompletion { eventJobs.remove(job) }
    }

    fun foreground(active: Boolean) {
        foreground = active
        updateGeneration()
        updatePeriodic()
    }

    fun resetBackend() {
        backendEpoch++
        eventJobs.toList().forEach(Job::cancel)
        activeEvent?.close()
        activeEvent = null
        conversation(false, false, null, null, null, FeedbackSettings())
    }

    fun generation(active: Boolean, sessionId: String?, settings: FeedbackSettings) {
        generationActive = active
        generationSessionId = sessionId
        generationSettings = settings
        updateGeneration()
    }

    fun cancelGeneration() {
        generationActive = false
        updateGeneration()
    }

    fun conversation(
        connected: Boolean,
        working: Boolean,
        sessionId: String?,
        activity: String?,
        workingMessage: String?,
        settings: FeedbackSettings,
    ) {
        val selectedActivity = activity ?: "working"
        generation(
            active = connected && working && (activity == null || selectedActivity == "streaming"),
            sessionId = sessionId,
            settings = settings,
        )
        updateProgress(connected, working, sessionId, selectedActivity, workingMessage, settings)
    }

    private fun updateGeneration() {
        if (
            !foreground ||
            !generationActive ||
            !generationSettings.typingSound ||
            mutableMute.value.soundMuted
        ) {
            generationKey = null
            generation?.cancel()
            generation = null
            return
        }
        val key = listOf(
            generationSessionId,
            generationSettings.soundTheme,
            generationSettings.generationSoundPauseMs,
        )
        if (key == generationKey && generation?.isActive == true) return
        generation?.cancel()
        generationKey = key
        generation = scope.launch(dispatcher) {
            try {
                while (true) {
                    val sessionId = generationSessionId ?: return@launch
                    var playback: PlayingSound? = null
                    try {
                        val epoch = soundEpoch
                        playback = player.play(
                            sessionId,
                            generationSettings.soundTheme,
                            SoundCue.Generation,
                        ) { started ->
                            if (epoch != soundEpoch || mutableMute.value.soundMuted) {
                                false
                            } else {
                                true
                            }
                        }
                        if (epoch != soundEpoch || mutableMute.value.soundMuted) return@launch
                        delay(
                            generationSettings.generationSoundPauseMs
                                ?.let { playback.durationMs + it.toLong() }
                                ?: 2_000L,
                        )
                    } finally {
                        playback?.close()
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                report(error.message ?: "Cannot play generation sound.")
            }
        }
    }

    private fun updateProgress(
        connected: Boolean,
        working: Boolean,
        sessionId: String?,
        activity: String,
        workingMessage: String?,
        settings: FeedbackSettings,
    ) {
        val selected = sessionId.takeIf { connected }
        if (selected != progressSessionId || working != progressActive) {
            val resumed = selected != null && selected == progressSessionId && !progressActive && working
            progressStartedAt = if (resumed) now() else null
            progressMinutes = 0
        }
        progressSessionId = selected
        progressActive = working
        progressActivity = activity
        progressWorkingMessage = workingMessage
        progressSettings = settings
        updatePeriodic()
    }

    private fun updatePeriodic() {
        val key = listOf(
            foreground,
            progressActive,
            progressSessionId,
            progressSettings.periodicStatus,
            progressSettings.periodicIntervalSeconds,
            progressSettings.workingMessageStyle,
            mutableMute.value.progressSpeechMuted,
        )
        if (key == progressKey && periodic?.isActive == true) return
        progressKey = key
        periodic?.cancel()
        periodic = null
        if (
            !foreground ||
            !progressActive ||
            progressSessionId == null ||
            !progressSettings.periodicStatus
            || mutableMute.value.progressSpeechMuted
        ) return
        periodic = scope.launch(dispatcher) {
            val intervalMs =
                (progressSettings.periodicIntervalSeconds.coerceAtLeast(0.1) * 1_000.0).toLong()
            while (true) {
                periodicDelay(intervalMs)
                if (!foreground || !progressActive) return@launch
                val sessionId = progressSessionId ?: return@launch
                if (mutableMute.value.progressSpeechMuted) return@launch
                val activity = progressActivity
                val workingMessage = progressWorkingMessage?.takeIf(String::isNotBlank)
                val message = if (activity == "streaming" || activity == "working") {
                    workingMessage
                        ?: progress.elapsedOrNext(
                            progressStartedAt,
                            progressMinutes,
                            now(),
                            progressSettings.workingMessageStyle,
                            progressSettings.periodicIntervalSeconds,
                        )
                            .also { progressMinutes = it.first }
                            .second
                } else {
                    if (activity == "waiting") "Waiting for input." else "Session $activity."
                }
                events.withLock {
                    if (foreground && progressActive && progressSessionId == sessionId &&
                        progressActivity == activity && !mutableMute.value.progressSpeechMuted
                    ) announceProgress(message, sessionId, activity)
                }
            }
        }
    }

    fun close() {
        muteObserver.cancel()
        eventJobs.toList().forEach(Job::cancel)
        activeEvent?.close()
        generation?.cancel()
        generation = null
        periodic?.cancel()
        periodic = null
        player.close()
    }
}

private fun cueBackendName(cue: SoundCue) = when (cue) {
    SoundCue.ToolStart -> "tool-start"
    SoundCue.ToolFinish -> "tool-finish"
    SoundCue.ToolInterrupted -> "tool-interrupted"
    else -> cue.name.lowercase()
}

private fun bundledResource(cue: SoundCue) = when (cue) {
    SoundCue.Submission -> R.raw.submission
    SoundCue.Thinking -> R.raw.thinking
    SoundCue.ToolStart -> R.raw.tool_start
    SoundCue.ToolFinish -> R.raw.tool_finish
    SoundCue.ToolInterrupted -> R.raw.tool_interrupted
    SoundCue.Queue -> R.raw.queue
    SoundCue.Completion -> R.raw.completion
    SoundCue.Stopped -> R.raw.stop
    SoundCue.Error -> R.raw.error
    SoundCue.Input -> R.raw.input
    SoundCue.Generation -> R.raw.generation
}

internal fun wavDuration(bytes: ByteArray): Long {
    require(bytes.size >= 44 && bytes.decodeAscii(0, 4) == "RIFF" &&
        bytes.decodeAscii(8, 4) == "WAVE") {
        "The selected sound is not a WAV file."
    }
    var offset = 12
    var byteRate = 0
    var dataSize = 0
    while (offset + 8 <= bytes.size) {
        val id = bytes.decodeAscii(offset, 4)
        val size = ByteBuffer.wrap(bytes, offset + 4, 4)
            .order(ByteOrder.LITTLE_ENDIAN).int
        if (size < 0 || size > bytes.size - offset - 8) break
        when (id) {
            "fmt " -> {
                if (size < 16) throw IllegalArgumentException("The selected WAV file has invalid format data.")
                byteRate = ByteBuffer.wrap(bytes, offset + 16, 4)
                    .order(ByteOrder.LITTLE_ENDIAN).int
            }
            "data" -> dataSize = size
        }
        if (byteRate > 0 && dataSize > 0) {
            return (dataSize.toLong() * 1_000L / byteRate).coerceAtLeast(1)
        }
        offset += 8 + size + (size and 1)
    }
    throw IllegalArgumentException("The selected WAV file has no duration.")
}

private fun ByteArray.decodeAscii(start: Int, length: Int) =
    decodeToString(start, start + length)

private fun safe(value: String) = value.replace(Regex("[^A-Za-z0-9_.-]"), "_")

private fun ProgressBags.elapsedOrNext(
    startedAt: Long?,
    previousMinutes: Int,
    now: Long,
    style: String,
    intervalSeconds: Double,
): Pair<Int, String> {
    val minutes = startedAt?.let { ((now - it) / 60_000L).toInt() } ?: 0
    if (minutes <= previousMinutes) return previousMinutes to next(style)
    val elapsed = elapsed(minutes, style)
    val message = if (intervalSeconds >= 60) "$elapsed ${next(style)}" else elapsed
    return minutes to message
}

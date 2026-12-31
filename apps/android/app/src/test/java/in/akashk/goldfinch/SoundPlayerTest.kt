package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Test

class SoundPlayerTest {
    @Test
    fun `cached sounds belong to their backend`() = runBlocking {
        var endpoint: String? = "one"
        var loads = 0
        val cache = SoundCache({ endpoint }, {})
        suspend fun sound() = cache.load("custom", SoundCue.Input) { LoadedSound(++loads, 100) }
        assertEquals(1, sound().id)
        assertEquals(1, sound().id)
        endpoint = "two"
        assertEquals(2, sound().id)
        endpoint = "one"
        assertEquals(1, sound().id)
    }

    @Test
    fun `a sound finishing after a backend switch is not cached`() = runBlocking {
        var endpoint: String? = "one"
        val discarded = mutableListOf<Int>()
        val cache = SoundCache({ endpoint }) { discarded += it.id }
        var rejected = false
        try {
            cache.load("custom", SoundCue.Input) {
                endpoint = "two"
                LoadedSound(1, 100)
            }
        } catch (error: IllegalStateException) {
            rejected = true
        }
        assertTrue(rejected)
        assertEquals(listOf(1), discarded)
        endpoint = "one"
        assertEquals(2, cache.load("custom", SoundCue.Input) { LoadedSound(2, 100) }.id)
    }

    @Test
    fun `backend switch cancels old queued feedback`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val player = RecordingCuePlayer(start = { if (it == SoundCue.Completion) release.await() })
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, player, announcements::add)
        audio.event(feedbackEvent(FeedbackKind.Completion, "Old completion.", "sound-first", speech = true))
        audio.event(feedbackEvent(FeedbackKind.Queue, "Old queue.", "sound-first", speech = true))
        yield()

        audio.resetBackend()
        audio.event(feedbackEvent(FeedbackKind.Input, "New input.", "sound-first", speech = true))
        release.complete(Unit)
        yield()

        assertEquals(listOf(SoundCue.Completion, SoundCue.Input), player.played)
        assertEquals(listOf("New input."), announcements)
        audio.close()
    }

    @Test
    fun `sound-first events serialize sounds and preserve speech order`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val player = RecordingCuePlayer(start = { cue ->
            if (cue == SoundCue.Submission) release.await()
        })
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, player, announcements::add)

        audio.event(feedbackEvent(FeedbackKind.Submission, "Submitted.", "sound-first", speech = true))
        audio.event(feedbackEvent(FeedbackKind.Queue, "Queued.", "simultaneous", speech = true))

        assertEquals(listOf(SoundCue.Submission), player.played)
        assertTrue(announcements.isEmpty())
        release.complete(Unit)
        yield()

        assertEquals(listOf(SoundCue.Submission, SoundCue.Queue), player.played)
        assertEquals(listOf("Submitted.", "Queued."), announcements)
        audio.close()
    }

    @Test
    fun `a failed sound still announces sound-first speech`() = runBlocking {
        val player = RecordingCuePlayer(fail = setOf(SoundCue.Completion))
        val announcements = mutableListOf<String>()
        val errors = mutableListOf<String>()
        val audio = feedbackAudio(this, player, announcements::add, errors::add)

        audio.event(feedbackEvent(FeedbackKind.Completion, "Complete.", "sound-first", speech = true))
        yield()

        assertEquals(listOf("Complete."), announcements)
        assertEquals(listOf("Cannot play completion."), errors)
        audio.close()
    }

    @Test
    fun `terminal cues cancel generation without cancelling their own stream`() = runBlocking {
        val player = RecordingCuePlayer()
        val audio = feedbackAudio(this, player)

        audio.foreground(true)
        audio.generation(true, "session", FeedbackSettings(typingSound = true))
        yield()
        assertEquals(listOf(SoundCue.Generation), player.played)

        audio.event(feedbackEvent(FeedbackKind.Stopped, "Stopped.", "sound-first", speech = false))
        yield()

        assertEquals(listOf(SoundCue.Generation, SoundCue.Stopped), player.played)
        assertEquals(listOf(SoundCue.Generation, SoundCue.Stopped), player.stopped)
        audio.close()
    }

    @Test
    fun `backgrounding cancels the active generation stream`() = runBlocking {
        val player = RecordingCuePlayer()
        val audio = feedbackAudio(this, player)

        audio.foreground(true)
        audio.generation(true, "session", FeedbackSettings(typingSound = true))
        yield()
        audio.foreground(false)
        yield()

        assertEquals(listOf(SoundCue.Generation), player.stopped)
        audio.close()
    }

    @Test
    fun `sound mute stops and unmutes resume active generation`() = runBlocking {
        val player = RecordingCuePlayer()
        val audio = feedbackAudio(this, player)
        audio.settings(FeedbackSettings())
        audio.foreground(true)
        audio.generation(true, "session", FeedbackSettings())
        yield()

        audio.toggleSoundMute()
        yield()
        assertEquals(listOf(SoundCue.Generation), player.stopped)

        audio.toggleSoundMute()
        yield()
        assertEquals(listOf(SoundCue.Generation, SoundCue.Generation), player.played)
        audio.close()
    }

    @Test
    fun `progress mute stops and unmutes resume periodic announcements`() = runBlocking {
        val ticks = Channel<Unit>(Channel.RENDEZVOUS)
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, RecordingCuePlayer(), announcements::add, periodicDelay = { ticks.receive() })
        val settings = FeedbackSettings(typingSound = false)
        audio.settings(settings)
        audio.foreground(true)
        audio.conversation(true, true, "session", "working", "Indexing", settings)
        yield()

        audio.toggleProgressSpeechMute()
        ticks.trySend(Unit)
        yield()
        assertTrue(announcements.isEmpty())

        audio.toggleProgressSpeechMute()
        assertTrue(ticks.trySend(Unit).isSuccess)
        yield()
        assertEquals(listOf("Indexing"), announcements)
        audio.close()
    }

    @Test
    fun `persisted progress mute changes restart periodic announcements`() = runBlocking {
        val ticks = Channel<Unit>(Channel.RENDEZVOUS)
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, RecordingCuePlayer(), announcements::add, periodicDelay = { ticks.receive() })
        val settings = FeedbackSettings(typingSound = false)
        audio.settings(settings)
        audio.foreground(true)
        audio.conversation(true, true, "session", "working", "Indexing", settings)
        yield()

        audio.settings(settings.copy(progressSpeechMuted = true))
        ticks.trySend(Unit)
        yield()
        assertTrue(announcements.isEmpty())

        audio.settings(settings)
        assertTrue(ticks.trySend(Unit).isSuccess)
        yield()
        assertEquals(listOf("Indexing"), announcements)
        audio.close()
    }

    @Test
    fun `extension working text takes priority for periodic progress`() = runBlocking {
        val ticks = Channel<Unit>(Channel.RENDEZVOUS)
        val intervals = mutableListOf<Long>()
        val player = RecordingCuePlayer()
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(
            this,
            player,
            announcements::add,
            periodicDelay = {
                intervals += it
                ticks.receive()
            },
        )

        audio.foreground(true)
        audio.conversation(
            connected = true,
            working = true,
            sessionId = "session",
            activity = "working",
            workingMessage = "Indexing",
            settings = FeedbackSettings(typingSound = false),
        )
        yield()
        ticks.send(Unit)
        yield()

        assertEquals(5_000L, intervals.first())
        assertEquals(listOf("Indexing"), announcements)
        audio.close()
    }

    @Test
    fun `sound mute stops active event and cancels queued stale work`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val player = RecordingCuePlayer(start = { release.await() })
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, player, announcements::add)
        audio.settings(FeedbackSettings())
        audio.event(feedbackEvent(FeedbackKind.Completion, "Done.", "sound-first", speech = true))
        yield()
        audio.toggleSoundMute()
        yield()
        assertTrue(player.stopped.contains(SoundCue.Completion) || player.played.contains(SoundCue.Completion))
        release.complete(Unit)
        yield()
        assertEquals(listOf("Done."), announcements)
        audio.event(feedbackEvent(FeedbackKind.Input, "Input.", "sound-first", speech = true))
        yield()
        assertEquals(listOf(SoundCue.Completion), player.played)
        assertEquals(listOf("Done.", "Input."), announcements)
        audio.close()
    }

    @Test
    fun `sound mute preserves actionable sound-first speech`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val player = RecordingCuePlayer(start = { release.await() })
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, player, announcements::add)
        audio.settings(FeedbackSettings())
        audio.event(feedbackEvent(FeedbackKind.Input, "Input.", "sound-first", speech = true))
        yield()
        audio.toggleSoundMute()
        release.complete(Unit)
        yield()
        assertEquals(listOf("Input."), announcements)
        audio.close()
    }

    @Test
    fun `progress mute invalidates delayed thinking but preserves actionable speech`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val player = RecordingCuePlayer(start = { if (it == SoundCue.Thinking) release.await() })
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, player, announcements::add)
        audio.settings(FeedbackSettings())
        audio.event(feedbackEvent(FeedbackKind.Thinking, "Thinking.", "sound-first", speech = true))
        yield()
        audio.toggleProgressSpeechMute()
        audio.toggleProgressSpeechMute()
        release.complete(Unit)
        yield()
        assertTrue(announcements.isEmpty())
        audio.event(feedbackEvent(FeedbackKind.Error, "Error.", "simultaneous", speech = true))
        yield()
        assertEquals(listOf("Error."), announcements)
        audio.close()
    }

    @Test
    fun `persisted reconciliation clears only the changed mute override`() = runBlocking {
        val audio = feedbackAudio(this, RecordingCuePlayer())
        audio.settings(FeedbackSettings())
        audio.toggleSoundMute()
        audio.toggleProgressSpeechMute()
        assertTrue(audio.mute.value.soundMuted)
        assertTrue(audio.mute.value.progressSpeechMuted)
        audio.reconcile(FeedbackSettings(soundMuted = true))
        assertTrue(audio.mute.value.soundMuted)
        assertTrue(audio.mute.value.progressSpeechMuted)
        audio.saved(
            FeedbackSettings(soundMuted = true),
            FeedbackSettings(soundMuted = true, progressSpeechMuted = true),
        )
        assertTrue(audio.mute.value.soundMuted)
        assertFalse(audio.mute.value.progressSpeechMuted.not())
        assertFalse(audio.mute.value.loaded.not())
        audio.close()
    }

    private fun feedbackEvent(
        kind: FeedbackKind,
        message: String,
        order: String,
        speech: Boolean,
    ) = FeedbackEvent(
        kind,
        "session",
        message,
        FeedbackChannel(speech = speech, sound = true),
        order,
        "finch",
    )

    private fun feedbackAudio(
        scope: CoroutineScope,
        player: CuePlayer,
        announce: (String) -> Unit = {},
        report: (String) -> Unit = {},
        periodicDelay: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) },
    ) = FeedbackAudio(
        scope,
        player,
        ProgressBags(
            ProgressThemes(
                mapOf("plain" to ProgressTheme(listOf("After {time}.", "At {time}.", "By {time}."), listOf("Working."))),
            ),
        ),
        announce,
        report,
        Dispatchers.Unconfined,
        periodicDelay = periodicDelay,
    )
}

private class RecordingCuePlayer(
    private val start: suspend (SoundCue) -> Unit = {},
    private val fail: Set<SoundCue> = emptySet(),
) : CuePlayer {
    val played = mutableListOf<SoundCue>()
    val stopped = mutableListOf<SoundCue>()
    var closed = false

    override suspend fun play(
        sessionId: String,
        theme: String,
        cue: SoundCue,
        register: (PlayingSound) -> Boolean,
    ): PlayingSound {
        played += cue
        start(cue)
        if (cue in fail) throw IOException("Cannot play ${cue.resourceName}.")
        val playback = PlayingSound(0) { stopped += cue }
        if (!register(playback)) playback.close()
        return playback
    }

    override fun close() {
        closed = true
    }
}

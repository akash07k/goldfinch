package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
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
    fun `completion skips queued sound-only tool cues but preserves speech order`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val announced = CompletableDeferred<Unit>()
        var toolStarts = 0
        val player = RecordingCuePlayer(start = { cue ->
            if (cue == SoundCue.ToolStart && ++toolStarts == 1) release.await()
        })
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, player, {
            announcements += it
            if (it == "Complete.") announced.complete(Unit)
        })
        try {
            audio.event(feedbackEvent(FeedbackKind.ToolStart, "", "sound-first", speech = false))
            audio.event(feedbackEvent(FeedbackKind.ToolStart, "", "sound-first", speech = false))
            audio.event(feedbackEvent(FeedbackKind.ToolFinish, "Tool finished.", "sound-first", speech = true))
            audio.event(feedbackEvent(FeedbackKind.ToolFinish, "", "sound-first", speech = false))
            audio.event(feedbackEvent(FeedbackKind.Completion, "Complete.", "sound-first", speech = true))
            release.complete(Unit)
            withTimeout(5_000) { announced.await() }

            assertEquals(
                listOf(SoundCue.ToolStart, SoundCue.ToolFinish, SoundCue.Completion),
                player.played,
            )
            assertEquals(listOf("Tool finished.", "Complete."), announcements)
        } finally {
            audio.close()
        }
    }

    @Test
    fun `input skips earlier tool cues but not later ones`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val laterTool = CompletableDeferred<Unit>()
        var toolStarts = 0
        val player = RecordingCuePlayer(start = { cue ->
            if (cue == SoundCue.ToolStart && ++toolStarts == 1) release.await()
            if (cue == SoundCue.ToolFinish) laterTool.complete(Unit)
        })
        val announcements = mutableListOf<String>()
        val audio = feedbackAudio(this, player, announcements::add)
        try {
            audio.event(feedbackEvent(FeedbackKind.ToolStart, "", "sound-first", speech = false))
            audio.event(feedbackEvent(FeedbackKind.ToolStart, "", "sound-first", speech = false))
            audio.event(feedbackEvent(FeedbackKind.Input, "Input.", "sound-first", speech = true))
            audio.event(feedbackEvent(FeedbackKind.ToolFinish, "", "sound-first", speech = false))
            release.complete(Unit)
            withTimeout(5_000) { laterTool.await() }

            assertEquals(listOf(SoundCue.ToolStart, SoundCue.Input, SoundCue.ToolFinish), player.played)
            assertEquals(listOf("Input."), announcements)
        } finally {
            audio.close()
        }
    }

    @Test
    fun `input lets a playing tool cue finish`() = runBlocking {
        val announced = CompletableDeferred<Unit>()
        val player = RecordingCuePlayer(durationMs = 100)
        val audio = feedbackAudio(this, player, { announced.complete(Unit) })
        try {
            audio.event(feedbackEvent(FeedbackKind.ToolStart, "", "sound-first", speech = false))
            yield()
            audio.event(feedbackEvent(FeedbackKind.Input, "Input.", "sound-first", speech = true))
            assertTrue(player.stopped.isEmpty())
            withTimeout(5_000) { announced.await() }
            assertEquals(listOf(SoundCue.ToolStart, SoundCue.Input), player.stopped)
        } finally {
            audio.close()
        }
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
    fun `background terminal events do not stop selected session generation`() = runBlocking {
        val player = RecordingCuePlayer()
        val audio = feedbackAudio(this, player)
        audio.foreground(true)
        audio.generation(true, "session", FeedbackSettings(typingSound = true))
        yield()

        for (kind in listOf(FeedbackKind.Completion, FeedbackKind.Stopped, FeedbackKind.Input)) {
            audio.event(
                feedbackEvent(kind, "", "sound-first", speech = false).copy(
                    sessionId = "background",
                    channel = FeedbackChannel(speech = false, sound = false),
                ),
            )
        }
        yield()
        assertEquals(listOf(SoundCue.Generation), player.played)
        assertTrue(player.stopped.isEmpty())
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
    fun `queued waiting progress is discarded after input ends without losing actionable speech`() = runBlocking {
        val ticks = Channel<Unit>(Channel.RENDEZVOUS)
        val release = CompletableDeferred<Unit>()
        val announcements = mutableListOf<String>()
        val progress = mutableListOf<String>()
        val player = RecordingCuePlayer(start = { if (it == SoundCue.Input) release.await() })
        val audio = feedbackAudio(
            this, player, announcements::add,
            periodicDelay = { ticks.receive() },
            announceProgress = { message, sessionId, activity -> progress += "$sessionId:$activity:$message" },
        )
        try {
            val settings = FeedbackSettings(typingSound = false)
            audio.foreground(true)
            audio.conversation(true, true, "session", "waiting", null, settings)
            audio.event(feedbackEvent(FeedbackKind.Input, "Background request.", "sound-first", speech = true))
            yield()
            ticks.send(Unit)
            yield()
            audio.conversation(true, true, "session", "streaming", null, settings)
            release.complete(Unit)
            yield()
            assertEquals(listOf("Background request."), announcements)
            assertTrue(progress.isEmpty())
            ticks.send(Unit)
            yield()
            assertTrue(progress.single().startsWith("session:streaming:"))
        } finally {
            release.complete(Unit)
            audio.close()
        }
    }

    @Test
    fun `queued periodic progress does not survive a switch away and back`() = runBlocking {
        val ticks = Channel<Unit>(Channel.RENDEZVOUS)
        val release = CompletableDeferred<Unit>()
        val announcements = mutableListOf<String>()
        val progress = mutableListOf<String>()
        val player = RecordingCuePlayer(start = { if (it == SoundCue.Thinking) release.await() })
        val audio = feedbackAudio(
            this, player, announcements::add,
            periodicDelay = { ticks.receive() },
            announceProgress = { message, _, _ -> progress += message },
        )
        try {
            val settings = FeedbackSettings(typingSound = false)
            audio.foreground(true)
            audio.conversation(true, true, "session", "streaming", null, settings)
            audio.event(feedbackEvent(FeedbackKind.Thinking, "Thinking started.", "sound-first", speech = true))
            yield()
            ticks.send(Unit)
            yield()
            audio.conversation(true, true, "other", "streaming", null, settings)
            audio.conversation(true, true, "session", "streaming", null, settings)
            audio.event(feedbackEvent(FeedbackKind.Input, "Background request.", "sound-first", speech = true))
            release.complete(Unit)
            yield()
            assertTrue(progress.isEmpty())
            assertEquals(listOf("Thinking started.", "Background request."), announcements)
        } finally {
            release.complete(Unit)
            audio.close()
        }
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

    @Test
    fun `runtime mute survives activity recreation but saved defaults clear only their override`() = runBlocking {
        val runtimeMute = RuntimeFeedbackMute()
        val first = feedbackAudio(this, RecordingCuePlayer(), runtimeMute = runtimeMute)
        first.settings(FeedbackSettings())
        first.toggleSoundMute()
        first.toggleProgressSpeechMute()
        first.close()

        val recreated = feedbackAudio(this, RecordingCuePlayer(), runtimeMute = runtimeMute)
        try {
            recreated.settings(FeedbackSettings())
            assertTrue(recreated.mute.value.soundMuted)
            assertTrue(recreated.mute.value.progressSpeechMuted)

            recreated.saved(FeedbackSettings(), FeedbackSettings(soundMuted = true))
            assertEquals("persisted", recreated.mute.value.soundSource)
            assertEquals("runtime", recreated.mute.value.progressSpeechSource)
            assertTrue(recreated.mute.value.progressSpeechMuted)
        } finally {
            recreated.close()
        }
    }

    @Test
    fun `runtime mute updates active instances and does not persist to a new process`() = runBlocking {
        val runtimeMute = RuntimeFeedbackMute()
        val first = feedbackAudio(this, RecordingCuePlayer(), runtimeMute = runtimeMute)
        val second = feedbackAudio(this, RecordingCuePlayer(), runtimeMute = runtimeMute)
        val newProcess = feedbackAudio(this, RecordingCuePlayer())
        try {
            first.settings(FeedbackSettings())
            second.settings(FeedbackSettings())
            newProcess.settings(FeedbackSettings())
            first.toggleSoundMute()
            yield()
            assertTrue(second.mute.value.soundMuted)
            assertFalse(newProcess.mute.value.soundMuted)
        } finally {
            first.close()
            second.close()
            newProcess.close()
        }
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
        runtimeMute: RuntimeFeedbackMute = RuntimeFeedbackMute(),
        announceProgress: (String, String, String) -> Unit = { message, _, _ -> announce(message) },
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
        runtimeMute = runtimeMute,
        announceProgress = announceProgress,
    )
}

private class RecordingCuePlayer(
    private val start: suspend (SoundCue) -> Unit = {},
    private val fail: Set<SoundCue> = emptySet(),
    private val durationMs: Long = 0,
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
        val playback = PlayingSound(durationMs) { stopped += cue }
        if (!register(playback)) playback.close()
        return playback
    }

    override fun close() {
        closed = true
    }
}

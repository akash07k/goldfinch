package `in`.akashk.goldfinch

import java.io.File
import java.io.IOException
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class FeedbackTest {
    @Test
    fun `selected progress clears on switch and input expiry without clearing errors`() {
        val request = PendingRequest("input", "input", Json.parseToJsonElement("{}").jsonObject)
        val conversation = ConversationState(
            Transcript("one", emptyList(), null),
            idle = false,
            activity = "waiting",
            canSend = false,
            steering = emptyList(),
            followUp = emptyList(),
            recalls = emptyList(),
            requests = listOf(request),
        )
        val state = ConnectionState(
            connected = true,
            endpoint = "backend",
            sessionId = "one",
            sessionStatus = "ready",
            conversationSynced = true,
            conversation = conversation,
        )
        val feedback = FeedbackDisplay(
            sequence = 1,
            message = "Waiting for input.",
            error = "Cannot play sound.",
            progress = FeedbackProgress(ConversationOwner("backend", "one"), "waiting"),
        )
        assertEquals(feedback, feedback.currentFor(state))
        val switched = feedback.currentFor(state.copy(sessionId = "two"))
        assertEquals("", switched.message)
        assertEquals("Cannot play sound.", switched.error)
        assertEquals(switched, switched.currentFor(state))
        assertEquals("", feedback.currentFor(state.copy(conversation = conversation.copy(requests = emptyList()))).message)
        assertEquals("", feedback.currentFor(state.copy(conversation = conversation.copy(activity = "streaming"))).message)
        assertEquals("", feedback.currentFor(state.copy(endpoint = "other")).message)

        val actionable = FeedbackDisplay(2, "Input requested in another conversation.", "Cannot play sound.")
        assertEquals(actionable, actionable.currentFor(state.copy(sessionId = "two")))
        assertEquals(actionable, actionable.withProgress(3, "Old progress.", "two", "waiting", state))
        val updated = actionable.withProgress(3, "Waiting for input.", "one", "waiting", state)
        assertEquals("Waiting for input.", updated.message)
        assertEquals("Cannot play sound.", updated.error)
        assertEquals(actionable.errorSequence, updated.errorSequence)
    }

    @Test
    fun `streaming progress is not current while waiting or idle`() {
        val conversation = ConversationState(
            Transcript("one", emptyList(), null), false, "streaming",
            canSend = false, steering = emptyList(), followUp = emptyList(), recalls = emptyList(),
        )
        val state = ConnectionState(
            connected = true, endpoint = "backend", sessionId = "one", sessionStatus = "ready",
            conversationSynced = true, conversation = conversation,
        )
        val feedback = FeedbackDisplay(1, "Working.", progress = FeedbackProgress(ConversationOwner("backend", "one"), "streaming"))
        assertEquals(feedback, feedback.currentFor(state))
        assertEquals("", feedback.currentFor(state.copy(conversation = conversation.copy(activity = "waiting"))).message)
        assertEquals("", feedback.currentFor(state.copy(conversation = conversation.copy(idle = true))).message)
    }

    @Test
    fun `notification delivery queues by backend and reports terminal outcomes`() = runBlocking {
        val sent = mutableListOf<String>()
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val delivery = NotificationDelivery(
            scope,
            send = { endpoint, notification ->
                sent += "$endpoint:${notification.message}"
                when (notification.message) {
                    "rejected" -> throw BackendException("Invalid frontend notification.", 400)
                    "uncertain" -> throw IOException("Connection lost.")
                    else -> Unit
                }
            },
            limit = 2,
        )
        val draft = { message: String ->
            NotificationDraft(NotificationSource.Frontend, NotificationKind.Success, message)
        }

        delivery.record("one", draft("first"))
        delivery.setConnected("two")
        assertEquals(1, delivery.state.value.queued)
        assertTrue(sent.isEmpty())
        delivery.record("two", draft("second backend"))
        yield()
        assertEquals(listOf("two:second backend"), sent)
        assertEquals(1, delivery.state.value.queued)
        delivery.setConnected("one")
        yield()
        assertEquals(listOf("two:second backend", "one:first"), sent)

        delivery.setConnected(null)
        delivery.record("one", draft("rejected"))
        delivery.record("one", draft("uncertain"))
        delivery.record("one", draft("overflow"))
        assertEquals(2, delivery.state.value.queued)
        assertEquals(1, delivery.state.value.overflow)
        delivery.setConnected("one")
        yield()
        assertTrue(sent.contains("one:rejected"))
        assertTrue(sent.contains("one:uncertain"))
        assertEquals(1, delivery.state.value.failed)
        assertEquals(1, delivery.state.value.uncertain)
        assertEquals(0, delivery.state.value.queued)
        scope.cancel()
    }

    @Test
    fun `notification store refreshes events and retains stale snapshots on disconnect`() = runBlocking {
        var historyLoads = 0
        var pendingLoads = 0
        var statusLoads = 0
        var historyGate: CompletableDeferred<Unit>? = null
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val entry = Notification(
            "saved",
            "2026-01-01",
            NotificationSource.Backend,
            NotificationKind.Info,
            "Saved.",
        )
        val store = NotificationStore(
            scope,
            loadHistory = { _, _ -> historyLoads++; historyGate?.await(); listOf(entry) },
            loadPending = { _, _ ->
                pendingLoads++
                listOf(PendingNotification("request", "session", "/project", null, "Choose", "select"))
            },
            loadStatus = { _, _ -> statusLoads++; 1 },
        )

        store.setConnected("http://backend", "lease")
        yield()
        assertTrue(store.state.value.historyFresh)
        assertEquals(listOf(entry), store.state.value.history)
        assertTrue(store.state.value.pendingFresh)
        assertTrue(store.state.value.statusFresh)
        assertEquals(1, store.state.value.writeFailures)
        assertTrue(store.state.value.backendError.isNotEmpty())

        historyGate = CompletableDeferred()
        store.changed(history = true, pending = true)
        assertFalse(store.state.value.historyFresh)
        historyGate?.complete(Unit)
        yield()
        assertEquals(2, historyLoads)
        assertEquals(2, pendingLoads)
        assertEquals(1, statusLoads)

        store.setConnected(null, null)
        assertFalse(store.state.value.historyFresh)
        assertFalse(store.state.value.pendingFresh)
        assertEquals(listOf(entry), store.state.value.history)
        scope.cancel()
    }

    @Test
    fun `notification 404 explains the backend version requirement`() = runBlocking {
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val store = NotificationStore(
            scope,
            loadHistory = { _, _ -> throw BackendException("Not found", 404) },
            loadPending = { _, _ -> throw BackendException("Not found", 404) },
            loadStatus = { _, _ -> throw BackendException("Not found", 404) },
        )
        store.setConnected("http://backend", "lease")
        yield()
        assertTrue(store.state.value.error.contains("does not support notifications"))
        assertFalse(store.state.value.historyFresh)
        scope.cancel()
    }

    @Test
    fun `switching backends clears the previous backend notification snapshot`() = runBlocking {
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val entry = Notification("one", "2026-01-01", NotificationSource.Backend, NotificationKind.Info, "Private to one")
        val store = NotificationStore(
            scope,
            loadHistory = { _, _ -> listOf(entry) },
            loadPending = { _, _ -> listOf(PendingNotification("request", "session", "/project", null, "Choose", "select")) },
            loadStatus = { _, _ -> 1 },
        )
        try {
            store.setConnected("http://one", "lease")
            yield()
            assertEquals(listOf(entry), store.state.value.history)
            store.setConnected(null, null)
            assertEquals(listOf(entry), store.state.value.history)
            store.setConnected("http://two", null)
            val state = store.state.value
            assertTrue(state.history.isEmpty())
            assertTrue(state.pending.isEmpty())
            assertEquals(0, state.writeFailures)
            assertEquals("", state.backendError)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `late notification results cannot restore a previous backend snapshot`() = runBlocking {
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val gate = CompletableDeferred<Unit>()
        val entry = Notification("one", "2026-01-01", NotificationSource.Backend, NotificationKind.Info, "Private to one")
        val store = NotificationStore(
            scope,
            loadHistory = { _, _ -> withContext(NonCancellable) { gate.await() }; listOf(entry) },
            loadPending = { _, _ -> emptyList() },
            loadStatus = { _, _ -> 0 },
        )
        try {
            store.setConnected("http://one", "lease")
            store.setConnected("http://two", null)
            gate.complete(Unit)
            yield()
            assertTrue(store.state.value.history.isEmpty())
            assertFalse(store.state.value.historyFresh)
        } finally {
            gate.complete(Unit)
            scope.cancel()
        }
    }

    @Test
    fun `WAV duration is read from bundled cue data`() {
        val bytes = File("src/main/res/raw/thinking.wav").readBytes()
        assertTrue(wavDuration(bytes) > 0)
        assertThrows(IllegalArgumentException::class.java) { wavDuration(byteArrayOf(1, 2, 3)) }
    }

    @Test
    fun `generated themes contain every complete progress catalog`() {
        val generated = File("build/generated/feedback-assets/feedback-themes.json")
        assertTrue(generated.exists())
        val themes = parseProgressThemes(generated.readText())
        assertEquals(10, themes.themes.size)
        themes.themes.forEach { (_, theme) ->
            assertEquals(50, theme.messages.size)
            assertEquals(3, theme.elapsed.size)
        }
    }

    @Test
    fun `mute overflow labels describe the next quick and saved actions`() {
        assertEquals(
            FeedbackMenuLabels(
                "Mute sounds",
                "Mute progress speech",
                "Enable sounds by default",
                "Mute progress speech by default",
            ),
            feedbackMenuLabels(
                FeedbackSettings(soundMuted = true),
                FeedbackMuteState(
                    loaded = true,
                    soundMuted = false,
                    progressSpeechMuted = false,
                ),
            ),
        )
        assertEquals(
            FeedbackMenuLabels(
                "Unmute sounds",
                "Unmute progress speech",
                "Mute sounds by default",
                "Enable progress speech by default",
            ),
            feedbackMenuLabels(
                FeedbackSettings(progressSpeechMuted = true),
                FeedbackMuteState(
                    loaded = true,
                    soundMuted = true,
                    progressSpeechMuted = true,
                ),
            ),
        )
    }

    @Test
    fun `notification navigation preserves request identity and resolves only discovered sessions`() {
        assertEquals(
            RequestKey("question-form", "request"),
            pendingRequestKey(
                PendingNotification("request", "session", "/project", null, "Choose", "question"),
            ),
        )
        val target = resolveNotificationTarget(
            listOf(SessionDirectory("/project", listOf(SavedSession("session", "/project", "/saved", "Saved")))),
            "session",
        )
        assertEquals(ConversationTarget("/project", "/saved", "session"), target)
        assertEquals(null, resolveNotificationTarget(emptyList(), "missing"))
    }

    @Test
    fun `progress bag uses every message before repeating`() {
        val themes = parseProgressThemes(
            File("build/generated/feedback-assets/feedback-themes.json").readText(),
        )
        val bags = ProgressBags(themes, Random(1))
        val drawn = List(50) { bags.next("plain") }
        assertEquals(50, drawn.toSet().size)
        assertTrue(drawn.contains(bags.next("plain")))
    }

    @Test
    fun `feedback settings defaults and overrides are parsed from foundation state`() {
        val settings = Json.parseToJsonElement(
            """{"feedback":{"periodicStatus":false,"periodicIntervalSeconds":90,"workingMessageStyle":"space","soundMuted":true,"progressSpeechMuted":true,"typingSound":false,"generationSoundPauseMs":350,"inputCountdown":false,"inputWarningSeconds":[30,5],"soundOrder":"simultaneous","soundTheme":"Ocean","events":{"tools":{"speech":true,"sound":false},"completion":{"speech":false,"sound":true}}}}""",
        ).jsonObject
        val parsed = parseFeedbackSettings(settings)
        assertFalse(parsed.periodicStatus)
        assertEquals(90.0, parsed.periodicIntervalSeconds, 0.0)
        assertEquals("space", parsed.workingMessageStyle)
        assertTrue(parsed.soundMuted)
        assertTrue(parsed.progressSpeechMuted)
        assertFalse(parsed.typingSound)
        assertEquals(350, parsed.generationSoundPauseMs)
        assertEquals("simultaneous", parsed.soundOrder)
        assertEquals("Ocean", parsed.soundTheme)
        assertFalse(parsed.inputCountdown)
        assertEquals(listOf(30, 5), parsed.inputWarningSeconds)
        assertEquals(FeedbackChannel(true, false), parsed.channel(FeedbackKind.ToolFinish))
        assertEquals(FeedbackChannel(false, true), parsed.channel(FeedbackKind.Stopped))
        assertEquals(
            parsed.copy(generationSoundPauseMs = null),
            parseFeedbackSettings(
                Json.parseToJsonElement(
                    """{"feedback":${parsed.copy(generationSoundPauseMs = null).toJson()}}""",
                ).jsonObject,
            ),
        )
    }

    @Test
    fun `tracker classifies queued, thinking, tool, input, and outcome feedback`() {
        val signals = mutableListOf<FeedbackEvent>()
        val tracker = FeedbackTracker(signals::add)
        tracker.receive(json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"questions":[],"diagnostics":[]}}"""))
        tracker.receive(json("""{"type":"conversation-feedback","sessionId":"one","kind":"submission"}"""))
        tracker.receive(json("""{"type":"conversation-feedback","sessionId":"one","kind":"follow-up-queued"}"""))
        tracker.receive(json("""{"type":"conversation-event","sessionId":"one","event":{"type":"message_update","assistantMessageEvent":{"type":"thinking_start"}}}"""))
        tracker.receive(json("""{"type":"conversation-event","sessionId":"one","event":{"type":"tool_execution_start","toolName":"read"}}"""))
        tracker.receive(json("""{"type":"conversation-state","session":{"sessionId":"one","idle":false,"inputs":[{"id":"input","method":"input"}],"questions":[],"diagnostics":[]}}"""))
        tracker.receive(json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"questions":[],"diagnostics":[],"responseOutcome":{"id":"outcome","status":"finished"}}}"""))
        assertEquals(
            listOf(
                FeedbackKind.Submission,
                FeedbackKind.Queue,
                FeedbackKind.Thinking,
                FeedbackKind.ToolStart,
                FeedbackKind.Input,
            ),
            signals.map(FeedbackEvent::kind),
        )
    }

    @Test
    fun `background settlement cannot complete selected reconnect`() {
        val signals = mutableListOf<FeedbackEvent>()
        val tracker = FeedbackTracker(signals::add)
        val selected = json(
            """{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"questions":[],"diagnostics":[],"responseOutcome":{"id":"old","status":"finished"}}}""",
        )
        tracker.receive(selected)
        signals.clear()
        tracker.disconnect()
        tracker.receive(
            json(
                """{"type":"conversation-event","sessionId":"two","event":{"type":"agent_settled"}}""",
            ),
        )
        tracker.receive(
            json(
                """{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"questions":[],"diagnostics":[],"responseOutcome":{"id":"new","status":"finished"}}}""",
            ),
        )
        assertTrue(signals.isEmpty())
        tracker.receive(
            json(
                """{"type":"conversation-event","sessionId":"one","event":{"type":"agent_settled"}}""",
            ),
        )
        tracker.receive(
            json(
                """{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"questions":[],"diagnostics":[],"responseOutcome":{"id":"latest","status":"finished"}}}""",
            ),
        )
        assertEquals(listOf(FeedbackKind.Completion), signals.map(FeedbackEvent::kind))
    }

    @Test
    fun `initial outcome is baseline and background input remains actionable`() {
        val signals = mutableListOf<FeedbackEvent>()
        val tracker = FeedbackTracker(signals::add)
        tracker.receive(
            json(
                """{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"questions":[],"diagnostics":[],"responseOutcome":{"id":"old","status":"finished"}},"background":[{"sessionId":"two","idle":true,"inputs":[{"id":"request","method":"input"}],"questions":[],"diagnostics":[]}]}""",
            ),
        )
        assertEquals(listOf(FeedbackKind.Input), signals.map(FeedbackEvent::kind))
    }

    @Test
    fun `pending switch preserves selected feedback without repeating background feedback`() {
        val signals = mutableListOf<FeedbackEvent>()
        val tracker = FeedbackTracker(signals::add)
        tracker.receive(json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"diagnostics":[]}}"""))
        tracker.receiveUnselected(json(
            """{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[{"id":"a","method":"input"}],"diagnostics":[{"type":"error","message":"A failed"}]},"background":[{"sessionId":"two","inputs":[{"id":"b","method":"input"}],"diagnostics":[{"type":"error","message":"B failed"}]}]}""",
        ))
        tracker.receive(json(
            """{"type":"conversation-state","session":{"sessionId":"two","idle":true,"inputs":[{"id":"b","method":"input"}],"diagnostics":[{"type":"error","message":"B failed"}]}}""",
        ))
        assertEquals(
            listOf(
                FeedbackKind.Input to "one",
                FeedbackKind.Error to "one",
                FeedbackKind.Input to "two",
                FeedbackKind.Error to "two",
            ),
            signals.map { it.kind to it.sessionId },
        )
    }

    @Test
    fun `first observed settlement produces outcome feedback once`() {
        for ((status, kind) in listOf(
            "finished" to FeedbackKind.Completion,
            "stopped" to FeedbackKind.Stopped,
            "failed" to FeedbackKind.Error,
        )) {
            val signals = mutableListOf<FeedbackEvent>()
            val tracker = FeedbackTracker(signals::add)
            tracker.receive(json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"diagnostics":[]}}"""))
            tracker.receive(json("""{"type":"conversation-event","sessionId":"one","event":{"type":"agent_settled"}}"""))
            val outcome = json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"diagnostics":[],"responseOutcome":{"id":"first","status":"$status"}}}""")
            tracker.receiveUnselected(outcome)
            tracker.receiveUnselected(outcome)
            assertEquals(listOf(kind), signals.map(FeedbackEvent::kind))
        }
    }

    @Test
    fun `first observed background settlement produces outcome feedback once`() {
        val signals = mutableListOf<FeedbackEvent>()
        val tracker = FeedbackTracker(signals::add)
        tracker.receive(json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"diagnostics":[]}}"""))
        tracker.receive(json("""{"type":"conversation-event","sessionId":"two","event":{"type":"agent_settled"}}"""))
        val outcome = json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"diagnostics":[]},"background":[{"sessionId":"two","responseOutcome":{"id":"first","status":"finished"}}]}""")
        tracker.receive(outcome)
        tracker.receive(outcome)
        assertEquals(listOf(FeedbackKind.Completion), signals.map(FeedbackEvent::kind))
    }

    @Test
    fun `pending switch preserves selected outcome feedback`() {
        val signals = mutableListOf<FeedbackEvent>()
        val tracker = FeedbackTracker(signals::add)
        tracker.receive(json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"diagnostics":[],"responseOutcome":{"id":"old","status":"finished"}}}"""))
        tracker.receive(json("""{"type":"conversation-event","sessionId":"one","event":{"type":"agent_settled"}}"""))
        tracker.receiveUnselected(json("""{"type":"conversation-state","session":{"sessionId":"one","idle":true,"inputs":[],"diagnostics":[],"responseOutcome":{"id":"new","status":"finished"}}}"""))
        assertEquals(listOf(FeedbackKind.Completion), signals.map(FeedbackEvent::kind))
    }

    private fun json(value: String) = Json.parseToJsonElement(value).jsonObject
}

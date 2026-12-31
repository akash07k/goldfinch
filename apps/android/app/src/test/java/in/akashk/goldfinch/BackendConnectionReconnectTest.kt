package `in`.akashk.goldfinch

import `in`.akashk.goldfinch.BackendConnectionTestFixtures.discovery
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.json
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.stream

import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BackendConnectionReconnectTest {
    @Test
    fun `null selection acknowledgement does not clear an existing warning`() = runBlocking {
        val released = CompletableDeferred<Unit>()
        val opens = AtomicInteger()
        val server = MockWebServer()
        val marker = """event: conversation-state
data: {"type":"conversation-state","selectionId":"2","session":null}

"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                    extraEvents = ":" + " ".repeat(8_192) + "\n\n" + marker,
                )
                request.path == "/api/conversation/open" ->
                    if (opens.incrementAndGet() == 1) json("""{"error":{"message":"open failed"}}""", 422)
                    else json("""{"sessionId":"three"}""", 202)
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
            connection.open(ConversationTarget("/project", "/two", "two"))
            withTimeout(10_000) { connection.state.first { it.sessionStatus == "Selection uncertain" } }
            connection.open(ConversationTarget("/project", "/three", "three"))
            val canceled = withTimeout(10_000) {
                connection.state.first { it.sessionId == null && it.awaitingSelectionId == null }
            }
            assertEquals(SELECTION_UNCERTAIN, canceled.selectionWarning)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `automatic restoration does not acknowledge an interrupted switch`() = runBlocking {
        val claims = AtomicInteger()
        val opens = AtomicInteger()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        val marker = """event: conversation-state
data: {"type":"conversation-state","selectionId":"2","session":{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready","idle":true,"entries":[]}}

"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") ->
                    if (claims.get() == 1) stream(
                        discovery, keepOpen = false, padding = 8_192,
                        session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                    ) else stream(
                        discovery, keepOpen = true,
                        extraEvents = ":" + " ".repeat(8_192) + "\n\n" + marker,
                    )
                request.path == "/api/conversation/open" ->
                    json("""{"sessionId":"${if (opens.incrementAndGet() == 1) "two" else "one"}"}""", 202)
                request.path == "/api/controller/release" -> {
                    if (claims.get() >= 2) released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
            connection.open(ConversationTarget("/project", "/two", "two"))
            val restored = withTimeout(20_000) {
                connection.state.first { opens.get() >= 2 && it.sessionId == "one" && it.conversationSynced }
            }
            assertEquals(SELECTION_UNCERTAIN, restored.selectionWarning)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `feedback caches do not cross backend endpoints`() = runBlocking {
        val firstError = CompletableDeferred<Unit>()
        val secondError = CompletableDeferred<Unit>()
        val released = CompletableDeferred<Unit>()
        val count = AtomicInteger()
        val first = MockWebServer()
        val second = MockWebServer()
        for (server in listOf(first, second)) {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.path == "/api/controller" -> json("""{"id":"lease"}""")
                    request.path!!.startsWith("/api/events?") -> stream(
                        discovery, keepOpen = true,
                        session = """{"sessionId":"same","cwd":"/project","status":"ready","diagnostics":[{"type":"error","message":"Same failure"}]}""",
                    )
                    request.path == "/api/controller/release" -> {
                        if (server === second) released.complete(Unit)
                        json("""{"ok":true}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            server.start()
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient(), onFeedback = {
            if (it.kind == FeedbackKind.Error && it.message == "Same failure") {
                if (count.incrementAndGet() == 1) firstError.complete(Unit) else secondError.complete(Unit)
            }
        })
        try {
            connection.connect(first.url("/").toString(), null)
            withTimeout(10_000) { firstError.await() }
            connection.connect(second.url("/").toString(), null)
            withTimeout(10_000) { secondError.await() }
            assertEquals(2, count.get())
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            first.shutdown()
            second.shutdown()
        }
    }

    @Test
    fun `discovery does not hide an uncertain switch`() = runBlocking {
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        val refresh = """event: session-discovery
data: {"type":"session-discovery","directories":[{"cwd":"/refreshed","sessions":[]}],"errors":[]}

"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                    extraEvents = ":" + " ".repeat(8_192) + "\n\n" + refresh,
                )
                request.path == "/api/conversation/open" -> json("""{"error":{"message":"open failed"}}""", 422)
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
            connection.open(ConversationTarget("/project", "/two", "two"))
            withTimeout(10_000) { connection.state.first { it.sessionStatus == "Selection uncertain" } }
            val refreshed = withTimeout(10_000) { connection.state.first { it.directories.any { it.cwd == "/refreshed" } } }
            assertEquals(SELECTION_UNCERTAIN, refreshed.selectionWarning)
            assertEquals("open failed", refreshed.error)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `interrupted switch remains visible after reconnect`() = runBlocking {
        val claims = AtomicInteger()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = claims.get() >= 2, padding = 8_192,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                )
                request.path == "/api/conversation/open" -> json("""{"sessionId":"two"}""", 202)
                    .setBodyDelay(10, TimeUnit.SECONDS)
                request.path == "/api/controller/release" -> {
                    if (claims.get() >= 2) released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
            connection.open(ConversationTarget("/project", "/two", "two"))
            val reconnected = withTimeout(15_000) {
                connection.state.first { claims.get() >= 2 && it.connected && it.conversationSynced }
            }
            assertEquals(SELECTION_UNCERTAIN, reconnected.selectionWarning)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `retry ignores an earlier selection acknowledgement`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val opens = AtomicInteger()
        val server = MockWebServer()
        val pause = ":" + " ".repeat(8_192) + "\n\n"
        fun snapshot(id: String, request: String) = """event: conversation-state
data: {"type":"conversation-state","selectionId":"$request","session":{"sessionId":"$id","status":"ready","idle":true,"entries":[]}}

"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                    extraEvents = pause + snapshot("two", "1") + pause + snapshot("three", "2"),
                )
                request.path == "/api/conversation/open" ->
                    if (opens.incrementAndGet() == 1) json("""{"error":{"message":"open failed"}}""", 422)
                    else json("""{"sessionId":"three"}""", 202)
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
            connection.open(ConversationTarget("/project", "/two", "two"))
            val failed = withTimeout(10_000) { connection.state.first { it.sessionStatus == "Selection uncertain" } }
            assertEquals(SELECTION_UNCERTAIN, failed.selectionWarning)
            connection.open(ConversationTarget("/project", "/three", "three"))
            withTimeout(10_000) { connection.state.first { it.sessionId == "three" && !it.conversationSynced } }
            assertEquals(null, withTimeoutOrNull(1_500) { connection.state.first { it.sessionId == "two" } })
            val confirmed = withTimeout(10_000) { connection.state.first { it.sessionId == "three" && it.conversationSynced } }
            assertEquals(null, confirmed.selectionWarning)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `canceled startup is not revived by a late open response`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val selected = CompletableDeferred<ConversationTarget>()
        val server = MockWebServer()
        val events = ":" + " ".repeat(8_192) + "\n\n" +
            """event: conversation-state
data: {"type":"conversation-state","selectionId":"1","session":{"sessionId":"two","cwd":"/project","sessionFile":"/two","status":"starting","idle":true,"entries":[]}}

event: conversation-state
data: {"type":"conversation-state","session":null}

"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                    extraEvents = events,
                )
                request.path == "/api/conversation/open" -> json("""{"sessionId":"two"}""", 202)
                    .setBodyDelay(4, TimeUnit.SECONDS)
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient(), onSelected = { _, target ->
            if (target.sessionId == "two") selected.complete(target)
        })
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
            connection.open(ConversationTarget("/project", "/two", "two"))
            withTimeout(10_000) { selected.await() }
            withTimeout(10_000) { connection.state.first { it.sessionId == null && it.awaitingSelectionId == null } }
            delay(4_500)
            assertEquals(null, connection.state.value.sessionId)
            assertEquals(null, connection.state.value.awaitingSelectionId)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `queued old snapshots do not undo a successful session switch`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val backgroundInput = CompletableDeferred<FeedbackEvent>()
        val backgroundError = CompletableDeferred<FeedbackEvent>()
        val server = MockWebServer()
        fun snapshot(id: String, background: String = "[]", selectionId: String? = null) = "event: conversation-state\ndata: " +
            """{"type":"conversation-state","session":{"sessionId":"$id","status":"ready","idle":true,"entries":[]},"background":$background${selectionId?.let { ""","selectionId":"$it"""" }.orEmpty()}}""" + "\n\n"
        val transientInput = """[{"sessionId":"background","inputs":[{"id":"request","method":"input"}],"questions":[],"diagnostics":[{"type":"error","message":"Background failure"}]}]"""
        val pause = ":" + " ".repeat(8_192) + "\n\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                    extraEvents = pause + snapshot("one", transientInput) + pause + snapshot("two", selectionId = "1"),
                )
                request.path == "/api/conversation/open" -> json("""{"sessionId":"two"}""")
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient(), onFeedback = {
            if (it.kind == FeedbackKind.Input && it.sessionId == "background") backgroundInput.complete(it)
            if (it.kind == FeedbackKind.Error && it.sessionId == "background") backgroundError.complete(it)
        })
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
            connection.open(ConversationTarget("/project", "/two", "two"))
            withTimeout(10_000) { connection.state.first { it.sessionId == "two" && !it.conversationSynced } }
            val reverted = withTimeoutOrNull(1_500) { connection.state.first { it.sessionId == "one" } }
            assertEquals(null, reverted)
            withTimeout(10_000) { backgroundInput.await() }
            assertEquals("Background failure", withTimeout(10_000) { backgroundError.await() }.message)
            withTimeout(10_000) { connection.state.first { it.sessionId == "two" && it.conversationSynced } }
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `reacquires a controller after the event stream closes`(): Unit = runBlocking {
        val claims = AtomicInteger()
        val releases = AtomicInteger()
        val secondReleased = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = request.path!!.contains("controller=lease2"),
                )
                request.path == "/api/controller/release" -> {
                    if (releases.incrementAndGet() == 2) secondReleased.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient()) {}
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(15_000) { connection.state.first { claims.get() >= 2 && it.connected } }
            assertEquals(2, claims.get())
            assertEquals(1, releases.get())
        } finally {
            connection.disconnect()
            withTimeout(10_000) { secondReleased.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `reconnection does not allow actions until a fresh session snapshot arrives`(): Unit = runBlocking {
        val claims = AtomicInteger()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        val session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") -> {
                    if (claims.get() == 1) stream(discovery, keepOpen = false, padding = 8_192, session = session)
                    else {
                        val foundation = """event: foundation-state
data: {"type":"foundation-state","appVersion":"1","settings":{}}

""".trimIndent() + "\n\n"
                        val snapshot = """event: conversation-state
data: {"type":"conversation-state","session":{"sessionId":"one","status":"ready","idle":true,"entries":[]}}

""".trimIndent() + "\n\n"
                        MockResponse().setHeader("Content-Type", "text/event-stream")
                            .setBody(foundation + ":" + " ".repeat(8_192) + "\n\n" + snapshot + ":" + " ".repeat(1_000_000))
                            .throttleBody(1024, 100, TimeUnit.MILLISECONDS)
                    }
                }
                request.path == "/api/controller/release" -> {
                    if (claims.get() >= 2) released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient()) {}
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.conversationSynced } }
            val waiting = withTimeout(15_000) {
                connection.state.first { claims.get() >= 2 && it.connected && !it.conversationSynced }
            }
            assertEquals("one", waiting.sessionId)
            val owner = ConversationOwner(server.url("/").toString().trimEnd('/'), "one")
            assertThrows(IllegalStateException::class.java) {
                runBlocking { connection.send(owner, "message", SendMode.Steer) }
            }
            withTimeout(10_000) { connection.state.first { it.conversationSynced } }
        } finally {
            connection.disconnect()
            if (claims.get() >= 2) withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `refresh reconnects the selected conversation only`() = runBlocking {
        val claims = AtomicInteger()
        val releases = AtomicInteger()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        fun tool(session: String) = """event: conversation-event
data: {"type":"conversation-event","sessionId":"$session","event":{"type":"tool_execution_start","toolCallId":"tool"}}

"""
        fun snapshot(session: String) = """event: conversation-state
data: {"type":"conversation-state","session":{"sessionId":"$session","status":"ready","idle":true,"entries":[]}}

"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                    extraEvents = when (claims.get()) {
                        1 -> tool("one")
                        3 -> tool("other") + tool("one") + tool("one")
                        4 -> tool("one") + snapshot("two") + tool("two") + snapshot("one")
                        5 -> snapshot("two") + tool("two") + snapshot("one")
                        else -> ""
                    },
                )
                request.path == "/api/controller/release" -> {
                    if (releases.incrementAndGet() >= 5) released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient()) {}
        try {
            connection.connect(server.url("/").toString(), null)
            val owner = ConversationOwner(server.url("/").toString().trimEnd('/'), "one")
            val otherOwner = owner.copy(sessionId = "two")
            val initial = withTimeout(10_000) {
                connection.state.first { it.conversationSynced && it.transcriptActivity.toolEvents[owner] == 1L }
            }
            val follow = TranscriptFollow()
            assertEquals(TranscriptActivity.None, follow.observe(initial.conversation!!.transcript, true, initial.transcriptActivity))
            follow.pause()
            connection.refresh(owner.copy(sessionId = "other"))
            assertEquals(1, claims.get())
            connection.reloadTranscript(owner)
            val reloaded = withTimeout(10_000) {
                connection.state.first { claims.get() >= 2 && it.conversationSynced }
            }
            assertTrue(reloaded.conversation!!.transcript.tools.isEmpty())
            assertEquals(TranscriptActivity.Uncertain, follow.observe(reloaded.conversation.transcript, true, reloaded.transcriptActivity))
            connection.refresh(owner)
            val event = withTimeout(10_000) {
                connection.state.first { claims.get() >= 3 && it.transcriptActivity.toolEvents[owner] == 3L }
            }
            assertEquals(TranscriptActivity.New, follow.observe(event.conversation!!.transcript, true, event.transcriptActivity))
            follow.resume()
            assertEquals(TranscriptActivity.None, follow.observe(event.conversation.transcript, true, event.transcriptActivity))
            follow.pause()
            connection.refresh(owner)
            val switched = withTimeout(10_000) {
                connection.state.first {
                    claims.get() >= 4 && it.sessionId == "one" &&
                        it.transcriptActivity.toolEvents[owner] == 4L &&
                        it.transcriptActivity.toolEvents[otherOwner] == 1L
                }
            }
            assertEquals(TranscriptActivity.New, follow.observe(switched.conversation!!.transcript, true, switched.transcriptActivity))
            follow.resume()
            follow.observe(switched.conversation.transcript, true, switched.transcriptActivity)
            follow.pause()
            connection.refresh(owner)
            val otherEvent = withTimeout(10_000) {
                connection.state.first {
                    claims.get() >= 5 && it.sessionId == "one" && it.transcriptActivity.toolEvents[otherOwner] == 2L
                }
            }
            assertEquals(TranscriptActivity.Uncertain, follow.observe(otherEvent.conversation!!.transcript, true, otherEvent.transcriptActivity))
        } finally {
            connection.disconnect()
            if (claims.get() >= 5) withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

}

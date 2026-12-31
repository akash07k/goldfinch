package `in`.akashk.goldfinch

import `in`.akashk.goldfinch.BackendConnectionTestFixtures.discovery
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.json
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.stream

import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BackendConnectionSelectionTest {
    @Test
    fun `creates a session with the selected backend directory`(): Unit = runBlocking {
        val opened = CompletableDeferred<RecordedRequest>()
        val selected = CompletableDeferred<ConversationTarget>()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    extraEvents = ":" + " ".repeat(8_192) + "\n\n" +
                        """event: conversation-state
data: {"type":"conversation-state","selectionId":"1","session":{"sessionId":"new","cwd":"/project","status":"ready","idle":true,"entries":[]}}

""",
                )
                request.path == "/api/conversation/open" -> {
                    opened.complete(request)
                    json("""{"sessionId":"new"}""", 202)
                }
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(
            scope,
            OkHttpClient(),
            onSelected = selected::complete,
        )
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.directories.isNotEmpty() } }
            connection.open(ConversationTarget("/project"))
            val request = withTimeout(10_000) { opened.await() }
            assertEquals("lease", request.getHeader("x-goldfinch-controller"))
            assertEquals("""{"cwd":"/project","selectionId":"1"}""", request.body.readUtf8())
            withTimeout(10_000) {
                connection.state.first { it.sessionId == "new" && it.conversationSynced }
            }
            assertEquals(ConversationTarget("/project", null, "new"), withTimeout(10_000) { selected.await() })
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `restores an available saved session using its controller`(): Unit = runBlocking {
        val opened = CompletableDeferred<RecordedRequest>()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(discovery, keepOpen = true)
                request.path == "/api/conversation/open" -> {
                    opened.complete(request)
                    json("""{"sessionId":"one"}""", 202)
                }
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient()) {}
        try {
            connection.connect(server.url("/").toString(), ConversationTarget("/project", "/one"))
            val request = withTimeout(10_000) { opened.await() }
            assertEquals("lease", request.getHeader("x-goldfinch-controller"))
            assertEquals("""{"cwd":"/project","sessionFile":"/one","selectionId":"1"}""", request.body.readUtf8())
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" } }
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `tool settlement indicates activity while reading older history`() = toolResetIndicatesActivity("agent_settled")

    @Test
    fun `a new agent run clearing a tool indicates activity while reading older history`() = toolResetIndicatesActivity("agent_start")

    private fun toolResetIndicatesActivity(eventType: String) = runBlocking {
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        val events = """event: conversation-event
data: {"type":"conversation-event","sessionId":"one","event":{"type":"tool_execution_start","toolCallId":"tool"}}

""" + ":" + " ".repeat(32_768) + """

event: conversation-event
data: {"type":"conversation-event","sessionId":"one","event":{"type":"$eventType"}}

"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","status":"ready"}""",
                    extraEvents = events,
                )
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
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
            val running = withTimeout(10_000) {
                connection.state.first { it.conversation?.transcript?.tools?.get("tool") == ToolStatus.Running }
            }
            val follow = TranscriptFollow()
            follow.observe(running.conversation!!.transcript, true, running.transcriptActivity)
            follow.pause()
            val reset = withTimeout(10_000) {
                connection.state.first {
                    it.conversation?.transcript?.tools?.isEmpty() == true &&
                        it.transcriptActivity.toolEvents[running.transcriptActivity.owner] == 2L
                }
            }
            assertEquals(TranscriptActivity.New, follow.observe(reset.conversation!!.transcript, true, reset.transcriptActivity))
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `reopens the saved session when the backend loses it on reconnect`(): Unit = runBlocking {
        val claims = AtomicInteger()
        val opens = AtomicInteger()
        val reopened = CompletableDeferred<RecordedRequest>()
        val reconnected = CompletableDeferred<Unit>()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") -> {
                    if (claims.get() >= 2) reconnected.complete(Unit)
                    stream(discovery, keepOpen = claims.get() >= 2, padding = 8_192)
                }
                request.path == "/api/conversation/open" -> {
                    if (opens.incrementAndGet() == 2) reopened.complete(request)
                    json("""{"sessionId":"one"}""", 202)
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
            connection.connect(server.url("/").toString(), ConversationTarget("/project", "/one"))
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" } }
            val request = withTimeout(15_000) { reopened.await() }
            assertEquals("lease2", request.getHeader("x-goldfinch-controller"))
            assertEquals("""{"cwd":"/project","sessionFile":"/one","selectionId":"2"}""", request.body.readUtf8())
        } finally {
            connection.disconnect()
            try {
                if (reconnected.isCompleted) withTimeout(10_000) { released.await() }
            } finally {
                scope.cancel()
                server.shutdown()
            }
        }
    }

    @Test
    fun `keeps a retained session on reconnect without reopening it`(): Unit = runBlocking {
        val claims = AtomicInteger()
        val opens = AtomicInteger()
        val resumed = CompletableDeferred<RecordedRequest>()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") -> {
                    if (claims.get() >= 2) {
                        resumed.complete(request)
                        stream(
                            discovery.replace("Hello", "Refreshed"),
                            keepOpen = true,
                            session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                        )
                    } else stream(discovery, keepOpen = false, padding = 8_192)
                }
                request.path == "/api/conversation/open" -> {
                    opens.incrementAndGet()
                    json("""{"sessionId":"one"}""", 202)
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
            connection.connect(server.url("/").toString(), ConversationTarget("/project", "/one"))
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" } }
            val request = withTimeout(15_000) { resumed.await() }
            assertEquals("one", request.requestUrl!!.queryParameter("session"))
            withTimeout(10_000) {
                connection.state.first {
                    it.sessionStatus == "ready" &&
                        it.directories.firstOrNull()?.sessions?.firstOrNull()?.title == "Refreshed"
                }
            }
            assertEquals(1, opens.get())
        } finally {
            connection.disconnect()
            if (resumed.isCompleted) withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

}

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
    fun `uncertain send refresh does not interrupt an in progress selection`(): Unit = runBlocking {
        val promptEntered = CompletableDeferred<Unit>()
        val openEntered = CompletableDeferred<Unit>()
        val refreshFinished = CompletableDeferred<Unit>()
        val releasePrompt = CountDownLatch(1)
        val releaseOpen = CountDownLatch(1)
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                )
                request.path == "/api/conversation/prompt" -> {
                    promptEntered.complete(Unit)
                    check(releasePrompt.await(10, TimeUnit.SECONDS))
                    json("""{"ok":true}""")
                }
                request.path == "/api/conversation/open" -> {
                    openEntered.complete(Unit)
                    check(releaseOpen.await(10, TimeUnit.SECONDS))
                    json("""{"sessionId":"two"}""", 202)
                }
                request.path == "/api/controller/release" -> json("""{"ok":true}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        val owner = ConversationOwner(server.url("/").toString().trimEnd('/'), "one")
        try {
            connection.connect(owner.endpoint, null)
            withTimeout(10_000) { connection.state.first { it.conversationSynced && it.sessionId == "one" } }
            val send = async {
                try {
                    connection.send(owner, "/fixture-input", SendMode.Steer)
                } catch (_: IOException) {
                    connection.refresh(owner)
                    refreshFinished.complete(Unit)
                }
            }
            withTimeout(10_000) { promptEntered.await() }
            connection.open(ConversationTarget("/project", "/two"))
            withTimeout(10_000) { openEntered.await() }
            withTimeout(10_000) { refreshFinished.await() }
            assertTrue(connection.state.value.connected)
            assertEquals("1", connection.state.value.awaitingSelectionId)
            releaseOpen.countDown()
            withTimeout(10_000) { connection.state.first { it.sessionId == "two" } }
            send.await()
        } finally {
            releaseOpen.countDown()
            releasePrompt.countDown()
            connection.disconnect()
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `uncertain send refresh handles rejected and uncertain selections`() {
        checkSelectionFailureRecovery(definitelyRejected = true)
        checkSelectionFailureRecovery(definitelyRejected = false)
    }

    private fun checkSelectionFailureRecovery(definitelyRejected: Boolean): Unit = runBlocking {
        val claims = AtomicInteger()
        val promptEntered = CompletableDeferred<Unit>()
        val openEntered = CompletableDeferred<Unit>()
        val refreshFinished = CompletableDeferred<Unit>()
        val releasePrompt = CountDownLatch(1)
        val releaseOpen = CountDownLatch(1)
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                )
                request.path == "/api/conversation/prompt" -> {
                    promptEntered.complete(Unit)
                    check(releasePrompt.await(10, TimeUnit.SECONDS))
                    json("""{"ok":true}""")
                }
                request.path == "/api/conversation/open" -> {
                    openEntered.complete(Unit)
                    check(releaseOpen.await(10, TimeUnit.SECONDS))
                    if (definitelyRejected) {
                        json("""{"error":{"code":"invalid-request","message":"Open failed"}}""", 400)
                    } else {
                        json("""{"error":{"code":"conversation-open-failed","message":"Open failed"}}""", 422)
                    }
                }
                request.path == "/api/controller/release" -> json("""{"ok":true}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        val owner = ConversationOwner(server.url("/").toString().trimEnd('/'), "one")
        try {
            connection.connect(owner.endpoint, null)
            withTimeout(10_000) { connection.state.first { it.conversationSynced && it.sessionId == "one" } }
            val send = async {
                try {
                    connection.send(owner, "/fixture-input", SendMode.Steer)
                } catch (_: IOException) {
                    connection.refresh(owner)
                    refreshFinished.complete(Unit)
                }
            }
            withTimeout(10_000) { promptEntered.await() }
            connection.open(ConversationTarget("/project", "/two"))
            withTimeout(10_000) { openEntered.await() }
            withTimeout(10_000) { refreshFinished.await() }
            releaseOpen.countDown()
            if (definitelyRejected) {
                val recovered = withTimeout(10_000) {
                    connection.state.first { claims.get() >= 2 && it.sessionId == "one" && it.conversationSynced }
                }
                assertEquals("Open failed", recovered.error)
            } else {
                val uncertain = withTimeout(10_000) { connection.state.first { it.error == "Open failed" } }
                assertEquals(SELECTION_UNCERTAIN, uncertain.selectionWarning)
                assertEquals("1", uncertain.awaitingSelectionId)
                assertTrue(uncertain.connected)
                assertEquals(1, claims.get())
            }
            send.await()
        } finally {
            releaseOpen.countDown()
            releasePrompt.countDown()
            connection.disconnect()
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `shared question context preference follows foundation events`() = runBlocking {
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    extraEvents = """event: foundation-state
data: {"type":"foundation-state","appVersion":"updated","settings":{"composer":{"questionContextExpanded":false}}}

""",
                )
                request.path == "/api/controller/release" -> json("""{"ok":true}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        try {
            connection.connect(server.url("/").toString(), null)
            val updated = withTimeout(10_000) {
                connection.state.first { it.backendIdentity.appVersion == "updated" }
            }
            assertEquals(false, updated.questionContextExpanded)
        } finally {
            connection.disconnect()
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `only definite pre-handler selection failures clear the pending switch`() = runBlocking {
        val cases = listOf(
            Triple(409, "controller-expired", true),
            Triple(400, "invalid-request", true),
            Triple(422, "conversation-open-failed", false),
            Triple(409, "other", false),
        )
        for ((status, code, rejected) in cases) {
            val server = MockWebServer()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.path == "/api/controller" -> json("""{"id":"lease"}""")
                    request.path!!.startsWith("/api/events?") -> stream(discovery, keepOpen = true)
                    request.path == "/api/conversation/open" ->
                        json("""{"error":{"code":"$code","message":"Open failed"}}""", status)
                    request.path == "/api/controller/release" -> json("""{"ok":true}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
            server.start()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val connection = BackendConnection(scope, OkHttpClient())
            try {
                connection.connect(server.url("/").toString(), null)
                withTimeout(10_000) { connection.state.first { it.directories.isNotEmpty() } }
                connection.open(ConversationTarget("/project"))
                val state = withTimeout(10_000) {
                    connection.state.first { it.error == "Open failed" }
                }
                assertEquals(if (rejected) null else SELECTION_UNCERTAIN, state.selectionWarning)
                assertEquals(if (rejected) null else "1", state.awaitingSelectionId)
                assertEquals(if (rejected) "Selection not started" else "Selection uncertain", state.sessionStatus)
                assertTrue(!state.conversationSynced)
            } finally {
                connection.disconnect()
                scope.cancel()
                server.shutdown()
            }
        }
    }

    @Test
    fun `reports a connected backend only after its foundation is accepted`() = runBlocking {
        val failed = MockWebServer()
        val successful = MockWebServer()
        val connected = CompletableDeferred<String>()
        failed.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                json("""{"error":{"message":"unavailable"}}""", 503)
        }
        successful.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(discovery, keepOpen = true)
                request.path == "/api/controller/release" -> json("""{"ok":true}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        failed.start()
        successful.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient(), onConnected = connected::complete)
        try {
            connection.connect(failed.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.error == "unavailable" } }
            assertTrue(!connected.isCompleted)
            connection.connect(successful.url("/").toString(), null)
            assertEquals(successful.url("/").toString().trimEnd('/'), withTimeout(10_000) { connected.await() })
        } finally {
            connection.disconnect()
            scope.cancel()
            failed.shutdown()
            successful.shutdown()
        }
    }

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
            onSelected = { _, target -> selected.complete(target) },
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
    fun `restores a new connection after an earlier open finishes`(): Unit = runBlocking {
        val firstOpen = CompletableDeferred<Unit>()
        val secondOpen = CompletableDeferred<RecordedRequest>()
        val releaseFirstOpen = CountDownLatch(1)
        val first = MockWebServer()
        val second = MockWebServer()
        first.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"first"}""")
                request.path!!.startsWith("/api/events?") -> stream(discovery, keepOpen = true)
                request.path == "/api/conversation/open" -> {
                    firstOpen.complete(Unit)
                    check(releaseFirstOpen.await(30, TimeUnit.SECONDS))
                    json("""{"sessionId":"one"}""", 202)
                }
                request.path == "/api/controller/release" -> json("""{"ok":true}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        second.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"second"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    extraEvents = """event: foundation-state
data: {"type":"foundation-state","appVersion":"after-discovery","settings":{}}

""",
                )
                request.path == "/api/conversation/open" -> {
                    secondOpen.complete(request)
                    json("""{"sessionId":"one"}""", 202)
                }
                request.path == "/api/controller/release" -> json("""{"ok":true}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        first.start()
        second.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient())
        val target = ConversationTarget("/project", "/one")
        try {
            connection.connect(first.url("/").toString(), target)
            withTimeout(10_000) { firstOpen.await() }
            val endpoint = second.url("/").toString().trimEnd('/')
            connection.connect(endpoint, target)
            withTimeout(10_000) {
                connection.state.first {
                    it.endpoint == endpoint && it.backendIdentity.appVersion == "after-discovery"
                }
            }
            assertTrue(!secondOpen.isCompleted)
            releaseFirstOpen.countDown()
            val request = withTimeout(5_000) { secondOpen.await() }
            assertEquals("second", request.getHeader("x-goldfinch-controller"))
            assertEquals("""{"cwd":"/project","sessionFile":"/one","selectionId":"2"}""", request.body.readUtf8())
        } finally {
            releaseFirstOpen.countDown()
            connection.disconnect()
            scope.cancel()
            first.shutdown()
            second.shutdown()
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

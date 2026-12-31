package `in`.akashk.goldfinch

import `in`.akashk.goldfinch.BackendConnectionTestFixtures.discovery
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.json
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.stream
import java.util.concurrent.TimeUnit
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackendConnectionRuntimeTest {
    @Test
    fun `endpoint change preserves an unresolved selection warning`() = runBlocking {
        val first = MockWebServer()
        val second = MockWebServer()
        val saved = AtomicBoolean(false)
        val marker = """event: conversation-state
data: {"type":"conversation-state","selectionId":"1","session":{"sessionId":"two","status":"ready","idle":true,"entries":[]}}

"""
        for (server in listOf(first, second)) {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.path == "/api/controller" -> json("""{"id":"lease"}""")
                    request.path!!.startsWith("/api/events?") -> stream(
                        discovery, keepOpen = true,
                        extraEvents = if (server === second) ":" + " ".repeat(8_192) + "\n\n" + marker else "",
                    )
                    request.path == "/api/conversation/open" ->
                        if (server === first) json("""{"error":{"message":"open failed"}}""", 422)
                        else json("""{"sessionId":"two"}""", 202)
                    request.path == "/api/controller/release" -> json("""{"ok":true}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
            server.start()
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient(), saveSelectionWarning = saved::set)
        var restored: BackendConnection? = null
        try {
            connection.connect(first.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.connected } }
            connection.open(ConversationTarget("/project", "/one", "one"))
            assertTrue(saved.get())
            withTimeout(10_000) { connection.state.first { it.selectionWarning != null } }
            connection.connect(second.url("/").toString(), null)
            val reconnected = withTimeout(10_000) {
                connection.state.first { it.connected && it.endpoint == second.url("/").toString().trimEnd('/') }
            }
            assertEquals(SELECTION_UNCERTAIN, reconnected.selectionWarning)
            connection.disconnect()
            restored = BackendConnection(
                scope, OkHttpClient(), initialSelectionWarning = saved.get(), saveSelectionWarning = saved::set,
            )
            assertEquals(SELECTION_UNCERTAIN, restored.state.value.selectionWarning)
            restored.connect(second.url("/").toString(), null)
            withTimeout(10_000) { restored.state.first { it.connected } }
            restored.open(ConversationTarget("/project", "/two", "two"))
            val confirmed = withTimeout(10_000) { restored.state.first { it.sessionId == "two" && it.conversationSynced } }
            assertEquals(null, confirmed.selectionWarning)
            withTimeout(10_000) { while (saved.get()) delay(10) }
        } finally {
            connection.disconnect()
            restored?.disconnect()
            scope.cancel()
            first.shutdown()
            second.shutdown()
        }
    }

    @Test
    fun `replacement connection waits for old feedback owner`() = runBlocking {
        for (disconnectFirst in listOf(false, true)) {
            val firstError = CompletableDeferred<Unit>()
            val secondError = CompletableDeferred<Unit>()
            val releaseStarted = CompletableDeferred<Unit>()
            val allowRelease = CountDownLatch(1)
            val secondClaim = CompletableDeferred<Unit>()
            val errors = AtomicInteger()
            val first = MockWebServer()
            val second = MockWebServer()
            for (server in listOf(first, second)) {
                server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse = when {
                        request.path == "/api/controller" -> {
                            if (server === second) secondClaim.complete(Unit)
                            json("""{"id":"lease"}""")
                        }
                        request.path!!.startsWith("/api/events?") -> stream(
                            discovery, keepOpen = true,
                            session = """{"sessionId":"same","cwd":"/project","status":"ready","diagnostics":[{"type":"error","message":"Same failure"}]}""",
                        )
                        request.path == "/api/controller/release" -> {
                            if (server === first) {
                                releaseStarted.complete(Unit)
                                check(allowRelease.await(10, TimeUnit.SECONDS))
                            }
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
                    if (errors.incrementAndGet() == 1) firstError.complete(Unit) else secondError.complete(Unit)
                }
            })
            try {
                connection.connect(first.url("/").toString(), null)
                withTimeout(10_000) { firstError.await() }
                if (disconnectFirst) connection.disconnect()
                else connection.connect(second.url("/").toString(), null)
                withTimeout(10_000) { releaseStarted.await() }
                connection.connect(second.url("/").toString(), null)
                assertEquals(null, withTimeoutOrNull(1_000) { secondClaim.await() })
                allowRelease.countDown()
                withTimeout(10_000) { secondError.await() }
                assertEquals(2, errors.get())
            } finally {
                allowRelease.countDown()
                connection.disconnect()
                scope.cancel()
                first.shutdown()
                second.shutdown()
            }
        }
    }

    @Test
    fun `background reduction retries against a concurrent update`() {
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            runBlocking(dispatcher) {
                val state = MutableStateFlow(ConnectionState())
                val entered = CountDownLatch(1)
                val resume = CountDownLatch(1)
                val attempts = AtomicInteger()
                val caller = Thread.currentThread().name
                var worker = ""
                val update = async {
                    state.updateOffMain {
                        if (attempts.getAndIncrement() == 0) {
                            worker = Thread.currentThread().name
                            entered.countDown()
                            check(resume.await(10, TimeUnit.SECONDS))
                        }
                        it.copy(status = "Reduced")
                    }
                }
                try {
                    assertTrue(withContext(Dispatchers.IO) { entered.await(10, TimeUnit.SECONDS) })
                    state.value = state.value.copy(error = "Concurrent update")
                    resume.countDown()
                    withTimeout(10_000) { update.await() }
                    assertNotEquals(caller, worker)
                    assertTrue(attempts.get() >= 2)
                    assertEquals("Concurrent update", state.value.error)
                    assertEquals("Reduced", state.value.status)
                } finally {
                    resume.countDown()
                }
            }
        }
    }

    @Test
    fun `cancelled background reduction does not publish`() = runBlocking {
        val state = MutableStateFlow(ConnectionState())
        val entered = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val update = async {
            state.updateOffMain {
                entered.countDown()
                check(resume.await(10, TimeUnit.SECONDS))
                it.copy(status = "Obsolete")
            }
        }
        try {
            assertTrue(withContext(Dispatchers.IO) { entered.await(10, TimeUnit.SECONDS) })
            update.cancel()
            resume.countDown()
            withTimeout(10_000) { update.join() }
            assertEquals("Disconnected", state.value.status)
        } finally {
            resume.countDown()
        }
    }

    @Test
    fun `session snapshot retries cannot undo a completed switch`() = runBlocking {
        val state = MutableStateFlow(ConnectionState(sessionId = "one"))
        val entered = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val attempts = AtomicInteger()
        val update = async {
            state.updateOffMain {
                if (attempts.getAndIncrement() == 0) {
                    entered.countDown()
                    check(resume.await(10, TimeUnit.SECONDS))
                }
                if (!it.acceptsSessionSnapshot("one")) it
                else it.copy(sessionId = "one", conversationSynced = true)
            }
        }
        try {
            assertTrue(withContext(Dispatchers.IO) { entered.await(10, TimeUnit.SECONDS) })
            state.value = state.value.copy(sessionId = "two", awaitingSelectionId = "two")
            resume.countDown()
            withTimeout(10_000) { update.await() }
            assertEquals("two", state.value.sessionId)
            assertEquals("two", state.value.awaitingSelectionId)
            assertEquals(false, state.value.conversationSynced)
        } finally {
            resume.countDown()
        }
    }

    @Test
    fun `valid and degraded runtime identity preserve the connection`() = runBlocking {
        for (runtime in listOf(
            ""","runtime":{"os":"linux","arch":"x64","bunVersion":"1.5.0"}""",
            ""","runtime":{"os":7}""",
        )) {
            val released = CompletableDeferred<Unit>()
            val server = MockWebServer()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.path == "/api/controller" -> response("""{"id":"lease"}""")
                    request.path!!.startsWith("/api/events?") -> stream(runtime)
                    request.path == "/api/controller/release" -> {
                        released.complete(Unit)
                        response("""{"ok":true}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            server.start()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val connection = BackendConnection(scope, OkHttpClient()) {}
            try {
                connection.connect(server.url("/").toString(), null)
                val state = withTimeout(3_000) { connection.state.first { it.connected } }
                assertEquals("1", state.backendIdentity.appVersion)
                assertEquals(runtime.contains("\"os\":7"), state.backendIdentity.runtimeUnavailable)
            } finally {
                connection.disconnect()
                withTimeout(10_000) { released.await() }
                scope.cancel()
                server.shutdown()
            }
        }
    }

    private fun response(body: String) = MockResponse().setBody(body)

    private fun stream(runtime: String): MockResponse {
        val events = "event: foundation-state\ndata: " +
            """{"type":"foundation-state","appVersion":"1"$runtime,"settings":{}}""" +
            "\n\nevent: conversation-state\ndata: " +
            """{"type":"conversation-state","session":null}""" +
            "\n\nevent: session-discovery\ndata: " +
            """{"type":"session-discovery","directories":[],"errors":[]}""" + "\n\n"
        return MockResponse()
            .setHeader("Content-Type", "text/event-stream")
            .setBody(events + ":" + " ".repeat(1_000_000))
            .throttleBody(1024, 100, TimeUnit.MILLISECONDS)
    }
}

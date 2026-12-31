package `in`.akashk.goldfinch

import `in`.akashk.goldfinch.BackendConnectionTestFixtures.discovery
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.json
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.stream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackendConnectionNotificationTest {
    @Test
    fun `connecting to another backend clears old notifications before it connects`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(discovery, keepOpen = true)
                request.path == "/api/notifications" -> json("""{"entries":[{"id":"n","createdAt":"2026-01-01","source":"backend","kind":"info","message":"Private to one"}]}""")
                request.path == "/api/notifications/pending" -> json("[]")
                request.path == "/api/notifications/status" -> json("""{"writeFailures":1}""")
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
            withTimeout(10_000) {
                connection.notifications.first { it.historyFresh && it.statusFresh && it.history.isNotEmpty() }
            }
            connection.connect("http://127.0.0.1:1", null)
            assertTrue(connection.notifications.value.history.isEmpty())
            assertEquals(0, connection.notifications.value.writeFailures)
            withTimeout(10_000) { released.await() }
        } finally {
            connection.disconnect()
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `initial connection refreshes all notification data`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(discovery, keepOpen = true)
                request.path == "/api/notifications" -> json("""{"entries":[]}""")
                request.path == "/api/notifications/pending" -> json("[]")
                request.path == "/api/notifications/status" -> json("""{"writeFailures":0}""")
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
            val notifications = withTimeout(10_000) {
                connection.notifications.first {
                    it.historyFresh && it.pendingFresh && it.statusFresh
                }
            }
            assertEquals("", notifications.error)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }
}

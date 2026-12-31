package `in`.akashk.goldfinch

import `in`.akashk.goldfinch.BackendConnectionTestFixtures.discovery
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.json
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.stream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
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

class BackendConnectionSoundTest {
    @Test
    fun `background feedback can load a sound without changing selection`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val soundRequest = CompletableDeferred<RecordedRequest>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                )
                request.path!!.startsWith("/api/settings/sound?") -> {
                    soundRequest.complete(request)
                    json("""{"data":"AQI="}""")
                }
                request.path == "/api/controller/release" -> {
                    released.complete(Unit)
                    json("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }

            @Test
            fun `sound loaded after disconnect is rejected`(): Unit = runBlocking {
                val released = CompletableDeferred<Unit>()
                val entered = CompletableDeferred<Unit>()
                val unblock = CountDownLatch(1)
                val server = MockWebServer()
                server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse = when {
                        request.path == "/api/controller" -> json("""{"id":"lease"}""")
                        request.path!!.startsWith("/api/events?") -> stream(discovery, keepOpen = true)
                        request.path!!.startsWith("/api/settings/sound?") -> {
                            entered.complete(Unit)
                            check(unblock.await(10, TimeUnit.SECONDS))
                            json("""{"data":"AQI="}""")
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
                    connection.connect(server.url("/").toString(), null)
                    withTimeout(10_000) { connection.state.first { it.connected } }
                    val sound = async { runCatching { connection.loadSound("Ocean", "input") } }
                    withTimeout(10_000) { entered.await() }
                    connection.disconnect()
                    unblock.countDown()
                    assertTrue(withTimeout(10_000) { sound.await() }.isFailure)
                } finally {
                    unblock.countDown()
                    connection.disconnect()
                    withTimeout(10_000) { released.await() }
                    scope.cancel()
                    server.shutdown()
                }
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val connection = BackendConnection(scope, OkHttpClient()) {}
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.conversation?.transcript?.sessionId == "one" } }
            val sound = connection.loadSound("Ocean", "input")
            assertEquals(listOf<Byte>(1, 2), sound.data?.toList())
            assertEquals("lease", withTimeout(10_000) { soundRequest.await() }.getHeader("x-goldfinch-controller"))
            assertEquals("one", connection.state.value.sessionId)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }
}

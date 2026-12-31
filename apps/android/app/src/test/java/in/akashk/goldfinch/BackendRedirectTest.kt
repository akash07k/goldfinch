package `in`.akashk.goldfinch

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

class BackendRedirectTest {
    @Test
    fun `event stream redirects are not followed`(): Unit = runBlocking {
        val destination = MockWebServer()
        destination.start()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> MockResponse()
                    .setResponseCode(307)
                    .setHeader("Location", destination.url("/events").toString())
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
            val failed = withTimeout(10_000) {
                connection.state.first { it.error?.contains("HTTP 307") == true }
            }
            assertTrue(failed.error?.contains("event stream failed") == true)
            assertEquals(0, destination.requestCount)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
            destination.shutdown()
        }
    }

    private fun json(body: String) = MockResponse().setResponseCode(200).setBody(body)
}

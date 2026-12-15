package `in`.akashk.goldfinch

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class BackendApiTest {
    private lateinit var server: MockWebServer
    private lateinit var api: BackendApi

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        api = BackendApi(server.url("/backend/").toString(), OkHttpClient())
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `controller and conversation requests use the backend contract`() {
        server.enqueue(MockResponse().setBody("""{"id":"lease"}"""))
        server.enqueue(MockResponse().setResponseCode(202).setBody("""{"sessionId":"session"}"""))
        assertEquals("lease", api.claimController())
        assertEquals("session", api.open("lease", ConversationTarget("/project", "/saved.jsonl")))

        assertEquals("/backend/api/controller", server.takeRequest().path)
        val open = server.takeRequest()
        assertEquals("/backend/api/conversation/open", open.path)
        assertEquals("lease", open.getHeader("x-goldfinch-controller"))
        assertEquals("""{"cwd":"/project","sessionFile":"/saved.jsonl"}""", open.body.readUtf8())
    }

    @Test
    fun `invalid endpoint and controller response are rejected`() {
        assertThrows(IllegalArgumentException::class.java) {
            BackendApi("http://user:password@example.com", OkHttpClient())
        }
        assertThrows(IllegalArgumentException::class.java) {
            BackendApi("http://example.com?token=secret", OkHttpClient())
        }
        server.enqueue(MockResponse().setBody("""{"id":""}"""))
        assertThrows(IllegalArgumentException::class.java) { api.claimController() }
        server.enqueue(MockResponse().setBody("""{"id":42}"""))
        assertThrows(IllegalArgumentException::class.java) { api.claimController() }
    }

    @Test
    fun `backend errors retain their status and message`() {
        server.enqueue(
            MockResponse().setResponseCode(409)
                .setBody("""{"error":{"code":"expired","message":"Connection expired."}}"""),
        )
        val error = assertThrows(BackendException::class.java) { api.heartbeat("lease") }
        assertEquals(409, error.status)
        assertEquals("Connection expired.", error.message)
    }
}

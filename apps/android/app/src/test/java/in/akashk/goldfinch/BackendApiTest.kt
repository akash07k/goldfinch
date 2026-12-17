package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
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

    @Test
    fun `conversation controls use the controller and queue recall contract`() {
        server.enqueue(MockResponse().setResponseCode(202).setBody("""{"ok":true}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true,"recallId":"receipt"}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true,"count":2}"""))
        server.enqueue(MockResponse().setBody("""{"status":"claimed"}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))

        api.send("lease", "session", "message", SendMode.FollowUp)
        assertEquals("receipt", api.stop("lease", "session"))
        assertEquals(2, api.recall("lease", "session"))
        assertEquals(RecallClaim.Claimed, api.claimRecall("lease", "session", "receipt", true))
        api.acknowledgeRecall("lease", "session", "receipt")

        val expected = listOf(
            "/prompt" to """{"sessionId":"session","text":"message","mode":"followUp"}""",
            "/stop" to """{"sessionId":"session"}""",
            "/recall" to """{"sessionId":"session"}""",
            "/recall/claim" to """{"sessionId":"session","id":"receipt","review":true}""",
            "/recall/acknowledge" to """{"sessionId":"session","id":"receipt"}""",
        )
        for ((path, body) in expected) {
            val request = server.takeRequest()
            assertEquals("/backend/api/conversation$path", request.path)
            assertEquals("lease", request.getHeader("x-goldfinch-controller"))
            assertEquals(body, request.body.readUtf8())
        }
    }

    @Test
    fun `a retryable server response does not resend a message`() {
        server.enqueue(
            MockResponse().setResponseCode(503).setHeader("Retry-After", "0").setBody("""{"error":{}}"""),
        )
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        val error = assertThrows(BackendException::class.java) {
            api.send("lease", "session", "message", SendMode.Steer)
        }
        assertEquals(503, error.status)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `a lost response does not resend a message`() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        assertThrows(IOException::class.java) {
            api.send("lease", "session", "message", SendMode.Steer)
        }
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `request answers use the existing backend contract`() {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        for (status in listOf("accepted", "settled", "interrupted", "unknown")) {
            server.enqueue(MockResponse().setBody("""{"status":"$status"}"""))
        }
        api.respondInput("lease", "session", "input", "answer")
        api.respondInput("lease", "session", "editor", null)
        val response = Json.parseToJsonElement(
            """{"outcome":"answered","answers":{"field":{"kind":"value","value":""}}}""",
        ).jsonObject
        val submission = QuestionSubmission("session", "question", "submission", response)
        assertEquals(QuestionResult.Accepted, api.respondQuestion("lease", submission))
        assertEquals(QuestionResult.Settled, api.respondQuestion("lease", submission))
        assertEquals(QuestionResult.Interrupted, api.respondQuestion("lease", submission))
        assertEquals(QuestionResult.Unknown, api.respondQuestion("lease", submission))

        val input = server.takeRequest()
        assertEquals("/backend/api/conversation/input", input.path)
        assertEquals("lease", input.getHeader("x-goldfinch-controller"))
        assertEquals("""{"sessionId":"session","id":"input","value":"answer"}""", input.body.readUtf8())
        assertEquals(
            """{"sessionId":"session","id":"editor","value":null}""",
            server.takeRequest().body.readUtf8(),
        )
        repeat(4) {
            val question = server.takeRequest()
            assertEquals("/backend/api/conversation/question-response", question.path)
            assertEquals("lease", question.getHeader("x-goldfinch-controller"))
            assertEquals(
                """{"sessionId":"session","id":"question","submissionId":"submission","response":{"outcome":"answered","answers":{"field":{"kind":"value","value":""}}}}""",
                question.body.readUtf8(),
            )
        }
    }

    @Test
    fun `a lost question response is not retried automatically`() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        server.enqueue(MockResponse().setBody("""{"status":"accepted"}"""))
        val response = mutableMapOf("outcome" to JsonPrimitive("declined"))
        val submission = QuestionSubmission("session", "question", "submission", JsonObject(response))
        assertThrows(IOException::class.java) { api.respondQuestion("lease", submission) }
        assertEquals(1, server.requestCount)
        response["outcome"] = JsonPrimitive("cancelled")
        assertEquals(QuestionResult.Accepted, api.respondQuestion("lease", submission))
        assertEquals(server.takeRequest().body.readUtf8(), server.takeRequest().body.readUtf8())
    }

    @Test
    fun `malformed question outcomes are rejected`() {
        server.enqueue(MockResponse().setBody("""{"status":"unexpected"}"""))
        val response = Json.parseToJsonElement("""{"outcome":"declined"}""").jsonObject
        assertThrows(IllegalArgumentException::class.java) {
            api.respondQuestion("lease", QuestionSubmission("session", "question", "submission", response))
        }
    }

    @Test
    fun `conversation controls reject malformed success responses`() {
        server.enqueue(MockResponse().setBody("""{"ok":false}"""))
        assertThrows(IllegalArgumentException::class.java) {
            api.send("lease", "session", "message", SendMode.Steer)
        }
        server.enqueue(MockResponse().setBody("""{"ok":true,"count":"2"}"""))
        assertThrows(IllegalArgumentException::class.java) { api.recall("lease", "session") }
        server.enqueue(MockResponse().setBody("""{"ok":true,"recallId":null}"""))
        assertThrows(IllegalArgumentException::class.java) { api.stop("lease", "session") }
        server.enqueue(MockResponse().setBody("""{"status":"unexpected"}"""))
        assertThrows(IllegalArgumentException::class.java) {
            api.claimRecall("lease", "session", "receipt", false)
        }
    }
}

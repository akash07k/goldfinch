package `in`.akashk.goldfinch

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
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
        assertEquals("session", api.open("lease", ConversationTarget("/project", "/saved.jsonl"), "1"))

        assertEquals("/backend/api/controller", server.takeRequest().path)
        val open = server.takeRequest()
        assertEquals("/backend/api/conversation/open", open.path)
        assertEquals("lease", open.getHeader("x-goldfinch-controller"))
        assertEquals("""{"cwd":"/project","sessionFile":"/saved.jsonl","selectionId":"1"}""", open.body.readUtf8())
    }

    @Test
    fun `prompt can await an interactive command beyond the ordinary request timeout`() = runBlocking {
        val shortTimeoutApi = BackendApi(
            server.url("/").toString(),
            OkHttpClient.Builder().callTimeout(200, TimeUnit.MILLISECONDS)
                .readTimeout(200, TimeUnit.MILLISECONDS).build(),
        )
        server.enqueue(
            MockResponse().setResponseCode(202).setBody("""{"ok":true}""")
                .setBodyDelay(500, TimeUnit.MILLISECONDS),
        )

        shortTimeoutApi.send("lease", "session", "/ask", SendMode.Steer)
        assertEquals("/api/conversation/prompt", server.takeRequest().path)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `transcript page request uses main's cursor contract`() {
        server.enqueue(MockResponse().setBody(
            """{"anchor":"leaf","entries":[{"id":"a","entry":{"type":"message"}}],"before":"previous","end":"a","hasNewer":true}""",
        ))
        val page = api.transcriptPage("lease", "session", "leaf", "boundary", 50, newer = true)
        val request = server.takeRequest()
        assertEquals("/backend/api/conversation/transcript-page", request.path)
        assertEquals("lease", request.getHeader("x-goldfinch-controller"))
        assertEquals(
            """{"sessionId":"session","anchor":"leaf","end":"boundary","limit":50,"direction":"newer"}""",
            request.body.readUtf8(),
        )
        assertEquals("a", page.entries.single().id)
        assertEquals("previous", page.before)
        assertEquals("a", page.end)
        assertEquals(true, page.hasNewer)
    }

    @Test
    fun `feedback save posts the complete accessibility object`() {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        val settings = FeedbackSettings(
            events = mapOf("thinking" to FeedbackChannel(false, true)),
            soundMuted = true,
            inputCountdown = false,
            inputWarningSeconds = listOf(30, 5),
            soundOrder = "simultaneous",
        )
        api.saveFeedback("lease", settings)
        val request = server.takeRequest()
        assertEquals("/backend/api/settings/accessibility", request.path)
        assertEquals("lease", request.getHeader("x-goldfinch-controller"))
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals(JsonPrimitive("feedback"), body["kind"])
        assertEquals(
            settings,
            parseFeedbackSettings(
                Json.parseToJsonElement("""{"feedback":${body["value"]}}""").jsonObject,
            ),
        )
    }

    @Test
    fun `feedback save explains incompatible backend preferences`() {
        server.enqueue(
            MockResponse().setResponseCode(400).setBody(
                """{"error":{"code":"invalid-request","message":"Invalid accessibility preferences"}}""",
            ),
        )
        val error = assertThrows(BackendException::class.java) {
            api.saveFeedback("lease", FeedbackSettings(soundMuted = true))
        }
        assertEquals(400, error.status)
        assertEquals(
            "The backend rejected these accessibility settings. Check that the backend matches this app version.",
            error.message,
        )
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
        assertEquals("expired", error.code)
        assertEquals("Connection expired.", error.message)
    }

    @Test
    fun `notification reads use strict history pending and status contracts`() {
        server.enqueue(
            MockResponse().setBody(
                """{"entries":[{"id":"n","createdAt":"2026-01-01","source":"backend","kind":"input","message":"Input requested","sessionId":"session"}]}""",
            ),
        )
        server.enqueue(
            MockResponse().setBody(
                """[{"id":"request","sessionId":"session","cwd":"/project","sessionFile":"/session","title":"Choose","method":"question"}]""",
            ),
        )
        server.enqueue(MockResponse().setBody("""{"writeFailures":2}"""))

        assertEquals("n", api.notifications("lease").single().id)
        assertEquals("request", api.pendingNotifications("lease").single().id)
        assertEquals(2, api.notificationWriteFailures("lease"))
        val paths = List(3) { server.takeRequest().path }
        assertEquals(
            listOf(
                "/backend/api/notifications",
                "/backend/api/notifications/pending",
                "/backend/api/notifications/status",
            ),
            paths,
        )
    }

    @Test
    fun `notification reads recover from a closed pooled connection`() {
        server.enqueue(MockResponse().setBody("""{"writeFailures":0}"""))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        server.enqueue(MockResponse().setBody("""{"writeFailures":1}"""))

        assertEquals(0, api.notificationWriteFailures("lease"))
        assertEquals(1, api.notificationWriteFailures("lease"))
    }

    @Test
    fun `notification mutations require matching acknowledgments`() {
        val draft = NotificationDraft(
            NotificationSource.Frontend,
            NotificationKind.Success,
            "Message copied.",
            "session",
        )
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"id":"saved","createdAt":"2026-01-01","source":"frontend","kind":"success","message":"Message copied.","sessionId":"session"}""",
            ),
        )
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        assertEquals("saved", api.appendNotification("lease", draft).id)
        api.removeNotification("lease", "saved")
        api.clearNotifications("lease")

        val append = server.takeRequest()
        assertEquals(
            """{"type":"append","value":{"source":"frontend","kind":"success","message":"Message copied.","sessionId":"session"}}""",
            append.body.readUtf8(),
        )
        assertEquals(
            """{"type":"remove","value":"saved"}""",
            server.takeRequest().body.readUtf8(),
        )
        assertEquals("""{"type":"clear"}""", server.takeRequest().body.readUtf8())

        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"id":"wrong","createdAt":"2026-01-01","source":"frontend","kind":"success","message":"Different"}""",
            ),
        )
        assertThrows(IllegalArgumentException::class.java) {
            api.appendNotification("lease", draft)
        }
    }

    @Test
    fun `notification responses reject extra and invalid fields`() {
        server.enqueue(MockResponse().setBody("""{"entries":[],"extra":true}"""))
        assertThrows(IllegalArgumentException::class.java) { api.notifications("lease") }
        server.enqueue(MockResponse().setBody("""[{"id":"x","sessionId":"s","cwd":"/","title":"Ask","method":"unknown"}]"""))
        assertThrows(IllegalArgumentException::class.java) { api.pendingNotifications("lease") }
        server.enqueue(MockResponse().setBody("""{"writeFailures":"2"}"""))
        assertThrows(IllegalArgumentException::class.java) { api.notificationWriteFailures("lease") }
    }

    @Test
    fun `conversation controls use the controller and queue recall contract`() {
        server.enqueue(MockResponse().setResponseCode(202).setBody("""{"ok":true}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true,"recallId":"receipt"}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true,"count":2}"""))
        server.enqueue(MockResponse().setBody("""{"status":"claimed"}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))

        runBlocking { api.send("lease", "session", "message", SendMode.FollowUp) }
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
            runBlocking { api.send("lease", "session", "message", SendMode.Steer) }
        }
        assertEquals(503, error.status)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `a lost response does not resend a message`() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        assertThrows(IOException::class.java) {
            runBlocking { api.send("lease", "session", "message", SendMode.Steer) }
        }
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `request answers use the existing backend contract`() {
        repeat(9) { server.enqueue(MockResponse().setBody("""{"ok":true}""")) }
        for (status in listOf("accepted", "settled", "interrupted", "unknown")) {
            server.enqueue(MockResponse().setBody("""{"status":"$status"}"""))
        }
        api.respondInput("lease", "session", "input", InputResponseValue.Text("answer"))
        api.respondInput("lease", "session", "editor", InputResponseValue.Cancel)
        api.respondInput("lease", "session", "select", InputResponseValue.Selection(""))
        api.respondInput("lease", "session", "confirm", InputResponseValue.Confirmation(false))
        api.respondInput(
            "lease",
            "session",
            "trust",
            InputResponseValue.ProjectTrust(ProjectTrustResponse.Trust),
        )
        api.respondInput(
            "lease",
            "session",
            "deny",
            InputResponseValue.ProjectTrust(ProjectTrustResponse.Deny),
        )
        api.respondInput(
            "lease",
            "session",
            "trust-session",
            InputResponseValue.ProjectTrust(ProjectTrustResponse.TrustSession),
        )
        api.respondInput(
            "lease",
            "session",
            "deny-session",
            InputResponseValue.ProjectTrust(ProjectTrustResponse.DenySession),
        )
        api.respondInput(
            "lease",
            "session",
            "trust-parent",
            InputResponseValue.ProjectTrust(ProjectTrustResponse.TrustParent),
        )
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
        assertEquals(
            """{"sessionId":"session","id":"select","value":""}""",
            server.takeRequest().body.readUtf8(),
        )
        assertEquals(
            """{"sessionId":"session","id":"confirm","value":false}""",
            server.takeRequest().body.readUtf8(),
        )
        assertEquals(
            """{"sessionId":"session","id":"trust","value":true}""",
            server.takeRequest().body.readUtf8(),
        )
        assertEquals(
            """{"sessionId":"session","id":"deny","value":false}""",
            server.takeRequest().body.readUtf8(),
        )
        assertEquals(
            """{"sessionId":"session","id":"trust-session","value":"trust-session"}""",
            server.takeRequest().body.readUtf8(),
        )
        assertEquals(
            """{"sessionId":"session","id":"deny-session","value":"deny-session"}""",
            server.takeRequest().body.readUtf8(),
        )
        assertEquals(
            """{"sessionId":"session","id":"trust-parent","value":"trust-parent"}""",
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
    fun `sound requests use the controller and decode backend WAV data`() {
        server.enqueue(
            MockResponse().setBody("""{"data":"AQID","warning":"fallback"}"""),
        )
        val payload = api.sound("lease", "Ocean", "tool-finish")
        assertEquals(listOf(1, 2, 3), payload.data?.map(Byte::toInt))
        assertEquals("fallback", payload.warning)
        val request = server.takeRequest()
        assertEquals("/backend/api/settings/sound?theme=Ocean&cue=tool-finish", request.path)
        assertEquals("lease", request.getHeader("x-goldfinch-controller"))
    }

    @Test
    fun `invalid sound warnings are rejected`() {
        server.enqueue(MockResponse().setBody("""{"data":null,"warning":true}"""))
        assertThrows(IllegalArgumentException::class.java) {
            api.sound("lease", "Ocean", "completion")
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
            runBlocking { api.send("lease", "session", "message", SendMode.Steer) }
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

package `in`.akashk.goldfinch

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

class BackendConnectionTest {
    @Test
    fun `session snapshots expose current inputs and structured questions`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","status":"ready","inputs":[{"id":"i","sessionId":"one","method":"input","title":"Text","mcpAuthorizationUrl":"https://example.com"}],"questions":[{"id":"q","sessionId":"one","method":"question-form","toolCallId":"tool","form":{"message":"Choose","requestedSchema":{"fieldOrder":[],"properties":{}}}}]}""",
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
            val conversation = withTimeout(10_000) {
                connection.state.first { it.conversation?.requests?.size == 2 }
            }.conversation!!
            assertEquals(listOf("i", "q"), conversation.requests.map { it.id })
            assertEquals(listOf("input", "question-form"), conversation.requests.map { it.method })
            assertEquals("https://example.com", conversation.requests[0].details["mcpAuthorizationUrl"]?.jsonPrimitive?.content)
            assertEquals("Choose", conversation.requests[1].details["form"]?.jsonObject?.get("message")?.jsonPrimitive?.content)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `a connection change during a send reports an uncertain outcome`(): Unit = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val released = CompletableDeferred<Unit>()
        val unblock = CountDownLatch(1)
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                )
                request.path == "/api/conversation/prompt" -> {
                    entered.complete(Unit)
                    check(unblock.await(10, TimeUnit.SECONDS))
                    json("""{"ok":true}""")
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
            withTimeout(10_000) { connection.state.first { it.conversation?.transcript?.sessionId == "one" } }
            val send = async {
                try {
                    connection.send(ConversationOwner(server.url("/").toString().trimEnd('/'), "one"), "message", SendMode.Steer)
                    null
                } catch (error: IOException) {
                    error
                }
            }
            withTimeout(10_000) { entered.await() }
            connection.disconnect()
            unblock.countDown()
            assertTrue(withTimeout(10_000) { send.await() }?.message?.contains("uncertain") == true)
        } finally {
            unblock.countDown()
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `conversation actions use the current controller and reject another session`(): Unit = runBlocking {
        val sent = CompletableDeferred<RecordedRequest>()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                )
                request.path == "/api/conversation/prompt" -> {
                    sent.complete(request)
                    json("""{"ok":true}""")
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
            withTimeout(10_000) { connection.state.first { it.conversation?.transcript?.sessionId == "one" } }
            val owner = ConversationOwner(server.url("/").toString().trimEnd('/'), "one")
            assertThrows(IllegalStateException::class.java) {
                runBlocking { connection.send(owner.copy(sessionId = "other"), "message", SendMode.Steer) }
            }
            assertThrows(IllegalStateException::class.java) {
                runBlocking { connection.send(owner.copy(endpoint = "https://other.invalid"), "message", SendMode.Steer) }
            }
            connection.send(owner, "message", SendMode.FollowUp)
            val request = withTimeout(10_000) { sent.await() }
            assertEquals("lease", request.getHeader("x-goldfinch-controller"))
            assertEquals("""{"sessionId":"one","text":"message","mode":"followUp"}""", request.body.readUtf8())
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `counts completed responses from session events rather than initial idle state`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready","responseOutcome":{"id":"previous","status":"finished"}}""",
                    extraEvents = """
                        event: conversation-event
                        data: {"type":"conversation-event","sessionId":"other","event":{"type":"agent_settled","aborted":false}}

                        event: conversation-event
                        data: {"type":"conversation-event","sessionId":"one","event":{"type":"agent_settled","aborted":false}}

                        event: conversation-state
                        data: {"type":"conversation-state","session":{"sessionId":"one","status":"ready","idle":true,"entries":[],"responseOutcome":{"id":"previous","status":"finished"}}}

                        event: conversation-state
                        data: {"type":"conversation-state","session":{"sessionId":"one","status":"ready","idle":true,"entries":[],"responseOutcome":{"id":"completed","status":"finished"}}}

                    """.trimIndent() + "\n\n",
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
            val state = withTimeout(10_000) {
                connection.state.first { it.conversation?.completionCount == 1L }
            }
            assertEquals(1L, state.conversation?.completionCount)
            assertEquals("Assistant response complete", state.conversation?.completionMessage)
            assertEquals("completed", state.conversation?.outcomeId)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `announces stopped and failed responses without calling them complete`(): Unit = runBlocking {
        for ((aborted, outcome, expected) in listOf(
            Triple(true, "stopped", "Assistant response stopped"),
            Triple(false, "failed", "Assistant response failed"),
        )) {
            val released = CompletableDeferred<Unit>()
            val server = MockWebServer()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.path == "/api/controller" -> json("""{"id":"lease"}""")
                    request.path!!.startsWith("/api/events?") -> stream(
                        discovery,
                        keepOpen = true,
                        session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                        extraEvents = """
                            event: conversation-event
                            data: {"type":"conversation-event","sessionId":"one","event":{"type":"agent_settled","aborted":$aborted}}

                            event: conversation-state
                            data: {"type":"conversation-state","session":{"sessionId":"one","status":"ready","idle":true,"entries":[],"responseOutcome":{"id":"outcome","status":"$outcome"}}}

                        """.trimIndent() + "\n\n",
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
                val state = withTimeout(10_000) {
                    connection.state.first { it.conversation?.completionCount == 1L }
                }
                assertEquals(expected, state.conversation?.completionMessage)
            } finally {
                connection.disconnect()
                withTimeout(10_000) { released.await() }
                scope.cancel()
                server.shutdown()
            }
        }
    }

    @Test
    fun `reconnect announces a new outcome for an active response only once`(): Unit = runBlocking {
        for (outcomeId in listOf("completed", "previous")) {
            val claims = AtomicInteger()
            val released = CompletableDeferred<Unit>()
            val server = MockWebServer()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                    request.path!!.startsWith("/api/events?") -> {
                        if (claims.get() == 1) {
                            stream(
                                discovery,
                                keepOpen = false,
                                padding = 8_192,
                                session = """{"sessionId":"one","status":"ready","responseOutcome":{"id":"previous","status":"finished"}}""",
                                extraEvents = """
                                    event: conversation-state
                                    data: {"type":"conversation-state","session":{"sessionId":"one","status":"ready","idle":false,"entries":[],"responseOutcome":{"id":"previous","status":"finished"}}}

                                """.trimIndent() + "\n\n",
                            )
                        } else {
                            stream(
                                discovery,
                                keepOpen = true,
                                session = """{"sessionId":"one","status":"ready","responseOutcome":{"id":"$outcomeId","status":"finished"}}""",
                                extraEvents = """
                                    event: conversation-state
                                    data: {"type":"conversation-state","session":{"sessionId":"one","status":"ready","idle":true,"canSend":true,"entries":[],"responseOutcome":{"id":"$outcomeId","status":"finished"}}}

                                """.trimIndent() + "\n\n",
                            )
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
                val active = withTimeout(10_000) {
                    connection.state.first { it.conversation?.idle == false }
                }
                assertEquals(0L, active.conversation?.completionCount)
                val reconnected = withTimeout(15_000) {
                    connection.state.first { claims.get() >= 2 && it.conversationSynced && it.conversation?.canSend == true }
                }
                val expectedCount = if (outcomeId == "completed") 1L else 0L
                assertEquals(expectedCount, reconnected.conversation?.completionCount)
                assertEquals(if (expectedCount == 1L) "Assistant response complete" else "", reconnected.conversation?.completionMessage)
            } finally {
                connection.disconnect()
                if (claims.get() >= 2) withTimeout(10_000) { released.await() }
                scope.cancel()
                server.shutdown()
            }
        }
    }

    @Test
    fun `receives snapshots and streaming updates for the selected session`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready","canSend":true,"queues":{"steering":["next"],"followUp":[]},"recalls":[{"id":"receipt","steering":["recover"],"followUp":["later"],"uncertain":true}]}""",
                    extraEvents = """
                        event: conversation-event
                        data: {"type":"conversation-event","sessionId":"one","messageId":"live","event":{"type":"message_start","message":{"role":"assistant","content":[]}}}

                        event: conversation-event
                        data: {"type":"conversation-event","sessionId":"one","messageId":"live","event":{"type":"message_update","assistantMessageEvent":{"type":"text_start","contentIndex":0},"contentBlock":{"type":"text","text":""}}}

                        event: conversation-event
                        data: {"type":"conversation-event","sessionId":"one","messageId":"live","event":{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"Hello"}}}

                    """.trimIndent() + "\n\n",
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
            val state = withTimeout(10_000) {
                connection.state.first {
                    it.conversation?.transcript?.streaming?.message?.get("content")
                        ?.jsonArray?.firstOrNull()?.jsonObject?.get("text")?.jsonPrimitive?.content == "Hello"
                }
            }
            val conversation = requireNotNull(state.conversation)
            assertEquals(true, conversation.canSend)
            assertEquals(listOf("next"), conversation.steering)
            assertEquals(
                listOf(RecallReceipt("receipt", listOf("recover"), listOf("later"), true)),
                conversation.recalls,
            )
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `accepts a foundation event without the optional path style`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") ->
                    stream(discovery, keepOpen = true, pathStyle = "")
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
            withTimeout(3_000) { connection.state.first { it.connected } }
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `falls back to the session list when the saved session is unavailable`(): Unit = runBlocking {
        val released = CompletableDeferred<Unit>()
        val opens = AtomicInteger()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") ->
                    stream("""{"type":"session-discovery","directories":[],"errors":[]}""", keepOpen = true)
                request.path == "/api/conversation/open" -> {
                    opens.incrementAndGet()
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
            connection.connect(server.url("/").toString(), ConversationTarget("/project", "/missing"))
            val state = withTimeout(10_000) {
                connection.state.first { it.error == "The previous session is unavailable." }
            }
            assertEquals(null, state.sessionId)
            assertEquals(0, opens.get())
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `resumes a retained session that is not in discovery`(): Unit = runBlocking {
        val events = CompletableDeferred<RecordedRequest>()
        val released = CompletableDeferred<Unit>()
        val opens = AtomicInteger()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> {
                    events.complete(request)
                    stream(
                        discovery.replace("\"one\"", "\"other\"").replace("/one", "/other"),
                        keepOpen = true,
                        session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                    )
                }
                request.path == "/api/conversation/open" -> {
                    opens.incrementAndGet()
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
            connection.connect(server.url("/").toString(), ConversationTarget("/project", "/one", "one"))
            assertEquals("one", withTimeout(10_000) { events.await() }.requestUrl!!.queryParameter("session"))
            val state = withTimeout(10_000) {
                connection.state.first { it.sessionStatus == "ready" && it.directories.isNotEmpty() }
            }
            assertEquals("one", state.sessionId)
            assertEquals(0, opens.get())
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `creates a session with the selected backend directory`(): Unit = runBlocking {
        val opened = CompletableDeferred<RecordedRequest>()
        val released = CompletableDeferred<Unit>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(discovery, keepOpen = true)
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
        val connection = BackendConnection(scope, OkHttpClient()) {}
        try {
            connection.connect(server.url("/").toString(), null)
            withTimeout(10_000) { connection.state.first { it.directories.isNotEmpty() } }
            connection.open(ConversationTarget("/project"))
            val request = withTimeout(10_000) { opened.await() }
            assertEquals("lease", request.getHeader("x-goldfinch-controller"))
            assertEquals("""{"cwd":"/project"}""", request.body.readUtf8())
            withTimeout(10_000) {
                connection.state.first { it.sessionId == "new" && it.sessionStatus == "starting" }
            }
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
            assertEquals("""{"cwd":"/project","sessionFile":"/one"}""", request.body.readUtf8())
            withTimeout(10_000) { connection.state.first { it.sessionId == "one" } }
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
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease${claims.incrementAndGet()}"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery,
                    keepOpen = true,
                    session = """{"sessionId":"one","cwd":"/project","sessionFile":"/one","status":"ready"}""",
                )
                request.path == "/api/controller/release" -> {
                    if (releases.incrementAndGet() >= 2) released.complete(Unit)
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
            val owner = ConversationOwner(server.url("/").toString().trimEnd('/'), "one")
            connection.refresh(owner.copy(sessionId = "other"))
            assertEquals(1, claims.get())
            connection.refresh(owner)
            withTimeout(10_000) { connection.state.first { claims.get() >= 2 && it.conversationSynced } }
            assertEquals("one", connection.state.value.sessionId)
        } finally {
            connection.disconnect()
            if (claims.get() >= 2) withTimeout(10_000) { released.await() }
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
            assertEquals("""{"cwd":"/project","sessionFile":"/one"}""", request.body.readUtf8())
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

    private fun json(body: String, status: Int = 200) =
        MockResponse().setResponseCode(status).setBody(body)

    private fun stream(
        discovery: String,
        keepOpen: Boolean,
        padding: Int = 0,
        session: String = "null",
        pathStyle: String = ",\"pathStyle\":\"posix\"",
        extraEvents: String = "",
    ): MockResponse {
        val snapshot = if (session == "null") session else
            session.dropLast(1) + ""","idle":true,"entries":[]}"""
        val events = "event: foundation-state\ndata: " +
            """{"type":"foundation-state","appVersion":"1"$pathStyle,"settings":{}}""" +
            "\n\nevent: conversation-state\ndata: " +
            """{"type":"conversation-state","session":$snapshot}""" +
            "\n\nevent: session-discovery\ndata: $discovery\n\n" + extraEvents
        return MockResponse().setHeader("Content-Type", "text/event-stream")
            .setBody(events + if (keepOpen) ":" + " ".repeat(1_000_000) else ":" + " ".repeat(padding))
            .throttleBody(1024, 100, TimeUnit.MILLISECONDS)
    }

    private val discovery =
        """{"type":"session-discovery","directories":[{"cwd":"/project","sessions":[{"id":"one","cwd":"/project","path":"/one","firstMessage":"Hello"}]}],"errors":[]}"""
}

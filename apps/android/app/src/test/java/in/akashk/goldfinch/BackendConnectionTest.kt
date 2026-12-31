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
                    session = """{"sessionId":"one","name":"Current","status":"ready","inputs":[{"id":"i","sessionId":"one","method":"input","title":"Text","mcpAuthorizationUrl":"https://example.com"}],"questions":[{"id":"q","sessionId":"one","method":"question-form","toolCallId":"tool","form":{"message":"Choose","requestedSchema":{"fieldOrder":[],"properties":{}}}}]}""",
                    background = """[{"sessionId":"two","name":"Background"},{"sessionId":"blank","name":""}]""",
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
            assertEquals("Current", conversation.sessionName)
            assertEquals(mapOf("two" to "Background"), conversation.sessionNames)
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
            assertTrue(withTimeout(2_000) { send.await() }?.message?.contains("uncertain") == true)
            unblock.countDown()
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
    fun `old page responses cannot affect a new request after switching away and back`() = runBlocking {
        for (failOld in listOf(false, true)) {
            val firstEntered = CompletableDeferred<Unit>()
            val secondEntered = CompletableDeferred<Unit>()
            val firstDispatched = CompletableDeferred<Unit>()
            val released = CompletableDeferred<Unit>()
            val first = CountDownLatch(1)
            val second = CountDownLatch(1)
            val pages = AtomicInteger()
            val sessionA = """{"sessionId":"one","status":"ready","idle":true,"transcriptWindow":{"revision":"revision","anchor":"c","before":"a","limit":1},"entries":[{"id":"b","entry":{"type":"message","message":{"role":"user","content":"B"}}}]}"""
            val sessionB = """{"sessionId":"two","status":"ready","idle":true,"entries":[]}"""
            fun snapshot(session: String) = "event: conversation-state\ndata: " +
                """{"type":"conversation-state","session":$session}""" + "\n\n"
            val pause = ":" + " ".repeat(8192) + "\n\n"
            val server = MockWebServer()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.path == "/api/controller" -> json("""{"id":"lease"}""")
                    request.path!!.startsWith("/api/events?") -> stream(
                        discovery, keepOpen = true,
                        extraEvents = snapshot(sessionA) + pause + snapshot(sessionB) + pause + snapshot(sessionA),
                    )
                    request.path == "/api/conversation/transcript-page" -> {
                        if (pages.incrementAndGet() == 1) {
                            firstEntered.complete(Unit)
                            check(first.await(10, TimeUnit.SECONDS))
                            firstDispatched.complete(Unit)
                            if (failOld) json("""{"error":{"message":"stale request"}}""", 409)
                            else json("""{"anchor":"c","entries":[{"id":"old","entry":{"type":"message"}}]}""")
                        } else {
                            secondEntered.complete(Unit)
                            check(second.await(10, TimeUnit.SECONDS))
                            json("""{"anchor":"c","entries":[{"id":"new","entry":{"type":"message"}}]}""")
                        }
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
                withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
                val owner = ConversationOwner(server.url("/").toString().trimEnd('/'), "one")
                connection.loadOlder(owner)
                withTimeout(10_000) { firstEntered.await() }
                withTimeout(10_000) { connection.state.first { it.sessionId == "two" } }
                withTimeout(10_000) { connection.state.first { it.sessionId == "one" && it.conversationSynced } }
                connection.loadOlder(owner)
                withTimeout(10_000) { secondEntered.await() }
                first.countDown()
                withTimeout(10_000) { firstDispatched.await() }
                val changed = withTimeoutOrNull(1_000) {
                    connection.state.first { it.conversation?.loadingOlder == false }
                }
                assertEquals(null, changed)
                second.countDown()
                val final = withTimeout(10_000) {
                    connection.state.first { it.conversation?.loadingOlder == false && it.conversation?.historyPage != null }
                }
                assertEquals(listOf("b"), final.conversation!!.transcript.entries.map { it.id })
                assertEquals(listOf("new"), final.conversation.displayedTranscript.entries.map { it.id })
                assertEquals(null, final.conversation.olderError)
            } finally {
                first.countDown()
                second.countDown()
                connection.disconnect()
                withTimeout(10_000) { released.await() }
                scope.cancel()
                server.shutdown()
            }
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
            val connected = withTimeout(10_000) {
                connection.state.first { it.connected }
            }
            assertEquals("1", connected.backendIdentity.appVersion)
            assertEquals(null, connected.error)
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
                request.path!!.startsWith("/api/events?") -> stream(
                    """{"type":"session-discovery","directories":[],"errors":[]}""",
                    keepOpen = true,
                    extraEvents = ":" + " ".repeat(8_192) + """

event: session-discovery
data: {"type":"session-discovery","directories":[],"errors":[{"message":"Discovery failed."}]}

""" + ":" + " ".repeat(8_192) + """

event: session-discovery
data: {"type":"session-discovery","directories":[{"cwd":"/refreshed","sessions":[]}],"errors":[]}

""",
                )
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
            val discoveryFailed = withTimeout(10_000) {
                connection.state.first { it.discoveryError == "Discovery failed." }
            }
            assertEquals("The previous session is unavailable.", discoveryFailed.error)
            val refreshed = withTimeout(10_000) {
                connection.state.first { it.directories.any { directory -> directory.cwd == "/refreshed" } }
            }
            assertEquals(null, refreshed.discoveryError)
            assertEquals("The previous session is unavailable.", refreshed.error)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `resumes a retained session without a file even when it is absent from discovery`(): Unit = runBlocking {
        val events = CompletableDeferred<RecordedRequest>()
        val selected = CompletableDeferred<ConversationTarget>()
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
                        session = """{"sessionId":"one","cwd":"/project","status":"ready"}""",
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
        val connection = BackendConnection(scope, OkHttpClient(), onSelected = { _, target -> selected.complete(target) })
        try {
            connection.connect(server.url("/").toString(), ConversationTarget("/project", sessionId = "one"))
            assertEquals("one", withTimeout(10_000) { events.await() }.requestUrl!!.queryParameter("session"))
            assertEquals(ConversationTarget("/project", null, "one"), withTimeout(10_000) { selected.await() })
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
}

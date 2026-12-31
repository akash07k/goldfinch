package `in`.akashk.goldfinch

import `in`.akashk.goldfinch.BackendConnectionTestFixtures.discovery
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.json
import `in`.akashk.goldfinch.BackendConnectionTestFixtures.stream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TranscriptPagingTest {
    private fun entry(id: String) = TranscriptEntry(
        id, Json.parseToJsonElement("""{"type":"message","message":{"role":"user","content":"$id"}}""").jsonObject,
    )

    @Test
    fun `older and newer pages stay separate from live updates and latest restores live transcript`() = runBlocking {
        val server = MockWebServer()
        server.start()
        val endpoint = server.url("/").toString().trimEnd('/')
        val live = Transcript(
            "one", listOf(entry("d")), null, revision = "r", anchor = "d",
            hasOlder = true, before = "b", pageLimit = 1,
        )
        val conversation = ConversationState(live, idle = true, canSend = true, steering = emptyList(),
            followUp = emptyList(), recalls = emptyList())
        val state = MutableStateFlow(ConnectionState(
            endpoint = endpoint, sessionId = "one", connected = true,
            conversationSynced = true, conversation = conversation,
        ))
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val backend = BackendApi(endpoint, OkHttpClient())
        val stablePages = TranscriptPages(scope, state, { backend }, { "lease" }, { false })
        val owner = ConversationOwner(endpoint, "one")
        try {
            server.enqueue(MockResponse().setBody("""{"anchor":"d","before":"a","entries":[{"id":"c","entry":{"type":"message","message":{"role":"user","content":"c"}}}]}"""))
            stablePages.older(owner)
            withTimeout(10_000) { state.first { it.conversation?.historyPage?.transcript?.entries?.firstOrNull()?.id == "c" } }
            assertEquals("""{"sessionId":"one","anchor":"d","end":"b","limit":1}""", server.takeRequest().body.readUtf8())
            state.update { it.copy(conversation = it.conversation!!.copy(transcript = live.copy(entries = listOf(entry("new"))))) }
            assertEquals(listOf("c"), state.value.conversation!!.displayedTranscript.entries.map { it.id })

            server.enqueue(MockResponse().setBody("""{"anchor":"d","entries":[{"id":"a","entry":{"type":"message","message":{"role":"user","content":"a"}}}]}"""))
            stablePages.older(owner)
            withTimeout(10_000) { state.first { it.conversation?.historyPage?.transcript?.entries?.firstOrNull()?.id == "a" } }
            server.takeRequest()
            stablePages.older(owner)
            assertNull(server.takeRequest(100, java.util.concurrent.TimeUnit.MILLISECONDS))

            server.enqueue(MockResponse().setBody("""{"anchor":"d","before":"a","entries":[{"id":"c","entry":{"type":"message","message":{"role":"user","content":"c"}}}]}"""))
            stablePages.newer(owner)
            withTimeout(10_000) { state.first { it.conversation?.historyPage?.transcript?.entries?.firstOrNull()?.id == "c" } }
            assertEquals("""{"sessionId":"one","anchor":"d","end":"b","limit":1}""", server.takeRequest().body.readUtf8())
            stablePages.latest(owner)
            assertNull(state.value.conversation!!.historyPage)
            assertEquals(listOf("new"), state.value.conversation!!.displayedTranscript.entries.map { it.id })
        } finally {
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `a changed page anchor reports an error without replacing the live transcript`() = runBlocking {
        val server = MockWebServer()
        server.start()
        val endpoint = server.url("/").toString().trimEnd('/')
        val live = Transcript("one", listOf(entry("d")), null, revision = "r", anchor = "d",
            hasOlder = true, before = "b", pageLimit = 1)
        val state = MutableStateFlow(ConnectionState(
            endpoint = endpoint, sessionId = "one", connected = true, conversationSynced = true,
            conversation = ConversationState(live, true, canSend = true, steering = emptyList(),
                followUp = emptyList(), recalls = emptyList()),
        ))
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val backend = BackendApi(endpoint, OkHttpClient())
        val pages = TranscriptPages(scope, state, { backend }, { "lease" }, { false })
        try {
            server.enqueue(MockResponse().setBody("""{"anchor":"unexpected","entries":[]}"""))
            pages.older(ConversationOwner(endpoint, "one"))
            val failed = withTimeout(10_000) { state.first { it.conversation?.olderError != null } }
            assertNull(failed.conversation!!.historyPage)
            assertEquals(listOf("d"), failed.conversation.displayedTranscript.entries.map { it.id })
            assertEquals("Transcript history changed. Return to the latest messages.", failed.conversation.olderError)
        } finally {
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `page response from an old revision cannot replace or damage the new snapshot`() = runBlocking {
        for (fail in listOf(false, true)) {
            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            val server = MockWebServer()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    entered.countDown()
                    check(release.await(10, TimeUnit.SECONDS))
                    return if (fail) MockResponse().setResponseCode(409).setBody("""{"error":{"message":"stale"}}""")
                    else MockResponse().setBody("""{"anchor":"d","entries":[{"id":"old","entry":{"type":"message"}}]}""")
                }
            }
            server.start()
            val endpoint = server.url("/").toString().trimEnd('/')
            val live = Transcript("one", listOf(entry("d")), null, revision = "r1", anchor = "d",
                hasOlder = true, before = "c", pageLimit = 1)
            val state = MutableStateFlow(ConnectionState(
                endpoint = endpoint, sessionId = "one", connected = true, conversationSynced = true,
                conversation = ConversationState(live, true, canSend = true, steering = emptyList(),
                    followUp = emptyList(), recalls = emptyList()),
            ))
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val backend = BackendApi(endpoint, OkHttpClient())
            val pages = TranscriptPages(scope, state, { backend }, { "lease" }, { false })
            try {
                pages.older(ConversationOwner(endpoint, "one"))
                assertEquals(true, entered.await(10, TimeUnit.SECONDS))
                val job = requireNotNull(scope.coroutineContext[Job]).children.single()
                state.update {
                    it.copy(conversation = it.conversation!!.copy(
                        transcript = live.copy(revision = "r2", entries = listOf(entry("new"))),
                        loadingOlder = false, olderRequestId = null, historyPage = null,
                        olderError = "Transcript history changed. Showing the latest messages.",
                    ))
                }
                release.countDown()
                withTimeout(10_000) { job.join() }
                assertEquals(listOf("new"), state.value.conversation!!.displayedTranscript.entries.map { it.id })
                assertEquals("Transcript history changed. Showing the latest messages.", state.value.conversation!!.olderError)
            } finally {
                release.countDown()
                scope.cancel()
                server.shutdown()
            }
        }
    }

    @Test
    fun `a changed snapshot revision invalidates the displayed history page`() = runBlocking {
        val released = CompletableDeferred<Unit>()
        fun snapshot(revision: String, entry: String) = "event: conversation-state\ndata: " +
            """{"type":"conversation-state","session":{"sessionId":"one","status":"ready","idle":true,"transcriptWindow":{"revision":"$revision","anchor":"d","before":"c","limit":1},"entries":[{"id":"$entry","entry":{"type":"message"}}]}}""" + "\n\n"
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.path == "/api/controller" -> json("""{"id":"lease"}""")
                request.path!!.startsWith("/api/events?") -> stream(
                    discovery, keepOpen = true,
                    extraEvents = snapshot("r1", "live") + ":" + " ".repeat(8192) + "\n\n" + snapshot("r2", "new"),
                )
                request.path == "/api/conversation/transcript-page" ->
                    json("""{"anchor":"d","entries":[{"id":"old","entry":{"type":"message"}}]}""")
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
            val endpoint = server.url("/").toString().trimEnd('/')
            connection.connect(endpoint, null)
            withTimeout(10_000) { connection.state.first { it.conversation?.transcript?.revision == "r1" } }
            connection.loadOlder(ConversationOwner(endpoint, "one"))
            withTimeout(10_000) { connection.state.first { it.conversation?.historyPage != null } }
            val changed = withTimeout(10_000) { connection.state.first { it.conversation?.transcript?.revision == "r2" } }
            assertNull(changed.conversation!!.historyPage)
            assertEquals(listOf("new"), changed.conversation.displayedTranscript.entries.map { it.id })
            assertEquals("Transcript history changed. Showing the latest messages.", changed.conversation.olderError)
        } finally {
            connection.disconnect()
            withTimeout(10_000) { released.await() }
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `newer pages catch up after the live snapshot advances`() = runBlocking {
        val server = MockWebServer()
        server.start()
        val endpoint = server.url("/").toString().trimEnd('/')
        val live = Transcript("one", listOf(entry("d")), null, revision = "r", anchor = "d",
            hasOlder = true, before = "c", pageLimit = 1)
        val state = MutableStateFlow(ConnectionState(
            endpoint = endpoint, sessionId = "one", connected = true, conversationSynced = true,
            conversation = ConversationState(live, true, canSend = true, steering = emptyList(),
                followUp = emptyList(), recalls = emptyList()),
        ))
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val backend = BackendApi(endpoint, OkHttpClient())
        val pages = TranscriptPages(scope, state, { backend }, { "lease" }, { false })
        val owner = ConversationOwner(endpoint, "one")
        try {
            server.enqueue(MockResponse().setBody("""{"anchor":"d","entries":[{"id":"c","entry":{"type":"message"}}]}"""))
            pages.older(owner)
            withTimeout(10_000) { state.first { it.conversation?.historyPage?.transcript?.entries?.firstOrNull()?.id == "c" } }
            server.takeRequest()
            state.update { it.copy(conversation = it.conversation!!.copy(
                transcript = live.copy(anchor = "f", entries = listOf(entry("f"))),
            )) }
            server.enqueue(MockResponse().setBody("""{"anchor":"d","entries":[{"id":"d","entry":{"type":"message"}}]}"""))
            pages.newer(owner)
            withTimeout(10_000) { state.first { it.conversation?.historyPage?.transcript?.entries?.firstOrNull()?.id == "d" } }
            server.takeRequest()
            server.enqueue(MockResponse().setBody("""{"anchor":"f","end":"e","hasNewer":true,"entries":[{"id":"e","entry":{"type":"message"}}]}"""))
            pages.newer(owner)
            withTimeout(10_000) { state.first { it.conversation?.historyPage?.transcript?.entries?.firstOrNull()?.id == "e" } }
            assertEquals("""{"sessionId":"one","anchor":"d","end":"d","limit":1,"direction":"newer"}""", server.takeRequest().body.readUtf8())
            server.enqueue(MockResponse().setBody("""{"anchor":"f","end":"f","hasNewer":false,"entries":[{"id":"f","entry":{"type":"message"}}]}"""))
            pages.newer(owner)
            withTimeout(10_000) { state.first { it.conversation?.historyPage?.transcript?.entries?.firstOrNull()?.id == "f" } }
            assertEquals("""{"sessionId":"one","anchor":"f","end":"e","limit":1,"direction":"newer"}""", server.takeRequest().body.readUtf8())
            server.enqueue(MockResponse().setBody("""{"anchor":"f","entries":[],"hasNewer":false}"""))
            pages.newer(owner)
            withTimeout(10_000) { state.first { it.conversation?.historyPage == null && !it.conversation!!.loadingOlder } }
            assertEquals(listOf("f"), state.value.conversation!!.displayedTranscript.entries.map { it.id })
        } finally {
            scope.cancel()
            server.shutdown()
        }
    }
}

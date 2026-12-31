package `in`.akashk.goldfinch

import android.content.SharedPreferences
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DraftEditorTest {
    @Test
    fun `send saves uncertainty before the request and clears only after success`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val store = DraftStore(FakePreferences().value)
        try {
            val editor = DraftEditor(store, "backend", "one", scope)
            editor.ready()
            editor.edit("Hello")
            editor.saved("Hello")
            val refresh = editor.send(SendMode.FollowUp) { text, mode ->
                assertEquals("Hello", text)
                assertEquals(SendMode.FollowUp, mode)
                assertEquals(StoredDraft("Hello", true), store.read("backend", "one"))
                editor.edit("ignored while sending")
                assertFalse(editor.send(SendMode.Steer) { _, _ -> error("Overlapping send") })
            }
            assertFalse(refresh)
            assertEquals(StoredDraft(), store.read("backend", "one"))
            assertEquals(StoredDraft(), editor.state.value.draft)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `uncertain send survives restart and cannot automatically resend`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val store = DraftStore(FakePreferences().value)
        try {
            val editor = DraftEditor(store, "backend", "one", scope)
            editor.ready()
            editor.edit("Keep me")
            editor.saved("Keep me")
            assertTrue(editor.send(SendMode.Steer) { _, _ -> throw IOException("Disconnected") })
            val reopened = DraftEditor(store, "backend", "one", scope)
            reopened.ready()
            assertEquals(StoredDraft("Keep me", true), reopened.state.value.draft)
            var requests = 0
            assertFalse(reopened.send(SendMode.Steer) { _, _ -> requests++ })
            assertEquals(0, requests)
            reopened.markSendReviewed()
            reopened.send(SendMode.Steer) { _, _ -> requests++ }
            assertEquals(1, requests)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `only definite pre-handler failures clear send uncertainty`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val cases = listOf(
                Triple(409, "controller-expired", false),
                Triple(400, "invalid-request", false),
                Triple(409, "prompt-rejected", true),
                Triple(409, null, true),
            )
            for ((status, code, uncertain) in cases) {
                val store = DraftStore(FakePreferences().value)
                val editor = DraftEditor(store, "backend", "one", scope)
                editor.ready()
                editor.edit("Keep me")
                editor.saved("Keep me")
                editor.send(SendMode.Steer) { _, _ -> throw BackendException("Rejected", status, code) }
                assertEquals(StoredDraft("Keep me", uncertain), store.read("backend", "one"))
                assertTrue(editor.state.value.error!!.contains(if (uncertain) "may have been sent" else "not sent"))
            }
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `failed save after definite rejection retains review state`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val preferences = FakePreferences()
        val store = DraftStore(preferences.value)
        try {
            val editor = DraftEditor(store, "backend", "one", scope)
            editor.ready()
            editor.edit("Keep me")
            editor.saved("Keep me")
            assertTrue(editor.send(SendMode.Steer) { _, _ ->
                preferences.succeed.set(false)
                throw BackendException("Expired", 409, "controller-expired")
            })
            assertEquals(StoredDraft("Keep me", true), editor.state.value.draft)
            assertTrue(editor.state.value.error!!.contains("could not be saved"))
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `failed save prevents sending`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val preferences = FakePreferences()
        val store = DraftStore(preferences.value)
        try {
            val editor = DraftEditor(store, "backend", "one", scope)
            editor.ready()
            editor.edit("Keep me")
            editor.saved("Keep me")
            preferences.succeed.set(false)
            var sent = false
            assertFalse(editor.send(SendMode.Steer) { _, _ -> sent = true })
            assertFalse(sent)
            assertEquals("Keep me", editor.state.value.draft?.text)
            assertTrue(editor.state.value.error!!.contains("not sent"))
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `failed draft clear after an accepted send retains review state`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val preferences = FakePreferences()
        val store = DraftStore(preferences.value)
        try {
            val editor = DraftEditor(store, "backend", "one", scope)
            editor.ready()
            editor.edit("Keep me")
            editor.saved("Keep me")
            assertTrue(editor.send(SendMode.Steer) { _, _ -> preferences.succeed.set(false) })
            assertEquals(StoredDraft("Keep me", true), editor.state.value.draft)
            assertTrue(editor.state.value.error!!.contains("could not be cleared"))
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `recall persists once even after failed save and lost acknowledgement`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val preferences = FakePreferences()
        val store = DraftStore(preferences.value)
        val receipt = RecallReceipt("receipt", listOf("first"), listOf("second"), false)
        try {
            val editor = DraftEditor(store, "backend", "one", scope)
            editor.ready()
            editor.edit("existing")
            editor.saved("existing")
            preferences.succeed.set(false)
            assertFalse(editor.restore(receipt))
            assertEquals("existing", editor.state.value.draft?.text)
            preferences.succeed.set(true)
            assertTrue(editor.restore(receipt))
            val reopened = DraftEditor(store, "backend", "one", scope)
            reopened.ready()
            val writes = preferences.writes.get()
            assertTrue(reopened.restore(receipt))
            assertEquals(writes + 1, preferences.writes.get())
            assertEquals(
                StoredDraft("first\n\nsecond\n\nexisting", false, setOf("receipt")),
                store.read("backend", "one"),
            )
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `lost acknowledgement is retried without duplicating a saved recall`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val server = MockWebServer()
        val store = DraftStore(FakePreferences().value)
        val receipt = RecallReceipt("receipt", listOf("first"), listOf("second"), false)
        server.enqueue(MockResponse().setBody("""{"status":"claimed"}"""))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        server.enqueue(MockResponse().setBody("""{"status":"claimed"}"""))
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        server.start()
        try {
            val editor = DraftEditor(store, "backend", "one", scope)
            editor.ready()
            editor.edit("existing")
            editor.saved("existing")
            val api = BackendApi(server.url("/").toString(), OkHttpClient())
            val recovery = RecallRecovery(
                scope,
                claim = { id, review -> withContext(Dispatchers.IO) { api.claimRecall("lease", "one", id, review) } },
                restore = editor::restore,
                acknowledge = { id -> withContext(Dispatchers.IO) { api.acknowledgeRecall("lease", "one", id) } },
            )
            recovery.observe(emptyList())
            recovery.observe(listOf(receipt))
            withTimeout(10_000) { recovery.state.first { it.review.isNotEmpty() && it.processing.isEmpty() } }
            assertEquals(
                StoredDraft("first\n\nsecond\n\nexisting", false, setOf("receipt")),
                store.read("backend", "one"),
            )
            recovery.recover(receipt)
            withTimeout(10_000) { recovery.state.first { it.notice != null && it.processing.isEmpty() } }
            assertEquals(
                StoredDraft("first\n\nsecond\n\nexisting", false, setOf("receipt")),
                store.read("backend", "one"),
            )
            assertEquals("/api/conversation/recall/claim", server.takeRequest().path)
            assertEquals("/api/conversation/recall/acknowledge", server.takeRequest().path)
            assertEquals("/api/conversation/recall/claim", server.takeRequest().path)
            assertEquals("/api/conversation/recall/acknowledge", server.takeRequest().path)
            assertEquals(4, server.requestCount)
        } finally {
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun `later edits are saved after an earlier blocked write`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val preferences = FakePreferences()
        val store = DraftStore(preferences.value)
        try {
            val editor = DraftEditor(store, "backend", "one", scope)
            editor.ready()
            preferences.blockNext.set(true)
            editor.edit("first")
            assertTrue(preferences.entered.await(5, TimeUnit.SECONDS))
            editor.edit("second")
            preferences.unblock.countDown()
            editor.saved("second")
            assertEquals("second", store.read("backend", "one").text)
        } finally {
            preferences.unblock.countDown()
            scope.cancel()
        }
    }

    private suspend fun DraftEditor.ready() {
        withTimeout(5_000) { state.first { it.draft != null } }
    }

    private suspend fun DraftEditor.saved(text: String) {
        withTimeout(5_000) { state.first { it.draft?.text == text && !it.saving } }
    }

    private class FakePreferences {
        val succeed = AtomicBoolean(true)
        val blockNext = AtomicBoolean(false)
        val entered = CountDownLatch(1)
        val unblock = CountDownLatch(1)
        val writes = AtomicInteger()
        private val values = ConcurrentHashMap<String, String>()

        val value = Proxy.newProxyInstance(
            SharedPreferences::class.java.classLoader,
            arrayOf(SharedPreferences::class.java),
        ) { _, method, args ->
            when (method.name) {
                "getString" -> values[args!![0] as String] ?: args[1]
                "edit" -> editor()
                else -> throw UnsupportedOperationException(method.name)
            }
        } as SharedPreferences

        private fun editor(): SharedPreferences.Editor {
            var pending: Pair<String, String>? = null
            return Proxy.newProxyInstance(
                SharedPreferences.Editor::class.java.classLoader,
                arrayOf(SharedPreferences.Editor::class.java),
            ) { proxy, method, args ->
                when (method.name) {
                    "putString" -> proxy.also { pending = args!![0] as String to args[1] as String }
                    "commit" -> {
                        if (blockNext.compareAndSet(true, false)) {
                            entered.countDown()
                            check(unblock.await(5, TimeUnit.SECONDS))
                        }
                        pending?.let { (key, value) -> values[key] = value }
                        writes.incrementAndGet()
                        succeed.get()
                    }
                    else -> throw UnsupportedOperationException(method.name)
                }
            } as SharedPreferences.Editor
        }
    }
}

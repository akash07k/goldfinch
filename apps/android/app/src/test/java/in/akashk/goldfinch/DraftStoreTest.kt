package `in`.akashk.goldfinch

import android.content.SharedPreferences
import java.io.IOException
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class DraftStoreTest {
    @Test
    fun `drafts and applied receipts stay isolated by backend and session`() {
        val store = DraftStore(preferences())
        val draft = StoredDraft("draft", true, setOf("receipt"))
        store.write("https://one", "session", draft)
        assertEquals(draft, store.read("https://one", "session"))
        assertEquals(StoredDraft(), store.read("https://two", "session"))
        assertEquals(StoredDraft(), store.read("https://one", "other"))
        store.write("https://one/a", "b", StoredDraft("separate"))
        assertEquals(StoredDraft(), store.read("https://one", "a/b"))
    }

    @Test
    fun `a failed durable write is reported`() {
        val store = DraftStore(preferences(commitResult = false))
        assertThrows(IOException::class.java) {
            store.write("https://one", "session", StoredDraft("unsaved"))
        }
    }

    @Test
    fun `recovery lists nonempty drafts across backends without changing them`() {
        val values = mutableMapOf(
            "invalid" to "invalid",
            """["https://one","broken"]""" to "{invalid",
        )
        val store = DraftStore(preferences(values = values))
        val orphan = StoredDraft("never sent")
        val uncertain = StoredDraft("may have been sent", uncertainSend = true)
        store.write("https://one", "missing", orphan)
        store.write("https://two", "other", uncertain)
        store.write("https://one", "empty", StoredDraft())

        assertEquals(
            DraftRecoveryList(
                listOf(
                    RecoveryDraft(ConversationOwner("https://one", "missing"), orphan),
                    RecoveryDraft(ConversationOwner("https://two", "other"), uncertain),
                ),
                invalidCount = 2,
            ),
            store.recoveryList(),
        )
        assertEquals(orphan, store.read("https://one", "missing"))
        assertEquals(uncertain, store.read("https://two", "other"))
        assertEquals("invalid", values["invalid"])
        assertEquals("{invalid", values["""["https://one","broken"]"""])
    }

    private fun preferences(
        commitResult: Boolean = true,
        values: MutableMap<String, String> = mutableMapOf(),
    ): SharedPreferences {
        var pending: Pair<String, String>? = null
        val editor = Proxy.newProxyInstance(
            SharedPreferences.Editor::class.java.classLoader,
            arrayOf(SharedPreferences.Editor::class.java),
        ) { proxy, method, args ->
            when (method.name) {
                "putString" -> proxy.also { pending = args!![0] as String to args[1] as String }
                "commit" -> commitResult.also { if (it) pending?.let { (key, value) -> values[key] = value } }
                else -> throw UnsupportedOperationException(method.name)
            }
        } as SharedPreferences.Editor
        return Proxy.newProxyInstance(
            SharedPreferences::class.java.classLoader,
            arrayOf(SharedPreferences::class.java),
        ) { _, method, args ->
            when (method.name) {
                "edit" -> editor
                "getAll" -> values.toMap()
                "getString" -> values[args!![0] as String] ?: args[1]
                else -> throw UnsupportedOperationException(method.name)
            }
        } as SharedPreferences
    }
}

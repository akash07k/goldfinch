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

    private fun preferences(commitResult: Boolean = true): SharedPreferences {
        val values = mutableMapOf<String, String>()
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
                "getString" -> values[args!![0] as String] ?: args[1]
                else -> throw UnsupportedOperationException(method.name)
            }
        } as SharedPreferences
    }
}

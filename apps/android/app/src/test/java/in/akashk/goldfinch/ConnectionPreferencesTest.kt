package `in`.akashk.goldfinch

import android.content.SharedPreferences
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ConnectionPreferencesTest {
    @Test
    fun `successful backend switches retain independent selections`() {
        val store = ConnectionPreferences(preferences(mutableMapOf(
            "endpoint" to "https://one",
            "cwd" to "/one",
            "sessionFile" to "/one.jsonl",
            "sessionId" to "one",
        )))
        val first = ConversationTarget("/one", "/one.jsonl", "one")
        val second = ConversationTarget("/two", "/two.jsonl", "two")
        assertEquals(first, store.target("https://one"))
        assertNull(store.target("https://two"))

        store.connected("https://two")
        assertEquals("https://two", store.endpoint)
        assertEquals(first, store.target("https://one"))
        store.selected("https://two", second)
        store.connected("https://one")
        assertEquals(first, store.target("https://one"))
        assertEquals(second, store.target("https://two"))
        store.connected("https://two")
        assertEquals(second, store.target("https://two"))
    }

    @Test
    fun `unsuccessful connections and stale selections do not replace the last successful backend`() {
        val store = ConnectionPreferences(preferences(mutableMapOf()))
        val first = ConversationTarget("/one", "/one.jsonl", "one")
        store.connected("https://one")
        store.selected("https://one", first)
        assertNull(store.target("https://mistyped"))
        store.selected("https://mistyped", ConversationTarget("/other", "/other.jsonl", "other"))
        assertEquals("https://one", store.endpoint)
        assertEquals(first, store.target("https://one"))
    }

    private fun preferences(values: MutableMap<String, String>): SharedPreferences =
        Proxy.newProxyInstance(
            SharedPreferences::class.java.classLoader,
            arrayOf(SharedPreferences::class.java),
        ) { _, method, args ->
            when (method.name) {
                "getString" -> values[args!![0] as String] ?: args[1]
                "edit" -> {
                    val changes = mutableMapOf<String, String?>()
                    Proxy.newProxyInstance(
                        SharedPreferences.Editor::class.java.classLoader,
                        arrayOf(SharedPreferences.Editor::class.java),
                    ) { editor, call, arguments ->
                        when (call.name) {
                            "putString" -> editor.also {
                                changes[arguments!![0] as String] = arguments[1] as String?
                            }
                            "apply" -> {
                                changes.forEach { (key, value) ->
                                    if (value == null) values.remove(key) else values[key] = value
                                }
                                null
                            }
                            else -> throw UnsupportedOperationException(call.name)
                        }
                    }
                }
                else -> throw UnsupportedOperationException(method.name)
            }
        } as SharedPreferences
}

package `in`.akashk.goldfinch

import android.content.SharedPreferences
import java.io.IOException
import java.lang.reflect.Proxy
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class QuestionSubmissionStoreTest {
    @Test
    fun `question attempts round trip without crossing owners`() {
        val store = QuestionSubmissionStore(preferences())
        val first = owner("https://one", "session")
        val second = owner("https://one/session", "other")
        store.write(first, listOf(stored("session", "one")))
        store.write(second, listOf(stored("other", "two")))

        assertEquals("one", store.read(first).single().attempt.submissionId)
        assertEquals("two", store.read(second).single().attempt.submissionId)
        assertEquals(emptyList<StoredQuestionSubmission>(), store.read(owner("https://other", "session")))
        assertEquals(
            Json.parseToJsonElement("""{"outcome":"declined"}""").jsonObject,
            store.read(first).single().attempt.response,
        )
    }

    @Test
    fun `malformed or mismatched records are rejected`() {
        val values = mutableMapOf<String, String>()
        val preferences = preferences(values)
        val store = QuestionSubmissionStore(preferences)
        val first = owner("https://one", "session")
        store.write(first, listOf(stored("session", "submission")))
        val key = values.keys.single()

        values[key] = """{"version":1,"submissions":[{"request":{"id":"q","method":"unsupported","details":{}}}]}"""
        assertThrows(IllegalArgumentException::class.java) { store.read(first) }
        values[key] = """{"version":2,"submissions":[]}"""
        assertThrows(IllegalArgumentException::class.java) { store.read(first) }
        values[key] = savedWithSession("other")
        assertThrows(IllegalArgumentException::class.java) { store.read(first) }
    }

    @Test
    fun `failed durable writes are reported`() {
        val store = QuestionSubmissionStore(preferences(commitResult = false))
        assertThrows(IOException::class.java) {
            store.write(owner("https://one", "session"), listOf(stored("session", "submission")))
        }
    }

    private fun owner(endpoint: String, sessionId: String) = ConversationOwner(endpoint, sessionId)

    private fun stored(sessionId: String, submissionId: String): StoredQuestionSubmission {
        val details = buildJsonObject {
            put("id", "q")
            put("method", "question-form")
            put("form", Json.parseToJsonElement("""{"message":"Question","requestedSchema":{"fieldOrder":[],"properties":{}}}"""))
        }
        return StoredQuestionSubmission(
            PendingRequest("q", "question-form", details),
            QuestionSubmission(
                sessionId,
                "q",
                submissionId,
                Json.parseToJsonElement("""{"outcome":"declined"}""").jsonObject,
            ),
            retry = true,
            notice = "The outcome is unknown.",
        )
    }

    private fun savedWithSession(sessionId: String): String = buildJsonObject {
        put("version", 1)
        put(
            "submissions",
            Json.parseToJsonElement(
                """[{"request":{"id":"q","method":"question-form","details":{}},"attempt":{"sessionId":"$sessionId","id":"q","submissionId":"submission","response":{"outcome":"declined"}},"retry":true}]""",
            ),
        )
    }.toString()

    private fun preferences(
        values: MutableMap<String, String> = mutableMapOf(),
        commitResult: Boolean = true,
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
                "getString" -> values[args!![0] as String] ?: args[1]
                else -> throw UnsupportedOperationException(method.name)
            }
        } as SharedPreferences
    }
}

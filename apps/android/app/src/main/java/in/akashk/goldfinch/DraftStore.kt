package `in`.akashk.goldfinch

import android.content.SharedPreferences
import java.io.IOException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put

data class StoredDraft(
    val text: String = "",
    val uncertainSend: Boolean = false,
    val appliedRecalls: Set<String> = emptySet(),
)

class DraftStore(private val preferences: SharedPreferences) {
    fun read(endpoint: String, sessionId: String): StoredDraft {
        val saved = preferences.getString(key(endpoint, sessionId), null) ?: return StoredDraft()
        val value = Json.parseToJsonElement(saved) as? JsonObject
            ?: throw IllegalArgumentException("Invalid saved draft.")
        val text = value.string("text")
        val uncertain = (value["uncertainSend"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
            ?: throw IllegalArgumentException("Invalid saved draft.")
        val recalls = value["appliedRecalls"] as? JsonArray
            ?: throw IllegalArgumentException("Invalid saved draft.")
        val ids = recalls.map { item ->
            val id = (item as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            require(!id.isNullOrBlank()) { "Invalid saved draft." }
            id
        }.toSet()
        return StoredDraft(text, uncertain, ids)
    }

    fun write(endpoint: String, sessionId: String, draft: StoredDraft) {
        val value = buildJsonObject {
            put("text", draft.text)
            put("uncertainSend", draft.uncertainSend)
            put("appliedRecalls", JsonArray(draft.appliedRecalls.map(::JsonPrimitive)))
        }
        if (!preferences.edit().putString(key(endpoint, sessionId), value.toString()).commit()) {
            throw IOException("Could not save the draft.")
        }
    }

    private fun key(endpoint: String, sessionId: String): String {
        require(endpoint.isNotBlank() && sessionId.isNotBlank()) { "Invalid draft owner." }
        return JsonArray(listOf(JsonPrimitive(endpoint), JsonPrimitive(sessionId))).toString()
    }
}

private fun JsonObject.string(key: String): String =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        ?: throw IllegalArgumentException("Invalid saved draft.")

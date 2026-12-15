package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

data class SavedSession(val id: String, val cwd: String, val path: String, val title: String)
data class SessionDirectory(val cwd: String, val sessions: List<SavedSession>)
data class Discovery(val directories: List<SessionDirectory>, val errors: List<String>)

fun parseDiscovery(data: String): Discovery {
    val root = Json.parseToJsonElement(data).jsonObject
    val type = root.requiredText("type")
    if (type == "session-discovery-error") {
        return Discovery(emptyList(), listOf(root.requiredText("message")))
    }
    require(type == "session-discovery") { "Invalid session discovery event." }
    val directories = root.requiredArray("directories").map { item ->
        val directory = item.jsonObject
        val cwd = directory.requiredText("cwd")
        val sessions = directory.requiredArray("sessions").map { value ->
            val session = value.jsonObject
            val first = session.optionalText("firstMessage").orEmpty()
            SavedSession(
                id = session.requiredText("id"),
                cwd = session.requiredText("cwd"),
                path = session.requiredText("path"),
                title = session.optionalText("name")?.takeIf(String::isNotBlank)
                    ?: first.takeIf(String::isNotBlank)
                    ?: session.requiredText("id"),
            )
        }
        SessionDirectory(cwd, sessions)
    }
    val errors = root.requiredArray("errors").map { it.jsonObject.requiredText("message") }
    return Discovery(directories, errors)
}

private fun JsonObject.requiredArray(key: String): JsonArray =
    this[key] as? JsonArray ?: throw IllegalArgumentException("Invalid $key in discovery event.")

private fun JsonObject.optionalText(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

private fun JsonObject.requiredText(key: String): String =
    optionalText(key)?.takeIf(String::isNotBlank)
        ?: throw IllegalArgumentException("Invalid $key in discovery event.")

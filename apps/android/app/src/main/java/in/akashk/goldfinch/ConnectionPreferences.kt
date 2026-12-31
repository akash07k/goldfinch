package `in`.akashk.goldfinch

import android.content.SharedPreferences
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

internal class ConnectionPreferences(private val preferences: SharedPreferences) {
    val endpoint: String get() = preferences.getString("endpoint", "").orEmpty()

    fun target(endpoint: String): ConversationTarget? {
        val prefix = if (endpoint == this.endpoint) null else endpoint
        val cwd = preferences.getString(key(prefix, "cwd"), null) ?: return null
        val sessionFile = preferences.getString(key(prefix, "sessionFile"), null)
        val sessionId = preferences.getString(key(prefix, "sessionId"), null)
        return if (sessionFile != null || sessionId != null) ConversationTarget(cwd, sessionFile, sessionId) else null
    }

    fun connected(endpoint: String) {
        val previous = this.endpoint
        val previousTarget = target(previous)
        val selected = target(endpoint)
        val editor = preferences.edit()
        if (previous != endpoint && previousTarget != null) editor.target(previous, previousTarget)
        editor.target(null, selected).putString("endpoint", endpoint).apply()
    }

    fun selected(endpoint: String, target: ConversationTarget) {
        if (endpoint != this.endpoint) return
        preferences.edit().target(null, target).target(endpoint, target).apply()
    }

    private fun SharedPreferences.Editor.target(endpoint: String?, target: ConversationTarget?): SharedPreferences.Editor =
        putString(key(endpoint, "cwd"), target?.cwd)
            .putString(key(endpoint, "sessionFile"), target?.sessionFile)
            .putString(key(endpoint, "sessionId"), target?.sessionId)

    private fun key(endpoint: String?, field: String): String =
        if (endpoint == null) field else JsonArray(listOf(JsonPrimitive(endpoint), JsonPrimitive(field))).toString()
}

package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

class BackendException(message: String, val status: Int) : Exception(message)

data class ConversationTarget(
    val cwd: String,
    val sessionFile: String? = null,
    val sessionId: String? = null,
)

class BackendApi(endpoint: String, private val client: OkHttpClient) {
    val endpoint: String

    init {
        val parsed = endpoint.trim().toHttpUrlOrNull()
        require(
            parsed != null &&
                parsed.username.isEmpty() &&
                parsed.password.isEmpty() &&
                parsed.query == null &&
                parsed.fragment == null,
        ) { "Enter an HTTP or HTTPS backend address without credentials, query, or fragment." }
        this.endpoint = parsed.toString().trimEnd('/')
    }

    fun claimController(): String =
        post("/api/controller").requiredString("id", "Invalid controller response.")

    fun heartbeat(controller: String) {
        post("/api/controller/heartbeat", controller)
    }

    fun release(controller: String) {
        post("/api/controller/release", controller)
    }

    fun open(controller: String, target: ConversationTarget): String {
        require(target.cwd.isNotBlank()) { "Enter a backend working directory." }
        val body = buildJsonObject {
            put("cwd", target.cwd)
            target.sessionFile?.let { put("sessionFile", it) }
        }
        return post("/api/conversation/open", controller, body)
            .requiredString("sessionId", "Invalid conversation response.")
    }

    fun eventRequest(controller: String, sessionId: String?): Request {
        val url = "$endpoint/api/events".toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("discovery", "1")
            .addQueryParameter("controller", controller)
        if (sessionId != null) url.addQueryParameter("session", sessionId)
        return Request.Builder().url(url.build()).build()
    }

    private fun post(path: String, controller: String? = null, body: JsonObject? = null): JsonObject {
        val content = (body?.toString() ?: "").toRequestBody(
            if (body == null) null else "application/json".toMediaType(),
        )
        val request = Request.Builder().url("$endpoint$path").post(content)
        if (controller != null) request.header("x-goldfinch-controller", controller)
        client.newCall(request.build()).execute().use { response ->
            return response.readJson()
        }
    }

    private fun Response.readJson(): JsonObject {
        val text = body?.string().orEmpty()
        val value = try {
            Json.parseToJsonElement(text).jsonObject
        } catch (_: IllegalArgumentException) {
            if (!isSuccessful) throw BackendException("Backend request failed (HTTP $code).", code)
            throw IllegalArgumentException("The backend returned an invalid response.")
        }
        if (!isSuccessful) {
            val error = value["error"] as? JsonObject
            val message = (error?.get("message") as? JsonPrimitive)
                ?.takeIf { it.isString }?.contentOrNull
            throw BackendException(message ?: "Backend request failed (HTTP $code).", code)
        }
        return value
    }
}

private fun JsonObject.requiredString(key: String, message: String): String {
    val value = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    require(!value.isNullOrBlank()) { message }
    return value
}

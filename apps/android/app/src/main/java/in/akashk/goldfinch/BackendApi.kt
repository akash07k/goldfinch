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
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink

class BackendException(message: String, val status: Int) : Exception(message)

data class ConversationTarget(
    val cwd: String,
    val sessionFile: String? = null,
    val sessionId: String? = null,
)

enum class SendMode(val wireValue: String) {
    Steer("steer"),
    FollowUp("followUp"),
}

enum class RecallClaim(val wireValue: String) {
    Claimed("claimed"),
    Other("other"),
    Review("review"),
    Gone("gone"),
}

enum class QuestionResult(val wireValue: String) {
    Accepted("accepted"),
    Settled("settled"),
    Interrupted("interrupted"),
    Unknown("unknown"),
}

class QuestionSubmission(
    val sessionId: String,
    val id: String,
    val submissionId: String,
    response: JsonObject,
) {
    val response: JsonObject = Json.parseToJsonElement(response.toString()).jsonObject
}

class BackendApi(endpoint: String, private val client: OkHttpClient) {
    val endpoint: String
    private val requestClient = client.newBuilder()
        .retryOnConnectionFailure(false)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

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

    fun send(controller: String, sessionId: String, text: String, mode: SendMode) {
        require(text.isNotBlank()) { "Enter a message." }
        val body = buildJsonObject {
            require(sessionId.isNotBlank()) { "The conversation is no longer open." }
            put("sessionId", sessionId)
            put("text", text)
            put("mode", mode.wireValue)
        }
        post("/api/conversation/prompt", controller, body).requireOk()
    }

    fun stop(controller: String, sessionId: String): String? {
        val result = post("/api/conversation/stop", controller, sessionBody(sessionId))
        result.requireOk()
        return result["recallId"]?.let {
            result.requiredString("recallId", "Invalid stop recall receipt.")
        }
    }

    fun recall(controller: String, sessionId: String): Int {
        val result = post("/api/conversation/recall", controller, sessionBody(sessionId))
        result.requireOk()
        val count = (result["count"] as? JsonPrimitive)?.takeIf { !it.isString }
            ?.contentOrNull?.toIntOrNull()
        require(count != null && count >= 0) { "Invalid queue recall response." }
        return count
    }

    fun claimRecall(controller: String, sessionId: String, id: String, review: Boolean): RecallClaim {
        val body = buildJsonObject {
            require(sessionId.isNotBlank() && id.isNotBlank()) { "Invalid queue recall." }
            put("sessionId", sessionId)
            put("id", id)
            put("review", review)
        }
        val status = post("/api/conversation/recall/claim", controller, body)
            .requiredString("status", "Invalid queue recall claim.")
        return RecallClaim.entries.find { it.wireValue == status }
            ?: throw IllegalArgumentException("Invalid queue recall claim.")
    }

    fun acknowledgeRecall(controller: String, sessionId: String, id: String) {
        val body = buildJsonObject {
            require(sessionId.isNotBlank() && id.isNotBlank()) { "Invalid queue recall." }
            put("sessionId", sessionId)
            put("id", id)
        }
        post("/api/conversation/recall/acknowledge", controller, body).requireOk()
    }

    fun respondInput(controller: String, sessionId: String, id: String, value: String?) {
        val body = buildJsonObject {
            require(sessionId.isNotBlank() && id.isNotBlank()) { "Invalid input request." }
            put("sessionId", sessionId)
            put("id", id)
            put("value", value)
        }
        post("/api/conversation/input", controller, body).requireOk()
    }

    fun respondQuestion(controller: String, submission: QuestionSubmission): QuestionResult {
        val body = buildJsonObject {
            require(
                submission.sessionId.isNotBlank() && submission.id.isNotBlank() &&
                    submission.submissionId.isNotBlank(),
            ) { "Invalid question submission." }
            put("sessionId", submission.sessionId)
            put("id", submission.id)
            put("submissionId", submission.submissionId)
            put("response", submission.response)
        }
        val status = post("/api/conversation/question-response", controller, body)
            .requiredString("status", "Invalid question submission response.")
        return QuestionResult.entries.find { it.wireValue == status }
            ?: throw IllegalArgumentException("Invalid question submission response.")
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
        val oneShot = object : RequestBody() {
            override fun contentType(): MediaType? = content.contentType()
            override fun contentLength(): Long = content.contentLength()
            override fun isOneShot(): Boolean = true
            override fun writeTo(sink: BufferedSink) = content.writeTo(sink)
        }
        val request = Request.Builder().url("$endpoint$path").post(oneShot)
        if (controller != null) request.header("x-goldfinch-controller", controller)
        requestClient.newCall(request.build()).execute().use { response ->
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

private fun sessionBody(sessionId: String): JsonObject = buildJsonObject {
    require(sessionId.isNotBlank()) { "The conversation is no longer open." }
    put("sessionId", sessionId)
}

private fun JsonObject.requireOk() {
    require(this["ok"] == JsonPrimitive(true)) { "The backend returned an invalid response." }
}

private fun JsonObject.requiredString(key: String, message: String): String {
    val value = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    require(!value.isNullOrBlank()) { message }
    return value
}

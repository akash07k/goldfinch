package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import java.util.ArrayDeque
import java.util.Base64

class BackendException(message: String, val status: Int, val code: String? = null) : Exception(message) {
    fun definitelyNotStarted(): Boolean =
        (status == 409 && code == "controller-expired") ||
            (status == 400 && code == "invalid-request")
}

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

data class SoundPayload(val data: ByteArray?, val warning: String?)

enum class NotificationSource(val wireValue: String) {
    Backend("backend"),
    Frontend("frontend"),
}

enum class NotificationKind(val wireValue: String) {
    Success("success"),
    Info("info"),
    Warning("warning"),
    Error("error"),
    Completion("completion"),
    Input("input"),
}

data class NotificationDraft(
    val source: NotificationSource,
    val kind: NotificationKind,
    val message: String,
    val sessionId: String? = null,
)

data class Notification(
    val id: String,
    val createdAt: String,
    val source: NotificationSource,
    val kind: NotificationKind,
    val message: String,
    val sessionId: String? = null,
) {
    fun matches(draft: NotificationDraft): Boolean =
        source == draft.source &&
            kind == draft.kind &&
            message == draft.message &&
            sessionId == draft.sessionId
}

data class PendingNotification(
    val id: String,
    val sessionId: String,
    val cwd: String,
    val sessionFile: String?,
    val title: String,
    val method: String,
)

data class NotificationDeliveryState(
    val queued: Int = 0,
    val sending: Boolean = false,
    val overflow: Int = 0,
    val failed: Int = 0,
    val uncertain: Int = 0,
    val message: String = "",
)

private data class QueuedNotification(
    val endpoint: String,
    val notification: NotificationDraft,
)

class NotificationDelivery(
    private val scope: CoroutineScope,
    private val send: suspend (String, NotificationDraft) -> Unit,
    private val limit: Int = 50,
) {
    private val lock = Any()
    private val queue = ArrayDeque<QueuedNotification>()
    private val mutableState = MutableStateFlow(NotificationDeliveryState())
    val state = mutableState.asStateFlow()
    private var connectedEndpoint: String? = null
    private var sending = false

    init {
        require(limit > 0) { "Invalid notification queue limit." }
    }

    fun setConnected(endpoint: String?) {
        synchronized(lock) {
            connectedEndpoint = endpoint?.takeIf(String::isNotBlank)
            if (connectedEndpoint != null) publishLocked()
        }
        flush()
    }

    fun record(endpoint: String, notification: NotificationDraft) {
        require(endpoint.isNotBlank()) { "Invalid notification backend." }
        require(notification.source == NotificationSource.Frontend) { "Invalid frontend notification." }
        require(notification.message.isNotBlank()) { "Invalid notification message." }
        synchronized(lock) {
            if (queue.size >= limit) {
                publishLocked(
                    overflow = mutableState.value.overflow + 1,
                    message = "Notification queue is full; a notification was not retained.",
                )
                return
            }
            queue.addLast(QueuedNotification(endpoint, notification))
            publishLocked()
        }
        flush()
    }

    private fun flush() {
        val next = synchronized(lock) {
            val endpoint = connectedEndpoint
            if (sending || endpoint == null || queue.isEmpty()) return
            val match = queue.firstOrNull { it.endpoint == endpoint }
            if (match == null) {
                publishLocked(
                    message = "Queued notifications belong to a different backend and cannot be sent.",
                )
                return
            }
            queue.remove(match)
            sending = true
            match.also { publishLocked(message = "") }
        }
        scope.launch {
            try {
                send(next.endpoint, next.notification)
            } catch (error: BackendException) {
                synchronized(lock) {
                    if (error.status in 400..499) {
                        publishLocked(
                            failed = mutableState.value.failed + 1,
                            message = "Notification not saved: ${error.message}",
                        )
                    } else {
                        uncertainLocked(error)
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                synchronized(lock) { uncertainLocked(error) }
            } finally {
                synchronized(lock) {
                    sending = false
                    publishLocked()
                }
                flush()
            }
        }
    }

    private fun uncertainLocked(error: Exception) {
        publishLocked(
            uncertain = mutableState.value.uncertain + 1,
            message = "A notification's save result is uncertain; it will not be retried." +
                error.message?.let { " $it" }.orEmpty(),
        )
    }

    private fun publishLocked(
        overflow: Int = mutableState.value.overflow,
        failed: Int = mutableState.value.failed,
        uncertain: Int = mutableState.value.uncertain,
        message: String = mutableState.value.message,
    ) {
        mutableState.value = NotificationDeliveryState(
            queued = queue.size,
            sending = sending,
            overflow = overflow,
            failed = failed,
            uncertain = uncertain,
            message = message,
        )
    }
}

sealed interface InputResponseValue {
    data class Text(val value: String) : InputResponseValue
    data class Selection(val value: String) : InputResponseValue
    data class Confirmation(val value: Boolean) : InputResponseValue
    data class ProjectTrust(val value: ProjectTrustResponse) : InputResponseValue
    data object Cancel : InputResponseValue
}

enum class ProjectTrustResponse(val wireValue: JsonPrimitive) {
    Trust(JsonPrimitive(true)),
    Deny(JsonPrimitive(false)),
    TrustSession(JsonPrimitive("trust-session")),
    DenySession(JsonPrimitive("deny-session")),
    TrustParent(JsonPrimitive("trust-parent")),
}

class BackendApi(endpoint: String, private val client: OkHttpClient) {
    val endpoint: String
    private val requestClient = client.newBuilder()
        .retryOnConnectionFailure(false)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()
    private val readClient = requestClient.newBuilder().retryOnConnectionFailure(true).build()
    private val promptClient = requestClient.forPrompt()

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

    fun open(controller: String, target: ConversationTarget, selectionId: String): String {
        require(target.cwd.isNotBlank()) { "Enter a backend working directory." }
        val body = buildJsonObject {
            put("cwd", target.cwd)
            target.sessionFile?.let { put("sessionFile", it) }
            put("selectionId", selectionId)
        }
        return post("/api/conversation/open", controller, body)
            .requiredString("sessionId", "Invalid conversation response.")
    }

    fun transcriptPage(controller: String, sessionId: String, anchor: String, end: String, limit: Int, newer: Boolean = false): TranscriptPage {
        require(listOf(sessionId, anchor, end).all(String::isNotBlank) && limit > 0) { "Invalid transcript page request." }
        return parseTranscriptPage(post("/api/conversation/transcript-page", controller, buildJsonObject {
            put("sessionId", sessionId)
            put("anchor", anchor)
            put("end", end)
            put("limit", limit)
            if (newer) put("direction", "newer")
        }))
    }

    suspend fun send(controller: String, sessionId: String, text: String, mode: SendMode) {
        require(text.isNotBlank()) { "Enter a message." }
        val body = buildJsonObject {
            require(sessionId.isNotBlank()) { "The conversation is no longer open." }
            put("sessionId", sessionId)
            put("text", text)
            put("mode", mode.wireValue)
        }
        val request = postRequest("/api/conversation/prompt", controller, body)
        promptClient.newCall(request).awaitResponse { it.readJsonValue().jsonObject.requireOk() }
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

    fun respondInput(
        controller: String,
        sessionId: String,
        id: String,
        value: InputResponseValue,
    ) {
        val body = buildJsonObject {
            require(sessionId.isNotBlank() && id.isNotBlank()) { "Invalid input request." }
            put("sessionId", sessionId)
            put("id", id)
            put("value", value.toJson())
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

    fun sound(controller: String, theme: String, cue: String): SoundPayload {
        val url = "$endpoint/api/settings/sound".toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("theme", theme)
            .addQueryParameter("cue", cue)
            .build()
        val response = requestClient.newCall(
            Request.Builder().url(url).header("x-goldfinch-controller", controller).get().build(),
        ).execute().use { it.readJsonValue().jsonObject }
        val data = when (val value = response["data"]) {
            is JsonNull -> null
            is JsonPrimitive -> {
                val encoded = value.takeIf { it.isString }?.contentOrNull
                    ?: throw IllegalArgumentException("The backend returned an invalid sound.")
                Base64.getDecoder().decode(encoded)
            }
            else -> throw IllegalArgumentException("The backend returned an invalid sound.")
        }
        val warning = when (val value = response["warning"]) {
            null, JsonNull -> null
            is JsonPrimitive -> value.takeIf { it.isString }?.contentOrNull
                ?: throw IllegalArgumentException("The backend returned an invalid sound warning.")
            else -> throw IllegalArgumentException("The backend returned an invalid sound warning.")
        }
        return SoundPayload(data, warning)
    }

    fun saveFeedback(controller: String, settings: FeedbackSettings): JsonObject {
        val body = buildJsonObject {
            put("kind", "feedback")
            put("value", settings.toJson())
        }
        return try {
            post("/api/settings/accessibility", controller, body)
        } catch (error: BackendException) {
            val message = when {
                error.status == 400 && error.message == "Invalid accessibility preferences" ->
                    "The backend rejected these accessibility settings. Check that the backend matches this app version."
                error.status == 404 ->
                    "This backend does not support accessibility settings. Update the backend."
                else -> throw error
            }
            throw BackendException(message, error.status, error.code)
        }
    }

    fun notifications(controller: String): List<Notification> =
        parseNotificationHistory(get("/api/notifications", controller).jsonObject)

    fun pendingNotifications(controller: String): List<PendingNotification> =
        parsePendingNotifications(get("/api/notifications/pending", controller))

    fun notificationWriteFailures(controller: String): Int =
        parseNotificationStatus(get("/api/notifications/status", controller).jsonObject)

    fun appendNotification(controller: String, draft: NotificationDraft): Notification {
        require(draft.source == NotificationSource.Frontend) { "Invalid frontend notification." }
        val body = buildJsonObject {
            put("type", "append")
            put("value", draft.toJson())
        }
        val saved = parseNotification(post("/api/notifications", controller, body))
        require(saved.matches(draft)) {
            "The notification acknowledgment did not match the request."
        }
        return saved
    }

    fun removeNotification(controller: String, id: String) {
        require(id.isNotBlank()) { "Invalid notification ID." }
        post("/api/notifications", controller, buildJsonObject {
            put("type", "remove")
            put("value", id)
        }).requireOk()
    }

    fun clearNotifications(controller: String) {
        post("/api/notifications", controller, buildJsonObject { put("type", "clear") }).requireOk()
    }

    fun eventRequest(controller: String, sessionId: String?): Request {
        val url = "$endpoint/api/events".toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("discovery", "1")
            .addQueryParameter("controller", controller)
        if (sessionId != null) url.addQueryParameter("session", sessionId)
        return Request.Builder().url(url.build()).build()
    }

    private fun get(path: String, controller: String): JsonElement {
        val request = Request.Builder()
            .url("$endpoint$path")
            .header("x-goldfinch-controller", controller)
            .get()
            .build()
        return readClient.newCall(request).execute().use { it.readJsonValue() }
    }

    private fun post(path: String, controller: String? = null, body: JsonObject? = null): JsonObject {
        requestClient.newCall(postRequest(path, controller, body)).execute().use { response ->
            return response.readJsonValue().jsonObject
        }
    }

    private fun postRequest(path: String, controller: String?, body: JsonObject?): Request {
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
        return request.build()
    }

    private fun Response.readJsonValue(): JsonElement {
        val text = body?.string().orEmpty()
        val value = try {
            Json.parseToJsonElement(text)
        } catch (_: IllegalArgumentException) {
            if (!isSuccessful) throw BackendException("Backend request failed (HTTP $code).", code)
            throw IllegalArgumentException("The backend returned an invalid response.")
        }
        if (!isSuccessful) {
            val error = (value as? JsonObject)?.get("error") as? JsonObject
            val message = (error?.get("message") as? JsonPrimitive)
                ?.takeIf { it.isString }?.contentOrNull
            val errorCode = (error?.get("code") as? JsonPrimitive)
                ?.takeIf { it.isString }?.contentOrNull
            throw BackendException(message ?: "Backend request failed (HTTP $code).", code, errorCode)
        }
        return value
    }
}

private fun InputResponseValue.toJson(): JsonElement = when (this) {
    is InputResponseValue.Text -> JsonPrimitive(value)
    is InputResponseValue.Selection -> JsonPrimitive(value)
    is InputResponseValue.Confirmation -> JsonPrimitive(value)
    is InputResponseValue.ProjectTrust -> value.wireValue
    InputResponseValue.Cancel -> JsonNull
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

private fun NotificationDraft.toJson(): JsonObject = buildJsonObject {
    require(source == NotificationSource.Frontend) { "Invalid frontend notification." }
    require(message.isNotBlank()) { "Invalid notification message." }
    require(sessionId == null || sessionId.isNotBlank()) { "Invalid notification session." }
    put("source", source.wireValue)
    put("kind", kind.wireValue)
    put("message", message)
    sessionId?.let { put("sessionId", it) }
}

private fun parseNotificationHistory(root: JsonObject): List<Notification> {
    root.strictKeys(setOf("entries"), message = "Invalid notification history.")
    val entries = root["entries"] as? JsonArray ?: throw IllegalArgumentException("Invalid notification history.")
    require(entries.size <= 200) { "Invalid notification history." }
    return entries.map(::parseNotification)
}

private fun parseNotification(value: JsonElement): Notification {
    val item = value as? JsonObject ?: throw IllegalArgumentException("Invalid notification.")
    item.strictKeys(
        setOf("id", "createdAt", "source", "kind", "message"),
        setOf("sessionId"),
        "Invalid notification.",
    )
    return Notification(
        id = item.notificationString("id"),
        createdAt = item.notificationString("createdAt"),
        source = NotificationSource.entries.find { it.wireValue == item.notificationString("source") }
            ?: throw IllegalArgumentException("Invalid notification."),
        kind = NotificationKind.entries.find { it.wireValue == item.notificationString("kind") }
            ?: throw IllegalArgumentException("Invalid notification."),
        message = item.notificationString("message"),
        sessionId = item.notificationOptionalString("sessionId"),
    )
}

private fun parsePendingNotifications(value: JsonElement): List<PendingNotification> {
    val entries = value as? JsonArray ?: throw IllegalArgumentException("Invalid pending notifications.")
    return entries.map { element ->
        val item = element as? JsonObject ?: throw IllegalArgumentException("Invalid pending notification.")
        item.strictKeys(
            setOf("id", "sessionId", "cwd", "title", "method"),
            setOf("sessionFile"),
            "Invalid pending notification.",
        )
        val method = item.notificationString("method")
        require(method in setOf("select", "confirm", "input", "editor", "project-trust", "question")) {
            "Invalid pending notification."
        }
        PendingNotification(
            id = item.notificationString("id"),
            sessionId = item.notificationString("sessionId"),
            cwd = item.notificationString("cwd"),
            sessionFile = item.notificationOptionalString("sessionFile"),
            title = item.notificationString("title", allowEmpty = true),
            method = method,
        )
    }
}

private fun parseNotificationStatus(root: JsonObject): Int {
    root.strictKeys(setOf("writeFailures"), message = "Invalid notification status.")
    val value = root["writeFailures"] as? JsonPrimitive
    val failures = value?.takeIf { !it.isString }?.contentOrNull?.toIntOrNull()
    require(failures != null && failures >= 0) { "Invalid notification status." }
    return failures
}

private fun JsonObject.strictKeys(
    required: Set<String>,
    optional: Set<String> = emptySet(),
    message: String,
) {
    require(keys.containsAll(required) && keys.all { it in required + optional }) { message }
}

private fun JsonObject.notificationString(key: String, allowEmpty: Boolean = false): String {
    val value = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    require(value != null && (allowEmpty || value.isNotBlank())) { "Invalid notification value." }
    return value
}

private fun JsonObject.notificationOptionalString(key: String): String? {
    if (key !in this) return null
    return notificationString(key)
}

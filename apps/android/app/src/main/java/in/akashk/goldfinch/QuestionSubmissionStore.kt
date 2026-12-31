package `in`.akashk.goldfinch

import android.content.SharedPreferences
import java.io.IOException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

data class StoredQuestionSubmission(
    val request: PendingRequest,
    val attempt: QuestionSubmission,
    val retry: Boolean,
    val notice: String?,
)

interface QuestionSubmissionPersistence {
    fun read(owner: ConversationOwner): List<StoredQuestionSubmission>
    fun write(owner: ConversationOwner, submissions: List<StoredQuestionSubmission>)
}

class QuestionSubmissionStore(
    private val preferences: SharedPreferences,
) : QuestionSubmissionPersistence {
    override fun read(owner: ConversationOwner): List<StoredQuestionSubmission> {
        val saved = preferences.getString(key(owner), null) ?: return emptyList()
        val root = Json.parseToJsonElement(saved) as? JsonObject
            ?: throw IllegalArgumentException("Invalid saved question submissions.")
        val version = (root["version"] as? JsonPrimitive)
            ?.takeUnless { it.isString }?.intOrNull
        require(version == 1) { "Unsupported saved question submissions." }
        val values = root["submissions"] as? JsonArray
            ?: throw IllegalArgumentException("Invalid saved question submissions.")
        val submissions = values.map { value ->
            parseSubmission(value as? JsonObject, owner)
        }
        require(submissions.map { it.request.method to it.request.id }.toSet().size == submissions.size) {
            "Duplicate saved question submissions."
        }
        return submissions
    }

    override fun write(owner: ConversationOwner, submissions: List<StoredQuestionSubmission>) {
        require(submissions.map { it.request.method to it.request.id }.toSet().size == submissions.size) {
            "Duplicate question submissions."
        }
        val value = buildJsonObject {
            put("version", 1)
            put("submissions", buildJsonArray {
                submissions.forEach { submission ->
                    require(submission.request.method == "question-form") {
                        "Only question-form submissions can be saved."
                    }
                    require(
                        submission.attempt.sessionId == owner.sessionId &&
                            submission.attempt.id == submission.request.id,
                    ) {
                        "Question submission does not match its owner."
                    }
                    add(buildJsonObject {
                        put("request", buildJsonObject {
                            put("id", submission.request.id)
                            put("method", submission.request.method)
                            put("details", submission.request.details)
                        })
                        put("attempt", buildJsonObject {
                            put("sessionId", submission.attempt.sessionId)
                            put("id", submission.attempt.id)
                            put("submissionId", submission.attempt.submissionId)
                            put("response", submission.attempt.response)
                        })
                        put("retry", submission.retry)
                        submission.notice?.let { put("notice", it) }
                    })
                }
            })
        }
        if (!preferences.edit().putString(key(owner), value.toString()).commit()) {
            throw IOException("Could not save question submissions.")
        }
    }

    private fun parseSubmission(value: JsonObject?, owner: ConversationOwner): StoredQuestionSubmission {
        val record = value ?: throw IllegalArgumentException("Invalid saved question submission.")
        val request = record["request"] as? JsonObject
            ?: throw IllegalArgumentException("Invalid saved question request.")
        val id = request.requiredText("id")
        val method = request.requiredText("method")
        val details = request["details"] as? JsonObject
            ?: throw IllegalArgumentException("Invalid saved question request.")
        require(method == "question-form") { "Unsupported saved question request." }

        val attempt = record["attempt"] as? JsonObject
            ?: throw IllegalArgumentException("Invalid saved question attempt.")
        val sessionId = attempt.requiredText("sessionId")
        val requestId = attempt.requiredText("id")
        val submissionId = attempt.requiredText("submissionId")
        val response = attempt["response"] as? JsonObject
            ?: throw IllegalArgumentException("Invalid saved question response.")
        require(sessionId == owner.sessionId && requestId == id) {
            "Saved question submission does not match its owner."
        }
        val retry = (record["retry"] as? JsonPrimitive)
            ?.takeUnless { it.isString }?.booleanOrNull
            ?: throw IllegalArgumentException("Invalid saved question outcome.")
        val notice = record["notice"]?.let { element ->
            (element as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                ?: throw IllegalArgumentException("Invalid saved question notice.")
        }
        return StoredQuestionSubmission(
            PendingRequest(id, method, details),
            QuestionSubmission(sessionId, requestId, submissionId, response),
            retry,
            notice,
        )
    }

    private fun key(owner: ConversationOwner): String {
        require(owner.endpoint.isNotBlank() && owner.sessionId.isNotBlank()) {
            "Invalid question submission owner."
        }
        return JsonArray(
            listOf(JsonPrimitive(owner.endpoint), JsonPrimitive(owner.sessionId)),
        ).toString()
    }
}

private fun JsonObject.requiredText(key: String): String =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        ?.takeIf(String::isNotBlank)
        ?: throw IllegalArgumentException("Invalid saved question submission.")

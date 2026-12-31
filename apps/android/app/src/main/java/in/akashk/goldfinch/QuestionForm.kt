package `in`.akashk.goldfinch

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

data class QuestionOption(
    val value: String,
    val label: String,
    val description: String? = null,
    val recommended: Boolean = false,
)

data class QuestionField(
    val key: String,
    val type: String,
    val title: String,
    val description: String?,
    val options: List<QuestionOption>?,
    val required: Boolean,
    val strict: Boolean,
    val allowComment: Boolean,
    val default: JsonElement?,
    val context: String? = null,
)

sealed interface QuestionAnswer {
    data object Skipped : QuestionAnswer
    data class Selected(val value: String) : QuestionAnswer
    data class Custom(val text: String) : QuestionAnswer
    data class Value(val value: JsonPrimitive) : QuestionAnswer
    data class Multi(val values: List<String>, val custom: String? = null) : QuestionAnswer
}

data class QuestionDraft(
    val answer: QuestionAnswer? = null,
    val comment: String? = null,
    val numericText: String? = null,
    val customText: String? = null,
)

class QuestionForm(val message: String, val fields: List<QuestionField>, val context: String? = null) {
    fun initialDraft(): Map<String, QuestionDraft> = fields.associate { field ->
        val value = field.default
        val answer = when {
            value == null -> null
            field.type == "array" -> QuestionAnswer.Multi((value as JsonArray).map { it.string() })
            field.type == "string" && field.options != null -> {
                val text = value.string()
                if (field.options.any { it.value == text }) QuestionAnswer.Selected(text)
                else QuestionAnswer.Custom(text)
            }
            else -> QuestionAnswer.Value(value as JsonPrimitive)
        }
        field.key to QuestionDraft(answer)
    }

    fun submittedDraft(submission: JsonObject): Map<String, QuestionDraft> {
        require(submission["outcome"] == JsonPrimitive("answered")) { "The submission has no answers." }
        val answers = submission["answers"] as? JsonObject
            ?: throw IllegalArgumentException("Invalid submitted answers.")
        require(answers.keys == fields.map { it.key }.toSet()) { "Invalid submitted answers." }
        val draft = fields.associate { field ->
            val entry = answers[field.key] as? JsonObject
                ?: throw IllegalArgumentException("Invalid submitted answer.")
            val answer = when (entry["kind"]?.string()) {
                "skipped" -> QuestionAnswer.Skipped
                "selected" -> QuestionAnswer.Selected(entry.getValue("value").string())
                "custom" -> QuestionAnswer.Custom(entry.getValue("text").string())
                "value" -> QuestionAnswer.Value(
                    entry["value"] as? JsonPrimitive ?: throw IllegalArgumentException("Invalid submitted answer."),
                )
                "multi" -> QuestionAnswer.Multi(
                    (entry["values"] as? JsonArray
                        ?: throw IllegalArgumentException("Invalid submitted answer.")).map { it.string() },
                    entry["custom"]?.string(),
                )
                else -> throw IllegalArgumentException("Invalid submitted answer.")
            }
            field.key to QuestionDraft(answer, entry["comment"]?.string())
        }
        require(response(draft) == submission) { "Invalid submitted answers." }
        return draft
    }

    fun response(draft: Map<String, QuestionDraft>): JsonObject {
        require(draft.keys == fields.map { it.key }.toSet()) { "Question draft is incomplete." }
        return buildJsonObject {
            put("outcome", "answered")
            put("answers", buildJsonObject {
                for (field in fields) {
                    val entry = draft.getValue(field.key)
                    val answer = entry.answer ?: QuestionAnswer.Skipped
                    fun valid(condition: Boolean, reason: String) {
                        require(condition) { "${field.title}: $reason" }
                    }
                    if (entry.numericText != null) {
                        val number = entry.numericText.toDoubleOrNull()
                        valid(number != null && number.isFinite(), "Enter a number or choose another answer.")
                        if (field.type == "integer") valid(number!! % 1.0 == 0.0, "Enter a whole number.")
                        val numericAnswer = (answer as? QuestionAnswer.Value)?.value
                        valid(
                            field.type in setOf("number", "integer") &&
                                numericAnswer != null && !numericAnswer.isString && numericAnswer.doubleOrNull == number,
                            "Enter a number or choose another answer.",
                        )
                    }
                    if (entry.comment != null) {
                        valid(field.allowComment, "Comments are not allowed.")
                        valid(answer != QuestionAnswer.Skipped || entry.comment.isEmpty(), "Remove the comment or provide an answer.")
                    }
                    when (answer) {
                        QuestionAnswer.Skipped -> valid(!field.required, "An answer is required.")
                        is QuestionAnswer.Selected -> valid(
                            field.type == "string" && field.options?.any { it.value == answer.value } == true,
                            "Choose a valid option.",
                        )
                        is QuestionAnswer.Custom -> valid(
                            field.type != "array" && (field.type != "string" || field.options != null) && !field.strict,
                            "Custom answers are not allowed.",
                        )
                        is QuestionAnswer.Multi -> {
                            val allowed = field.options?.map { it.value }.orEmpty()
                            val defaults = (field.default as? JsonArray)?.map { it.string() }.orEmpty()
                            valid(
                                field.type == "array" && answer.values.distinct().size == answer.values.size &&
                                    answer.values.all { it in allowed || (!field.strict && it in defaults) } &&
                                    (!field.strict || answer.custom == null),
                                "Choose valid options.",
                            )
                        }
                        is QuestionAnswer.Value -> {
                            val value = answer.value
                            val number = value.takeIf { !it.isString }?.doubleOrNull
                            valid(
                                field.options == null && when (field.type) {
                                    "string" -> value.isString
                                    "boolean" -> !value.isString && value.booleanOrNull != null
                                    "number" -> number != null && number.isFinite()
                                    "integer" -> number != null && number.isFinite() && number % 1.0 == 0.0
                                    else -> false
                                },
                                "Enter a valid answer.",
                            )
                        }
                    }
                    put(field.key, buildJsonObject {
                        when (answer) {
                            QuestionAnswer.Skipped -> put("kind", "skipped")
                            is QuestionAnswer.Selected -> { put("kind", "selected"); put("value", answer.value) }
                            is QuestionAnswer.Custom -> { put("kind", "custom"); put("text", answer.text) }
                            is QuestionAnswer.Value -> { put("kind", "value"); put("value", answer.value) }
                            is QuestionAnswer.Multi -> {
                                put("kind", "multi")
                                putJsonArray("values") { answer.values.forEach { add(JsonPrimitive(it)) } }
                                answer.custom?.let { put("custom", it) }
                            }
                        }
                        if (answer != QuestionAnswer.Skipped) entry.comment?.let { put("comment", it) }
                    })
                }
            })
        }
    }

    companion object {
        fun parse(value: JsonObject): QuestionForm {
            val message = value.getValue("message").string()
            val schema = value.getValue("requestedSchema").jsonObject
            val order = (schema.getValue("fieldOrder") as JsonArray).map { it.string() }
            val properties = schema.getValue("properties").jsonObject
            require(order.size == properties.size && order.toSet().size == order.size && order.all { it in properties }) {
                "Invalid question field order."
            }
            val fields = order.map { key ->
                val field = properties.getValue(key).jsonObject
                val type = field.getValue("type").string()
                require(type in setOf("string", "boolean", "number", "integer", "array")) { "Unsupported question field." }
                val optionSource = if (type == "array") field.getValue("items").jsonObject else field
                val values = when {
                    "enum" in optionSource -> (optionSource.getValue("enum") as JsonArray).map { it.string() }
                    "oneOf" in optionSource -> (optionSource.getValue("oneOf") as JsonArray).map { it.jsonObject.getValue("const").string() }
                    "anyOf" in optionSource -> (optionSource.getValue("anyOf") as JsonArray).map { it.jsonObject.getValue("const").string() }
                    else -> null
                }
                require(type != "array" || values != null) { "Invalid question options." }
                require(values == null || values.distinct().size == values.size) { "Invalid question options." }
                val names = when {
                    "enumNames" in field -> (field.getValue("enumNames") as JsonArray).map { it.string() }
                    "oneOf" in optionSource -> (optionSource.getValue("oneOf") as JsonArray).map { it.jsonObject.getValue("title").string() }
                    "anyOf" in optionSource -> (optionSource.getValue("anyOf") as JsonArray).map { it.jsonObject.getValue("title").string() }
                    else -> values
                }
                require(names == null || names.size == values?.size) { "Invalid question option labels." }
                val metadata = (field["optionMetadata"] as? JsonArray)?.map { it.jsonObject }.orEmpty()
                val options = values?.mapIndexed { index, option ->
                    val info = metadata.find { it["value"]?.string() == option }
                    QuestionOption(option, names!![index], info?.get("description")?.string(), info?.bool("recommended") ?: false)
                }
                val validation = field["validation"] as? JsonObject
                QuestionField(
                    key, type, field["title"]?.string()?.ifBlank { key.ifBlank { "Question" } } ?: key.ifBlank { "Question" },
                    field["description"]?.string(), options, validation?.bool("required") ?: false,
                    validation?.bool("strict") ?: false, field.bool("allowComment") ?: false, field["default"],
                    field["context"]?.string(),
                )
            }
            return QuestionForm(message, fields, value["context"]?.string())
        }
    }
}

private fun JsonElement.string(): String {
    val value = this as? JsonPrimitive
    require(value != null && value.isString) { "Invalid question text." }
    return requireNotNull(value.contentOrNull)
}

private fun JsonObject.bool(key: String): Boolean? {
    val value = this[key] ?: return null
    require(value is JsonPrimitive && !value.isString && value.booleanOrNull != null) { "Invalid question flag." }
    return value.booleanOrNull
}

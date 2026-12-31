package `in`.akashk.goldfinch

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive

data class TranscriptEntry(val id: String, val entry: JsonObject)
data class StreamingMessage(val id: String, val message: JsonObject)
enum class ToolStatus { Running, Success, Error }

data class Transcript(
    val sessionId: String,
    val entries: List<TranscriptEntry>,
    val streaming: StreamingMessage?,
    val tools: Map<String, ToolStatus> = emptyMap(),
    val revision: String? = null,
    val anchor: String? = null,
    val hasOlder: Boolean = false,
    val before: String? = null,
    val pageLimit: Int = 50,
)

fun transcriptSnapshot(session: JsonObject, previous: Transcript?): Transcript {
    val id = session.text("sessionId")
    val incoming = session.array("entries").map(::parseTranscriptEntry)
    require(incoming.map { it.id }.distinct().size == incoming.size) { "Invalid transcript: duplicate entry." }
    val window = session["transcriptWindow"] as? JsonObject
    val revision = window?.optionalText("revision")
    val anchor = window?.optionalText("anchor")
    val before = window?.optionalText("before")
    val limit = if (window == null) 50 else window["limit"]?.jsonPrimitive?.intOrNull
        ?: throw IllegalArgumentException("Invalid transcript page size.")
    require(limit > 0) { "Invalid transcript page size." }
    val entries = if (previous?.sessionId == id && previous.entries == incoming) previous.entries else incoming
    val streaming = session["streaming"]?.let { value ->
        val item = value.objectValue()
        StreamingMessage(item.text("id"), item.required("message").objectValue())
    }
    val idle = session.required("idle").jsonPrimitive.booleanOrNull
        ?: throw IllegalArgumentException("Invalid conversation: missing idle state.")
    return Transcript(
        id, entries, streaming, if (!idle && previous?.sessionId == id) previous.tools else emptyMap(),
        revision, anchor, before != null, before, limit,
    )
}

private fun parseTranscriptEntry(value: JsonElement): TranscriptEntry {
    val item = value.objectValue()
    return TranscriptEntry(item.text("id"), item.required("entry").objectValue())
}

data class TranscriptPage(
    val anchor: String,
    val entries: List<TranscriptEntry>,
    val before: String?,
    val end: String?,
    val hasNewer: Boolean,
)

fun parseTranscriptPage(value: JsonObject): TranscriptPage = TranscriptPage(
    value.text("anchor"),
    value.array("entries").map(::parseTranscriptEntry).also { entries ->
        require(entries.map { it.id }.distinct().size == entries.size) { "Invalid transcript page." }
    },
    value.optionalText("before"),
    value.optionalText("end"),
    value.optionalBoolean("hasNewer") ?: false,
)

fun updateTranscript(current: Transcript?, incoming: JsonObject): Transcript? {
    if (incoming.text("type") != "conversation-event") return current
    if (current == null || incoming.text("sessionId") != current.sessionId) return current
    val event = incoming.required("event").objectValue()
    return when (event.text("type")) {
        "agent_start" -> current.copy(tools = emptyMap())
        "agent_settled" -> current.copy(tools = current.tools.filterValues { it != ToolStatus.Running })
        "tool_execution_start", "tool_execution_end" -> {
            val id = event.text("toolCallId")
            val status = when (event.text("type")) {
                "tool_execution_start" -> ToolStatus.Running
                else -> when (event.required("isError").jsonPrimitive.booleanOrNull) {
                    true -> ToolStatus.Error
                    false -> ToolStatus.Success
                    null -> throw IllegalArgumentException("Invalid conversation: missing tool outcome.")
                }
            }
            current.copy(tools = current.tools + (id to status))
        }
        "message_start" -> {
            require(current.streaming == null) { "Invalid conversation: overlapping messages." }
            current.copy(streaming = StreamingMessage(incoming.text("messageId"), event.required("message").objectValue()))
        }
        "message_update" -> {
            val message = current.matchingStream(incoming.text("messageId"))
            current.copy(streaming = message.copy(message = updateMessage(message.message, event)))
        }
        "message_end" -> {
            val id = incoming.text("messageId")
            current.matchingStream(id)
            val message = event.required("message").objectValue()
            val entry = if (message.text("role") == "custom") {
                JsonObject(message + ("type" to JsonPrimitive("custom_message")))
            } else {
                JsonObject(mapOf("type" to JsonPrimitive("message"), "message" to message))
            }
            current.copy(entries = current.entries.filterNot { it.id == id } + TranscriptEntry(id, entry), streaming = null)
        }
        else -> current
    }
}

private fun Transcript.matchingStream(id: String): StreamingMessage {
    val message = streaming
    require(message != null && message.id == id) { "Invalid conversation: unexpected message ID." }
    return message
}

private fun updateMessage(message: JsonObject, wire: JsonObject): JsonObject {
    val update = wire.required("assistantMessageEvent").objectValue()
    val type = update.text("type")
    if (type == "start") return message
    if (type == "done") return update.required("message").objectValue()
    if (type == "error") return update.required("error").objectValue()

    val index = update.required("contentIndex").jsonPrimitive.intOrNull
        ?: throw IllegalArgumentException("Invalid conversation: missing content index.")
    val content = message.array("content").toMutableList()
    require(index in 0..content.size) { "Invalid conversation: content index out of range." }
    if (type in setOf("text_start", "thinking_start", "toolcall_start")) {
        require(index == content.size) { "Invalid conversation: duplicate content block." }
        val block = wire.required("contentBlock").objectValue()
        val expected = when (type) {
            "text_start" -> "text"
            "thinking_start" -> "thinking"
            else -> "toolCall"
        }
        require(block.text("type") == expected) { "Invalid conversation: content type mismatch." }
        content.add(block)
    } else {
        require(index < content.size) { "Invalid conversation: missing content block." }
        val block = content[index].objectValue()
        val property = when (type) {
            "text_delta", "text_end" -> "text"
            "thinking_delta", "thinking_end" -> "thinking"
            "toolcall_delta", "toolcall_end" -> "toolCall"
            else -> throw IllegalArgumentException("Invalid conversation: unknown message update.")
        }
        require(block.text("type") == property) { "Invalid conversation: content type mismatch." }
        content[index] = when (type) {
            "text_delta", "thinking_delta" ->
                JsonObject(block + (property to JsonPrimitive(block.textAllowEmpty(property) + update.textAllowEmpty("delta"))))
            "text_end", "thinking_end" ->
                JsonObject(block + (property to JsonPrimitive(update.textAllowEmpty("content"))))
            "toolcall_delta" -> {
                update.textAllowEmpty("delta")
                block
            }
            else -> update.required("toolCall").objectValue().also {
                require(it.text("type") == "toolCall") { "Invalid conversation: invalid tool call." }
            }
        }
    }
    return JsonObject(message + ("content" to JsonArray(content)))
}

private fun JsonObject.required(key: String): JsonElement =
    this[key] ?: throw IllegalArgumentException("Invalid conversation: missing $key.")

private fun JsonElement.objectValue(): JsonObject =
    this as? JsonObject ?: throw IllegalArgumentException("Invalid conversation: expected an object.")

private fun JsonObject.array(key: String): JsonArray =
    this[key] as? JsonArray ?: throw IllegalArgumentException("Invalid conversation: expected $key array.")

private fun JsonObject.textAllowEmpty(key: String): String {
    val value = this[key] as? JsonPrimitive
    require(value != null && value.isString) { "Invalid conversation: expected $key text." }
    return value.contentOrNull ?: throw IllegalArgumentException("Invalid conversation: expected $key text.")
}

private fun JsonObject.text(key: String): String = textAllowEmpty(key).also {
    require(it.isNotBlank()) { "Invalid conversation: empty $key." }
}

private fun JsonObject.optionalText(key: String): String? =
    this[key]?.takeUnless { it is kotlinx.serialization.json.JsonNull }?.let { text(key) }

private fun JsonObject.optionalBoolean(key: String): Boolean? =
    this[key]?.let {
        val value = it as? JsonPrimitive
        require(value != null && !value.isString) { "Invalid conversation: expected $key boolean." }
        value.booleanOrNull ?: throw IllegalArgumentException("Invalid conversation: expected $key boolean.")
    }

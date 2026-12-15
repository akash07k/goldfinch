package `in`.akashk.goldfinch

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

enum class MessageRole { User, Assistant }

data class MessageTool(val id: String, val name: String, val status: ToolStatus?)
data class ConversationMessage(
    val id: String,
    val role: MessageRole,
    val markdown: String,
    val tools: List<MessageTool>,
    val errors: List<String> = emptyList(),
)

private data class MessageBuilder(
    val id: String,
    val role: MessageRole,
    val parts: MutableList<String> = mutableListOf(),
    val tools: MutableList<MessageTool> = mutableListOf(),
    val errors: MutableList<String> = mutableListOf(),
)

fun conversationMessages(transcript: Transcript): List<ConversationMessage> {
    val messages = mutableListOf<MessageBuilder>()
    val calls = mutableMapOf<String, Pair<MessageBuilder, Int>>()

    fun assistant(id: String): MessageBuilder {
        val last = messages.lastOrNull()
        if (last?.role == MessageRole.Assistant) return last
        return MessageBuilder(id, MessageRole.Assistant).also { messages.add(it) }
    }

    fun addMessage(id: String, message: JsonObject) {
        when (message.requiredText("role")) {
            "user" -> {
                calls.clear()
                messages.add(MessageBuilder(id, MessageRole.User, mutableListOf(contentText(message["content"]))))
            }
            "assistant" -> {
                val current = assistant(id)
                val content = message["content"] as? JsonArray
                    ?: throw IllegalArgumentException("Invalid conversation: expected assistant content.")
                for (value in content) {
                    val block = value.asObject()
                    when (block.requiredText("type")) {
                        "text" -> current.parts.add(block.requiredText("text", allowEmpty = true))
                        "thinking" -> Unit
                        "toolCall" -> {
                            val callId = block.requiredText("id")
                            val tool = MessageTool(callId, block.requiredText("name"), transcript.tools[callId])
                            calls[callId] = current to current.tools.size
                            current.tools.add(tool)
                        }
                        else -> throw IllegalArgumentException("Invalid conversation: unsupported assistant content.")
                    }
                }
                val error = message.optionalText("errorMessage").orEmpty()
                if (message.optionalText("stopReason") == "error") {
                    current.errors.add(if (error.isEmpty()) "Response attempt failed." else "Response attempt failed: $error")
                } else if (error.isNotEmpty()) {
                    current.errors.add(error)
                }
            }
            "toolResult" -> {
                val callId = message.requiredText("toolCallId")
                val isError = (message["isError"] as? JsonPrimitive)?.booleanOrNull
                    ?: throw IllegalArgumentException("Invalid conversation: missing tool outcome.")
                val target = calls[callId] ?: run {
                    val current = assistant(id)
                    val index = current.tools.size
                    current.tools.add(MessageTool(callId, message.requiredText("toolName"), null))
                    (current to index).also { calls[callId] = it }
                }
                val (current, index) = target
                current.tools[index] = current.tools[index].copy(
                    status = if (isError) ToolStatus.Error else ToolStatus.Success,
                )
            }
            "custom" -> {
                if ((message["display"] as? JsonPrimitive)?.booleanOrNull == true) {
                    assistant(id).parts.add(contentText(message["content"]))
                }
            }
            "bashExecution" -> {
                calls.clear()
                val command = message.requiredText("command", allowEmpty = true)
                val output = message.requiredText("output", allowEmpty = true)
                messages.add(MessageBuilder(id, MessageRole.User, mutableListOf("!$command\n\n$output")))
            }
            "system" -> Unit
            else -> throw IllegalArgumentException("Invalid conversation: unsupported message role.")
        }
    }

    for (item in transcript.entries) {
        when (item.entry.requiredText("type")) {
            "message" -> addMessage(item.id, item.entry["message"].asObject())
            "custom_message" -> addMessage(
                item.id,
                JsonObject(item.entry + ("role" to JsonPrimitive("custom"))),
            )
        }
    }
    transcript.streaming?.let { addMessage(it.id, it.message) }
    return messages.map { message ->
        ConversationMessage(
            message.id, message.role, message.parts.joinToString("\n\n"), message.tools.toList(), message.errors.toList(),
        )
    }
}

private fun contentText(content: JsonElement?): String {
    if (content is JsonPrimitive && content.isString) return content.content
    val blocks = content as? JsonArray
        ?: throw IllegalArgumentException("Invalid conversation: expected message content.")
    return blocks.joinToString("\n") { value ->
        val block = value.asObject()
        when (block.requiredText("type")) {
            "text" -> block.requiredText("text", allowEmpty = true)
            "image" -> "[Image]"
            else -> throw IllegalArgumentException("Invalid conversation: unsupported message content.")
        }
    }
}

private fun JsonElement?.asObject(): JsonObject =
    this as? JsonObject ?: throw IllegalArgumentException("Invalid conversation: expected an object.")

private fun JsonObject.optionalText(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

private fun JsonObject.requiredText(key: String, allowEmpty: Boolean = false): String {
    val value = optionalText(key)
    require(value != null && (allowEmpty || value.isNotBlank())) { "Invalid conversation: expected $key text." }
    return value
}

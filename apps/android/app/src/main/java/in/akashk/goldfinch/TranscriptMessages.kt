package `in`.akashk.goldfinch

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

internal enum class TranscriptActivity { None, New, Uncertain }

internal class TranscriptFollow {
    private var wasScrolling = false
    private var follow = true
    private var established = false
    private var lastEntryId: String? = null
    private var lastStreaming: StreamingMessage? = null
    private var lastMarker = TranscriptActivityMarker()
    private var activity = TranscriptActivity.None

    fun pause() { follow = false }
    fun resume() {
        follow = true
        activity = TranscriptActivity.None
    }

    fun update(scrolling: Boolean, canScrollForward: Boolean): Boolean {
        if (scrolling || wasScrolling) follow = !canScrollForward
        wasScrolling = scrolling
        if (follow) activity = TranscriptActivity.None
        return follow
    }

    fun observe(transcript: Transcript?, synced: Boolean, marker: TranscriptActivityMarker): TranscriptActivity {
        if (!synced || transcript == null) {
            return activity
        }
        val latestEntryId = transcript.entries.lastOrNull()?.id
        val owner = marker.owner
        if (established && !follow) {
            if (latestEntryId != lastEntryId || transcript.streaming != lastStreaming ||
                (marker.toolEvents[owner] ?: 0) > (lastMarker.toolEvents[owner] ?: 0)
            ) {
                activity = TranscriptActivity.New
            } else if (marker.continuity != lastMarker.continuity && activity == TranscriptActivity.None) {
                activity = TranscriptActivity.Uncertain
            }
        }
        lastEntryId = latestEntryId
        lastStreaming = transcript.streaming
        lastMarker = marker
        established = true
        return activity
    }
}

enum class MessageRole { User, Assistant }

data class MessageTool(
    val id: String,
    val name: String,
    val status: ToolStatus?,
    val arguments: String = "",
    val result: String = "",
)
data class MessagePart(
    val id: String,
    val kind: PartKind,
    val text: String,
    val tool: MessageTool? = null,
    val streaming: Boolean = false,
)
enum class PartKind { Text, Thinking, Tool }
data class MessageSegment(
    val id: String,
    val sourceId: String,
    val extension: Boolean,
    val title: String,
    val parts: List<MessagePart>,
    val streaming: Boolean,
    val errors: List<String> = emptyList(),
) {
    fun copyText() = parts
        .filter { it.kind == PartKind.Text }
        .joinToString("\n\n", transform = MessagePart::text)
}
data class ConversationMessage(
    val id: String,
    val role: MessageRole,
    val markdown: String,
    val tools: List<MessageTool>,
    val errors: List<String> = emptyList(),
    val segments: List<MessageSegment> = emptyList(),
)

internal fun detailErrors(message: ConversationMessage, segment: MessageSegment?): List<String> =
    if (message.role == MessageRole.Assistant && message.segments.isNotEmpty())
        segment?.errors.orEmpty()
    else message.errors

internal fun copyMessageText(text: String, copy: (String) -> Unit): Boolean {
    if (text.isBlank()) return false
    copy(text)
    return true
}

internal data class ConversationListItem(
    val id: String,
    val message: ConversationMessage,
    val segment: MessageSegment? = null,
) {
    val label: String
        get() = segment?.let {
            it.title + if (it.streaming) ", in progress" else ""
        } ?: if (message.role == MessageRole.User) "You" else "Assistant"
    val markdown: String
        get() = segment?.copyText() ?: message.markdown
    val tools: List<MessageTool>
        get() = segment?.parts?.mapNotNull(MessagePart::tool) ?: message.tools
    val errors: List<String>
        get() = segment?.errors ?: message.errors
}

internal fun conversationListItems(messages: List<ConversationMessage>): List<ConversationListItem> =
    messages.flatMap { message ->
        if (message.role == MessageRole.Assistant && message.segments.isNotEmpty()) {
            message.segments.map { segment ->
                ConversationListItem("response:${segment.id}", message, segment)
            }
        } else {
            listOf(ConversationListItem("message:${message.id}", message))
        }
    }

internal sealed interface MessageSelection {
    val message: ConversationMessage
    val segmentId: String?

    data class Transcript(
        override val message: ConversationMessage,
        override val segmentId: String?,
    ) : MessageSelection

    data class Pending(override val message: ConversationMessage) : MessageSelection {
        override val segmentId: String? = null
    }

    fun resolve(projected: ProjectedTranscript?): ConversationMessage? = when (this) {
        is Transcript -> projected?.detail(message, segmentId)
        is Pending -> message
    }
}

internal data class ProjectedTranscript(
    val settled: List<ConversationMessage>,
    val rows: List<ConversationListItem>,
    val live: ConversationMessage?,
) {
    val liveRow: ConversationListItem?
        get() = live?.let { conversationListItems(listOf(it)).singleOrNull() }

    fun detail(message: ConversationMessage, segmentId: String?): ConversationMessage? {
        val latest = settled.find { candidate ->
            if (segmentId != null) candidate.segments.any { it.id == segmentId } else candidate.id == message.id
        } ?: live?.takeIf { candidate ->
            if (segmentId != null) candidate.segments.any { it.id == segmentId } else candidate.id == message.id
        } ?: return null
        val previous = settled.lastOrNull()?.takeIf { it.role == MessageRole.Assistant }
        val current = live?.takeIf { it.role == MessageRole.Assistant }
        if (previous == null || current == null || (latest !== previous && latest !== current)) return latest
        return previous.copy(segments = previous.segments + current.segments, errors = previous.errors + current.errors)
    }
}

internal fun sameProjectionBoundary(left: Transcript?, right: Transcript?): Boolean =
    left != null && right != null && left.sessionId == right.sessionId &&
        left.entries === right.entries && left.revision == right.revision && left.anchor == right.anchor &&
        left.hasOlder == right.hasOlder && left.tools == right.tools &&
        left.streaming?.id == right.streaming?.id &&
        left.streaming?.message?.optionalText("role") == right.streaming?.message?.optionalText("role")

private fun sameProjectedEntry(left: TranscriptEntry, right: TranscriptEntry): Boolean {
    if (left.id != right.id) return false
    if (left.entry === right.entry) return true
    val type = left.entry["type"]
    if (type != right.entry["type"]) return false
    return when (type) {
        JsonPrimitive("message") -> left.entry["message"] == right.entry["message"]
        JsonPrimitive("custom_message") ->
            left.entry["display"] == right.entry["display"] && left.entry["content"] == right.entry["content"]
        else -> left.entry == right.entry
    }
}

internal class TranscriptProjector {
    private var entries: List<TranscriptEntry>? = null
    private var sessionId: String? = null
    private var hasOlder = false
    private var tools: Map<String, ToolStatus> = emptyMap()
    private var base = emptyList<ConversationMessage>()
    private var toolMessages = emptyMap<String, Set<Int>>()
    private var settled = emptyList<ConversationMessage>()
    private var rows = emptyList<ConversationListItem>()

    fun canReuseAfterFailure(transcript: Transcript): Boolean =
        entries === transcript.entries && sessionId == transcript.sessionId &&
            hasOlder == transcript.hasOlder && tools == transcript.tools

    fun project(transcript: Transcript): ProjectedTranscript {
        if (entries !== transcript.entries || sessionId != transcript.sessionId ||
            hasOlder != transcript.hasOlder
        ) {
            val previousEntries = entries
            val compatible = previousEntries != null && sessionId == transcript.sessionId &&
                hasOlder == transcript.hasOlder && transcript.entries.size >= previousEntries.size &&
                previousEntries.indices.all { sameProjectedEntry(previousEntries[it], transcript.entries[it]) }
            if (compatible && transcript.entries.size == previousEntries.size) {
                entries = transcript.entries
            } else {
                base = if (compatible) {
                    transcript.entries.drop(requireNotNull(previousEntries).size).fold(base) { messages, entry ->
                        val message = conversationMessages(transcript.copy(
                            entries = listOf(entry), streaming = null, tools = emptyMap(),
                            hasOlder = messages.isEmpty() && transcript.hasOlder,
                        )).singleOrNull()
                        appendProjected(messages, message, entry.entry, transcript.hasOlder && messages.size == 1)
                    }
                } else {
                    conversationMessages(transcript.copy(streaming = null, tools = emptyMap()))
                }
                settled = base
                rows = reuseRows(rows, conversationListItems(settled))
                val indices = mutableMapOf<String, MutableSet<Int>>()
                base.forEachIndexed { index, message ->
                    message.tools.forEach { tool -> indices.getOrPut(tool.id) { mutableSetOf() }.add(index) }
                }
                toolMessages = indices
                entries = transcript.entries
                sessionId = transcript.sessionId
                hasOlder = transcript.hasOlder
                tools = emptyMap()
            }
        }
        if (tools != transcript.tools) {
            val affected = (tools.keys + transcript.tools.keys)
                .filter { tools[it] != transcript.tools[it] }
                .flatMap { toolMessages[it].orEmpty() }.toSet()
            if (affected.isNotEmpty()) {
                val updated = settled.toMutableList()
                affected.forEach { index -> updated[index] = base[index].withToolStatuses(transcript.tools) }
                settled = updated
                val changed = affected.associateBy { base[it].id }
                rows = rows.map { row ->
                    val index = changed[row.message.id] ?: return@map row
                    val message = settled[index]
                    row.copy(message = message, segment = row.segment?.let { segment ->
                        message.segments.first { it.id == segment.id }
                    })
                }
            }
            tools = transcript.tools
        }
        val streaming = transcript.streaming ?: return ProjectedTranscript(settled, rows, null)
        if (streaming.message.optionalText("role") == "custom" &&
            transcript.entries.any { it.id == streaming.id }
        ) return ProjectedTranscript(settled, rows, null)
        if (streaming.message.optionalText("role") != "assistant") {
            val projected = conversationMessages(transcript.copy(
                entries = emptyList(), hasOlder = transcript.hasOlder && settled.isEmpty(),
            )).singleOrNull()
            val combined = appendProjected(
                settled, projected, JsonObject(mapOf("message" to streaming.message)),
                transcript.hasOlder && settled.size == 1,
            )
            return ProjectedTranscript(combined, reuseRows(rows, conversationListItems(combined)), null)
        }
        val projected = conversationMessages(transcript.copy(entries = emptyList(), hasOlder = false)).single()
        val previous = settled.lastOrNull()?.takeIf { it.role == MessageRole.Assistant }
        val partial = transcript.hasOlder && (settled.isEmpty() || (settled.size == 1 && previous != null))
        val segment = projected.segments.single()
        val number = (previous?.segments?.size ?: 0) + 1
        val title = if (partial) "Loaded assistant response $number" else "Assistant response $number"
        val live = projected.copy(segments = listOf(segment.copy(title = title)))
        return ProjectedTranscript(settled, rows, live)
    }
}

private fun reuseRows(previous: List<ConversationListItem>, current: List<ConversationListItem>): List<ConversationListItem> {
    val known = previous.associateBy(ConversationListItem::id)
    return current.map { row ->
        val old = known[row.id]
        if (old != null && old.message.id == row.message.id && old.label == row.label &&
            (row.segment?.let { old.segment === it } ?: (old.message === row.message))
        ) old else row
    }
}

private fun appendProjected(
    previous: List<ConversationMessage>,
    addition: ConversationMessage?,
    entry: JsonObject,
    partial: Boolean,
): List<ConversationMessage> {
    if (addition == null) return previous
    val last = previous.lastOrNull()?.takeIf {
        it.role == MessageRole.Assistant && addition.role == MessageRole.Assistant
    } ?: return previous + addition
    val role = (entry["message"] as? JsonObject)?.optionalText("role")
    val merged = if (role == "toolResult") {
        val tool = addition.tools.single()
        val toolIndex = last.tools.indexOfLast { it.id == tool.id }
        if (toolIndex < 0) {
            last.copy(tools = last.tools + tool, segments = last.segments + addition.segments)
        } else {
            val updated = last.tools[toolIndex].copy(status = tool.status, result = tool.result)
            val tools = last.tools.toMutableList().apply { this[toolIndex] = updated }
            val segmentIndex = last.segments.indexOfLast { segment ->
                segment.parts.any { it.tool?.id == tool.id }
            }
            require(segmentIndex >= 0) { "Invalid conversation: missing tool call." }
            val segments = last.segments.toMutableList()
            val segment = segments[segmentIndex]
            val parts = segment.parts.toMutableList()
            val partIndex = parts.indexOfFirst { it.tool?.id == tool.id }
            parts[partIndex] = parts[partIndex].copy(tool = updated)
            segments[segmentIndex] = segment.copy(parts = parts)
            last.copy(tools = tools, segments = segments)
        }
    } else {
        val segment = addition.segments.single()
        val kind = if (segment.extension) "Extension" else "Assistant"
        val title = "${if (partial) "Loaded ${kind.lowercase()}" else kind} response ${last.segments.size + 1}"
        val oldText = last.segments.any { it.parts.any { part -> part.kind == PartKind.Text } }
        val newText = segment.parts.any { it.kind == PartKind.Text }
        val markdown = when {
            oldText && newText -> "${last.markdown}\n\n${addition.markdown}"
            oldText -> last.markdown
            else -> addition.markdown
        }
        last.copy(
            markdown = markdown,
            tools = last.tools + addition.tools,
            errors = last.errors + addition.errors,
            segments = last.segments + segment.copy(title = title),
        )
    }
    return previous.dropLast(1) + merged
}

private fun ConversationMessage.withToolStatuses(statuses: Map<String, ToolStatus>): ConversationMessage {
    fun apply(tool: MessageTool) = tool.copy(status = tool.status ?: statuses[tool.id])
    return copy(
        tools = tools.map(::apply),
        segments = segments.map { segment ->
            segment.copy(parts = segment.parts.map { part -> part.copy(tool = part.tool?.let(::apply)) })
        },
    )
}

class TranscriptAnnouncementTracker {
    private var established = false
    private var previous = emptySet<String>()

    fun reset() {
        established = false
        previous = emptySet()
    }

    fun update(
        messages: List<ConversationMessage>, ready: Boolean = true, resetWhilePending: Boolean = true,
    ): List<String> {
        if (!ready) {
            if (resetWhilePending) reset()
            return emptyList()
        }
        val current = messages.flatMap { it.segments }.associate { it.id to it }
        val added = current.filterKeys { previous.isEmpty() || !previous.contains(it) }
        previous = current.keys
        if (!established) {
            established = true
            return emptyList()
        }
        return added.values.map { "${it.title}${if (it.streaming) ", in progress" else ""}." }
    }
}

private data class MessageBuilder(
    val id: String,
    val role: MessageRole,
    val parts: MutableList<String> = mutableListOf(),
    val tools: MutableList<MessageTool> = mutableListOf(),
    val errors: MutableList<String> = mutableListOf(),
    val segments: MutableList<MessageSegment> = mutableListOf(),
    var responseCount: Int = 0,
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
                val segmentParts = mutableListOf<MessagePart>()
                val segmentErrors = mutableListOf<String>()
                current.responseCount++
                val segmentId = "$id:response:1"
                val streaming = transcript.streaming?.id == id
                val content = message["content"] as? JsonArray
                    ?: throw IllegalArgumentException("Invalid conversation: expected assistant content.")
                for ((index, value) in content.withIndex()) {
                    val block = value.asObject()
                    when (block.requiredText("type")) {
                        "text" -> {
                            val text = block.requiredText("text", allowEmpty = true)
                            current.parts.add(text)
                            segmentParts.add(MessagePart("$id:$index", PartKind.Text, text, streaming = streaming))
                        }
                        "thinking" -> {
                            segmentParts.add(
                                MessagePart(
                                    "$id:$index",
                                    PartKind.Thinking,
                                    block.requiredText("thinking", allowEmpty = true),
                                    streaming = streaming,
                                ),
                            )
                        }
                        "toolCall" -> {
                            val callId = block.requiredText("id")
                            val tool = MessageTool(
                                callId,
                                block.requiredText("name"),
                                transcript.tools[callId],
                                block["arguments"]?.toString().orEmpty(),
                            )
                            calls[callId] = current to current.tools.size
                            current.tools.add(tool)
                            segmentParts.add(MessagePart("$id:$index", PartKind.Tool, "", tool))
                        }
                        else -> throw IllegalArgumentException("Invalid conversation: unsupported assistant content.")
                    }
                }
                val error = message.optionalText("errorMessage").orEmpty()
                if (message.optionalText("stopReason") == "error") {
                    segmentErrors.add(if (error.isEmpty()) "Response attempt failed." else "Response attempt failed: $error")
                } else if (error.isNotEmpty()) {
                    segmentErrors.add(error)
                }
                current.errors.addAll(segmentErrors)
                current.segments.add(
                    MessageSegment(
                        segmentId,
                        id,
                        false,
                        "Assistant response ${current.responseCount}",
                        segmentParts,
                        streaming,
                        segmentErrors,
                    ),
                )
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
                    result = message["content"]?.let(::contentText).orEmpty(),
                )
                val segmentIndex = current.segments.indexOfLast { segment ->
                    segment.parts.any { it.tool?.id == callId }
                }
                if (segmentIndex >= 0) {
                    val segment = current.segments[segmentIndex]
                    val partIndex = segment.parts.indexOfFirst { it.tool?.id == callId }
                    val parts = segment.parts.toMutableList()
                    parts[partIndex] = parts[partIndex].copy(tool = current.tools[index])
                    current.segments[segmentIndex] = segment.copy(parts = parts)
                } else {
                    current.responseCount++
                    current.segments.add(MessageSegment(
                        "$id:response:1", id, false, "Loaded activity", listOf(
                            MessagePart("$id:0", PartKind.Tool, "", current.tools[index]),
                        ), false,
                    ))
                }
            }
            "custom" -> {
                if ((message["display"] as? JsonPrimitive)?.booleanOrNull == true) {
                    val current = assistant(id)
                    val text = contentText(message["content"])
                    current.parts.add(text)
                    current.responseCount++
                    current.segments.add(
                        MessageSegment(
                            "$id:response:1",
                            id,
                            true,
                            "Extension response ${current.responseCount}",
                            listOf(MessagePart("$id:0", PartKind.Text, text)),
                            false,
                        ),
                    )
                }
            }
            "bashExecution" -> {
                calls.clear()
                val command = message.requiredText("command", allowEmpty = true)
                val output = message.requiredText("output", allowEmpty = true)
                val notice = if ((message["truncated"] as? JsonPrimitive)?.booleanOrNull == true) {
                    "\n\nOutput truncated." +
                        message.optionalText("fullOutputPath")?.let { " Full output: $it" }.orEmpty() +
                        message.optionalText("fullOutputError")?.let { " Cannot save full output: $it" }.orEmpty()
                } else ""
                messages.add(MessageBuilder(id, MessageRole.User, mutableListOf("!$command\n\n$output$notice")))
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
    transcript.streaming?.let {
        if (it.message.optionalText("role") != "custom" || transcript.entries.none { entry -> entry.id == it.id }) {
            addMessage(it.id, it.message)
        }
    }
    return messages.mapIndexed { index, message ->
        val partial = index == 0 && transcript.hasOlder && message.role == MessageRole.Assistant
        ConversationMessage(
            message.id,
            message.role,
            message.parts.joinToString("\n\n"),
            message.tools.toList(),
            message.errors.toList(),
            message.segments.map { segment ->
                if (partial && segment.title != "Loaded activity") segment.copy(title = "Loaded ${segment.title.lowercase()}")
                else segment
            },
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

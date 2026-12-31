package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Test

class TranscriptTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private fun snapshot(streaming: String? = null): Transcript = transcriptSnapshot(
        json(
            """{"sessionId":"one","idle":false,"entries":[{"id":"history","entry":{"type":"message","message":{"role":"user","content":"Hi"}}}]""" +
                (streaming?.let { ""","streaming":$it""" } ?: "") + "}",
        ),
        null,
    )

    private fun event(type: String, fields: String = "", id: String = "live", session: String = "one") =
        json("""{"type":"conversation-event","sessionId":"$session","messageId":"$id","event":{"type":"$type"$fields}}""")

    private fun update(type: String, fields: String, block: String? = null): JsonObject =
        event("message_update", ""","assistantMessageEvent":{"type":"$type",$fields}""" +
            (block?.let { ""","contentBlock":$it""" } ?: ""))

    @Test
    fun `streaming text is accumulated and finalized with stable message identity`() {
        var state = snapshot()
        state = updateTranscript(state, event("message_start", ""","message":{"role":"assistant","content":[]}"""))!!
        state = updateTranscript(state, update("text_start", """"contentIndex":0""", """{"type":"text","text":""}"""))!!
        state = updateTranscript(state, update("text_delta", """"contentIndex":0,"delta":"Hello""""))!!
        assertEquals("Hello", state.streaming!!.message["content"]!!.jsonArray[0].jsonObject["text"]!!.jsonPrimitive.content)
        state = updateTranscript(state, update("text_end", """"contentIndex":0,"content":"Hello!""""))!!
        assertEquals("Hello!", state.streaming!!.message["content"]!!.jsonArray[0].jsonObject["text"]!!.jsonPrimitive.content)
        val final = """{"role":"assistant","content":[{"type":"text","text":"Hello!"}]}"""
        state = updateTranscript(state, event("message_end", ""","message":$final"""))!!
        assertNull(state.streaming)
        assertEquals(listOf("history", "live"), state.entries.map { it.id })
        assertEquals(json(final), state.entries.last().entry["message"])
    }

    @Test
    fun `reconnect replaces snapshot and ignores events for another session`() {
        val state = snapshot("""{"id":"live","message":{"role":"assistant","content":[]}}""")
        assertSame(state, updateTranscript(state, event("message_end", ""","message":{"role":"user","content":"wrong"}""", session = "other")))
        val restored = transcriptSnapshot(
            json("""{"sessionId":"one","idle":true,"entries":[{"id":"history","entry":{"type":"message","message":{"role":"user","content":"Hi"}}}]}"""),
            state,
        )
        assertNull(restored.streaming)
        assertEquals(listOf("history"), restored.entries.map { it.id })
    }

    @Test
    fun `streaming tool calls use the authoritative completed call`() {
        var state = snapshot("""{"id":"live","message":{"role":"assistant","content":[]}}""")
        state = updateTranscript(state, update(
            "toolcall_start",
            """"contentIndex":0""",
            """{"type":"toolCall","id":"call","name":"read","arguments":{}}""",
        ))!!
        state = updateTranscript(state, update("toolcall_delta", """"contentIndex":0,"delta":"{}""""))!!
        val call = """{"type":"toolCall","id":"call","name":"read","arguments":{"path":"a"}}"""
        state = updateTranscript(state, update("toolcall_end", """"contentIndex":0,"toolCall":$call"""))!!
        assertEquals(json(call), state.streaming!!.message["content"]!!.jsonArray[0])
    }

    @Test
    fun `invalid stream changes fail instead of corrupting the transcript`() {
        val state = snapshot("""{"id":"live","message":{"role":"assistant","content":[]}}""")
        assertThrows(IllegalArgumentException::class.java) {
            updateTranscript(state, update("text_delta", """"contentIndex":1,"delta":"lost""""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            updateTranscript(state, event("message_end", ""","message":{"role":"assistant","content":[]}""", id = "other"))
        }
    }

    @Test
    fun `tool statuses survive busy snapshots and clear running tools after settlement`() {
        var state = snapshot()
        state = updateTranscript(state, event("tool_execution_start", ""","toolCallId":"call""""))!!
        assertEquals(ToolStatus.Running, state.tools["call"])
        val busy = json("""{"sessionId":"one","idle":false,"entries":[]}""")
        state = transcriptSnapshot(busy, state)
        assertEquals(ToolStatus.Running, state.tools["call"])
        state = updateTranscript(state, event("tool_execution_end", ""","toolCallId":"call","isError":true"""))!!
        assertEquals(ToolStatus.Error, state.tools["call"])
        state = updateTranscript(state, event("tool_execution_start", ""","toolCallId":"other""""))!!
        state = updateTranscript(state, event("agent_settled"))!!
        assertNull(state.tools["other"])
        assertEquals(ToolStatus.Error, state.tools["call"])
    }

    @Test
    fun `snapshots use the current transcript window and replace the live page`() {
        fun session(id: String, anchor: String) = json(
            """{"sessionId":"one","idle":true,"transcriptWindow":{"revision":"r","anchor":"$anchor","before":"older","limit":2},"entries":[{"id":"$id","entry":{"type":"message"}}]}""",
        )
        val first = transcriptSnapshot(session("a", "a"), null)
        val same = transcriptSnapshot(session("a", "a"), first)
        assertSame(first.entries, same.entries)
        val advanced = transcriptSnapshot(session("b", "b"), same)
        assertEquals(listOf("b"), advanced.entries.map { it.id })
        assertEquals("r", advanced.revision)
        assertEquals("b", advanced.anchor)
        assertEquals("older", advanced.before)
        assertEquals(2, advanced.pageLimit)
        assertEquals(true, advanced.hasOlder)
    }

    @Test
    fun `page responses require an anchor and reject duplicate entries`() {
        assertThrows(IllegalArgumentException::class.java) {
            parseTranscriptPage(json("""{"entries":[]}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            parseTranscriptPage(json("""{"anchor":"a","entries":[{"id":"x","entry":{}},{"id":"x","entry":{}}]}"""))
        }
    }

    @Test
    fun `persisted live custom message remains a single entry after settlement`() {
        val state = transcriptSnapshot(
            json("""{"sessionId":"one","idle":false,"entries":[{"id":"live","entry":{"type":"custom_message","content":"Notice","display":true}}],"streaming":{"id":"live","message":{"role":"custom","content":"Notice","display":true}}}"""),
            null,
        )
        val ended = updateTranscript(state, event(
            "message_end", ""","message":{"role":"custom","content":"Notice","display":true}""",
        ))!!
        assertEquals(listOf("live"), ended.entries.map { it.id })
        assertNull(ended.streaming)
    }
}

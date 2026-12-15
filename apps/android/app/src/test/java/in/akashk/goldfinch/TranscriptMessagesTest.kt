package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class TranscriptMessagesTest {
    private fun entry(id: String, message: String): TranscriptEntry = TranscriptEntry(
        id,
        Json.parseToJsonElement("""{"type":"message","message":$message}""").jsonObject,
    )

    @Test
    fun `keeps a response together and associates tool results`() {
        val transcript = Transcript(
            sessionId = "one",
            entries = listOf(
                entry("user", """{"role":"user","content":[{"type":"text","text":"Hello"},{"type":"image"}]}"""),
                entry("assistant", """{"role":"assistant","content":[{"type":"text","text":"# First"},{"type":"toolCall","id":"c","name":"read"}]}"""),
                entry("result", """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false}"""),
                entry("more", """{"role":"assistant","content":[{"type":"text","text":"[Link](https://example.com)"}]}"""),
            ),
            streaming = null,
        )
        val messages = conversationMessages(transcript)
        assertEquals(listOf("user", "assistant"), messages.map { it.id })
        assertEquals("Hello\n[Image]", messages[0].markdown)
        assertEquals("# First\n\n[Link](https://example.com)", messages[1].markdown)
        assertEquals(listOf(MessageTool("c", "read", ToolStatus.Success)), messages[1].tools)
    }

    @Test
    fun `streaming tool status remains visible while details stay excluded`() {
        val live = Json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"shell"},{"type":"text","text":"Working"}]}""",
        ).jsonObject
        val transcript = Transcript("one", emptyList(), StreamingMessage("live", live), mapOf("c" to ToolStatus.Running))
        val message = conversationMessages(transcript).single()
        assertEquals("Working", message.markdown)
        assertEquals(listOf(MessageTool("c", "shell", ToolStatus.Running)), message.tools)
    }

    @Test
    fun `unsupported message content fails rather than disappearing`() {
        val transcript = Transcript("one", listOf(entry("user", """{"role":"user","content":[{"type":"unknown"}]}""")), null)
        assertThrows(IllegalArgumentException::class.java) { conversationMessages(transcript) }
    }

    @Test
    fun `response failures do not change original Markdown`() {
        val transcript = Transcript(
            "one",
            listOf(entry("response", """{"role":"assistant","content":[{"type":"text","text":"**Partial**"}],"stopReason":"error","errorMessage":"Network error"}""")),
            null,
        )
        val message = conversationMessages(transcript).single()
        assertEquals("**Partial**", message.markdown)
        assertEquals(listOf("Response attempt failed: Network error"), message.errors)
    }

    @Test
    fun `a stopped response is not described as a failed attempt`() {
        val transcript = Transcript(
            "one",
            listOf(entry("response", """{"role":"assistant","content":[{"type":"text","text":"Partial"}],"stopReason":"aborted","errorMessage":"Request was aborted"}""")),
            null,
        )
        val message = conversationMessages(transcript).single()
        assertEquals("Partial", message.markdown)
        assertEquals(listOf("Request was aborted"), message.errors)
    }
}

package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptFollowTest {
    private val owner = ConversationOwner("backend", "one")
    private fun entry(id: String) = TranscriptEntry(id, Json.parseToJsonElement("{}").jsonObject)
    private fun stream(text: String) = StreamingMessage(
        "live",
        Json.parseToJsonElement("""{"role":"assistant","content":[{"type":"text","text":"$text"}]}""").jsonObject,
    )
    private fun TranscriptFollow.observe(
        transcript: Transcript?,
        synced: Boolean,
        continuity: Long = 0,
        toolEvents: Long = 0,
    ) = observe(
        transcript,
        synced,
        TranscriptActivityMarker(continuity, mapOf(owner to toolEvents), owner),
    )

    @Test
    fun `returning to bottom restores follow when scrolling finishes`() {
        val follow = TranscriptFollow()
        assertTrue(follow.update(scrolling = false, canScrollForward = false))
        assertFalse(follow.update(scrolling = true, canScrollForward = true))
        assertFalse(follow.update(scrolling = false, canScrollForward = true))
        assertFalse(follow.update(scrolling = true, canScrollForward = true))
        assertTrue(follow.update(scrolling = false, canScrollForward = false))
        assertTrue(follow.update(scrolling = false, canScrollForward = true))
    }

    @Test
    fun `new content does not move a reader who stopped above the bottom`() {
        val follow = TranscriptFollow()
        assertFalse(follow.update(scrolling = true, canScrollForward = true))
        assertFalse(follow.update(scrolling = false, canScrollForward = true))
        assertFalse(follow.update(scrolling = false, canScrollForward = true))
    }

    @Test
    fun `loading earlier history pauses follow until explicitly resumed`() {
        val follow = TranscriptFollow()
        follow.pause()
        assertFalse(follow.update(scrolling = false, canScrollForward = true))
        follow.resume()
        assertTrue(follow.update(scrolling = false, canScrollForward = true))
    }

    @Test
    fun `stream updates indicate new activity until the reader returns to the bottom`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), stream("First"))
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        follow.pause()
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        assertEquals(TranscriptActivity.New, follow.observe(transcript.copy(streaming = stream("First more")), synced = true))
        assertEquals(TranscriptActivity.New, follow.observe(transcript.copy(streaming = null), synced = true))
        follow.resume()
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
    }

    @Test
    fun `prepending history is not new activity and interrupted history is uncertain`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), null)
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        follow.pause()
        assertEquals(
            TranscriptActivity.None,
            follow.observe(transcript.copy(entries = listOf(entry("older")) + transcript.entries), synced = true),
        )
        assertEquals(TranscriptActivity.None, follow.observe(null, synced = false))
        assertEquals(TranscriptActivity.Uncertain, follow.observe(transcript, synced = true, continuity = 1))
        assertEquals(TranscriptActivity.New, follow.observe(transcript.copy(entries = listOf(entry("new-latest"))), synced = true, continuity = 1))
        assertTrue(follow.update(scrolling = true, canScrollForward = false))
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true, continuity = 1))
    }

    @Test
    fun `stream updates received on reconnect indicate new activity`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), stream("First"))
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        follow.pause()
        assertEquals(TranscriptActivity.None, follow.observe(null, synced = false))
        assertEquals(TranscriptActivity.Uncertain, follow.observe(transcript.copy(streaming = stream("First")), synced = true, continuity = 1))
        assertEquals(TranscriptActivity.Uncertain, follow.observe(null, synced = false, continuity = 1))
        assertEquals(TranscriptActivity.New, follow.observe(transcript.copy(streaming = stream("First more")), synced = true, continuity = 2))
    }

    @Test
    fun `reload does not treat lost transient tool state as new activity`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), null, mapOf("tool" to ToolStatus.Running))
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        follow.pause()
        assertEquals(TranscriptActivity.None, follow.observe(null, synced = false))
        assertEquals(TranscriptActivity.Uncertain, follow.observe(transcript.copy(tools = emptyMap()), synced = true, continuity = 1))
    }

    @Test
    fun `tool status updates while connected indicate new activity`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), null, mapOf("tool" to ToolStatus.Running))
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        follow.pause()
        assertEquals(TranscriptActivity.New, follow.observe(transcript.copy(tools = mapOf("tool" to ToolStatus.Success)), synced = true, toolEvents = 1))
    }

    @Test
    fun `interruption while following does not leave an unseen activity warning`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), null)
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        assertEquals(TranscriptActivity.None, follow.observe(null, synced = false))
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true, continuity = 1))
        follow.pause()
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true, continuity = 1))
    }

    @Test
    fun `a conflated reload is not reported as confirmed new activity`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), null, mapOf("tool" to ToolStatus.Running))
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        follow.pause()
        assertEquals(TranscriptActivity.Uncertain, follow.observe(transcript.copy(tools = emptyMap()), synced = true, continuity = 1))
    }

    @Test
    fun `a confirmed tool event after reconnect is new activity`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), null)
        assertEquals(TranscriptActivity.None, follow.observe(transcript, synced = true))
        follow.pause()
        assertEquals(TranscriptActivity.None, follow.observe(null, synced = false))
        assertEquals(
            TranscriptActivity.New,
            follow.observe(
                transcript.copy(tools = mapOf("tool" to ToolStatus.Running)),
                synced = true,
                continuity = 1,
                toolEvents = 1,
            ),
        )
    }

    @Test
    fun `confirmed activity is preserved across another interruption`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), null)
        follow.observe(transcript, synced = true)
        follow.pause()
        val updated = transcript.copy(entries = listOf(entry("new-latest")))
        assertEquals(TranscriptActivity.New, follow.observe(updated, synced = true, continuity = 1))
        assertEquals(TranscriptActivity.New, follow.observe(updated, synced = true, continuity = 2))
    }

    @Test
    fun `only events for the original session count after a hidden switch`() {
        val follow = TranscriptFollow()
        val transcript = Transcript("one", listOf(entry("latest")), null)
        val other = ConversationOwner("backend", "two")
        follow.observe(transcript, true, TranscriptActivityMarker(toolEvents = mapOf(owner to 2), owner = owner))
        follow.pause()
        val switched = TranscriptActivityMarker(continuity = 2, toolEvents = mapOf(owner to 2, other to 1), owner = owner)
        assertEquals(TranscriptActivity.Uncertain, follow.observe(transcript, true, switched))
        assertEquals(
            TranscriptActivity.New,
            follow.observe(
                transcript,
                true,
                switched.copy(toolEvents = mapOf(owner to 3, other to 1)),
            ),
        )
    }
}

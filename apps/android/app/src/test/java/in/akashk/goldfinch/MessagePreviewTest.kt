package `in`.akashk.goldfinch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MessagePreviewTest {
    @Test
    fun `short preview normalizes whitespace without truncation`() {
        assertEquals("Heading A link and code", shortenPreview("Heading\n\nA link  and code"))
    }

    @Test
    fun `long preview ends at a word boundary`() {
        val result = shortenPreview("word ".repeat(80))
        assertTrue(result.endsWith("word\u2026"))
        assertTrue(result.removeSuffix("\u2026").codePointCount(0, result.length - 1) <= 300)
    }

    @Test
    fun `unbroken text does not get cut mid word or surrogate pair`() {
        assertEquals("Message truncated", shortenPreview("a".repeat(301)))
        val result = shortenPreview("word ".repeat(59) + "\uD83D\uDE00".repeat(10))
        assertTrue(!result.dropLast(1).endsWith("\uD83D"))
    }
}

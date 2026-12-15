package `in`.akashk.goldfinch

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptFollowTest {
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
}

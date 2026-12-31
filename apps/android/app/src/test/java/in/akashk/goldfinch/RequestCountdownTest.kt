package `in`.akashk.goldfinch

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RequestCountdownTest {
    private val key = RequestKey("confirm", "one")

    private fun requests(expiresAt: Long, live: Boolean = true, submitted: Boolean = false) =
        mapOf(
            key to RequestWork(
                request = PendingRequest("one", "confirm", buildJsonObject {
                    put("title", "Continue")
                    put("expiresAt", expiresAt)
                }),
                live = live,
                inputSubmitted = submitted,
            ),
        )

    @Test
    fun `hidden countdown still enforces the deadline`() {
        assertNull(requestCountdownText(10_000, 9_000, visible = false))
        assertFalse(requestExpired(10_000, 9_000))
        assertTrue(requestExpired(10_000, 10_000))
        assertEquals("Time remaining: 1 seconds", requestCountdownText(10_000, 9_500, visible = true))
    }

    @Test
    fun `configured thresholds warn once and do not replay already passed warnings`() {
        val tracker = RequestWarnings()
        val requests = requests(100_000)
        val thresholds = listOf(60, 10)
        assertTrue(tracker.update(requests, thresholds, 45_000, true).isEmpty())
        assertEquals(
            listOf("Confirmation request: Continue: 10 seconds remaining."),
            tracker.update(requests, thresholds, 90_000, true),
        )
        assertTrue(tracker.update(requests, thresholds, 91_000, true).isEmpty())
        assertTrue(tracker.update(requests, thresholds, 80_000, true).isEmpty())
        assertTrue(tracker.update(requests, thresholds, 90_000, true).isEmpty())
    }

    @Test
    fun `simultaneous pending requests each use the configured warning thresholds`() {
        val tracker = RequestWarnings()
        val first = requests(100_000)
        val secondKey = RequestKey("input", "two")
        val second = secondKey to RequestWork(
            PendingRequest("two", "input", buildJsonObject {
                put("title", "Name")
                put("expiresAt", 110_000)
            }),
        )
        val pending = first + second
        val thresholds = listOf(60, 10)
        assertTrue(tracker.update(pending, thresholds, 0, true).isEmpty())
        assertEquals(
            listOf("Confirmation request: Continue: 60 seconds remaining."),
            tracker.update(pending, thresholds, 40_000, true),
        )
        assertEquals(
            listOf("Text input: Name: 60 seconds remaining."),
            tracker.update(pending, thresholds, 50_000, true),
        )
        assertEquals(
            listOf("Confirmation request: Continue: 10 seconds remaining."),
            tracker.update(pending, thresholds, 90_000, true),
        )
    }

    @Test
    fun `deferred foreground return announces current time without stale expired warnings`() {
        val tracker = RequestWarnings()
        val requests = requests(100_000)
        val thresholds = listOf(60, 10)
        assertTrue(tracker.update(requests, thresholds, 0, true).isEmpty())
        assertTrue(tracker.update(requests, thresholds, 45_000, false).isEmpty())
        assertEquals(
            listOf("Confirmation request: Continue: 50 seconds remaining."),
            tracker.update(requests, thresholds, 50_000, true),
        )
        assertTrue(tracker.update(requests, thresholds, 90_000, false).isEmpty())
        assertTrue(tracker.update(requests, thresholds, 100_000, true).isEmpty())
    }

    @Test
    fun `settings changes and completed requests do not cause stale warnings`() {
        val tracker = RequestWarnings()
        val pending = requests(100_000)
        tracker.update(pending, listOf(60), 0, true)
        assertTrue(tracker.update(pending, listOf(60), 45_000, false).isEmpty())
        assertTrue(tracker.update(pending, emptyList(), 50_000, true).isEmpty())
        assertTrue(tracker.update(pending, listOf(30), 60_000, true).isEmpty())
        assertEquals(
            listOf("Confirmation request: Continue: 30 seconds remaining."),
            tracker.update(pending, listOf(30), 70_000, true),
        )
        assertTrue(tracker.update(requests(100_000, submitted = true), listOf(10), 95_000, true).isEmpty())
        assertTrue(tracker.update(requests(100_000, live = false), listOf(10), 96_000, true).isEmpty())
    }
}

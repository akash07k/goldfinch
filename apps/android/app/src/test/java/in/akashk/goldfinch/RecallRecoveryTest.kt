package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RecallRecoveryTest {
    private val existing = RecallReceipt("existing", listOf("earlier"), emptyList(), false)
    private val uncertain = RecallReceipt("uncertain", emptyList(), listOf("maybe"), true)
    private val fresh = RecallReceipt("fresh", listOf("next"), emptyList(), false)

    @Test
    fun `existing and uncertain receipts require review while new receipts recover in order`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val calls = mutableListOf<String>()
        try {
            val recovery = RecallRecovery(
                scope,
                claim = { id, review -> calls += "claim:$id:$review"; RecallClaim.Claimed },
                restore = { receipt -> calls += "save:${receipt.id}"; true },
                acknowledge = { id -> calls += "ack:$id" },
            )
            recovery.observe(listOf(existing))
            recovery.observe(listOf(existing, uncertain, fresh))
            assertEquals(listOf(existing, uncertain), recovery.state.value.review)
            assertEquals(listOf("claim:fresh:false", "save:fresh", "ack:fresh"), calls)
            recovery.recover(uncertain)
            assertEquals(listOf("claim:uncertain:true", "save:uncertain", "ack:uncertain"), calls.takeLast(3))
            assertEquals(listOf(existing), recovery.state.value.review)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `failed save is not acknowledged and explicit retry restores it`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val calls = mutableListOf<String>()
        var saved = false
        try {
            val recovery = RecallRecovery(
                scope,
                claim = { id, review -> calls += "claim:$id:$review"; RecallClaim.Claimed },
                restore = { calls += "save"; saved },
                acknowledge = { calls += "ack" },
            )
            recovery.observe(emptyList())
            recovery.observe(listOf(fresh))
            assertEquals(listOf("claim:fresh:false", "save"), calls)
            assertEquals(listOf(fresh), recovery.state.value.review)
            assertTrue(recovery.state.value.error!!.contains("save"))
            saved = true
            recovery.recover(fresh)
            assertEquals(listOf("claim:fresh:true", "save", "ack"), calls.takeLast(3))
            assertTrue(recovery.state.value.review.isEmpty())
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `another frontend and a lost acknowledgement remain available for review`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        var claim = RecallClaim.Other
        var acknowledgements = 0
        try {
            val recovery = RecallRecovery(
                scope,
                claim = { _, _ -> claim },
                restore = { true },
                acknowledge = { acknowledgements++; throw IOException("Disconnected") },
            )
            recovery.observe(emptyList())
            recovery.observe(listOf(fresh))
            assertEquals(0, acknowledgements)
            assertEquals(listOf(fresh), recovery.state.value.review)
            claim = RecallClaim.Claimed
            recovery.recover(fresh)
            assertEquals(1, acknowledgements)
            assertEquals(listOf(fresh), recovery.state.value.review)
            assertFalse(recovery.state.value.processing.contains(fresh.id))
            recovery.observe(emptyList())
            assertTrue(recovery.state.value.review.isEmpty())
        } finally {
            scope.cancel()
        }
    }
}

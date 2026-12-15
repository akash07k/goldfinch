package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class RecallRecoveryState(
    val review: List<RecallReceipt> = emptyList(),
    val processing: Set<String> = emptySet(),
    val notice: String? = null,
    val error: String? = null,
)

class RecallRecovery(
    private val scope: CoroutineScope,
    private val claim: suspend (String, Boolean) -> RecallClaim,
    private val restore: suspend (RecallReceipt) -> Boolean,
    private val acknowledge: suspend (String) -> Unit,
) {
    private val mutableState = MutableStateFlow(RecallRecoveryState())
    val state = mutableState.asStateFlow()
    private val seen = mutableSetOf<String>()
    @Volatile private var visible = emptySet<String>()
    private var initialized = false

    fun observe(receipts: List<RecallReceipt>) {
        visible = receipts.mapTo(mutableSetOf()) { it.id }
        mutableState.update { state -> state.copy(review = state.review.filter { it.id in visible }) }
        val firstSnapshot = !initialized
        initialized = true
        for (receipt in receipts) {
            if (!seen.add(receipt.id)) continue
            if (firstSnapshot || receipt.uncertain) addReview(receipt)
            else recover(receipt, review = false)
        }
    }

    fun recover(receipt: RecallReceipt, review: Boolean = true) {
        if (receipt.id !in visible || receipt.id in state.value.processing) return
        mutableState.update { it.copy(processing = it.processing + receipt.id, error = null, notice = null) }
        scope.launch {
            try {
                when (claim(receipt.id, review)) {
                    RecallClaim.Claimed -> {
                        if (!restore(receipt)) throw IllegalStateException("Cannot save the recalled messages.")
                        acknowledge(receipt.id)
                        mutableState.update {
                            it.copy(
                                review = it.review.filterNot { item -> item.id == receipt.id },
                                notice = "Queued messages were restored to the draft.",
                            )
                        }
                    }
                    RecallClaim.Other -> throw IllegalStateException("Another frontend is handling this queue recall.")
                    RecallClaim.Review -> throw IllegalStateException("Review this queue recall before restoring it.")
                    RecallClaim.Gone -> throw IllegalStateException("This queue recall is no longer available.")
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: IOException) {
                failed(receipt, error)
            } catch (error: BackendException) {
                failed(receipt, error)
            } catch (error: IllegalArgumentException) {
                failed(receipt, error)
            } catch (error: IllegalStateException) {
                failed(receipt, error)
            } finally {
                mutableState.update { it.copy(processing = it.processing - receipt.id) }
            }
        }
    }

    private fun failed(receipt: RecallReceipt, error: Exception) {
        if (receipt.id in visible) addReview(receipt)
        mutableState.update { it.copy(error = error.message ?: "Cannot recover queued messages.") }
    }

    private fun addReview(receipt: RecallReceipt) {
        mutableState.update { state ->
            if (state.review.any { it.id == receipt.id }) state
            else state.copy(review = state.review + receipt)
        }
    }
}

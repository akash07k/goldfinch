package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

data class DraftEditorState(
    val draft: StoredDraft? = null,
    val working: Boolean = false,
    val saving: Boolean = false,
    val error: String? = null,
)

class DraftEditor(
    private val store: DraftStore,
    private val endpoint: String,
    private val sessionId: String,
    private val scope: CoroutineScope,
) {
    private val guard = Any()
    private val writes = Mutex()
    private val mutableState = MutableStateFlow(DraftEditorState())
    val state = mutableState.asStateFlow()

    init {
        scope.launch {
            try {
                val draft = withContext(Dispatchers.IO) { store.read(endpoint, sessionId) }
                synchronized(guard) { mutableState.value = mutableState.value.copy(draft = draft) }
            } catch (error: IllegalArgumentException) {
                fail("Cannot read the saved draft: ${error.message}")
            } catch (error: ClassCastException) {
                fail("Cannot read the saved draft: ${error.message}")
            }
        }
    }

    fun edit(text: String) {
        synchronized(guard) {
            val current = mutableState.value
            val draft = current.draft ?: return
            if (current.working || text == draft.text) return
            mutableState.value = current.copy(draft = draft.copy(text = text), saving = true)
        }
        scope.launch { saveLatest() }
    }

    suspend fun send(mode: SendMode, request: suspend (String, SendMode) -> Unit): Boolean {
        if (!beginWork()) return false
        try {
            val draft = requireNotNull(state.value.draft)
            if (draft.uncertainSend) {
                fail("Review the previous send before sending again.")
                return false
            }
            if (draft.text.isBlank()) {
                fail("Enter a message.")
                return false
            }
            if (!save(draft.copy(uncertainSend = true), "Cannot save the draft. The message was not sent.")) return false
            try {
                request(draft.text, mode)
            } catch (error: CancellationException) {
                throw error
            } catch (error: IOException) {
                fail("The message may have been sent. Review the conversation before sending again.")
                return true
            } catch (error: BackendException) {
                if (error.definitelyNotStarted()) {
                    if (save(
                            draft.copy(uncertainSend = false),
                            "The message was not sent, but its draft could not be saved. Review it before sending again.",
                        )
                    ) fail("The message was not sent: ${error.message}")
                    return error.code == "controller-expired" || state.value.draft?.uncertainSend == true
                }
                fail("The message may have been sent. Review the conversation before sending again: ${error.message}")
                return true
            } catch (error: IllegalArgumentException) {
                fail("The message may have been sent. Review the conversation before sending again.")
                return true
            } catch (error: IllegalStateException) {
                fail("The message may have been sent. Review the conversation before sending again.")
                return true
            }
            return !save(
                draft.copy(text = "", uncertainSend = false),
                "The message was sent, but its draft could not be cleared. Review it before sending again.",
            )
        } finally {
            endWork()
        }
    }

    suspend fun markSendReviewed() {
        if (!beginWork()) return
        try {
            val draft = requireNotNull(state.value.draft)
            save(draft.copy(uncertainSend = false), "Cannot save the draft. The send still needs review.")
        } finally {
            endWork()
        }
    }

    suspend fun restore(receipt: RecallReceipt): Boolean {
        if (!beginWork()) return false
        try {
            val draft = requireNotNull(state.value.draft)
            if (draft.uncertainSend) {
                fail("Review the previous send before restoring queued messages.")
                return false
            }
            val updated = if (receipt.id in draft.appliedRecalls) draft else {
                val recalled = (receipt.steering + receipt.followUp).filter(String::isNotEmpty).joinToString("\n\n")
                draft.copy(
                    text = listOf(recalled, draft.text).filter(String::isNotEmpty).joinToString("\n\n"),
                    appliedRecalls = draft.appliedRecalls + receipt.id,
                )
            }
            return save(updated, "Cannot save recalled messages. The recall has not been acknowledged.")
        } finally {
            endWork()
        }
    }

    private suspend fun saveLatest() = writes.withLock {
        val draft = state.value.draft ?: return@withLock
        try {
            withContext(Dispatchers.IO) { store.write(endpoint, sessionId, draft) }
            synchronized(guard) {
                val current = mutableState.value
                mutableState.value = current.copy(saving = current.draft != draft, error = null)
            }
        } catch (error: IOException) {
            fail("Cannot save the draft.")
        }
    }

    private suspend fun save(draft: StoredDraft, failure: String): Boolean = writes.withLock {
        try {
            withContext(Dispatchers.IO) { store.write(endpoint, sessionId, draft) }
            synchronized(guard) {
                mutableState.value = mutableState.value.copy(draft = draft, saving = false, error = null)
            }
            true
        } catch (error: IOException) {
            fail(failure)
            false
        }
    }

    private fun beginWork(): Boolean = synchronized(guard) {
        val current = mutableState.value
        if (current.draft == null || current.working) return@synchronized false
        mutableState.value = current.copy(working = true)
        true
    }

    private fun endWork() = synchronized(guard) {
        mutableState.value = mutableState.value.copy(working = false)
    }

    private fun fail(message: String) = synchronized(guard) {
        mutableState.value = mutableState.value.copy(error = message)
    }
}

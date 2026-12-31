package `in`.akashk.goldfinch

import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class ForwardPageBoundary(val firstEntryId: String, val before: String?)

data class HistoryPage(
    val transcript: Transcript,
    val anchor: String,
    val before: String?,
    val ends: List<String>,
    val limit: Int,
    val forwardBoundary: ForwardPageBoundary? = null,
)

internal class TranscriptPages(
    private val scope: CoroutineScope,
    private val state: MutableStateFlow<ConnectionState>,
    private val api: () -> BackendApi?,
    private val lease: () -> String?,
    private val opening: () -> Boolean,
) {
    private val requests = AtomicLong()

    fun older(owner: ConversationOwner) = load(owner, newer = false)
    fun newer(owner: ConversationOwner) = load(owner, newer = true)

    fun latest(owner: ConversationOwner) {
        state.update { current ->
            val conversation = current.conversation
            if (current.endpoint != owner.endpoint || current.sessionId != owner.sessionId || conversation == null) current
            else current.copy(conversation = conversation.copy(
                historyPage = null, loadingOlder = false, olderError = null, olderRequestId = null,
            ))
        }
    }

    private fun load(owner: ConversationOwner, newer: Boolean) {
        val backend = api() ?: return
        val controller = lease() ?: return
        val current = state.value
        val conversation = current.conversation ?: return
        val live = conversation.transcript
        val page = conversation.historyPage
        if (!current.connected || !current.conversationSynced || backend.endpoint != owner.endpoint ||
            current.sessionId != owner.sessionId || conversation.loadingOlder || opening() || (newer && page == null)
        ) return
        val anchor = page?.anchor ?: live.anchor ?: return
        val limit = page?.limit ?: live.pageLimit
        val forward = newer && requireNotNull(page).ends.size < 2
        val end = when {
            forward -> requireNotNull(page).ends.first()
            newer -> requireNotNull(page).ends[page.ends.size - 2]
            else -> (if (page != null) page.before else live.before) ?: return
        }
        val ends = when {
            forward -> emptyList()
            newer -> requireNotNull(page).ends.dropLast(1)
            page != null -> page.ends + end
            else -> listOf(anchor, end)
        }
        val request = requests.incrementAndGet()
        state.update {
            val latest = it.conversation
            if (api() !== backend || lease() != controller || opening() || !it.connected ||
                !it.conversationSynced || it.sessionId != owner.sessionId || latest == null ||
                latest.loadingOlder || latest.historyPage !== page || latest.transcript.revision != live.revision
            ) it else it.copy(conversation = latest.copy(loadingOlder = true, olderError = null, olderRequestId = request))
        }
        if (state.value.conversation?.olderRequestId != request) return
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    backend.transcriptPage(controller, owner.sessionId, anchor, end, limit, newer = forward)
                }
                require(forward || result.anchor == anchor) { "Transcript history changed. Return to the latest messages." }
                state.updateOffMain { value ->
                    val latest = value.conversation
                    if (api() !== backend || lease() != controller || value.sessionId != owner.sessionId ||
                        latest?.olderRequestId != request || latest.transcript.revision != live.revision
                    ) value
                    else {
                        val next = if (forward && result.entries.isEmpty()) null else {
                            val nextEnds = if (forward) listOf(requireNotNull(result.end) {
                                "The transcript page is missing its cursor."
                            }) else ends
                            val boundary = if (forward)
                                ForwardPageBoundary(result.entries.first().id, result.before)
                            else page?.forwardBoundary
                            val restore = boundary?.takeIf { newer && !forward && ends.size == 1 }
                            val start = restore?.let { boundary ->
                                result.entries.indexOfFirst { it.id == boundary.firstEntryId }.also {
                                    require(it >= 0) { "Transcript history changed. Return to the latest messages." }
                                }
                            } ?: 0
                            val before = if (restore != null) restore.before else result.before
                            HistoryPage(
                                transcript = latest.transcript.copy(
                                    entries = result.entries.drop(start), streaming = null, tools = emptyMap(),
                                    anchor = result.anchor, before = before, hasOlder = before != null,
                                ),
                                anchor = result.anchor, before = before, ends = nextEnds, limit = limit,
                                forwardBoundary = boundary,
                            )
                        }
                        value.copy(conversation = latest.copy(
                            historyPage = next, loadingOlder = false, olderError = null, olderRequestId = null,
                        ))
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                state.update { value ->
                    val latest = value.conversation
                    if (api() !== backend || lease() != controller || value.sessionId != owner.sessionId ||
                        latest?.olderRequestId != request
                    ) value else value.copy(conversation = latest.copy(
                        loadingOlder = false, olderError = error.message ?: "Cannot load transcript page.", olderRequestId = null,
                    ))
                }
            }
        }
    }
}

package `in`.akashk.goldfinch

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

data class ConnectionState(
    val status: String = "Disconnected",
    val connected: Boolean = false,
    val error: String? = null,
    val discoveryError: String? = null,
    val selectionWarning: String? = null,
    val endpoint: String? = null,
    val directories: List<SessionDirectory> = emptyList(),
    val sessionId: String? = null,
    val sessionStatus: String? = null,
    val awaitingSelectionId: String? = null,
    val awaitingUserSelection: Boolean = false,
    val conversation: ConversationState? = null,
    val conversationSynced: Boolean = false,
    val transcriptActivity: TranscriptActivityMarker = TranscriptActivityMarker(),
    val feedback: FeedbackSettings = FeedbackSettings(),
    val questionContextExpanded: Boolean = true,
    val backendIdentity: BackendIdentity = BackendIdentity(),
)

data class TranscriptActivityMarker(
    val continuity: Long = 0,
    val toolEvents: Map<ConversationOwner, Long> = emptyMap(),
    val owner: ConversationOwner? = null,
)

data class BackendIdentity(
    val appVersion: String? = null,
    val os: String? = null,
    val arch: String? = null,
    val bunVersion: String? = null,
    val runtimeUnavailable: Boolean = true,
)

internal fun JsonObject.backendIdentity(): BackendIdentity {
    val appVersion = this["appVersion"]?.jsonPrimitive?.content
    val runtime = this["runtime"] as? JsonObject ?: return BackendIdentity(appVersion = appVersion)
    val os = (runtime["os"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    val arch = (runtime["arch"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    val bunVersion = (runtime["bunVersion"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    return BackendIdentity(appVersion, os, arch, bunVersion, listOf(os, arch, bunVersion).any(String?::isNullOrBlank))
}

internal fun JsonObject.questionContextExpanded(): Boolean {
    val composer = this["composer"] ?: return true
    require(composer is JsonObject) { "Invalid composer settings." }
    val expanded = composer["questionContextExpanded"] ?: return true
    require(expanded is JsonPrimitive && !expanded.isString && expanded.booleanOrNull != null) {
        "Invalid question context preference."
    }
    return requireNotNull(expanded.booleanOrNull)
}

data class ConversationState(
    val transcript: Transcript,
    val idle: Boolean,
    val activity: String? = null,
    val workingMessage: String? = null,
    val canSend: Boolean,
    val steering: List<String>,
    val followUp: List<String>,
    val recalls: List<RecallReceipt>,
    val completionCount: Long = 0,
    val completionMessage: String = "",
    val outcomeId: String? = null,
    val settlementPending: Boolean = false,
    val requests: List<PendingRequest> = emptyList(),
    val sessionName: String? = null,
    val sessionNames: Map<String, String> = emptyMap(),
    val loadingOlder: Boolean = false,
    val olderError: String? = null,
    val olderRequestId: Long? = null,
    val historyPage: HistoryPage? = null,
) {
    val displayedTranscript: Transcript get() = historyPage?.transcript ?: transcript
}

data class PendingRequest(val id: String, val method: String, val details: JsonObject)

data class RecallReceipt(
    val id: String,
    val steering: List<String>,
    val followUp: List<String>,
    val uncertain: Boolean,
)

data class ConversationOwner(val endpoint: String, val sessionId: String)

internal data class PresentedTranscript(
    val state: ConnectionState,
    val result: Result<ProjectedTranscript>?,
    val announcements: List<String> = emptyList(),
) {
    fun canReviewSend(latest: ConnectionState): Boolean =
        result?.isSuccess == true && state.connected && state.conversationSynced &&
            latest.connected && latest.conversationSynced && latest.endpoint == state.endpoint &&
            latest.sessionId == state.sessionId &&
            latest.conversation?.historyPage == null && state.conversation?.historyPage == null &&
            latest.conversation?.transcript === state.conversation?.transcript

    fun errorFor(latest: ConnectionState): String? {
        val error = result?.exceptionOrNull() ?: return null
        val message = error.message ?: "Cannot display the transcript. Reload the latest transcript."
        return if (latest.conversation?.displayedTranscript !== state.conversation?.displayedTranscript)
            "Updating transcript. Previous attempt failed: $message" else message
    }
}

internal class TranscriptPresentation {
    private var projector = TranscriptProjector()
    private val tracker = TranscriptAnnouncementTracker()
    private var owner: Pair<String?, String?>? = null
    private var firstEntry: String? = null
    private var established = false
    private var lastSettled: List<ConversationMessage>? = null
    private var lastLiveId: String? = null
    private var lastTranscript: Transcript? = null
    private var lastResult: Result<ProjectedTranscript>? = null
    private var continuity = 0L
    private var pageEstablished = false
    private var lastPage: HistoryPage? = null

    fun present(state: ConnectionState): PresentedTranscript {
        val nextOwner = state.endpoint to state.sessionId
        if (nextOwner != owner) {
            owner = nextOwner
            projector = TranscriptProjector()
            tracker.reset()
            established = false
            lastTranscript = null
            lastResult = null
            pageEstablished = false
            lastPage = null
        }
        val conversation = state.conversation
        val transcript = conversation?.displayedTranscript
        val result = if (transcript === lastTranscript) lastResult else transcript?.let {
            try {
                Result.success(projector.project(it))
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (!projector.canReuseAfterFailure(it)) projector = TranscriptProjector()
                Result.failure(error)
            }
        }
        lastTranscript = transcript
        lastResult = result
        val projected = result?.getOrNull()
        val first = transcript?.entries?.firstOrNull()?.id
        val ready = state.connected && state.conversationSynced &&
            conversation?.loadingOlder != true && projected != null
        if (!ready || (established && (
                (firstEntry != null && first != firstEntry) ||
                    continuity != state.transcriptActivity.continuity
                ))) {
            tracker.reset()
            established = false
        }
        val announcements = if (ready &&
            (!established || lastSettled !== projected.settled || lastLiveId != projected.live?.id)
        ) {
            tracker.update(projected.settled + listOfNotNull(projected.live))
        } else emptyList()
        val pageAnnouncement = if (ready && pageEstablished && continuity == state.transcriptActivity.continuity &&
            lastPage !== conversation?.historyPage && conversation?.olderError == null
        ) {
            if (conversation?.historyPage == null) "Showing latest messages." else "Transcript page loaded."
        } else null
        if (ready) {
            established = true
            pageEstablished = true
            lastPage = conversation?.historyPage
            firstEntry = first
            lastSettled = projected.settled
            lastLiveId = projected.live?.id
            continuity = state.transcriptActivity.continuity
        }
        return PresentedTranscript(state, result, listOfNotNull(pageAnnouncement) + announcements)
    }
}

internal fun ConnectionState.acceptsSessionSnapshot(selectionId: String?): Boolean =
    awaitingSelectionId == null || awaitingSelectionId == selectionId

internal const val SELECTION_UNCERTAIN =
    "The conversation switch may have started. Select the conversation again to review its state."

internal fun ConnectionState.withInterruptedSelection(): ConnectionState =
    if (awaitingSelectionId == null) this else copy(selectionWarning = SELECTION_UNCERTAIN)

internal class SelectionWarningStore(initial: Boolean, private val save: (Boolean) -> Unit) {
    private var stored = initial

    fun sync(state: StateFlow<ConnectionState>) = synchronized(this) {
        val current = state.value
        val pending = current.selectionWarning != null || current.awaitingSelectionId != null
        if (stored != pending) {
            save(pending)
            stored = pending
        }
    }
}

internal fun JsonObject.recallReceipts(): List<RecallReceipt> = this["recalls"]?.let { value ->
    require(value is JsonArray) { "Invalid conversation recalls." }
    value.map { entry ->
        val receipt = entry as? JsonObject ?: throw IllegalArgumentException("Invalid conversation recall.")
        val id = (receipt["id"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        require(!id.isNullOrBlank()) { "Invalid conversation recall ID." }
        RecallReceipt(id, receipt.conversationTexts("steering"), receipt.conversationTexts("followUp"), receipt.conversationBoolean("uncertain"))
    }
} ?: emptyList()

internal fun JsonObject.responseOutcome(): Pair<String, String>? = this["responseOutcome"]?.let { value ->
    val result = value as? JsonObject ?: throw IllegalArgumentException("Invalid response outcome.")
    val id = (result["id"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    require(!id.isNullOrBlank()) { "Invalid response outcome ID." }
    val message = when ((result["status"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull) {
        "finished" -> "Assistant response complete"
        "stopped" -> "Assistant response stopped"
        "failed" -> "Assistant response failed"
        else -> throw IllegalArgumentException("Invalid response outcome status.")
    }
    id to message
}

internal suspend fun MutableStateFlow<ConnectionState>.updateOffMain(
    reduce: (ConnectionState) -> ConnectionState,
): ConnectionState {
    while (true) {
        val previous = value
        val next = withContext(Dispatchers.Default) { reduce(previous) }
        if (compareAndSet(previous, next)) return next
    }
}

internal fun JsonObject.conversationBoolean(key: String): Boolean {
    val value = this[key] as? JsonPrimitive
    require(value != null && !value.isString) { "Invalid conversation $key." }
    return value.booleanOrNull ?: throw IllegalArgumentException("Invalid conversation $key.")
}

internal fun JsonObject.conversationTexts(key: String): List<String> {
    val values = this[key] as? JsonArray
        ?: throw IllegalArgumentException("Invalid conversation queue.")
    return values.map {
        val value = it as? JsonPrimitive
        require(value != null && value.isString) { "Invalid conversation queue." }
        value.contentOrNull ?: throw IllegalArgumentException("Invalid conversation queue.")
    }
}

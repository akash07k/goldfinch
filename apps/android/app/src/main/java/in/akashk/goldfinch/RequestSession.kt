package `in`.akashk.goldfinch

import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

data class RequestKey(val method: String, val id: String)

data class RequestWork(
    val request: PendingRequest,
    val live: Boolean = true,
    val input: String? = null,
    val draft: Map<String, QuestionDraft>? = null,
    val attempt: QuestionSubmission? = null,
    val working: Boolean = false,
    val inputSubmitted: Boolean = false,
    val notice: String? = null,
    val retry: Boolean = false,
)

data class RequestState(
    val requests: Map<RequestKey, RequestWork> = emptyMap(),
    val observed: Set<RequestKey> = emptySet(),
    val arrivals: Long = 0,
    val latestArrival: PendingRequest? = null,
)

class RequestSession(
    private val owner: ConversationOwner,
    private val scope: CoroutineScope,
    private val sendInput: suspend (String, String?) -> Unit,
    private val sendQuestion: suspend (QuestionSubmission) -> QuestionResult,
) {
    private val mutable = MutableStateFlow(RequestState())
    val state = mutable.asStateFlow()

    fun observe(requests: List<PendingRequest>) {
        mutable.update { previous ->
            val newArrivals = requests.filter { request ->
                RequestKey(request.method, request.id) !in previous.observed
            }
            val current = requests.associate { request ->
                val key = RequestKey(request.method, request.id)
                key to (previous.requests[key]?.copy(request = request, live = true) ?: RequestWork(request))
            }
            val retained = previous.requests.filter { (key, work) -> key !in current && work.attempt != null }
                .mapValues { (_, work) -> work.copy(live = false) }
            previous.copy(
                requests = current + retained,
                observed = current.keys,
                arrivals = previous.arrivals + newArrivals.size,
                latestArrival = newArrivals.lastOrNull() ?: previous.latestArrival,
            )
        }
    }

    fun setInput(key: RequestKey, value: String) = update(key) { it.copy(input = value) }
    fun setDraft(key: RequestKey, value: Map<String, QuestionDraft>) = update(key) { it.copy(draft = value) }

    fun answerInput(key: RequestKey, value: String?) {
        val work = mutable.value.requests[key] ?: return
        require(key.method == "editor" || (key.method == "input" && "mcpAuthorizationUrl" !in work.request.details)) {
            "This request must be handled in the web frontend."
        }
        if (work.working || work.inputSubmitted) return
        update(key) { it.copy(working = true, notice = null) }
        scope.launch {
            try {
                sendInput(key.id, value)
                update(key) { it.copy(working = false, inputSubmitted = true, notice = "Response submitted.") }
            } catch (error: CancellationException) {
                throw error
            } catch (error: IOException) {
                update(key) { it.copy(working = false, notice = "The response may have been submitted. Review the request before responding again.") }
            } catch (error: BackendException) {
                update(key) { it.copy(working = false, notice = error.message ?: "Cannot submit the response.") }
            } catch (error: IllegalStateException) {
                update(key) { it.copy(working = false, notice = error.message ?: "The conversation is not connected.") }
            } catch (error: IllegalArgumentException) {
                update(key) { it.copy(working = false, notice = "The response outcome is uncertain: ${error.message}") }
            }
        }
    }

    fun answerQuestion(key: RequestKey, response: JsonObject) {
        val work = mutable.value.requests[key] ?: return
        require(key.method == "question-form") { "Invalid question request." }
        if (work.attempt != null || work.working) return
        val submission = QuestionSubmission(owner.sessionId, key.id, UUID.randomUUID().toString(), response)
        update(key) { it.copy(attempt = submission) }
        sendAttempt(key, submission)
    }

    fun retryQuestion(key: RequestKey) {
        val work = mutable.value.requests[key] ?: return
        val attempt = work.attempt ?: return
        if (!work.retry || work.working) return
        sendAttempt(key, attempt)
    }

    fun dismiss(key: RequestKey) {
        mutable.update { it.copy(requests = it.requests - key) }
    }

    private fun sendAttempt(key: RequestKey, attempt: QuestionSubmission) {
        update(key) { it.copy(working = true, retry = false, notice = null) }
        scope.launch {
            try {
                val result = sendQuestion(attempt)
                val notice = when (result) {
                    QuestionResult.Accepted -> "The submission was accepted. This does not guarantee delivery to an interrupted session."
                    QuestionResult.Settled -> "The question was already settled by another submission."
                    QuestionResult.Interrupted -> "The question was interrupted."
                    QuestionResult.Unknown -> "The submission outcome is unknown. Retry the same answer to check it."
                }
                update(key) { it.copy(working = false, notice = notice, retry = result == QuestionResult.Unknown) }
            } catch (error: CancellationException) {
                throw error
            } catch (error: IOException) {
                uncertain(key, error.message)
            } catch (error: BackendException) {
                uncertain(key, error.message)
            } catch (error: IllegalStateException) {
                uncertain(key, error.message)
            } catch (error: IllegalArgumentException) {
                uncertain(key, error.message)
            }
        }
    }

    private fun uncertain(key: RequestKey, detail: String?) {
        update(key) {
            it.copy(
                working = false,
                retry = true,
                notice = "The submission outcome may be unknown. Retry the same answer to check it.${detail?.let { text -> " $text" }.orEmpty()}",
            )
        }
    }

    private fun update(key: RequestKey, change: (RequestWork) -> RequestWork) {
        mutable.update { current ->
            val work = current.requests[key] ?: return@update current
            current.copy(requests = current.requests + (key to change(work)))
        }
    }
}

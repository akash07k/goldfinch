package `in`.akashk.goldfinch

import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

internal fun JsonObject.requests(key: String, sessionId: String): List<PendingRequest> {
    val value = this[key] ?: return emptyList()
    require(value is JsonArray) { "Invalid conversation requests." }
    return value.map { entry ->
        val request = entry as? JsonObject ?: throw IllegalArgumentException("Invalid conversation request.")
        fun string(name: String): String {
            val text = (request[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            require(!text.isNullOrBlank()) { "Invalid conversation request $name." }
            return text
        }
        val id = string("id")
        val method = string("method")
        require(string("sessionId") == sessionId) { "Invalid conversation request session." }
        require(key != "questions" || method == "question-form") { "Invalid question request." }
        PendingRequest(id, method, request)
    }
}

data class RequestKey(val method: String, val id: String)

data class RequestWork(
    val request: PendingRequest,
    val live: Boolean = true,
    val input: String? = null,
    val selectedOption: Int? = null,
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
    val persistenceError: String? = null,
    val notice: String? = null,
)

class RequestSession(
    private val owner: ConversationOwner,
    private val scope: CoroutineScope,
    private val sendInput: suspend (String, InputResponseValue) -> Unit,
    private val persistence: QuestionSubmissionPersistence?,
    private val sendQuestion: suspend (QuestionSubmission) -> QuestionResult,
) {
    constructor(
        owner: ConversationOwner,
        scope: CoroutineScope,
        sendInput: suspend (String, InputResponseValue) -> Unit,
        sendQuestion: suspend (QuestionSubmission) -> QuestionResult,
    ) : this(owner, scope, sendInput, null, sendQuestion)

    private val mutable = MutableStateFlow(RequestState())
    val state = mutable.asStateFlow()
    private var persistenceReadable = true

    init {
        persistence?.let { store ->
            try {
                val restored = store.read(owner).associate {
                    RequestKey(it.request.method, it.request.id) to RequestWork(
                        request = it.request,
                        live = false,
                        attempt = it.attempt,
                        notice = it.notice,
                        retry = it.retry,
                    )
                }
                mutable.value = RequestState(requests = restored)
            } catch (error: IllegalArgumentException) {
                persistenceReadable = false
                mutable.value = RequestState(
                    persistenceError = "Saved question submissions could not be restored: ${error.message}",
                )
            }
        }
    }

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
            val uncertainRemoved = previous.requests.any { (key, work) ->
                key !in current &&
                    work.attempt == null &&
                    !work.inputSubmitted &&
                    (work.working || work.notice != null)
            }
            previous.copy(
                requests = current + retained,
                observed = current.keys,
                arrivals = previous.arrivals + newArrivals.size,
                latestArrival = newArrivals.lastOrNull() ?: previous.latestArrival,
                notice = if (uncertainRemoved)
                    "The request is no longer pending; its uncertain response was not retried."
                else previous.notice,
            )
        }
    }

    fun setInput(key: RequestKey, value: String) = update(key) { it.copy(input = value) }
    fun setSelection(key: RequestKey, option: Int) {
        val work = mutable.value.requests[key] ?: return
        require(key.method == "select") { "Invalid selection request." }
        require(option in selectionOptions(work.request).indices) { "Invalid selection option." }
        update(key) { it.copy(selectedOption = option) }
    }
    fun setDraft(key: RequestKey, value: Map<String, QuestionDraft>) = update(key) { it.copy(draft = value) }

    fun answerInput(key: RequestKey, value: String?) {
        val work = mutable.value.requests[key] ?: return
        require(key.method == "editor" || (key.method == "input" && "mcpAuthorizationUrl" !in work.request.details)) {
            "This request must be handled in the web frontend."
        }
        respond(key, if (value == null) InputResponseValue.Cancel else InputResponseValue.Text(value))
    }

    fun answerSelect(key: RequestKey) {
        val work = mutable.value.requests[key] ?: return
        require(key.method == "select") { "Invalid selection request." }
        val index = requireNotNull(work.selectedOption) { "Choose an option." }
        respond(key, InputResponseValue.Selection(selectionOptions(work.request)[index]))
    }

    fun answerConfirm(key: RequestKey, value: Boolean) {
        require(key.method == "confirm") { "Invalid confirmation request." }
        respond(key, InputResponseValue.Confirmation(value))
    }

    fun answerProjectTrust(key: RequestKey, value: ProjectTrustResponse) {
        val work = mutable.value.requests[key] ?: return
        require(key.method == "project-trust") { "Invalid project trust request." }
        require(
            value != ProjectTrustResponse.TrustParent || projectTrustParent(work.request) != null,
        ) { "The project trust request does not offer parent trust." }
        respond(key, InputResponseValue.ProjectTrust(value))
    }

    fun cancelRequest(key: RequestKey) {
        val work = mutable.value.requests[key] ?: return
        require(
            key.method == "editor" ||
                key.method == "select" ||
                key.method == "confirm" ||
                (key.method == "input" && "mcpAuthorizationUrl" !in work.request.details),
        ) { "This request must be handled in the web frontend." }
        respond(key, InputResponseValue.Cancel)
    }

    private fun respond(key: RequestKey, value: InputResponseValue) {
        val work = mutable.value.requests[key] ?: return
        if (work.working || work.inputSubmitted) return
        update(key) { it.copy(working = true, notice = null) }
        mutable.update { it.copy(notice = null) }
        scope.launch {
            try {
                sendInput(key.id, value)
                update(key) { it.copy(working = false, inputSubmitted = true, notice = "Response submitted.") }
            } catch (error: CancellationException) {
                throw error
            } catch (error: IOException) {
                update(key) { it.copy(working = false, notice = "The response may have been submitted. Review the request before responding again.") }
            } catch (error: BackendException) {
                update(key) {
                    it.copy(
                        working = false,
                        inputSubmitted = error.status == 409,
                        notice = if (error.status == 409)
                            "The request is no longer pending. ${error.message.orEmpty()}".trim()
                        else error.message ?: "Cannot submit the response.",
                    )
                }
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
        if (!persist(
                mutable.value.requests + (key to work.copy(
                    attempt = submission,
                    retry = true,
                    notice = recoveryNotice(),
                )),
            )
        ) {
            update(key) {
                it.copy(notice = "The response was not submitted because its recovery state could not be saved.")
            }
            return
        }
        if (!persistenceReadable) return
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
        if (!persist(mutable.value.requests - key)) return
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
                update(key) {
                    it.copy(working = false, notice = notice, retry = result == QuestionResult.Unknown)
                }
                persist(mutable.value.requests)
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
        persist(mutable.value.requests)
    }

    private fun persist(requests: Map<RequestKey, RequestWork>): Boolean {
        if (persistence == null) return persistenceReadable
        if (!persistenceReadable) return false
        val submissions = requests.values.mapNotNull { work ->
            val attempt = work.attempt ?: return@mapNotNull null
            StoredQuestionSubmission(
                work.request,
                attempt,
                work.retry || work.working,
                work.notice,
            )
        }
        return try {
            persistence.write(owner, submissions)
            mutable.update { it.copy(persistenceError = null) }
            true
        } catch (error: IOException) {
            mutable.update {
                it.copy(
                    persistenceError = "Question recovery state could not be saved: ${error.message}",
                )
            }
            false
        } catch (error: IllegalArgumentException) {
            mutable.update {
                it.copy(
                    persistenceError = "Question recovery state could not be saved: ${error.message}",
                )
            }
            false
        }
    }

    private fun recoveryNotice() =
        "The submission outcome may be unknown. Retry the same answer to check it."

    private fun update(key: RequestKey, change: (RequestWork) -> RequestWork) {
        mutable.update { current ->
            val work = current.requests[key] ?: return@update current
            current.copy(requests = current.requests + (key to change(work)))
        }
    }

}

internal fun selectionOptions(request: PendingRequest): List<String> {
    val options = request.details["options"] as? JsonArray
        ?: throw IllegalArgumentException("Invalid selection options.")
    return options.map { option ->
        (option as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            ?: throw IllegalArgumentException("Invalid selection option.")
    }
}

internal fun projectTrustParent(request: PendingRequest): String? {
    if ("parent" !in request.details) return null
    val value = request.details["parent"]
    val parent = (value as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    require(!parent.isNullOrBlank()) { "Invalid project trust parent." }
    return parent
}

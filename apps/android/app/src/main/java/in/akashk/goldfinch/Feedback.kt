package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlin.random.Random

enum class FeedbackKind {
    Submission,
    Thinking,
    ToolStart,
    ToolFinish,
    ToolInterrupted,
    Queue,
    Completion,
    Stopped,
    Error,
    Input,
}

data class FeedbackChannel(val speech: Boolean, val sound: Boolean)

data class FeedbackSettings(
    val events: Map<String, FeedbackChannel> = emptyMap(),
    val periodicStatus: Boolean = true,
    val periodicIntervalSeconds: Double = 5.0,
    val workingMessageStyle: String = "mixed",
    val soundMuted: Boolean = false,
    val progressSpeechMuted: Boolean = false,
    val typingSound: Boolean = true,
    val generationSoundPauseMs: Int? = null,
    val inputCountdown: Boolean = true,
    val inputWarningSeconds: List<Int> = listOf(60, 10),
    val soundOrder: String = "sound-first",
    val soundTheme: String = "finch",
) {
    fun channel(kind: FeedbackKind): FeedbackChannel {
        val key = when (kind) {
            FeedbackKind.Submission -> "submission"
            FeedbackKind.Thinking -> "thinking"
            FeedbackKind.ToolStart, FeedbackKind.ToolFinish -> "tools"
            FeedbackKind.ToolInterrupted -> "toolInterrupted"
            FeedbackKind.Queue -> "queue"
            FeedbackKind.Completion, FeedbackKind.Stopped -> "completion"
            FeedbackKind.Error -> "error"
            FeedbackKind.Input -> "input"
        }
        return events[key]?.let { channel ->
            FeedbackChannel(
                speech = channel.speech,
                sound = channel.sound,
            )
        } ?: when (kind) {
            FeedbackKind.ToolStart, FeedbackKind.ToolFinish ->
                FeedbackChannel(speech = false, sound = true)
            else -> FeedbackChannel(speech = true, sound = true)
        }
    }
}

data class FeedbackEvent(
    val kind: FeedbackKind,
    val sessionId: String,
    val message: String,
    val channel: FeedbackChannel,
    val soundOrder: String,
    val soundTheme: String,
)

data class NotificationState(
    val history: List<Notification> = emptyList(),
    val historyFresh: Boolean = false,
    val historyLoading: Boolean = false,
    val pending: List<PendingNotification> = emptyList(),
    val pendingFresh: Boolean = false,
    val pendingLoading: Boolean = false,
    val writeFailures: Int = 0,
    val statusFresh: Boolean = false,
    val statusLoading: Boolean = false,
    val error: String = "",
    val backendError: String = "",
)

internal fun feedbackCue(kind: FeedbackKind) = when (kind) {
    FeedbackKind.Submission -> SoundCue.Submission
    FeedbackKind.Thinking -> SoundCue.Thinking
    FeedbackKind.ToolStart -> SoundCue.ToolStart
    FeedbackKind.ToolFinish -> SoundCue.ToolFinish
    FeedbackKind.ToolInterrupted -> SoundCue.ToolInterrupted
    FeedbackKind.Queue -> SoundCue.Queue
    FeedbackKind.Completion -> SoundCue.Completion
    FeedbackKind.Stopped -> SoundCue.Stopped
    FeedbackKind.Error -> SoundCue.Error
    FeedbackKind.Input -> SoundCue.Input
}

private data class NotificationConnection(val endpoint: String, val controller: String)

class NotificationStore(
    private val scope: CoroutineScope,
    private val loadHistory: suspend (String, String) -> List<Notification>,
    private val loadPending: suspend (String, String) -> List<PendingNotification>,
    private val loadStatus: suspend (String, String) -> Int,
) {
    private val lock = Any()
    private val errors = mutableMapOf<String, String>()
    private val mutableState = MutableStateFlow(NotificationState())
    val state = mutableState.asStateFlow()
    private var connection: NotificationConnection? = null
    private var lastEndpoint: String? = null
    private var historyJob: Job? = null
    private var pendingJob: Job? = null
    private var statusJob: Job? = null

    fun setConnected(endpoint: String?, controller: String?) {
        val next = if (endpoint.isNullOrBlank() || controller.isNullOrBlank()) null
        else NotificationConnection(endpoint, controller)
        val changed = synchronized(lock) {
            if (!endpoint.isNullOrBlank() && endpoint != lastEndpoint) {
                lastEndpoint = endpoint
                errors.clear()
                mutableState.value = NotificationState()
            }
            if (connection == next) return
            connection = next
            if (next == null) errors.clear()
            true
        }
        if (changed && next == null) {
            historyJob?.cancel()
            pendingJob?.cancel()
            statusJob?.cancel()
            mutableState.update {
                it.copy(
                    historyFresh = false,
                    historyLoading = false,
                    pendingFresh = false,
                    pendingLoading = false,
                    statusFresh = false,
                    statusLoading = false,
                    error = "",
                )
            }
        } else if (changed) {
            refresh()
        }
    }

    fun changed(history: Boolean = false, pending: Boolean = false, status: Boolean = false) {
        refresh(history, pending, status)
    }

    fun backendWriteFailed() {
        val message = "The backend could not save a notification. It may be missing from history."
        synchronized(lock) {
            errors["backend"] = message
            mutableState.update { it.copy(backendError = message, error = visibleErrorLocked()) }
        }
        refresh(status = true)
    }

    fun refresh(history: Boolean = true, pending: Boolean = true, status: Boolean = true) {
        val target = synchronized(lock) { connection } ?: return
        if (history) {
            historyJob?.cancel()
            mutableState.update {
                it.copy(historyFresh = false, historyLoading = true)
            }
            historyJob = scope.launch {
                load(
                    "history",
                    "Cannot load notification history.",
                    target,
                    { loadHistory(target.endpoint, target.controller) },
                    { next -> mutableState.update { it.copy(history = next, historyFresh = true) } },
                )
            }
        }
        if (pending) {
            pendingJob?.cancel()
            mutableState.update {
                it.copy(pendingFresh = false, pendingLoading = true)
            }
            pendingJob = scope.launch {
                load(
                    "pending",
                    "Cannot load pending inputs.",
                    target,
                    { loadPending(target.endpoint, target.controller) },
                    { next -> mutableState.update { it.copy(pending = next, pendingFresh = true) } },
                )
            }
        }
        if (status) {
            statusJob?.cancel()
            mutableState.update {
                it.copy(statusFresh = false, statusLoading = true)
            }
            statusJob = scope.launch {
                load(
                    "status",
                    "Cannot load notification storage status.",
                    target,
                    { loadStatus(target.endpoint, target.controller) },
                ) { next ->
                    val backendError = if (next == 0) "" else notificationFailureText(next)
                    synchronized(lock) {
                        if (backendError.isEmpty()) errors.remove("backend")
                        else errors["backend"] = backendError
                    }
                    mutableState.update {
                        it.copy(
                            writeFailures = next,
                            statusFresh = true,
                            backendError = backendError,
                            error = visibleError(),
                        )
                    }
                }
            }
        }
    }

    private suspend fun <T> load(
        key: String,
        failure: String,
        target: NotificationConnection,
        action: suspend () -> T,
        apply: (T) -> Unit,
    ) {
        try {
            val value = action()
            synchronized(lock) {
                if (connection != target) return
                apply(value)
                errors.remove(key)
                mutableState.update {
                    when (key) {
                        "history" -> it.copy(historyLoading = false, error = visibleErrorLocked())
                        "pending" -> it.copy(pendingLoading = false, error = visibleErrorLocked())
                        else -> it.copy(statusLoading = false, error = visibleErrorLocked())
                    }
                }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            synchronized(lock) {
                if (connection != target) return
                errors[key] = notificationLoadFailure(failure, error)
                mutableState.update {
                    it.copy(
                        historyFresh = if (key == "history") false else it.historyFresh,
                        pendingFresh = if (key == "pending") false else it.pendingFresh,
                        statusFresh = if (key == "status") false else it.statusFresh,
                        historyLoading = if (key == "history") false else it.historyLoading,
                        pendingLoading = if (key == "pending") false else it.pendingLoading,
                        statusLoading = if (key == "status") false else it.statusLoading,
                        error = visibleErrorLocked(),
                    )
                }
            }
        }
    }

    private fun visibleError(): String = synchronized(lock) { visibleErrorLocked() }

    private fun visibleErrorLocked(): String = errors.values.distinct().joinToString(" ")
}

private fun notificationFailureText(count: Int): String =
    if (count == 1) "1 backend notification save failed since startup. It may be missing from history."
    else "$count backend notification saves failed since startup. They may be missing from history."

private fun notificationLoadFailure(fallback: String, error: Exception): String =
    if (error is BackendException && error.status == 404)
        "This backend does not support notifications. Update the backend."
    else if (error is BackendException && error.status in 400..499)
        error.message ?: fallback
    else fallback

class FeedbackTracker(
    private val publish: (FeedbackEvent) -> Unit,
) {
    private var settings = FeedbackSettings()
    private var selectedSessionId: String? = null
    private val sessions = mutableMapOf<String, SessionFeedbackState>()

    fun settings() = settings

    fun updateSettings(state: JsonObject) {
        settings = parseFeedbackSettings(state)
    }

    fun disconnect() {
        selectedSessionId?.let { sessions.getOrPut(it, ::SessionFeedbackState).reconnecting = true }
    }

    fun resetBackend() { selectedSessionId = null; sessions.clear() }

    fun receive(event: JsonObject) {
        when (event.requiredText("type")) {
            "conversation-feedback" -> rawFeedback(event)
            "conversation-event" -> conversationEvent(event)
            "conversation-state" -> conversationState(event)
            "conversation-context-usage" -> Unit
            "conversation-notice" -> Unit
        }
    }

    fun receiveUnselected(event: JsonObject) {
        require(event.requiredText("type") == "conversation-state")
        (event["session"] as? JsonObject)?.let { selected ->
            val id = selected.requiredText("sessionId")
            val state = sessions.getOrPut(id, ::SessionFeedbackState)
            receiveRequests(selected, id, state)
            receiveDiagnostics(selected, id, state)
            receiveSelectedOutcome(selected, id, state)
        }
        (event["background"] as? JsonArray)?.forEach(::backgroundState)
    }

    private fun rawFeedback(event: JsonObject) {
        val sessionId = event.requiredText("sessionId")
        if (sessionId != selectedSessionId) return
        when (event.requiredText("kind")) {
            "submission" -> emit(FeedbackKind.Submission, sessionId, "Message submitted.")
            "steering-queued" -> emit(FeedbackKind.Queue, sessionId, "Steering message queued.")
            "follow-up-queued" -> emit(FeedbackKind.Queue, sessionId, "Follow-up queued.")
        }
    }

    private fun conversationEvent(event: JsonObject) {
        val sessionId = event.requiredText("sessionId")
        val update = event.required("event").jsonObject
        val session = sessions.getOrPut(sessionId, ::SessionFeedbackState)
        if (update.requiredText("type") == "agent_start") session.observedSettlement = false
        if (update.requiredText("type") == "agent_settled") session.observedSettlement = true
        if (sessionId != selectedSessionId) {
            if (
                update.requiredText("type") == "tool_execution_end" &&
                update.optionalBoolean("isError") == true
            ) {
                emit(
                    FeedbackKind.Error,
                    sessionId,
                    "A background session tool ended with an error or was interrupted.",
                )
            }
            return
        }
        val assistantUpdate = (update["assistantMessageEvent"] as? JsonObject)
        if (
            update.requiredText("type") == "message_update" &&
            assistantUpdate?.optionalText("type") == "thinking_start"
        ) emit(FeedbackKind.Thinking, sessionId, "Thinking started.")
        val toolName = update.optionalText("toolName")?.trim().orEmpty()
        val name = if (toolName.isEmpty()) "" else " $toolName"
        when (update.requiredText("type")) {
            "tool_execution_start" ->
                emit(FeedbackKind.ToolStart, sessionId, "Tool$name started.")
            "tool_execution_end" -> {
                val isError = update.requiredBoolean("isError")
                if (isError) {
                    emit(FeedbackKind.Error, sessionId, "Tool$name ended with an error or was interrupted.")
                } else if (update.optionalBoolean("interrupted") == true) {
                    emit(FeedbackKind.ToolInterrupted, sessionId, "Tool$name interrupted.")
                } else {
                    emit(FeedbackKind.ToolFinish, sessionId, "Tool$name finished.")
                }
            }
        }
    }

    private fun conversationState(event: JsonObject) {
        val selected = event["session"] as? JsonObject
        selectedSessionId = selected?.optionalText("sessionId")
        (event["background"] as? JsonArray)?.forEach(::backgroundState)
        if (selected == null) return
        val sessionId = selected.requiredText("sessionId")
        val session = sessions.getOrPut(sessionId, ::SessionFeedbackState)
        receiveRequests(selected, sessionId, session)
        receiveDiagnostics(selected, sessionId, session)
        receiveSelectedOutcome(selected, sessionId, session)
    }

    private fun receiveSelectedOutcome(selected: JsonObject, sessionId: String, session: SessionFeedbackState) {
        if (!selected.requiredBoolean("idle")) return
        val outcome = selected["responseOutcome"] as? JsonObject ?: return
        val id = outcome.requiredText("id")
        if (session.outcomeId == null && !session.reconnecting && !session.observedSettlement) {
            session.outcomeId = id
            return
        }
        if (id == session.outcomeId) return
        val status = outcome.requiredText("status")
        if (!session.reconnecting || session.observedSettlement || status == "failed") {
            emit(
                when (status) {
                    "finished" -> FeedbackKind.Completion
                    "stopped" -> FeedbackKind.Stopped
                    "failed" -> FeedbackKind.Error
                    else -> throw IllegalArgumentException("Invalid response outcome.")
                },
                sessionId,
                "Response $status.",
            )
        }
        session.outcomeId = id
        session.reconnecting = false
        session.observedSettlement = false
    }

    private fun backgroundState(value: JsonElement) {
        val sessionValue = value as? JsonObject ?: return
        val session = (sessionValue["sessionId"] as? JsonPrimitive)
            ?.takeIf(JsonPrimitive::isString)?.contentOrNull
            ?: return
        val state = sessions.getOrPut(session, ::SessionFeedbackState)
        receiveRequests(sessionValue, session, state)
        val outcome = sessionValue["responseOutcome"] as? JsonObject
        if (outcome != null) {
            val id = outcome.optionalText("id") ?: return
            if (state.outcomeId == null && !state.observedSettlement) {
                state.outcomeId = id
            } else if (state.outcomeId != id) {
                state.outcomeId = id
                state.observedSettlement = false
                emit(
                    when (outcome.requiredText("status")) {
                        "finished" -> FeedbackKind.Completion
                        "stopped" -> FeedbackKind.Stopped
                        "failed" -> FeedbackKind.Error
                        else -> return
                    },
                    session,
                    "Response ${outcome.requiredText("status")}.",
                )
            }
        }
        receiveDiagnostics(sessionValue, session, state)
    }

    private fun receiveRequests(value: JsonObject, session: String, state: SessionFeedbackState) {
        for (request in requestArray(value, "inputs") + requestArray(value, "questions")) {
            val id = request.requiredText("id")
            if (state.inputs.add(id)) emit(FeedbackKind.Input, session, "Input requested.")
        }
    }

    private fun receiveDiagnostics(value: JsonObject, session: String, state: SessionFeedbackState) {
        val nextDiagnostics = requestArray(value, "diagnostics")
            .map { it.requiredText("type") to it.requiredText("message") }
        val remaining = state.diagnostics.toMutableList()
        for (diagnostic in nextDiagnostics) {
            val index = remaining.indexOf(diagnostic)
            if (index >= 0) {
                remaining.removeAt(index)
            } else if (diagnostic.first == "error") {
                emit(FeedbackKind.Error, session, diagnostic.second)
            }
        }
        state.diagnostics = nextDiagnostics
    }

    private fun emit(kind: FeedbackKind, sessionId: String, message: String) {
        val channel = settings.channel(kind)
        publish(
            FeedbackEvent(
                kind,
                sessionId,
                message,
                channel,
                settings.soundOrder,
                settings.soundTheme,
            ),
        )
    }

    private data class SessionFeedbackState(
        var outcomeId: String? = null,
        var reconnecting: Boolean = false,
        var observedSettlement: Boolean = false,
        val inputs: MutableSet<String> = mutableSetOf(),
        var diagnostics: List<Pair<String, String>> = emptyList(),
    )
}

data class ProgressTheme(val elapsed: List<String>, val messages: List<String>)
data class ProgressThemes(val themes: Map<String, ProgressTheme>)

class ProgressBags(
    private val themes: ProgressThemes,
    private val random: Random = Random.Default,
) {
    private val bags = mutableMapOf<String, MutableList<String>>()

    fun next(style: String): String {
        val key = style
        val bag = bags.getOrPut(key) { mutableListOf() }
        if (bag.isEmpty()) {
            val chosen = if (style == "mixed") themes.themes.values else
                listOf(themes.themes[style] ?: themes.themes.getValue("plain"))
            bag.addAll(chosen.flatMap(ProgressTheme::messages))
            for (index in bag.lastIndex downTo 1) {
                val other = random.nextInt(index + 1)
                bag[index] = bag[other].also { bag[other] = bag[index] }
            }
        }
        return bag.removeAt(bag.lastIndex)
    }

    fun elapsed(minutes: Int, style: String): String {
        val theme = if (style == "mixed") {
            themes.themes.values.elementAt((minutes - 1) % themes.themes.size)
        } else {
            themes.themes[style] ?: themes.themes.getValue("plain")
        }
        val line = if (style == "mixed") theme.elapsed.first()
            else theme.elapsed[(minutes - 1) % theme.elapsed.size]
        return line
            .replace("{time}", if (minutes == 1) "1 minute" else "$minutes minutes")
    }
}

fun parseProgressThemes(text: String): ProgressThemes {
    val root = Json.parseToJsonElement(text).jsonObject
    val value = root["themes"] as? JsonObject ?: throw IllegalArgumentException("Missing themes.")
    val themes = value.mapValues { (name, raw) ->
        val theme = raw as? JsonObject ?: throw IllegalArgumentException("Invalid theme $name.")
        ProgressTheme(
            elapsed = theme.requiredStringArray("elapsed"),
            messages = theme.requiredStringArray("messages"),
        ).also {
            if (it.messages.size != 50 || it.elapsed.size != 3)
                throw IllegalArgumentException("Invalid theme shape for $name.")
            if (it.elapsed.any { line -> !line.contains("{time}") })
                throw IllegalArgumentException("Invalid elapsed template for $name.")
        }
    }
    if (themes.isEmpty()) throw IllegalArgumentException("No progress themes.")
    return ProgressThemes(themes)
}

fun parseFeedbackSettings(settings: JsonObject): FeedbackSettings {
    val feedback = settings["feedback"] as? JsonObject ?: return FeedbackSettings()
    val events = (feedback["events"] as? JsonObject)?.mapValues { (name, raw) ->
        val event = raw as? JsonObject ?: return@mapValues defaultFeedbackChannel(name)
        val default = defaultFeedbackChannel(name)
        FeedbackChannel(
            speech = event.optionalBoolean("speech") ?: default.speech,
            sound = event.optionalBoolean("sound") ?: default.sound,
        )
    } ?: emptyMap()
    return FeedbackSettings(
        events = events,
        periodicStatus = feedback.optionalBoolean("periodicStatus") ?: true,
        periodicIntervalSeconds = feedback.optionalNumber("periodicIntervalSeconds") ?: 5.0,
        workingMessageStyle = feedback.optionalText("workingMessageStyle") ?: "mixed",
        soundMuted = feedback.optionalBoolean("soundMuted") ?: false,
        progressSpeechMuted = feedback.optionalBoolean("progressSpeechMuted") ?: false,
        typingSound = feedback.optionalBoolean("typingSound") ?: true,
        generationSoundPauseMs = feedback.optionalInt("generationSoundPauseMs"),
        inputCountdown = feedback.optionalBoolean("inputCountdown") ?: true,
        inputWarningSeconds = (feedback["inputWarningSeconds"] as? JsonArray)
            ?.mapNotNull { (it as? JsonPrimitive)?.intOrNull }
            ?: listOf(60, 10),
        soundOrder = feedback.optionalText("soundOrder") ?: "sound-first",
        soundTheme = feedback.optionalText("soundTheme") ?: "finch",
    )
}

fun FeedbackSettings.toJson(): JsonObject = buildJsonObject {
    put("events", buildJsonObject {
        events.forEach { (name, channel) ->
            put(name, buildJsonObject {
                put("speech", channel.speech)
                put("sound", channel.sound)
            })
        }
    })
    put("periodicStatus", periodicStatus)
    put("periodicIntervalSeconds", periodicIntervalSeconds)
    put("workingMessageStyle", workingMessageStyle)
    put("soundMuted", soundMuted)
    put("progressSpeechMuted", progressSpeechMuted)
    put("typingSound", typingSound)
    generationSoundPauseMs?.let { put("generationSoundPauseMs", it) }
    put("inputCountdown", inputCountdown)
    put("inputWarningSeconds", buildJsonArray {
        inputWarningSeconds.forEach { add(JsonPrimitive(it)) }
    })
    put("soundOrder", soundOrder)
    put("soundTheme", soundTheme)
}

private fun requestArray(value: JsonObject, name: String): List<JsonObject> =
    (value[name] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()

private fun JsonObject.required(name: String) =
    this[name] ?: throw IllegalArgumentException("Invalid conversation event: missing $name.")

private fun JsonObject.requiredText(name: String): String {
    val text = optionalText(name)
    require(!text.isNullOrBlank()) { "Invalid conversation event: missing $name." }
    return text
}

private fun JsonObject.optionalText(name: String): String? =
    (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

private fun JsonObject.requiredBoolean(name: String): Boolean =
    optionalBoolean(name) ?: throw IllegalArgumentException("Invalid conversation event: missing $name.")

private fun JsonObject.optionalBoolean(name: String): Boolean? =
    (this[name] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull

private fun JsonObject.optionalInt(name: String): Int? =
    (this[name] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull

private fun JsonObject.optionalNumber(name: String): Double? =
    (this[name] as? JsonPrimitive)?.takeUnless { it.isString }?.contentOrNull?.toDoubleOrNull()

private fun defaultFeedbackChannel(name: String) =
    if (name == "tools") FeedbackChannel(speech = false, sound = true)
    else FeedbackChannel(speech = true, sound = true)

private fun JsonObject.requiredStringArray(name: String): List<String> {
    val items = this[name] as? JsonArray ?: throw IllegalArgumentException("Missing $name.")
    return items.map {
        val text = (it as? JsonPrimitive)?.takeIf { primitive -> primitive.isString }?.contentOrNull
        text ?: throw IllegalArgumentException("Invalid $name value.")
    }
}

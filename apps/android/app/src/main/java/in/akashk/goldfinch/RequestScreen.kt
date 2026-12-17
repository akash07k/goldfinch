package `in`.akashk.goldfinch

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

@Composable
fun RequestScreen(
    requestState: RequestState,
    session: RequestSession,
    connected: Boolean,
    onBack: () -> Unit,
) {
    val requests = requestState.requests
    var selected by remember { mutableStateOf<RequestKey?>(null) }
    var confirmation by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    BackHandler(onBack = onBack)
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = onBack) { Text("Back to conversation") }
        Text("Requests", style = MaterialTheme.typography.headlineSmall)
        RequestSummary(requestState)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val key = selected
            val work = key?.let { requests[it] }
            if (key == null) {
                if (requests.isEmpty()) Text("No pending requests.")
                requests.forEach { (requestKey, item) ->
                    TextButton(onClick = { selected = requestKey; error = null }) {
                        Text(requestLabel(item.request) + if (item.live) "" else " (submission result)")
                    }
                }
            } else if (work == null) {
                Text("This request is no longer pending.")
                TextButton(onClick = { selected = null }) { Text("Other requests") }
            } else {
                TextButton(onClick = { selected = null; error = null }) { Text("Other requests") }
                val request = work.request
                Text(requestLabel(request), style = MaterialTheme.typography.titleLarge)
                val expires = (request.details["expiresAt"] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
                var now by remember(expires) { mutableLongStateOf(System.currentTimeMillis()) }
                LaunchedEffect(expires) {
                    if (expires != null) while (true) {
                        now = System.currentTimeMillis()
                        delay(1_000)
                    }
                }
                if (expires != null) Text("Time remaining: ${((expires - now).coerceAtLeast(0) + 999) / 1000} seconds")
                val enabled = connected && !work.working && !work.inputSubmitted && work.attempt == null &&
                    (expires == null || expires > now)
                if (!connected) Text("Reconnect before answering.")
                if (expires != null && expires <= now) Text("This request has expired.")
                when {
                    request.method == "question-form" -> {
                        val form = remember(request.details) {
                            try {
                                QuestionForm.parse(request.details.getValue("form") as JsonObject)
                                    .also { it.initialDraft() }
                            } catch (failure: IllegalArgumentException) {
                                null
                            } catch (failure: NoSuchElementException) {
                                null
                            } catch (failure: ClassCastException) {
                                null
                            }
                        }
                        if (form != null) {
                            Text(form.message)
                            val draft = work.draft ?: form.initialDraft()
                            QuestionFields(form, draft, enabled) { name, entry ->
                                session.setDraft(key, draft + (name to entry))
                                error = null
                            }
                            Button(enabled = enabled, onClick = {
                                try {
                                    session.answerQuestion(key, form.response(draft))
                                    error = null
                                } catch (failure: IllegalArgumentException) {
                                    error = failure.message
                                }
                            }) { Text("Submit answers") }
                            TextButton(enabled = enabled, onClick = { confirmation = "declined" }) { Text("Decline question") }
                            TextButton(enabled = enabled, onClick = { confirmation = "cancelled" }) { Text("Cancel question") }
                        } else Text("This question form could not be displayed. Use the web frontend.")
                    }
                    request.method == "editor" || (request.method == "input" && "mcpAuthorizationUrl" !in request.details) -> {
                        val initial = (request.details["prefill"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull.orEmpty()
                        val placeholder = (request.details["placeholder"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                        val text = work.input ?: initial
                        OutlinedTextField(
                            value = text,
                            onValueChange = { session.setInput(key, it) },
                            label = { Text("Response") },
                            placeholder = placeholder?.let { hint -> { Text(hint) } },
                            enabled = enabled,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Button(enabled = enabled, onClick = { session.answerInput(key, text) }) { Text("Submit response") }
                        TextButton(enabled = enabled, onClick = { confirmation = "input-cancel" }) { Text("Cancel request") }
                    }
                    else -> Text("Handle this request in the web frontend. It will not be answered here.")
                }
                error?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error) }
                work.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
                if (work.retry) {
                    Button(enabled = connected && !work.working, onClick = { session.retryQuestion(key) }) { Text("Retry same submission") }
                } else if (work.attempt != null && !work.working && work.notice != null) {
                    TextButton(onClick = { session.dismiss(key); selected = null }) { Text("Done") }
                }
            }
        }
    }
    val action = confirmation
    val key = selected
    if (action != null && key != null) {
        AlertDialog(
            onDismissRequest = { confirmation = null },
            title = { Text(if (action == "declined") "Decline question?" else "Cancel request?") },
            text = { Text("This sends a response and ends the request.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmation = null
                    if (action == "input-cancel") session.answerInput(key, null)
                    else session.answerQuestion(key, buildJsonObject { put("outcome", action) })
                }) { Text("Confirm") }
            },
            dismissButton = { TextButton(onClick = { confirmation = null }) { Text("Keep request") } },
        )
    }
}

@Composable
internal fun RequestSummary(state: RequestState) {
    val count = state.requests.size
    val summary = if (count == 0) "" else buildString {
        append("$count request(s) or submission result(s)")
        state.latestArrival?.let { append(". Latest arrival ${state.arrivals}: ${requestLabel(it).substringBefore(':')}") }
    }
    Text(summary, Modifier.semantics {
        contentDescription = summary
        liveRegion = LiveRegionMode.Polite
    })
}

private fun requestLabel(request: PendingRequest): String {
    val title = (request.details["title"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    return when {
        request.method == "input" && "mcpAuthorizationUrl" in request.details -> "MCP sign-in: ${title.orEmpty()}"
        request.method == "input" -> "Text input: ${title.orEmpty()}"
        request.method == "editor" -> "Editor: ${title.orEmpty()}"
        request.method == "question-form" -> {
            val form = request.details["form"] as? JsonObject
            val message = (form?.get("message") as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            if (message.isNullOrBlank()) "Question form" else "Question form: $message"
        }
        request.method == "select" -> "Selection request: ${title.orEmpty()}"
        request.method == "confirm" -> "Confirmation request: ${title.orEmpty()}"
        request.method == "project-trust" -> "Project trust: ${title.orEmpty()}"
        else -> "Unsupported request: ${request.method}"
    }
}

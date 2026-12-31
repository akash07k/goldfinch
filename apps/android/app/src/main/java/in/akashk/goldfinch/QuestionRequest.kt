package `in`.akashk.goldfinch

import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@Composable
internal fun QuestionRequest(
    work: RequestWork,
    session: RequestSession,
    key: RequestKey,
    enabled: Boolean,
    contextExpanded: Boolean,
    validationError: String?,
    onError: (String?) -> Unit,
    onConfirm: (String) -> Unit,
) {
    val form = remember(work.request.details) {
        try {
            QuestionForm.parse(work.request.details.getValue("form") as JsonObject)
                .also { it.initialDraft() }
        } catch (failure: IllegalArgumentException) {
            null
        } catch (failure: NoSuchElementException) {
            null
        } catch (failure: ClassCastException) {
            null
        }
    }
    if (form == null) {
        Text("This question form could not be displayed. Use the web frontend.")
        return
    }
    Text(form.message)
    form.context?.let { QuestionContext(it, "question context", contextExpanded) }
    val outcome = work.attempt?.response?.get("outcome")
    val draft = remember(form, work.attempt, work.draft) {
        if (work.attempt == null) work.draft ?: form.initialDraft()
        else if (outcome == JsonPrimitive("answered")) try {
            form.submittedDraft(work.attempt.response)
        } catch (failure: IllegalArgumentException) {
            null
        } catch (failure: NoSuchElementException) {
            null
        } else null
    }
    if (draft != null) {
        QuestionFields(form, draft, enabled, contextExpanded) { name, entry ->
            session.setDraft(key, draft + (name to entry))
            onError(null)
        }
    } else if (outcome == JsonPrimitive("declined") || outcome == JsonPrimitive("cancelled")) {
        Text(if (outcome == JsonPrimitive("declined")) "Submitted response: declined." else "Submitted response: cancelled.")
    } else {
        Text("The saved submission cannot be displayed. Retry still uses the saved response.")
    }
    validationError?.let {
        Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
    }
    Button(enabled = enabled && draft != null, onClick = {
        try {
            session.answerQuestion(key, form.response(requireNotNull(draft)))
            onError(null)
        } catch (failure: IllegalArgumentException) {
            onError(failure.message)
        }
    }) { Text("Submit answers") }
    TextButton(enabled = enabled, onClick = { onConfirm("declined") }) { Text("Decline question") }
    TextButton(enabled = enabled, onClick = { onConfirm("cancelled") }) { Text("Cancel question") }
}

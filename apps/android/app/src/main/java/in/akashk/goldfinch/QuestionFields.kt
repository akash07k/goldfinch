package `in`.akashk.goldfinch

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonPrimitive

@Composable
fun QuestionFields(
    form: QuestionForm,
    draft: Map<String, QuestionDraft>,
    enabled: Boolean,
    contextExpanded: Boolean,
    onChange: (String, QuestionDraft) -> Unit,
) {
    for (field in form.fields) {
        val entry = draft.getValue(field.key)
        val answer = entry.answer
        var customLabel = "Other (custom answer)"
        var customNumber = 1
        while (field.options?.any { it.label == customLabel } == true) {
            customLabel = "Other (custom answer ${++customNumber})"
        }
        fun setAnswer(value: QuestionAnswer) {
            onChange(
                field.key,
                entry.copy(
                    answer = value,
                    numericText = null,
                    customText = (answer as? QuestionAnswer.Custom)?.text ?: entry.customText,
                ),
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                field.title + if (field.required) " (Required)" else "",
                Modifier.semantics { heading() },
                style = MaterialTheme.typography.titleMedium,
            )
            field.description?.let { Text(it) }
            field.context?.let { QuestionContext(it, "context for ${field.title}", contextExpanded) }
            if (field.type == "string" && field.options == null) {
                OutlinedTextField(
                    value = (answer as? QuestionAnswer.Value)?.value?.takeIf { it.isString }?.content.orEmpty(),
                    onValueChange = { setAnswer(QuestionAnswer.Value(JsonPrimitive(it))) },
                    label = { Text("Answer for ${field.title}") },
                    enabled = enabled,
                    modifier = Modifier.fillMaxWidth(),
                )
                TextButton(enabled = enabled, onClick = { setAnswer(QuestionAnswer.Value(JsonPrimitive(""))) }) {
                    Text("Answer with an empty value")
                }
            }
            if (field.type == "string" && field.options != null || field.type == "boolean") {
                Column(Modifier.selectableGroup()) {
                    if (field.type == "boolean") {
                        for (value in listOf(true, false)) {
                            val selected = (answer as? QuestionAnswer.Value)?.value == JsonPrimitive(value)
                            QuestionRadio(if (value) "Yes" else "No", selected, enabled) {
                                setAnswer(QuestionAnswer.Value(JsonPrimitive(value)))
                            }
                        }
                    } else {
                        field.options.orEmpty().forEach { option ->
                            val label = option.label + if (option.recommended) " (Recommended)" else ""
                            QuestionRadio(label, (answer as? QuestionAnswer.Selected)?.value == option.value, enabled) {
                                setAnswer(QuestionAnswer.Selected(option.value))
                            }
                            option.description?.let { Text(it, Modifier.padding(start = 48.dp)) }
                        }
                    }
                    if (!field.strict) {
                        QuestionRadio(customLabel, answer is QuestionAnswer.Custom, enabled) {
                            setAnswer(QuestionAnswer.Custom(entry.customText ?: ""))
                        }
                    }
                }
                if (!field.strict && answer is QuestionAnswer.Custom) {
                    OutlinedTextField(
                        value = answer.text,
                        onValueChange = { onChange(field.key, entry.copy(answer = QuestionAnswer.Custom(it), customText = it)) },
                        label = { Text("Custom answer for ${field.title}") },
                        enabled = enabled,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            if (field.type == "number" || field.type == "integer") {
                val value = entry.numericText ?: (answer as? QuestionAnswer.Value)?.value?.content.orEmpty()
                OutlinedTextField(
                    value = value,
                    onValueChange = { text ->
                        val number = text.toDoubleOrNull()?.takeIf { it.isFinite() }
                        onChange(field.key, entry.copy(
                            answer = number?.let { QuestionAnswer.Value(JsonPrimitive(it)) },
                            numericText = text,
                        ))
                    },
                    label = { Text("Numeric answer for ${field.title}") },
                    enabled = enabled,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (!field.strict) {
                    TextButton(enabled = enabled, onClick = {
                        setAnswer(QuestionAnswer.Custom(entry.customText ?: ""))
                    }) { Text("Use a custom answer") }
                    if (answer is QuestionAnswer.Custom) {
                        OutlinedTextField(
                            value = answer.text,
                            onValueChange = { onChange(field.key, entry.copy(answer = QuestionAnswer.Custom(it), customText = it)) },
                            label = { Text("Custom answer for ${field.title}") },
                            enabled = enabled,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
            if (field.type == "array") {
                val multi = answer as? QuestionAnswer.Multi
                val selected = multi?.values.orEmpty()
                val options = field.options.orEmpty() +
                    selected.filter { value -> field.options.orEmpty().none { it.value == value } }
                        .map { QuestionOption(it, it) }
                for (option in options) {
                    val checked = option.value in selected
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(
                            value = checked,
                            enabled = enabled,
                            role = Role.Checkbox,
                            onValueChange = { checkedNow ->
                                val values = if (checkedNow) selected + option.value else selected - option.value
                                setAnswer(QuestionAnswer.Multi(values, multi?.custom))
                            },
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked = checked, onCheckedChange = null, enabled = enabled)
                        Text(option.label + if (option.recommended) " (Recommended)" else "")
                    }
                    option.description?.let { Text(it, Modifier.padding(start = 48.dp)) }
                }
                TextButton(enabled = enabled, onClick = { setAnswer(QuestionAnswer.Multi(emptyList(), multi?.custom)) }) {
                    Text("Select no options")
                }
                if (!field.strict) {
                    OutlinedTextField(
                        value = multi?.custom.orEmpty(),
                        onValueChange = { setAnswer(QuestionAnswer.Multi(selected, it)) },
                        label = { Text("Additional custom answer for ${field.title}") },
                        enabled = enabled,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            if (field.allowComment) {
                OutlinedTextField(
                    value = entry.comment.orEmpty(),
                    onValueChange = { onChange(field.key, entry.copy(comment = it)) },
                    label = { Text("Comment for ${field.title}") },
                    enabled = enabled,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (!field.required) {
                TextButton(enabled = enabled, onClick = { setAnswer(QuestionAnswer.Skipped) }) {
                    Text("Skip ${field.title}")
                }
            }
            when {
                answer == null && entry.numericText == null ->
                    Text(if (field.required) "Not answered" else "Not answered (will be skipped)")
                answer == QuestionAnswer.Skipped -> Text("Skipped")
                answer is QuestionAnswer.Value && answer.value.isString && answer.value.content.isEmpty() ->
                    Text("Empty answer")
                answer is QuestionAnswer.Multi && answer.values.isEmpty() && answer.custom == null ->
                    Text("No options selected")
            }
        }
    }
}

@Composable
private fun QuestionRadio(label: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled)
        Text(label)
    }
}

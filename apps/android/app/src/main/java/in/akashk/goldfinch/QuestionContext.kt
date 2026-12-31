package `in`.akashk.goldfinch

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.mikepenz.markdown.m3.Markdown

@Composable
internal fun QuestionContext(text: String, label: String, defaultExpanded: Boolean) {
    var expanded by remember(text, label) { mutableStateOf(defaultExpanded) }
    TextButton(onClick = { expanded = !expanded }) {
        Text("${if (expanded) "Hide" else "Show"} $label")
    }
    if (expanded) Markdown(
        content = text,
        modifier = Modifier.fillMaxWidth(),
        loading = { Text("Loading $label", modifier = it) },
        error = { Text("Could not display $label.", modifier = it, color = MaterialTheme.colorScheme.error) },
    )
}

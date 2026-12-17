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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.m3.Markdown

@Composable
fun MessageScreen(message: ConversationMessage, completion: String, requestState: RequestState, error: String? = null, onBack: () -> Unit) {
    BackHandler(onBack = onBack)
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        TextButton(onClick = onBack) { Text("Back to conversation") }
        Text(completion, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        RequestSummary(requestState)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        message.errors.forEach { Text(it, color = MaterialTheme.colorScheme.error) }
        Text(
            if (message.role == MessageRole.User) "You" else "Assistant",
            style = MaterialTheme.typography.headlineSmall,
        )
        Markdown(
            content = message.markdown,
            modifier = Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()),
            loading = { Text("Loading message", modifier = it) },
            error = { Text("Could not display this message.", modifier = it, color = MaterialTheme.colorScheme.error) },
        )
    }
}

package `in`.akashk.goldfinch

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun DraftRecoveryDialog(onClose: () -> Unit) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    var list by remember { mutableStateOf<DraftRecoveryList?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        try {
            list = withContext(Dispatchers.IO) {
                DraftStore(context.getSharedPreferences("drafts", Context.MODE_PRIVATE)).recoveryList()
            }
        } catch (failure: IllegalStateException) {
            error = "Cannot read saved drafts: ${failure.message}"
        } catch (failure: ClassCastException) {
            error = "Cannot read saved drafts: ${failure.message}"
        }
    }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Saved local drafts") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Copy a draft into another conversation if its original session is unavailable. Some drafts may already have been sent; review them before sending again.")
                error?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error) }
                val current = list
                if (current == null && error == null) Text("Loading saved drafts.")
                if (current != null) {
                    if (current.invalidCount > 0) Text("Some saved drafts could not be read and were not changed.", color = MaterialTheme.colorScheme.error)
                    if (current.drafts.isEmpty()) Text("No readable saved draft text.")
                    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 400.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        items(current.drafts) { entry ->
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text("Backend: ${entry.owner.endpoint}")
                                Text("Session: ${entry.owner.sessionId}")
                                if (entry.draft.uncertainSend) Text("The last send may have completed. Review before sending again.")
                                SelectionContainer { Text(entry.draft.text) }
                                TextButton(
                                    onClick = { clipboard.setText(AnnotatedString(entry.draft.text)) },
                                    modifier = Modifier.semantics {
                                        contentDescription = "Copy draft for session ${entry.owner.sessionId} on ${entry.owner.endpoint}"
                                    },
                                ) {
                                    Text("Copy draft")
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text("Close") } },
    )
}

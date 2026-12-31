package `in`.akashk.goldfinch

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp

data class AppInfoReport(
    val connection: String,
    val androidVersion: String,
    val androidBuild: String,
    val backendVersion: String,
    val backendOs: String,
    val backendArch: String,
    val backendBun: String,
    val sounds: String,
    val progressSpeech: String,
) {
    fun sections() = listOf(
        "Connection" to listOf("Status" to "$connection (Remote)"),
        "Android app" to listOf(
            "Version" to androidVersion,
            "Build" to androidBuild,
        ),
        "Backend" to listOf(
            "Version" to backendVersion,
            "OS" to backendOs,
            "Architecture" to backendArch,
            "Bun" to backendBun,
        ),
        "Ambient feedback" to listOf(
            "Sounds" to sounds,
            "Progress speech" to progressSpeech,
        ),
    )

    fun copyText() = buildString {
        appendLine("Goldfinch runtime diagnostics")
        sections().forEach { (heading, fields) ->
            appendLine()
            appendLine(heading)
            fields.forEach { (label, value) -> appendLine("$label: $value") }
        }
    }.trimEnd()
}

fun createAppInfoReport(
    connected: Boolean,
    identity: BackendIdentity,
    mute: FeedbackMuteState,
    androidVersion: String,
    androidBuild: String,
): AppInfoReport {
    fun muteValue(muted: Boolean, source: String) =
        if (!mute.loaded) "Unavailable"
        else "${if (muted) "muted" else "unmuted"} ($source)"
    fun backendValue(value: String?) =
        value?.takeIf { it.length in 1..128 && it.matches(Regex("[A-Za-z0-9._+:-]+")) } ?: "Unavailable"
    return AppInfoReport(
        connection = if (connected) "connected" else "unavailable",
        androidVersion = androidVersion.ifBlank { "Unavailable" },
        androidBuild = androidBuild.ifBlank { "Unavailable" },
        backendVersion = backendValue(identity.appVersion),
        backendOs = backendValue(identity.os),
        backendArch = backendValue(identity.arch),
        backendBun = backendValue(identity.bunVersion),
        sounds = muteValue(mute.soundMuted, mute.soundSource),
        progressSpeech = muteValue(mute.progressSpeechMuted, mute.progressSpeechSource),
    )
}

@Composable
fun AppInfoButton(state: ConnectionState, mute: FeedbackMuteState) {
    var open by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val trigger = remember { FocusRequester() }
    TextButton(
        modifier = Modifier.focusRequester(trigger),
        onClick = { open = true },
    ) { Text("App Info") }
    if (open) {
        val identity = androidAppIdentity(context)
        AppInfoDialog(
            report = createAppInfoReport(
                state.connected,
                state.backendIdentity,
                mute,
                identity.version,
                identity.build,
            ),
            onClose = {
                open = false
                trigger.requestFocus()
            },
        )
    }
}

@Composable
private fun AppInfoDialog(report: AppInfoReport, onClose: () -> Unit) {
    val title = remember { FocusRequester() }
    val clipboard = LocalClipboardManager.current
    LaunchedEffect(Unit) { title.requestFocus() }
    AlertDialog(
        onDismissRequest = onClose,
        title = {
            Text(
                "App Info",
                Modifier.focusRequester(title).focusable().semantics { heading() },
                style = MaterialTheme.typography.headlineSmall,
            )
        },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    "Runtime information for support, including backend-reported identity " +
                        "and the current feedback settings. Review it before sharing.",
                )
                report.sections().forEach { (heading, fields) ->
                    Text(
                        heading,
                        Modifier.semantics { heading() },
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Column(Modifier.semantics {
                        collectionInfo = CollectionInfo(fields.size, 1)
                    }) {
                        fields.forEachIndexed { index, (label, value) ->
                            Text(
                                "$label: $value",
                                Modifier.semantics {
                                    collectionItemInfo = CollectionItemInfo(index, 1, 0, 1)
                                },
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { clipboard.setText(AnnotatedString(report.copyText())) }) {
                Text("Copy diagnostics")
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text("Close") } },
    )
}

private data class AndroidAppIdentity(val version: String, val build: String)

private fun androidAppIdentity(context: Context): AndroidAppIdentity {
    return try {
        val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.packageManager.getPackageInfo(
                context.packageName,
                PackageManager.PackageInfoFlags.of(0),
            )
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageInfo(context.packageName, 0)
        }
        AndroidAppIdentity(
            info.versionName.orEmpty(),
            if (info.applicationInfo?.flags?.and(ApplicationInfo.FLAG_DEBUGGABLE) != 0)
                "debug"
            else "release",
        )
    } catch (_: Exception) {
        AndroidAppIdentity("Unavailable", "Unavailable")
    }
}

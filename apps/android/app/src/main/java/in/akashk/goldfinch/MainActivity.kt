package `in`.akashk.goldfinch

import android.Manifest
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import java.io.IOException
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

class MainActivity : ComponentActivity() {
    private val scope = MainScope()
    private val client = OkHttpClient.Builder().callTimeout(10, TimeUnit.SECONDS).build()
    private lateinit var connection: BackendConnection

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val preferences = getSharedPreferences("connection", MODE_PRIVATE)
        connection = BackendConnection(scope, client) { selected ->
            preferences.edit().putString("cwd", selected.cwd)
                .putString("sessionFile", selected.sessionFile)
                .putString("sessionId", selected.sessionId).apply()
        }
        val initialEndpoint = preferences.getString("endpoint", "").orEmpty()
        val initialTarget = preferences.getString("cwd", null)?.let { cwd ->
            preferences.getString("sessionFile", null)?.let {
                ConversationTarget(cwd, it, preferences.getString("sessionId", null))
            }
        }
        if (initialEndpoint.isNotBlank()) connection.connect(initialEndpoint, initialTarget)

        setContent {
            MaterialTheme {
                var address by remember { mutableStateOf(initialEndpoint) }
                var addressError by remember { mutableStateOf<String?>(null) }
                var permissionWarning by remember { mutableStateOf<String?>(null) }
                val state by connection.state.collectAsState()
                val connect = {
                    try {
                        val endpoint = BackendApi(address, client).endpoint
                        val target = if (endpoint == preferences.getString("endpoint", null)) {
                            preferences.getString("cwd", null)?.let { cwd ->
                                preferences.getString("sessionFile", null)?.let {
                                    ConversationTarget(cwd, it, preferences.getString("sessionId", null))
                                }
                            }
                        } else {
                            preferences.edit().remove("cwd").remove("sessionFile").remove("sessionId").apply()
                            null
                        }
                        preferences.edit().putString("endpoint", endpoint).apply()
                        addressError = null
                        connection.connect(endpoint, target)
                    } catch (error: IllegalArgumentException) {
                        addressError = error.message
                    }
                }
                val permission = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestPermission(),
                ) { granted ->
                    permissionWarning = if (granted) null
                    else "Local network access was denied. Local backends may be unreachable."
                    connect()
                }
                ConnectionScreen(
                    address = address,
                    onAddressChange = { address = it },
                    addressError = addressError,
                    permissionWarning = permissionWarning,
                    state = state,
                    onConnect = {
                        if (
                            Build.VERSION.SDK_INT >= 37 &&
                            checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) !=
                            PackageManager.PERMISSION_GRANTED
                        ) {
                            permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
                        } else connect()
                    },
                    onOpen = connection::open,
                    connection = connection,
                )
            }
        }
    }

    override fun onDestroy() {
        connection.disconnect()
        scope.cancel()
        super.onDestroy()
    }
}

private object DraftSessions {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val editors = mutableMapOf<ConversationOwner, DraftEditor>()

    fun editor(context: Context, owner: ConversationOwner): DraftEditor =
        editors.getOrPut(owner) {
            val store = DraftStore(context.getSharedPreferences("drafts", Context.MODE_PRIVATE))
            DraftEditor(store, owner.endpoint, owner.sessionId, scope)
        }
}

private object RequestSessions {
    private val sessions = mutableMapOf<ConversationOwner, RequestSession>()
    private var connection: BackendConnection? = null

    fun session(owner: ConversationOwner, backend: BackendConnection, context: Context): RequestSession {
        connection = backend
        val app = context.applicationContext
        val report: (String, Exception) -> Unit = { message, error ->
            if (app.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
                Log.e("GoldfinchAction", "$message\n${error.stackTraceToString()}", null)
            }
        }
        return sessions.getOrPut(owner) {
            RequestSession(
                owner, DraftSessions.scope,
                sendInput = { id, value ->
                    val active = checkNotNull(connection)
                    withActionDiagnostics(
                        { "Input response endpoint=${owner.endpoint} session=${owner.sessionId} id=$id value=$value" },
                        report,
                    ) { active.respondInput(owner, id, value) }
                },
                sendQuestion = { submission ->
                    val active = checkNotNull(connection)
                    withActionDiagnostics(
                        {
                            "Question response endpoint=${owner.endpoint} session=${owner.sessionId}" +
                                " id=${submission.id} submissionId=${submission.submissionId} response=${submission.response}"
                        },
                        report,
                    ) { active.respondQuestion(owner, submission) }
                },
            )
        }
    }
}

internal suspend fun <T> withActionDiagnostics(
    details: () -> String,
    report: (String, Exception) -> Unit,
    request: suspend () -> T,
): T {
    fun record(error: Exception) {
        val status = if (error is BackendException) " HTTP ${error.status}" else ""
        report("${details()}$status", error)
    }

    try {
        return request()
    } catch (error: CancellationException) {
        throw error
    } catch (error: IOException) {
        record(error)
        throw error
    } catch (error: BackendException) {
        record(error)
        throw error
    } catch (error: IllegalArgumentException) {
        record(error)
        throw error
    } catch (error: IllegalStateException) {
        record(error)
        throw error
    }
}

@Composable
private fun ConnectionScreen(
    address: String,
    onAddressChange: (String) -> Unit,
    addressError: String?,
    permissionWarning: String?,
    state: ConnectionState,
    onConnect: () -> Unit,
    onOpen: (ConversationTarget) -> Unit,
    connection: BackendConnection,
) {
    var cwd by remember { mutableStateOf("") }
    var showSessions by remember { mutableStateOf(false) }
    val endpoint = state.endpoint
    val sessionId = state.sessionId
    if (endpoint != null && sessionId != null && !showSessions) {
        val context = androidx.compose.ui.platform.LocalContext.current
        val owner = remember(endpoint, sessionId) { ConversationOwner(endpoint, sessionId) }
        val editor = remember(owner) { DraftSessions.editor(context.applicationContext, owner) }
        val requestSession = RequestSessions.session(owner, connection, context)
        val recovery = remember(owner, connection) {
            RecallRecovery(
                DraftSessions.scope,
                claim = { id, review -> connection.claimRecall(owner, id, review) },
                restore = editor::restore,
                acknowledge = { id -> connection.acknowledgeRecall(owner, id) },
            )
        }
        var controlBusy by remember(owner) { mutableStateOf(false) }
        var controlError by remember(owner) { mutableStateOf<String?>(null) }
        val reportActionFailure: (String, Exception) -> Unit = { message, error ->
            if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
                Log.e("GoldfinchAction", "$message\n${error.stackTraceToString()}", null)
            }
        }
        fun runControl(name: String, action: suspend () -> Unit) {
            if (controlBusy) return
            controlBusy = true
            controlError = null
            DraftSessions.scope.launch {
                try {
                    withActionDiagnostics(
                        { "$name endpoint=${owner.endpoint} session=${owner.sessionId}" },
                        reportActionFailure,
                        action,
                    )
                } catch (error: CancellationException) {
                    throw error
                } catch (error: IOException) {
                    controlError = "$name may not have completed. Review the refreshed conversation."
                    connection.refresh(owner)
                } catch (error: BackendException) {
                    controlError = "$name may not have completed: ${error.message}"
                    connection.refresh(owner)
                } catch (error: IllegalArgumentException) {
                    controlError = "$name may not have completed. Review the refreshed conversation."
                    connection.refresh(owner)
                } catch (error: IllegalStateException) {
                    controlError = "$name may not have completed. Review the refreshed conversation."
                    connection.refresh(owner)
                } finally {
                    controlBusy = false
                }
            }
        }
        ConversationScreen(
            state = state,
            editor = editor,
            recovery = recovery,
            requestSession = requestSession,
            controlBusy = controlBusy,
            controlError = controlError,
            onSend = { mode ->
                DraftSessions.scope.launch {
                    val refresh = editor.send(mode) { text, selected ->
                        withActionDiagnostics(
                            {
                                "Send endpoint=${owner.endpoint} session=${owner.sessionId}" +
                                    " mode=${selected.wireValue} text=$text"
                            },
                            reportActionFailure,
                        ) {
                            connection.send(owner, text, selected)
                        }
                    }
                    if (refresh) connection.refresh(owner)
                }
            },
            onReviewSend = { DraftSessions.scope.launch { editor.markSendReviewed() } },
            onStop = { runControl("Stop") { connection.stop(owner) } },
            onRecall = { runControl("Queue recall") { connection.recall(owner) } },
            onSessions = { showSessions = true },
        )
        return
    }

    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text("Goldfinch", style = MaterialTheme.typography.headlineSmall)
        OutlinedTextField(
            value = address,
            onValueChange = onAddressChange,
            label = { Text("Backend address") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
            isError = addressError != null,
        )
        Button(onClick = onConnect) { Text("Connect") }
        Text(state.status)
        addressError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        permissionWarning?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        state.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        OutlinedTextField(
            value = cwd,
            onValueChange = { cwd = it },
            label = { Text("Backend working directory") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Button(enabled = state.connected && cwd.isNotBlank(), onClick = {
            showSessions = false
            onOpen(ConversationTarget(cwd))
        }) { Text("New session") }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            state.directories.forEach { directory ->
                item {
                    Row {
                        Text(directory.cwd, modifier = Modifier.weight(1f))
                        TextButton(enabled = state.connected, onClick = {
                            showSessions = false
                            onOpen(ConversationTarget(directory.cwd))
                        }) { Text("New") }
                    }
                }

                items(directory.sessions, key = { it.path }) { session ->
                    TextButton(enabled = state.connected, onClick = {
                        showSessions = false
                        onOpen(ConversationTarget(session.cwd, session.path))
                    }) { Text(session.title) }
                }
            }
        }
    }
}

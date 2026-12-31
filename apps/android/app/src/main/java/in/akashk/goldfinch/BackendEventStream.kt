package `in`.akashk.goldfinch

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources

internal suspend fun receiveBackendEvents(
    client: OkHttpClient,
    backend: BackendApi,
    controller: String,
    selectedSession: () -> String?,
    onEvent: suspend (String, String) -> Unit,
) {
    val messages = Channel<Pair<String, String>>(Channel.UNLIMITED)
    val streamClient = client.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    val source = EventSources.createFactory(streamClient).newEventSource(
        backend.eventRequest(controller, selectedSession()),
        object : EventSourceListener() {
            override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                if (type in setOf(
                    "foundation-state",
                    "session-discovery",
                    "conversation-state",
                    "conversation-event",
                    "conversation-feedback",
                    "notification-change",
                    "notification-pending-change",
                    "notification-error",
                    "heartbeat",
                    "backend-shutdown",
                )) {
                    messages.trySend(type!! to data)
                }
            }

            override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                messages.close(IOException("The backend event stream failed${response?.let { " (HTTP ${it.code})" } ?: "."}", t))
            }

            override fun onClosed(eventSource: EventSource) {
                messages.close(IOException("The backend event stream closed."))
            }
        },
    )
    try {
        while (true) {
            val (name, data) = withTimeout(35_000) { messages.receive() }
            onEvent(name, data)
        }
    } finally {
        source.cancel()
        messages.close()
    }
}

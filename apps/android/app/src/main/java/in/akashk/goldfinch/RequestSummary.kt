package `in`.akashk.goldfinch

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

@Composable
internal fun RequestSummary(state: RequestState) {
    val count = state.requests.size
    val summary = if (count == 0) "" else buildString {
        append("$count request(s) or submission result(s)")
        state.latestArrival?.let { append(". Latest arrival ${state.arrivals}: ${requestLabel(it).substringBefore(':')}") }
    }
    Column {
        Text(summary, Modifier.semantics {
            contentDescription = summary
            liveRegion = LiveRegionMode.Polite
        })
        state.notice?.let {
            Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
    }
}

internal fun requestLabel(request: PendingRequest): String {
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

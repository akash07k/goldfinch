package `in`.akashk.goldfinch

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

internal fun requestExpiresAt(request: PendingRequest): Long? =
    (request.details["expiresAt"] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull

internal fun requestExpired(expiresAt: Long?, now: Long): Boolean =
    expiresAt != null && expiresAt <= now

internal fun requestCountdownText(expiresAt: Long?, now: Long, visible: Boolean): String? {
    if (!visible || expiresAt == null) return null
    val seconds = ((expiresAt - now).coerceAtLeast(0) + 999) / 1000
    return "Time remaining: $seconds seconds"
}

internal class RequestWarnings {
    private data class Timing(
        val expiresAt: Long,
        var previous: Long,
        val warned: MutableSet<Int> = mutableSetOf(),
        val missed: MutableSet<Int> = mutableSetOf(),
    )

    private val timings = mutableMapOf<RequestKey, Timing>()

    fun update(
        requests: Map<RequestKey, RequestWork>,
        warningSeconds: List<Int>,
        now: Long,
        foreground: Boolean,
    ): List<String> {
        val active = requests.filterValues { it.live && !it.inputSubmitted && requestExpiresAt(it.request) != null }
        timings.keys.retainAll(active.keys)
        return active.mapNotNull { (key, work) ->
            val expiresAt = requireNotNull(requestExpiresAt(work.request))
            val remaining = expiresAt - now
            val timing = timings[key]?.takeIf { it.expiresAt == expiresAt }
                ?: Timing(expiresAt, remaining).also { timings[key] = it }
            val crossed = warningSeconds.filter {
                timing.previous > it * 1000L && remaining <= it * 1000L && it !in timing.warned
            }
            timing.warned.addAll(crossed)
            val shouldAnnounce = when {
                remaining <= 0 -> {
                    timing.missed.clear()
                    false
                }
                foreground -> {
                    val result = crossed.isNotEmpty() || warningSeconds.any { it in timing.missed }
                    timing.missed.clear()
                    result
                }
                else -> {
                    timing.missed.addAll(crossed)
                    false
                }
            }
            timing.previous = remaining
            if (shouldAnnounce) {
                val seconds = (remaining + 999) / 1000
                "${requestLabel(work.request).trimEnd(':', ' ')}: $seconds seconds remaining."
            } else null
        }
    }
}

@Composable
internal fun rememberRequestWarnings(
    requests: Map<RequestKey, RequestWork>,
    warningSeconds: List<Int>,
    connected: Boolean,
): FeedbackDisplay {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var foreground by remember(lifecycle) {
        mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
    }
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, _ ->
            foreground = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val tracker = remember { RequestWarnings() }
    var display by remember { mutableStateOf(FeedbackDisplay()) }
    LaunchedEffect(requests, warningSeconds, connected, foreground) {
        while (true) {
            val warnings = tracker.update(
                if (connected) requests else emptyMap(),
                warningSeconds,
                System.currentTimeMillis(),
                foreground,
            )
            if (warnings.isNotEmpty()) {
                display = display.copy(sequence = display.sequence + 1, message = warnings.joinToString(" "))
            }
            delay(1_000)
        }
    }
    LaunchedEffect(display.sequence) {
        if (display.message.isNotEmpty()) {
            delay(1_000)
            display = display.copy(message = "")
        }
    }
    return display
}

package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.CancellationException

internal fun actionFailureLog(action: String, error: Exception): String =
    "$action: ${error.javaClass.simpleName}"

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

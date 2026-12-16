package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ActionDiagnosticsTest {
    @Test
    fun `reports operation details and original exception without changing propagation`() {
        val reports = mutableListOf<Pair<String, Exception>>()
        val backend = BackendException("backend error details", 409)
        val thrown = assertThrows(BackendException::class.java) {
            runBlocking {
                withActionDiagnostics(
                    { "Queue recall endpoint=http://example session=test-session" },
                    { message, error -> reports.add(message to error) },
                ) { throw backend }
            }
        }
        assertSame(backend, thrown)
        assertEquals("Queue recall endpoint=http://example session=test-session HTTP 409", reports.single().first)
        assertSame(backend, reports.single().second)

        val io = IOException("connection error details")
        val ioThrown = assertThrows(IOException::class.java) {
            runBlocking {
                withActionDiagnostics(
                    { "Send session=test-session mode=steer text=example message" },
                    { message, error -> reports.add(message to error) },
                ) { throw io }
            }
        }
        assertSame(io, ioThrown)
        assertEquals("Send session=test-session mode=steer text=example message", reports.last().first)
        assertSame(io, reports.last().second)
    }

    @Test
    fun `cancellation propagates without an action failure log`() {
        val reports = mutableListOf<Pair<String, Exception>>()
        assertThrows(CancellationException::class.java) {
            runBlocking {
                withActionDiagnostics({ "Stop" }, { message, error -> reports.add(message to error) }) {
                    throw CancellationException("cancelled")
                }
            }
        }
        assertTrue(reports.isEmpty())
    }

    @Test
    fun `validation failures propagate with their diagnostic details`() {
        val errors = listOf(IllegalArgumentException("invalid"), IllegalStateException("disconnected"))
        for (error in errors) {
            val reports = mutableListOf<Pair<String, Exception>>()
            val thrown = assertThrows(error.javaClass) {
                runBlocking {
                    withActionDiagnostics({ "Stop session=test-session" }, { message, failure ->
                        reports.add(message to failure)
                    }) { throw error }
                }
            }
            assertSame(error, thrown)
            assertEquals("Stop session=test-session", reports.single().first)
            assertSame(error, reports.single().second)
        }
    }
}

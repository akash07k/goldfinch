package `in`.akashk.goldfinch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class DiscoveryTest {
    @Test
    fun `discovery retains backend paths, sessions and errors`() {
        val discovery = parseDiscovery(
            """{"type":"session-discovery","directories":[{"cwd":"/project","sessions":[{"id":"one","cwd":"/project","path":"/sessions/one.jsonl","firstMessage":"Hello"}]}],"errors":[{"message":"Some sessions could not be read."}]}""",
        )
        assertEquals("/project", discovery.directories.single().cwd)
        assertEquals("/sessions/one.jsonl", discovery.directories.single().sessions.single().path)
        assertEquals("Hello", discovery.directories.single().sessions.single().title)
        assertEquals(listOf("Some sessions could not be read."), discovery.errors)
    }

    @Test
    fun `malformed discovery is rejected instead of shown as an empty list`() {
        assertThrows(IllegalArgumentException::class.java) {
            parseDiscovery("""{"type":"session-discovery","directories":[] }""")
        }
    }
}

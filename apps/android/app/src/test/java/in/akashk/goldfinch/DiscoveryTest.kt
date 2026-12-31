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

    @Test
    fun `folder-free chats are not presented as workspace directories`() {
        val discovery = parseDiscovery(
            """{"type":"session-discovery","directories":[{"cwd":"/scratch","kind":"chat","sessions":[]},{"cwd":"/project","sessions":[]}],"errors":[]}""",
        )
        assertEquals(listOf("/project"), discovery.directories.map { it.cwd })
    }

    @Test
    fun `notification labels prefer retained names and do not expose unresolved IDs`() {
        val directories = listOf(
            SessionDirectory(
                "/project",
                listOf(
                    SavedSession("one", "/project", "/one", "Discovered one"),
                    SavedSession("two", "/project", "/two", "Discovered two"),
                ),
            ),
        )
        val labels = notificationSessionLabels(
            directories,
            currentSessionId = "one",
            currentSessionName = "Current one",
            backgroundNames = mapOf("two" to "Background two"),
        )
        assertEquals("Current one", notificationSessionLabel(labels, "one"))
        assertEquals("Background two", notificationSessionLabel(labels, "two"))
        assertEquals("Unavailable session", notificationSessionLabel(labels, "missing"))
    }

    @Test
    fun `discovery uses an untitled label instead of a raw session ID`() {
        val discovery = parseDiscovery(
            """{"type":"session-discovery","directories":[{"cwd":"/project","sessions":[{"id":"raw-id","cwd":"/project","path":"/sessions/raw.jsonl","firstMessage":""}]}],"errors":[]}""",
        )
        assertEquals("Untitled session", discovery.directories.single().sessions.single().title)
    }
}

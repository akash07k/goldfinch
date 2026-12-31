package `in`.akashk.goldfinch

import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.MockResponse

internal object BackendConnectionTestFixtures {
    fun json(body: String, status: Int = 200) =
        MockResponse().setResponseCode(status).setBody(body)

    fun stream(
        discovery: String,
        keepOpen: Boolean,
        padding: Int = 0,
        session: String = "null",
        pathStyle: String = ",\"pathStyle\":\"posix\"",
        extraEvents: String = "",
        background: String = "[]",
    ): MockResponse {
        val snapshot = if (session == "null") session else
            session.dropLast(1) + ""","idle":true,"entries":[]}"""
        val events = "event: foundation-state\ndata: " +
            """{"type":"foundation-state","appVersion":"1"$pathStyle,"settings":{}}""" +
            "\n\nevent: conversation-state\ndata: " +
            """{"type":"conversation-state","session":$snapshot,"background":$background}""" +
            "\n\nevent: session-discovery\ndata: $discovery\n\n" + extraEvents
        return MockResponse().setHeader("Content-Type", "text/event-stream")
            .setBody(events + if (keepOpen) ":" + " ".repeat(1_000_000) else ":" + " ".repeat(padding))
            .throttleBody(1024, 100, TimeUnit.MILLISECONDS)
    }

    val discovery =
        """{"type":"session-discovery","directories":[{"cwd":"/project","sessions":[{"id":"one","cwd":"/project","path":"/one","firstMessage":"Hello"}]}],"errors":[]}"""
}

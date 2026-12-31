package `in`.akashk.goldfinch

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppInfoTest {
    @Test
    fun `copy text contains only allowlisted runtime fields`() {
        val report = createAppInfoReport(
            connected = true,
            identity = BackendIdentity(
                appVersion = "0.2.0",
                os = "linux",
                arch = "x64",
                bunVersion = "1.5.0",
            ),
            mute = FeedbackMuteState(
                loaded = true,
                soundMuted = true,
                progressSpeechMuted = false,
                soundSource = "runtime",
                progressSpeechSource = "persisted",
            ),
            androidVersion = "1.0",
            androidBuild = "debug",
        ).copyText()
        assertTrue(report.contains("Android app"))
        assertTrue(report.contains("Version: 1.0"))
        assertTrue(report.contains("Sounds: muted (runtime)"))
        assertTrue(report.contains("Progress speech: unmuted (persisted)"))
        assertFalse(report.contains("http"))
        assertFalse(report.contains("session"))
        assertFalse(report.contains("provider"))
        assertFalse(report.contains("log"))
    }

    @Test
    fun `unavailable state is explicit per field`() {
        val report = createAppInfoReport(
            connected = false,
            identity = BackendIdentity(runtimeUnavailable = true),
            mute = FeedbackMuteState(),
            androidVersion = "",
            androidBuild = "",
        ).copyText()
        assertTrue(report.contains("Status: unavailable (Remote)"))
        assertTrue(report.contains("Version: Unavailable"))
        assertTrue(report.contains("Sounds: Unavailable"))
        assertTrue(report.contains("Progress speech: Unavailable"))
    }

    @Test
    fun `backend identity does not include arbitrary diagnostic content`() {
        val report = createAppInfoReport(
            connected = true,
            identity = BackendIdentity(
                appVersion = "1.0\nEndpoint: https://example.invalid",
                os = "/private/path",
                arch = "x".repeat(129),
                bunVersion = "1.5.0",
            ),
            mute = FeedbackMuteState(),
            androidVersion = "1.0",
            androidBuild = "debug",
        ).copyText()
        assertFalse(report.contains("Endpoint"))
        assertFalse(report.contains("/private/path"))
        assertFalse(report.contains("x".repeat(129)))
        assertTrue(report.contains("Bun: 1.5.0"))
    }
}

package `in`.akashk.goldfinch

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MainActivityPermissionTest {
    @Test
    fun `local network permission is requested only on API 37 and later when absent`() {
        assertFalse(shouldRequestLocalNetworkPermission(36, false))
        assertFalse(shouldRequestLocalNetworkPermission(37, true))
        assertTrue(shouldRequestLocalNetworkPermission(37, false))
        assertTrue(shouldRequestLocalNetworkPermission(38, false))
    }
}

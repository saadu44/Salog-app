package com.example.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The app controls an admin sets in app_settings/home_config, read as the phone reads them (HomeConfig.fromMap):
 * the whole app closed with its message, chat messages and new comments paused - and nothing closed or paused when a
 * control was never set, so an older document never shuts anybody out.
 */
class HomeConfigControlsTest {

    @Test
    fun `nothing is closed or paused when the controls were never set`() {
        for (config in listOf(HomeConfig.fromMap(null), HomeConfig.fromMap(emptyMap()), HomeConfig.fromMap(mapOf("maintenance_mode" to false)))) {
            assertFalse(config.appClosed)
            assertFalse(config.chatPaused)
            assertFalse(config.commentsPaused)
            assertEquals("", config.closedMessage)
        }
    }

    @Test
    fun `the app closed with its message, and chat and comments paused, are read`() {
        val config = HomeConfig.fromMap(mapOf("app_closed" to true, "closed_message" to "  Muna gyara. Za mu dawo da ƙarfe 4.  ", "chat_paused" to true, "comments_paused" to true))
        assertTrue(config.appClosed)
        assertEquals("Muna gyara. Za mu dawo da ƙarfe 4.", config.closedMessage)
        assertTrue(config.chatPaused)
        assertTrue(config.commentsPaused)
    }

    @Test
    fun `a value of the wrong kind is read as off, and a long message is cut`() {
        val config = HomeConfig.fromMap(mapOf("app_closed" to "yes", "chat_paused" to 1, "closed_message" to "x".repeat(900)))
        assertFalse(config.appClosed)
        assertFalse(config.chatPaused)
        assertEquals(300, config.closedMessage.length)
    }
}

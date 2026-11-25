package com.example.data.repository

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Covers BackendHttpException - what callRenderBackend() now hands back when the Salog server
 * answers with something other than a success. Two things have to hold: it tells the server's own
 * "no" (400, 409) apart from a failure that asking again later could fix, which is what
 * AuthViewModel.claimMissingUsername() relies on to decide whether to move on to the next
 * @username; and it is still, to every older caller, an IllegalStateException carrying the server's
 * message.
 */
class BackendHttpExceptionTest {

    @Test
    fun `400 and 409 are the server's own no`() {
        assertTrue(BackendHttpException(400, "Username must be 3 to 20 letters, numbers, _ or . (no spaces)").isRefusal)
        assertTrue(BackendHttpException(409, "That username is already taken. Please choose another.").isRefusal)
    }

    @Test
    fun `any other status is a failure that asking again later could fix`() {
        for (status in listOf(401, 403, 404, 408, 429, 500, 502, 503)) {
            assertFalse("status $status", BackendHttpException(status, "x").isRefusal)
        }
    }

    @Test
    fun `it is still an IllegalStateException carrying the server's message`() {
        val e: Exception = BackendHttpException(409, "That username is already taken. Please choose another.")
        assertTrue(e is IllegalStateException)
        assertEquals("That username is already taken. Please choose another.", e.message)
        assertEquals(409, (e as BackendHttpException).status)
    }
}

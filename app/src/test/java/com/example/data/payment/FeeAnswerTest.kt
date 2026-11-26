package com.example.data.payment

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Covers FeeAnswer's two plain rules: what counts as a fee the server told the app, and how long
 * the app waits before asking again. (What Salog charges is set in the admin panel and nowhere
 * else; the app starts with no fee of its own and shows none until the server has said what it
 * is. FeeConfigAnswerTest covers the reading of the server's real answers.)
 *
 * Plain arithmetic only: no server, database or phone is involved in these tests.
 */
class FeeAnswerTest {

    @Test
    fun `a fee the admin saved is a fee - and so is a fee of nothing`() {
        assertTrue(FeeAnswer.usable(0.0, 10.0))
        assertTrue(FeeAnswer.usable(2.5, 10.0))
        assertTrue(FeeAnswer.usable(10.0, 10.0))
        assertTrue(FeeAnswer.usable(500.0, 500.0))
    }

    @Test
    fun `a fee the app was not told is not a fee`() {
        // how "not set" (null) and "not in the answer" reach the app - see FeeAnswer.read
        assertFalse(FeeAnswer.usable(Double.NaN, 10.0))
        assertFalse(FeeAnswer.usable(Double.NaN, 5000.0))
    }

    @Test
    fun `a number outside what the server allows is not taken as a fee`() {
        assertFalse(FeeAnswer.usable(-0.01, 10.0))
        assertFalse(FeeAnswer.usable(10.01, 10.0))
        assertFalse(FeeAnswer.usable(Double.POSITIVE_INFINITY, 10.0))
        assertFalse(FeeAnswer.usable(Double.NEGATIVE_INFINITY, 10.0))
    }

    @Test
    fun `asking again - each wait is twice the last, and never over a minute`() {
        val waits = ArrayList<Long>()
        var w = 3000L
        repeat(7) { waits.add(w); w = FeeAnswer.nextWaitMs(w) }
        assertEquals(listOf(3000L, 6000L, 12000L, 24000L, 48000L, 60000L, 60000L), waits)
    }

    @Test
    fun `asking again - the wait can never become nothing`() {
        assertTrue(FeeAnswer.nextWaitMs(0L) > 0L)
        assertTrue(FeeAnswer.nextWaitMs(-5L) > 0L)
    }
}

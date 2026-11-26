package com.example.data.payment

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * What the app holds for Salog's fees BEFORE the server has told it anything - the first seconds
 * after it opens, a sleeping server, no network. The fees are set in the admin panel and nowhere
 * else, so the answer has to be: nothing. No percentage, no amount, and nothing that a screen
 * could mistake for a fee.
 *
 * This is the test that fails if a starting fee is ever written into the app again. (The app used
 * to start the Buyer Protection fee at a percentage of its own and showed totals worked out from
 * it until the server answered.)
 *
 * It is ONE test on purpose, and it must stay the only plain test that touches FeeConfig:
 * FeeConfig is a single object for the whole run, so "before any answer" can only be seen by a
 * test that nothing has fed an answer to. FeeConfigAnswerTest does feed it answers, but it runs
 * under Robolectric, which loads its own separate copy of the app's classes.
 */
class FeeConfigStartTest {

    @Test
    fun `before the server has answered the app has no fee of its own`() {
        // nothing is known ...
        assertFalse(FeeConfig.escrowFeeKnown)
        assertFalse(FeeConfig.payoutFeesKnown)
        // ... and that is "no answer yet", not "the admin has not set it"
        assertFalse(FeeConfig.escrowFeeNotSet)
        assertFalse(FeeConfig.payoutFeesNotSet)
        assertEquals("Getting the price...", FeeConfig.escrowWaitText())
        assertEquals("Getting the transfer fee...", FeeConfig.payoutWaitText())

        // no number of the app's own behind it
        assertEquals(0.0, FeeConfig.escrowPercent, 0.0)
        assertEquals(0.0, FeeConfig.escrowFlatNgn, 0.0)
        assertEquals(0.0, FeeConfig.escrowFee(10000.0), 0.0)
        assertEquals(0.0, FeeConfig.payoutFee(4000.0), 0.0)
        assertEquals(0.0, FeeConfig.payoutFee(20000.0), 0.0)
        assertEquals(0.0, FeeConfig.payoutFee(60000.0), 0.0)
    }
}

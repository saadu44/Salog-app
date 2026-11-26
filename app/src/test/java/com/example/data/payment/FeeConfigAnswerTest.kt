package com.example.data.payment

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * What the app does with the server's answer about what Salog charges (GET /api/config). The
 * fees are set in the admin panel and nowhere else, so the app has no number of its own: it
 * knows a fee only once the server has sent one, and a fee the admin has not set arrives as null.
 *
 * The answers below are not made up for this test: each is what the server's real /api/config
 * route sent when it was run (with a stand-in database) in that state on 26 November 2026, cut
 * down to the fee fields. FeeConfig.applyAnswer() is everything FeeConfig.refresh() does apart
 * from the network call itself.
 *
 * Runs under Robolectric only because org.json - which reads the answer on a phone - is part of
 * Android; no server, database or phone is involved.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34]) // same reason as the other Robolectric tests here: SDK 35's jar hangs fetching in CI
class FeeConfigAnswerTest {

    private val everyFeeSaved = """{"feesSet":true,"escrowPercent":2.5,"escrowFlatNgn":50,"minPayoutNgn":100,"payoutFeeSmallNgn":10,"payoutFeeMediumNgn":25,"payoutFeeLargeNgn":50,"verifyPriceUserNgn":2000,"verifyPricePageNgn":5000}"""
    private val percentNotSet = """{"feesSet":false,"escrowPercent":null,"escrowFlatNgn":50,"minPayoutNgn":100,"payoutFeeSmallNgn":10,"payoutFeeMediumNgn":25,"payoutFeeLargeNgn":50,"verifyPriceUserNgn":2000,"verifyPricePageNgn":5000}"""
    private val oneWithdrawalFeeNotSet = """{"feesSet":false,"escrowPercent":2.5,"escrowFlatNgn":50,"minPayoutNgn":100,"payoutFeeSmallNgn":10,"payoutFeeMediumNgn":null,"payoutFeeLargeNgn":50,"verifyPriceUserNgn":2000,"verifyPricePageNgn":5000}"""
    private val everyFeeNothing = """{"feesSet":true,"escrowPercent":0,"escrowFlatNgn":0,"minPayoutNgn":100,"payoutFeeSmallNgn":0,"payoutFeeMediumNgn":0,"payoutFeeLargeNgn":0,"verifyPriceUserNgn":2000,"verifyPricePageNgn":5000}"""

    private val exact = 1e-9

    // --- reading one fee ---

    @Test
    fun `a fee is read as the number sent, and one not set or not sent is not a number`() {
        val j = JSONObject(percentNotSet)
        assertTrue(FeeAnswer.read(j, "escrowPercent").isNaN())          // null: the admin has not set it
        assertTrue(FeeAnswer.read(j, "noSuchFee").isNaN())              // not in the answer at all
        assertEquals(50.0, FeeAnswer.read(j, "escrowFlatNgn"), exact)
        assertEquals(0.0, FeeAnswer.read(JSONObject(everyFeeNothing), "escrowPercent"), exact)   // 0 is a number
    }

    // --- is it the server's answer at all? ---

    @Test
    fun `the server's answer is known by what it names - a fee that is not set still makes it an answer`() {
        assertTrue(FeeAnswer.isConfigAnswer(JSONObject(everyFeeSaved)))
        assertTrue("null is the server SAYING the fee is not set", FeeAnswer.isConfigAnswer(JSONObject(percentNotSet)))
        assertTrue(FeeAnswer.isConfigAnswer(JSONObject(everyFeeNothing)))
        // the server before this change: no "feesSet", the fee as a number
        assertTrue(FeeAnswer.isConfigAnswer(JSONObject("""{"escrowPercent":1.5,"escrowFlatNgn":0,"minPayoutNgn":100}""")))
        // a server that would leave an unset fee out instead of sending null
        assertTrue(FeeAnswer.isConfigAnswer(JSONObject("""{"feesSet":false,"escrowFlatNgn":50}""")))
    }

    @Test
    fun `a reply that says nothing about fees is not the server's answer - it must not be read as not set`() {
        assertFalse(FeeAnswer.isConfigAnswer(JSONObject("{}")))
        assertFalse(FeeAnswer.isConfigAnswer(JSONObject("""{"error":"server_error","message":"server_error"}""")))
        assertFalse(FeeAnswer.isConfigAnswer(JSONObject("""{"status":"login required","redirect":"http://10.0.0.1/login"}""")))
    }

    // --- every fee saved by the admin ---

    @Test
    fun `every fee saved - the app shows exactly what the admin saved`() {
        FeeConfig.applyAnswer(JSONObject(everyFeeSaved))
        assertTrue(FeeConfig.escrowFeeKnown)
        assertTrue(FeeConfig.payoutFeesKnown)
        assertEquals(2.5, FeeConfig.escrowPercent, exact)
        assertEquals(50.0, FeeConfig.escrowFlatNgn, exact)
        // 2.5 percent of 10,000 is 250, plus the fixed 50
        assertEquals(300.0, FeeConfig.escrowFee(10000.0), exact)
        assertEquals("2.5% + ₦50", FeeConfig.label())
        // withdrawal fee by size: up to 5,000 / up to 50,000 / above
        assertEquals(10.0, FeeConfig.payoutFee(4000.0), exact)
        assertEquals(25.0, FeeConfig.payoutFee(20000.0), exact)
        assertEquals(50.0, FeeConfig.payoutFee(60000.0), exact)
    }

    @Test
    fun `a fee of nothing, saved by the admin, is known - and nothing is added`() {
        FeeConfig.applyAnswer(JSONObject(everyFeeNothing))
        assertTrue(FeeConfig.escrowFeeKnown)
        assertTrue(FeeConfig.payoutFeesKnown)
        assertEquals(0.0, FeeConfig.escrowFee(10000.0), exact)
        assertEquals(0.0, FeeConfig.payoutFee(20000.0), exact)
    }

    // --- a fee the admin has not set ---

    @Test
    fun `the percentage not set - the Buyer Protection fee is not known`() {
        FeeConfig.applyAnswer(JSONObject(percentNotSet))
        assertFalse(FeeConfig.escrowFeeKnown)
        // the withdrawal fees were all sent, so those are known
        assertTrue(FeeConfig.payoutFeesKnown)
    }

    @Test
    fun `one withdrawal fee not set - the withdrawal fees are not known`() {
        FeeConfig.applyAnswer(JSONObject(oneWithdrawalFeeNotSet))
        assertFalse(FeeConfig.payoutFeesKnown)
        assertTrue(FeeConfig.escrowFeeKnown)
    }

    @Test
    fun `not set is told apart from not answered yet - the screens say so instead of looking as if they were loading`() {
        FeeConfig.applyAnswer(JSONObject(percentNotSet))
        assertTrue(FeeConfig.escrowFeeNotSet)
        assertEquals("Not available right now", FeeConfig.escrowWaitText())
        assertFalse(FeeConfig.payoutFeesNotSet)

        FeeConfig.applyAnswer(JSONObject(oneWithdrawalFeeNotSet))
        assertFalse(FeeConfig.escrowFeeNotSet)
        assertTrue(FeeConfig.payoutFeesNotSet)
        assertEquals("Withdrawals are not available right now. Please try again a little later.", FeeConfig.payoutWaitText())

        FeeConfig.applyAnswer(JSONObject(everyFeeSaved))
        assertFalse(FeeConfig.escrowFeeNotSet)
        assertFalse(FeeConfig.payoutFeesNotSet)
    }

    @Test
    fun `a fee that was known stops being known when the server no longer sends it`() {
        FeeConfig.applyAnswer(JSONObject(everyFeeSaved))
        assertTrue(FeeConfig.escrowFeeKnown)
        FeeConfig.applyAnswer(JSONObject(percentNotSet))
        assertFalse(FeeConfig.escrowFeeKnown)
        // and it is known again as soon as the admin has set it
        FeeConfig.applyAnswer(JSONObject(everyFeeSaved))
        assertTrue(FeeConfig.escrowFeeKnown)
    }

    @Test
    fun `an answer with no fees in it leaves nothing known`() {
        FeeConfig.applyAnswer(JSONObject(everyFeeSaved))
        FeeConfig.applyAnswer(JSONObject("""{"error":"server_error"}"""))
        assertFalse(FeeConfig.escrowFeeKnown)
        assertFalse(FeeConfig.payoutFeesKnown)
    }

    @Test
    fun `a new fee from the admin replaces the one the app had`() {
        FeeConfig.applyAnswer(JSONObject(everyFeeSaved))
        assertEquals(300.0, FeeConfig.escrowFee(10000.0), exact)
        FeeConfig.applyAnswer(JSONObject("""{"escrowPercent":4,"escrowFlatNgn":0,"payoutFeeSmallNgn":0,"payoutFeeMediumNgn":0,"payoutFeeLargeNgn":0}"""))
        assertTrue(FeeConfig.escrowFeeKnown)
        assertEquals(400.0, FeeConfig.escrowFee(10000.0), exact)
        assertEquals("4%", FeeConfig.label())
    }
}

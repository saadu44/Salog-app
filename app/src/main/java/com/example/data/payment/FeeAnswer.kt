package com.example.data.payment

import org.json.JSONObject

/**
 * The plain rules FeeConfig goes by when it reads what the server says Salog charges. They are
 * kept apart from FeeConfig (which holds screen state and talks to the network) so that they can
 * be tested on their own - see FeeAnswerTest and FeeConfigAnswerTest.
 */
object FeeAnswer {
    /**
     * One fee out of the server's /api/config answer. A fee the admin has not set is sent as null;
     * that, and a fee that is not in the answer at all, comes back as NaN - never as 0. "Nothing
     * charged" is an answer too, and the admin has to have given it.
     */
    fun read(answer: JSONObject, name: String): Double =
        if (answer.isNull(name)) Double.NaN else answer.optDouble(name, Double.NaN)

    /**
     * Has the server told the app this fee? Only a real number from 0 to [max] counts. NaN (see
     * [read]) does not, and neither does a number outside what the server itself allows: the app
     * must not put a number of its own in the place of a fee it was not told.
     */
    fun usable(value: Double, max: Double): Boolean = !value.isNaN() && value >= 0.0 && value <= max

    /** How long to wait before asking the server again: twice the last wait, never over a minute. */
    fun nextWaitMs(waitMs: Long): Long = minOf(maxOf(waitMs, 1L) * 2, 60_000L)
}

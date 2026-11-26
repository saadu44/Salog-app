package com.example.data.payment

import kotlinx.coroutines.ensureActive
import org.json.JSONObject
import kotlin.coroutines.coroutineContext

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

    /** The wait before the server is asked a second time; [nextWaitMs] gives the waits after it. */
    const val FIRST_WAIT_MS = 3000L

    /**
     * Is this the server's /api/config answer? It always names the Buyer Protection fee - as a
     * number, or as null when the admin has not set it - and says in "feesSet" whether every fee
     * is set. A reply with neither (a Wi-Fi network's sign-in page that happens to be JSON, say)
     * is not an answer about fees: it must not be read as "the admin has not set them".
     */
    fun isConfigAnswer(answer: JSONObject): Boolean = answer.has("escrowPercent") || answer.has("feesSet")

    /**
     * Asks the server until it ANSWERS - which is not the same as until the fee is known.
     *
     * [ask] asks once and returns true when the server answered (see [isConfigAnswer]); [known]
     * says whether the fee the caller is waiting for is known now. There are three ways on:
     *  - the server answered and the fee is known: done;
     *  - the server answered and the fee is still not known - the admin has not set it. Done as
     *    well: there is nothing to wait for, the screen says it is not available, and the server
     *    is not asked again. (It used to be asked again every minute for as long as the screen
     *    stayed open, as if the answer had not arrived.)
     *  - the server did not answer (no network, asleep, an error): wait and ask again - after
     *    [FIRST_WAIT_MS], then twice as long each time up to a minute ([nextWaitMs]).
     *
     * It is the LATEST reply that decides, not something remembered from an earlier one: a fee
     * that was "not set" a while ago is asked about afresh.
     *
     * Leaving the screen cancels the coroutine this runs in, and that ends it: [pause] (a delay)
     * and [ask] both stop there, and the loop checks for itself before every wait as well.
     */
    suspend fun askUntilAnswered(
        known: () -> Boolean,
        ask: suspend (force: Boolean) -> Boolean,
        pause: suspend (ms: Long) -> Unit
    ) {
        var answered = ask(!known())   // not known yet: ask now, even if something else asked a moment ago
        var waitMs = FIRST_WAIT_MS
        while (!known() && !answered) {
            coroutineContext.ensureActive()
            pause(waitMs)
            waitMs = nextWaitMs(waitMs)
            answered = ask(true)
        }
    }
}

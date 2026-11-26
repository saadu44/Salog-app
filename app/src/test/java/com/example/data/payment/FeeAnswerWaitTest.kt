package com.example.data.payment

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.coroutines.coroutineContext

/**
 * Covers FeeAnswer.askUntilAnswered: how long a screen that needs a fee goes on asking the server
 * for it. The rule: until the server ANSWERS. An answer that says "the admin has not set this fee"
 * is an answer - the screen then says it is not available and the server is left alone. Only when
 * the server cannot be reached, or fails, is it asked again. And leaving the screen ends it.
 *
 * (Before this, the screen went on asking once a minute for as long as it stayed open whenever the
 * fee was not set - found by an independent review of PR #15.)
 *
 * No server and no clock are involved: the test hands in what "asking" answers each time, and
 * records the waits instead of sitting through them.
 */
class FeeAnswerWaitTest {

    /** One screen's wait. [replies]: what each ask gets, in order - see [Reply]. */
    private class Wait(private val replies: List<Reply>) {
        var known = false
        val asks = mutableListOf<Boolean>()     // the `force` of every ask, in order
        val pauses = mutableListOf<Long>()      // every wait, in order
        suspend fun run() = FeeAnswer.askUntilAnswered(
            known = { known },
            ask = { force ->
                asks.add(force)
                check(asks.size <= 60) { "the server was asked ${asks.size} times - this would never have stopped" }
                when (replies.getOrElse(asks.size - 1) { replies.last() }) {
                    Reply.FEE -> { known = true; true }
                    Reply.NOT_SET -> true
                    Reply.NO_ANSWER -> false
                }
            },
            pause = { ms -> pauses.add(ms) }
        )
    }

    private enum class Reply {
        /** the server answered, and the fee is in the answer */ FEE,
        /** the server answered: the admin has not set this fee */ NOT_SET,
        /** no network, the server asleep, an error page */ NO_ANSWER
    }

    @Test
    fun `the server answers with the fee - asked once, no waiting`() = runBlocking<Unit> {
        val w = Wait(listOf(Reply.FEE)); w.run()
        assertEquals(listOf(true), w.asks)
        assertTrue(w.pauses.isEmpty())
    }

    @Test
    fun `the server answers that the fee is not set - asked once and never again`() = runBlocking<Unit> {
        val w = Wait(listOf(Reply.NOT_SET)); w.run()
        assertEquals("one request, and the wait is over", listOf(true), w.asks)
        assertTrue("nothing to wait for", w.pauses.isEmpty())
        assertFalse(w.known)
    }

    @Test
    fun `the server cannot be reached - asked again after 3s, 6s, 12s, 24s - and it stops at the first answer`() = runBlocking<Unit> {
        val w = Wait(listOf(Reply.NO_ANSWER, Reply.NO_ANSWER, Reply.NO_ANSWER, Reply.NO_ANSWER, Reply.FEE)); w.run()
        assertEquals(5, w.asks.size)
        assertEquals(listOf(3000L, 6000L, 12000L, 24000L), w.pauses)
        assertTrue(w.known)
    }

    @Test
    fun `the server cannot be reached, then answers that the fee is not set - the asking stops there too`() = runBlocking<Unit> {
        val w = Wait(listOf(Reply.NO_ANSWER, Reply.NO_ANSWER, Reply.NOT_SET)); w.run()
        assertEquals(3, w.asks.size)
        assertEquals(listOf(3000L, 6000L), w.pauses)
        assertFalse(w.known)
    }

    @Test
    fun `while the server stays unreachable the wait grows to one minute and no further`() = runBlocking<Unit> {
        val w = Wait(List(12) { Reply.NO_ANSWER } + Reply.FEE); w.run()
        assertEquals(12, w.pauses.size)
        assertEquals(listOf(3000L, 6000L, 12000L, 24000L, 48000L, 60000L, 60000L), w.pauses.take(7))
        assertEquals(60000L, w.pauses.max())
    }

    @Test
    fun `a fee not known yet is asked for at once, whatever was asked a moment ago - and every later ask is a fresh one`() = runBlocking<Unit> {
        val w = Wait(listOf(Reply.NO_ANSWER, Reply.NO_ANSWER, Reply.FEE)); w.run()
        assertEquals(listOf(true, true, true), w.asks)
    }

    @Test
    fun `a fee already known - one look that may use the last answer, and no waiting`() = runBlocking<Unit> {
        val w = Wait(listOf(Reply.NO_ANSWER)); w.known = true; w.run()
        assertEquals(listOf(false), w.asks)
        assertTrue(w.pauses.isEmpty())
    }

    @Test
    fun `the fee becomes known from somewhere else while waiting - the asking stops`() = runBlocking<Unit> {
        val w = Wait(listOf(Reply.NO_ANSWER))
        var pauses = 0
        FeeAnswer.askUntilAnswered(
            known = { w.known },
            ask = { force -> w.asks.add(force); false },
            pause = { pauses++; if (pauses == 2) w.known = true }   // another screen's request got through
        )
        assertEquals(2, pauses)
        assertEquals(3, w.asks.size)
    }

    @Test
    fun `it is the latest reply that decides - not set a moment ago, unreachable now, is asked again`() = runBlocking<Unit> {
        // first visit to the screen: the server says "not set", and the wait is over
        val first = Wait(listOf(Reply.NOT_SET)); first.run()
        assertEquals(1, first.asks.size)
        // the screen is opened again; this time the server cannot be reached at first
        val second = Wait(listOf(Reply.NO_ANSWER, Reply.NO_ANSWER, Reply.FEE)); second.run()
        assertEquals(3, second.asks.size)
        assertTrue(second.known)
    }

    @Test
    fun `leaving the screen during a wait ends it - the server is not asked again`() = runBlocking<Unit> {
        var asks = 0
        val waiting = CompletableDeferred<Unit>()
        val screen = launch {
            FeeAnswer.askUntilAnswered(known = { false }, ask = { asks++; false }, pause = { waiting.complete(Unit); awaitCancellation() })
        }
        withTimeout(5000) { waiting.await() }   // it has asked once and is now waiting to ask again (a test that fails, never one that hangs)
        screen.cancelAndJoin()                  // the user leaves the screen
        assertTrue(screen.isCancelled)
        assertEquals(1, asks)
        yield()
        assertEquals("nothing is asked after the screen is gone", 1, asks)
    }

    @Test
    fun `leaving the screen while the server is being asked ends it - no wait, no second ask`() = runBlocking<Unit> {
        var asks = 0
        var pauses = 0
        val asking = CompletableDeferred<Unit>()
        val screen = launch {
            FeeAnswer.askUntilAnswered(known = { false }, ask = { asks++; asking.complete(Unit); awaitCancellation() }, pause = { pauses++ })
        }
        withTimeout(5000) { asking.await() }
        screen.cancelAndJoin()
        assertTrue(screen.isCancelled)
        assertEquals(1, asks)
        assertEquals(0, pauses)
    }

    @Test
    fun `the loop itself stops once the screen is gone - even if the wait and the ask did not notice`() = runBlocking<Unit> {
        // An ask and a wait that return normally after cancellation (as blocking work can): the loop
        // must not carry on round and round. It checks for itself before every wait.
        var asks = 0
        var pauses = 0
        val screen = launch(start = CoroutineStart.UNDISPATCHED) {
            FeeAnswer.askUntilAnswered(
                known = { false },
                ask = {
                    asks++
                    check(asks <= 60) { "asked $asks times after the screen was gone" }
                    if (asks == 3) coroutineContext[Job]!!.cancel()   // the screen goes away during the third ask
                    false
                },
                pause = { pauses++ }
            )
        }
        screen.join()
        assertTrue(screen.isCancelled)
        assertEquals(3, asks)
        assertEquals("no wait is started after the screen is gone", 2, pauses)
    }
}

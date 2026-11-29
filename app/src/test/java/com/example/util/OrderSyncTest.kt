package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** [OrderSync]: what a download of "my orders" has to read. */
class OrderSyncTest {
    private val day = OrderSync.FULL_EVERY_MS

    @Test fun `everything is read the first time, then once a day - and again if the clock was moved back`() {
        val now = 1_800_000_000_000L
        assertTrue(OrderSync.needsFull(0L, now))
        assertFalse(OrderSync.needsFull(now - 1, now))
        assertFalse(OrderSync.needsFull(now - day + 1, now))
        assertTrue(OrderSync.needsFull(now - day, now))
        assertTrue(OrderSync.needsFull(now + 60_000L, now))
    }

    @Test fun `an order is finished only when its money has been released or returned`() {
        assertTrue(OrderSync.finished("RELEASED"))
        assertTrue(OrderSync.finished("REFUNDED"))
        for (open in listOf("LOCKED", "HELD", "REFUND_PENDING", "DISPUTED", "", "SOMETHING_NEW")) assertFalse(open, OrderSync.finished(open))
    }

    @Test fun `older orders that are not finished are read one by one - not the finished ones, not those just brought`() {
        val held = listOf(
            "new1" to "LOCKED",          // among the newest: the download brought it
            "old-open" to "LOCKED",
            "old-done" to "RELEASED",
            "old-refunding" to "REFUND_PENDING",
            "old-disputed" to "DISPUTED",
            "old-refunded" to "REFUNDED",
            "" to "LOCKED",
            "old-open" to "LOCKED",      // held twice: read once
        )
        assertEquals(listOf("old-open", "old-refunding", "old-disputed"), OrderSync.toReadOneByOne(held, setOf("new1")))
        assertEquals(emptyList<String>(), OrderSync.toReadOneByOne(held, held.map { it.first }.toSet()))
    }

    @Test fun `no more than a bounded number are read one by one, the newest first`() {
        val held = (1..200).map { "o$it" to "LOCKED" }
        val ids = OrderSync.toReadOneByOne(held, emptySet())
        assertEquals(OrderSync.ONE_BY_ONE, ids.size)
        assertEquals("o1", ids.first())
    }
}

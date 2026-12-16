package com.salog.store

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.TimeZone

// What a paper says in words: its dates and how a payment came. The server writes a day the same way on the page a
// paper is checked against (paperDay in functions/store.js, test STORE-60) - if these two ever part, every paper
// near midnight, or read on a phone abroad, would look altered.
class PapersTest {
    @Test fun `a day on a paper is the day in Nigeria, with both digits, wherever the phone is`() {
        val before = TimeZone.getDefault()
        try {
            for (zone in listOf("UTC", "America/Los_Angeles", "Asia/Tokyo", "Africa/Lagos")) {
                TimeZone.setDefault(TimeZone.getTimeZone(zone))
                // 23:36 UTC on 6 December 2025 is 36 minutes past midnight on the 7th in Lagos
                assertEquals(zone, "07 Dec 2025", Papers.day(1765000000000L + 17 * 3600000L + 50 * 60000L))
                assertEquals(zone, "05 Sep 2025", Papers.day(1757066400000L))
            }
        } finally { TimeZone.setDefault(before) }
        assertEquals("", Papers.day(0))
    }

    @Test fun `how a payment came is said as its receipt says it`() {
        assertEquals("Paid online (Paystack)", Papers.paidHow(Receipt("RCT-000001", 1, 100, "PAYSTACK")))
        assertEquals("Cash", Papers.paidHow(Receipt("RCT-000002", 1, 100, "HAND", "CASH")))
        assertEquals("Bank transfer · Ref GTB-778812", Papers.paidHow(Receipt("RCT-000003", 1, 100, "HAND", "TRANSFER", "GTB-778812")))
        assertEquals("Paid to the company", Papers.paidHow(Receipt("RCT-000004", 1, 100, "HAND")))
    }
}

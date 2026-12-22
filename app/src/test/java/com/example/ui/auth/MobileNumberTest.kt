package com.example.ui.auth

import org.junit.Assert.assertEquals
import org.junit.Test

// A mobile number of any country, in one form - the same rule as the server's (functions/phones.js, PH-1) and the shop's.
class MobileNumberTest {
    @Test fun `a Nigerian number however typed`() {
        for ((typed, kept) in listOf("0803 123 4567" to "08031234567", "+234 803 123 4567" to "08031234567", "2348031234567" to "08031234567",
            "+234 0803 123 4567" to "08031234567", "8031234567" to "08031234567")) assertEquals(typed, kept, mobileNumber(typed))
    }

    @Test fun `another country's, with its code`() {
        assertEquals("+447700900123", mobileNumber("+44 7700 900123"))
        assertEquals("+447700900123", mobileNumber("0044 7700 900123"))
        assertEquals("+15551234567", mobileNumber("+1 (555) 123-4567"))
    }

    @Test fun `not a mobile number`() {
        for (bad in listOf("", "12345", "0803123456", "01234567890", "447700900123", "+44 12", "+0 123 456 789")) assertEquals(bad, "", mobileNumber(bad))
    }
}

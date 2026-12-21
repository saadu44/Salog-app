package com.salog.store

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

// How much is in stock, in the words the shop chose in its settings (stockShow: EXACT, FEW or HIDDEN).
class StockWordsTest {
    private var was = false
    @Before fun english() { was = T.hausa; T.hausa = false }
    @After fun back() { T.hausa = was }

    @Test fun `the exact number, as before`() {
        assertEquals("In stock: 88 bags", stockWords(88, 1, "bag", "EXACT"))
        assertEquals("Sold out", stockWords(1, 2, "bag", "EXACT"))
    }

    @Test fun `only when few are left`() {
        assertEquals("In stock", stockWords(88, 1, "bag", "FEW"))
        assertEquals("Only 4 left", stockWords(4, 1, "bag", "FEW"))
        assertEquals("Sold out", stockWords(0, 1, "bag", "FEW"))
    }

    @Test fun `never the number`() {
        assertEquals("In stock", stockWords(4, 1, "bag", "HIDDEN"))
        assertFalse(fewLeft(4, 1, "HIDDEN"))
        assertTrue(fewLeft(4, 1, "EXACT"))
        assertFalse(fewLeft(0, 1, "EXACT"))
    }

    @Test fun `in Hausa`() {
        T.hausa = true
        assertEquals("Akwai: buhu 88", stockWords(88, 1, "bag", "EXACT"))
        assertEquals("Saura 4 kawai", stockWords(4, 1, "bag", "FEW"))
    }
}

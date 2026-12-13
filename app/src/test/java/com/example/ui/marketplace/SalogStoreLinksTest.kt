package com.example.ui.marketplace

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// The Salog Store row in the marketplace (SalogStoreShelf.kt): what it will open, and the words
// under a price. The screen itself is drawn from these.
class SalogStoreLinksTest {
    @Test fun `only something that is a product id is opened`() {
        assertTrue(SalogStoreLinks.isProductId("sp_mj2k9x1a2b3c4d"))
        assertFalse(SalogStoreLinks.isProductId(""))
        assertFalse(SalogStoreLinks.isProductId("../orders"))
        assertFalse(SalogStoreLinks.isProductId("a b"))
        assertFalse(SalogStoreLinks.isProductId("a?x=1"))
        assertFalse(SalogStoreLinks.isProductId("x".repeat(81)))
    }

    @Test fun `what a price buys is said under it`() {
        assertEquals("per carton of 24 · from 2", SalogStoreLinks.soldBy("carton", 24, 2))
        assertEquals("per carton of 24", SalogStoreLinks.soldBy("carton", 24, 1))
        assertEquals("per bag", SalogStoreLinks.soldBy("bag", 1, 1))
        assertEquals("per piece", SalogStoreLinks.soldBy("piece", 12, 1))          // a piece holds one piece, whatever was sent
        assertEquals("per piece · from 5", SalogStoreLinks.soldBy("lorry", 3, 5))  // a unit this app does not know is shown as a piece
    }

    @Test fun `money is whole kobo, written as naira`() {
        assertEquals("₦12,000", SalogStoreLinks.naira(1_200_000))
        assertEquals("₦0.50", SalogStoreLinks.naira(50))
    }
}

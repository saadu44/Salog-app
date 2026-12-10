package com.example.ui.marketplace

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// The Salog Store row in the marketplace (SalogStoreShelf.kt): the addresses it opens and the words
// under a price. The screen itself is drawn from these.
class SalogStoreLinksTest {
    @Test fun `a product opens by its id, and only something that is an id makes an address`() {
        assertEquals("salogstore://product/sp_mj2k9x1a2b3c4d", SalogStoreLinks.productLink("sp_mj2k9x1a2b3c4d"))
        assertNull(SalogStoreLinks.productLink(""))
        assertNull(SalogStoreLinks.productLink("../orders"))
        assertNull(SalogStoreLinks.productLink("a b"))
        assertNull(SalogStoreLinks.productLink("a?x=1"))
        assertNull(SalogStoreLinks.productLink("x".repeat(81)))
    }

    @Test fun `the app that is opened is the shop's own, by its exact name`() {
        assertEquals("com.salog.store", SalogStoreLinks.STORE_PACKAGE)
        assertEquals("market://details?id=com.salog.store", SalogStoreLinks.PLAY_APP_LINK)
        assertEquals("https://play.google.com/store/apps/details?id=com.salog.store", SalogStoreLinks.PLAY_WEB_LINK)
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

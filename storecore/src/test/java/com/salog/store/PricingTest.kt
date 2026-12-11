package com.salog.store

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// What the app shows about prices before the server is asked. The server's own rule (unitPriceFor in
// functions/store.js, test STORE-15) is the one that counts; these keep the screen from saying
// something else.
class PricingTest {
    private val tiers = listOf(Tier(50, 1_100_000), Tier(10, 1_150_000))   // given out of order on purpose

    @Test fun `the price of one falls at each quantity the product names`() {
        assertEquals(1_200_000L,Pricing.unitPrice(1_200_000, tiers, 2))
        assertEquals(1_200_000L,Pricing.unitPrice(1_200_000, tiers, 9))
        assertEquals(1_150_000L,Pricing.unitPrice(1_200_000, tiers, 10))
        assertEquals(1_150_000L,Pricing.unitPrice(1_200_000, tiers, 49))
        assertEquals(1_100_000L,Pricing.unitPrice(1_200_000, tiers, 50))
        assertEquals(1_100_000L,Pricing.unitPrice(1_200_000, tiers, 5000))
        assertEquals(1_200_000L,Pricing.unitPrice(1_200_000, emptyList(), 5000))
    }

    @Test fun `a tier that is not cheaper never raises the price`() {
        assertEquals(1_000L, Pricing.unitPrice(1_000, listOf(Tier(5, 2_000)), 10))
    }

    @Test fun `the next lower price is the first one not reached yet`() {
        assertEquals(Tier(10, 1_150_000), Pricing.nextTier(1_200_000, tiers, 2))
        assertEquals(Tier(50, 1_100_000), Pricing.nextTier(1_200_000, tiers, 10))
        assertNull(Pricing.nextTier(1_200_000, tiers, 50))
        assertNull(Pricing.nextTier(1_200_000, emptyList(), 1))
    }

    @Test fun `a basket adds up each line at the price of its own quantity`() {
        val rice = BasketLine("p1", "Rice", "", 10, 1_200_000, "carton", 24, 2, 500, tiers)
        val salt = BasketLine("p2", "Salt", "", 3, 50_000, "bag", 1, 1, 9, emptyList())
        assertEquals(11_500_000L, Pricing.lineTotal(rice))
        assertEquals(11_650_000L, Pricing.subtotal(listOf(rice, salt)))
        assertEquals(0L, Pricing.subtotal(emptyList()))
    }

    @Test fun `a quantity stays between the least that can be ordered and what is in stock`() {
        assertEquals(2, Pricing.clampQty(1, 2, 500))
        assertEquals(2, Pricing.clampQty(0, 2, 500))
        assertEquals(7, Pricing.clampQty(7, 2, 500))
        assertEquals(500, Pricing.clampQty(501, 2, 500))
        assertEquals(1, Pricing.clampQty(-3, 0, 5))
        assertEquals(2, Pricing.clampQty(9, 2, 1))   // fewer in stock than the least: the number stays an order size; the screen says "sold out"
    }

    @Test fun `money is written with a naira sign, commas, and kobo only when there are some`() {
        assertEquals("₦12,000", Pricing.naira(1_200_000))
        assertEquals("₦0", Pricing.naira(0))
        assertEquals("₦1,234,567.50", Pricing.naira(123_456_750))
        assertEquals("₦0.05", Pricing.naira(5))
    }

    @Test fun `what is typed as an amount becomes whole kobo, or nothing`() {
        assertEquals(500_000L, Pricing.parseNaira("5000"))
        assertEquals(500_000L, Pricing.parseNaira(" 5,000 "))
        assertEquals(500_050L, Pricing.parseNaira("5000.5"))
        assertEquals(500_005L, Pricing.parseNaira("5000.05"))
        assertNull(Pricing.parseNaira(""))
        assertNull(Pricing.parseNaira("abc"))
        assertNull(Pricing.parseNaira("-5"))
        assertNull(Pricing.parseNaira("5.123"))
        assertNull(Pricing.parseNaira("1e9"))
    }

    @Test fun `a link from the Salog app opens the product it names, and nothing else does`() {
        assertEquals("sp_mj2k9x1a2b3c4d", StoreLinks.productId("salogstore", "product", "sp_mj2k9x1a2b3c4d"))
        assertNull(StoreLinks.productId("salogstore", "home", null))
        assertNull(StoreLinks.productId("salogstore", "product", null))
        assertNull(StoreLinks.productId("https", "product", "sp_1"))
        assertNull(StoreLinks.productId("salogstore", "order", "sp_1"))
        assertNull(StoreLinks.productId("salogstore", "product", "a b"))
        assertNull(StoreLinks.productId("salogstore", "product", "x".repeat(81)))
        assertNull(StoreLinks.productId(null, null, null))
    }

    @Test fun `only a page of Paystack's is opened for paying`() {
        assertEquals(true, StoreLinks.isPaymentPage("https://checkout.paystack.com/abc123xyz"))
        assertEquals(true, StoreLinks.isPaymentPage("https://paystack.com/pay/x"))
        for (other in listOf(
            "http://checkout.paystack.com/abc",                 // not encrypted
            "https://paystack.com.evil.example/abc",            // Paystack's name at the front of someone else's
            "https://evil.example/checkout.paystack.com",       // ...or in the path
            "https://checkout.paystack.com@evil.example/abc",   // ...or as a "user name"
            "https://notpaystack.com/abc", "https://evil.example/?next=https://checkout.paystack.com/abc",
            "intent://checkout.paystack.com/#Intent;end", "javascript:alert(1)", "", "checkout.paystack.com/abc",
        )) assertEquals(other, false, StoreLinks.isPaymentPage(other))
    }

    @Test fun `the payment window is given a code only from an address of Paystack's`() {
        assertEquals("0peioxfhpn", StoreLinks.accessCode("https://checkout.paystack.com/0peioxfhpn"))
        assertEquals("0peioxfhpn", StoreLinks.accessCode("https://checkout.paystack.com/0peioxfhpn/"))
        assertEquals("abc_DEF-123", StoreLinks.accessCode("https://checkout.paystack.com/abc_DEF-123?x=1#y"))
        for (other in listOf(null, "", "https://checkout.paystack.com/", "https://checkout.paystack.com", "http://checkout.paystack.com/0peioxfhpn",
            "https://paystack.com.evil.example/0peioxfhpn", "https://evil.example/checkout.paystack.com/0peioxfhpn", "https://checkout.paystack.com/a/0peioxfhpn",
            "https://checkout.paystack.com/0pe\"+alert(1)+\"", "https://checkout.paystack.com/abc", "https://checkout.paystack.com/<script>", "javascript:alert(1)"))
            assertEquals(other, "", StoreLinks.accessCode(other))
    }

    @Test fun `a notice opens only something shaped like an order's name`() {
        assertEquals(true, StoreLinks.isOrderId("STO-MIZ3K9QA-0A1B2C3D4E"))
        for (other in listOf(null, "", "STO-", "ORD-MIZ3K9QA-0A1B2C3D4E", "STO-MIZ3K9QA-0A1B2C3D4E-Rabcdef12", "STO-miz3k9qa-0A1B2C3D4E",
            "STO-MIZ3K9QA-0A1B2C3D4", "../STO-MIZ3K9QA-0A1B2C3D4E", "STO-MIZ3K9QA-0A1B2C3D4E/verify", "STO-MIZ3K9QA-0A1B2C3D4E\n")) assertEquals(other, false, StoreLinks.isOrderId(other))
    }

    @Test fun `the phone's language decides the app's until one is chosen`() {
        assertEquals(true, T.phoneIsHausa("ha"))
        for (other in listOf("en", "fr", "ar", "", null)) assertEquals(false, T.phoneIsHausa(other))
    }
}

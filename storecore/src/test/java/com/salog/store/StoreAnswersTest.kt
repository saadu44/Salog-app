package com.salog.store

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// THE SERVER'S ANSWERS, READ AS THE APP READS THEM. contract/store-answers.json is what the server really answered (an
// order on credit, an order bought at the shop's counter, the trader's own details); the server's own test, STORE-87 in
// functions/test/mocked/store.test.js, fails the day its answers stop having that shape. So a name changed on one side
// and not the other is caught here, not on a trader's phone.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StoreAnswersTest {
    private lateinit var answers: JSONObject

    @Before fun read() {
        val text = javaClass.classLoader!!.getResourceAsStream("contract/store-answers.json")!!.bufferedReader().use { it.readText() }
        answers = JSONObject(text)
        T.hausa = false
    }

    @Test fun `an order on credit is read with what is owed on it`() {
        val o = Api.order(answers.getJSONObject("creditOrder"))
        assertTrue(o.id.startsWith("STO-"))
        assertTrue(o.onCredit)
        assertFalse(o.atShop)
        assertEquals("PAID", o.status)
        assertEquals("PICKUP", o.deliveryMethod)
        assertEquals(2, o.items.single().qty)
        assertEquals("bag", o.items.single().unit)
        assertEquals(2_400_000L, o.totalKobo)
        assertEquals(o.totalKobo, o.creditPaidKobo + o.creditRemainingKobo)
        assertTrue(o.creditDueAt > o.createdAt)
        assertEquals("Accepted", orderWord(o))
        T.hausa = true
        assertEquals("An karɓa", orderWord(o))
    }

    @Test fun `an order bought at the counter says so, and shows no journey or empty address`() {
        val o = Api.order(answers.getJSONObject("counterOrder"))
        assertTrue(o.atShop)
        assertFalse(o.onCredit)
        assertEquals("DELIVERED", o.status)
        assertTrue(o.invoiceNo.startsWith("INV-"))
        assertEquals(o.totalKobo, o.items.sumOf { it.lineKobo })
        assertEquals("Bought at the shop", orderWord(o))
        assertEquals("Bought at the shop", orderWord(o, o.timeline.last().status))   // its history too
        T.hausa = true
        assertEquals("An saya a shago", orderWord(o))
    }

    @Test fun `the trader's own details and credit are read`() {
        val me = Api.me(answers.getJSONObject("me"))
        assertEquals("Bello Stores", me.profile.shopName)
        assertEquals("Amina Bello", me.profile.name)   // (kept from the name written at her checkout)
        assertEquals("APPROVED", me.credit.state)
        assertEquals(me.credit.limitKobo, me.credit.owedKobo + me.credit.availableKobo)
        assertEquals(2_400_000L, me.credit.owedKobo)   // the order on credit; the counter sale was paid there
        assertTrue(me.detailsSaved)
        assertFalse(me.joinAsked)
    }

    @Test fun `whether the shop has the trader's details - said by the server, or worked out when an older one does not say`() {
        val said = answers.getJSONObject("me")
        assertFalse(Api.me(org.json.JSONObject(said.toString()).put("detailsSaved", false)).detailsSaved)   // shown, only offered
        val old = org.json.JSONObject(said.toString()); old.remove("detailsSaved")
        assertTrue(Api.me(old).detailsSaved)
        old.getJSONObject("profile").put("name", "")
        assertFalse(Api.me(old).detailsSaved)
    }

    @Test fun `an order collected from the shop says collected and one delivered says delivered`() {
        val counter = Api.order(answers.getJSONObject("counterOrder"))
        val collected = counter.copy(atShop = false)
        assertEquals("Collected", orderWord(collected))
        assertEquals("Delivered", orderWord(collected.copy(deliveryMethod = "COMPANY")))
        assertEquals("Being prepared", orderWord(collected, "PROCESSING"))
    }

    @Test fun `a product's page on the web is the server's shop page, in the language showing`() {
        assertEquals("https://api.salogapp.com/shop/p/rice-50kg", StoreLinks.webPage("rice-50kg", false))
        assertEquals("https://api.salogapp.com/shop/p/rice-50kg?lang=ha", StoreLinks.webPage("rice-50kg", true))
        assertEquals("", StoreLinks.webPage("../admin", false))
        assertEquals("", StoreLinks.webPage("", false))
    }

    @Test fun `a product's web page opened in the app is read as that product, and nothing else is`() {
        assertEquals("rice-50kg", StoreLinks.productId("https", "api.salogapp.com", "rice-50kg", "/shop/p/rice-50kg"))
        assertEquals("rice-50kg", StoreLinks.productId("https", "api.salogapp.com", "", "/shop/p/rice-50kg/"))
        assertEquals(null, StoreLinks.productId("https", "api.salogapp.com", "shop", "/shop"))
        assertEquals(null, StoreLinks.productId("https", "evil.example.com", "rice-50kg", "/shop/p/rice-50kg"))
        assertEquals(null, StoreLinks.productId("https", "api.salogapp.com", "x", "/shop/p/rice/x"))
        assertEquals(null, StoreLinks.productId("http", "api.salogapp.com", "rice-50kg", "/shop/p/rice-50kg"))
        assertEquals("rice-50kg", StoreLinks.productId("salogstore", "product", "rice-50kg"))
    }

    @Test fun `a mobile number of any country is kept in one form, or not at all`() {
        assertEquals("08031234567", Api.mobileNumber("0803 123 4567"))
        assertEquals("08031234567", Api.mobileNumber("+234 803 123 4567"))
        assertEquals("08031234567", Api.mobileNumber("2348031234567"))
        assertEquals("08031234567", Api.mobileNumber("+234 0803 123 4567"))   // (the 234 and the 0 both: as the server takes it)
        // another country's, with its code: kept as + and the digits (functions/phones.js, PH-1)
        assertEquals("+447700900123", Api.mobileNumber("+44 7700 900123"))
        assertEquals("+447700900123", Api.mobileNumber("0044 7700 900123"))
        assertEquals("+22790123456", Api.mobileNumber("+227 90 12 34 56"))
        assertEquals("", Api.mobileNumber("447700900123"))   // (without its +: cannot be told from a Nigerian number mistyped)
        assertEquals("", Api.mobileNumber("+44 12"))
        assertEquals("", Api.mobileNumber("01234567890"))
        assertEquals("09012345678", Api.mobileNumber("0901-234-5678"))
        assertEquals("", Api.mobileNumber("0803123456"))       // a digit short
        assertEquals("", Api.mobileNumber("01234567890"))      // a landline's shape
        assertEquals("", Api.mobileNumber(""))
    }
}

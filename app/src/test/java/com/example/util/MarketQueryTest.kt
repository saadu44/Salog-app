package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Covers MarketQuery: which request a marketplace list answers (MarketOrder.tag), and when it is the plain one. */
class MarketQueryTest {

    @Test
    fun `no words, the default order and no filter is the marketplace's own list - tag empty`() {
        assertTrue(MarketQuery().isDefault)
        assertEquals("", MarketQuery().tag)
        assertTrue("blank words do not count", MarketQuery(q = "   ").isDefault)
    }

    @Test
    fun `any word, order or filter makes another request with its own tag`() {
        val asks = listOf(
            MarketQuery(q = "kettle"), MarketQuery(sort = "newest"), MarketQuery(category = "Gaming"), MarketQuery(shop = "pages"),
            MarketQuery(priceMin = 100), MarketQuery(priceMax = 100), MarketQuery(state = "Kano")
        )
        for (a in asks) assertFalse(a.toString(), a.isDefault)
        assertEquals("every one is told apart", asks.size, asks.map { it.tag }.toSet().size)
        assertTrue(asks.none { it.tag.isEmpty() })
        assertNotEquals("a lower price limit is not an upper one", MarketQuery(priceMin = 5).tag, MarketQuery(priceMax = 5).tag)
    }

    @Test
    fun `the same request in other letter case or spacing has the same tag`() {
        assertEquals(MarketQuery(q = "Blue Kettle ", category = "GAMING", state = "kano").tag, MarketQuery(q = "blue kettle", category = "Gaming", state = "Kano").tag)
    }

    @Test
    fun `how many filters are on - words and order do not count`() {
        assertEquals(0, MarketQuery(q = "x", sort = "newest").filtersOn)
        assertEquals(1, MarketQuery(priceMin = 1, priceMax = 9).filtersOn)
        assertEquals(2, MarketQuery(priceMax = 9, state = "Lagos").filtersOn)
    }

    @Test
    fun `the orders offered are the server's`() {
        assertEquals(listOf("best", "newest", "price_asc", "price_desc", "rating"), MarketQuery.SORTS.map { it.first })
    }
}

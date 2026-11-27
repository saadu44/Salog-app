package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

/**
 * Covers MarketOrder: the server's marketplace list applied to the listings the phone holds - the
 * fix for a banned seller's listings staying in every phone's grid and search (defect D8).
 */
class MarketOrderTest {

    private data class L(val id: String, val createdAt: Long)
    private val t = 1_764_000_000_000L
    private fun arrange(items: List<L>, order: MarketOrder?) = MarketOrder.arrange(items, order, { it.id }, { it.createdAt }).map { it.id }
    private fun allowed(items: List<L>, order: MarketOrder?) = MarketOrder.allowed(items, order, { it.id }, { it.createdAt }).map { it.id }
    private val phone = listOf(L("a", t - 50_000_000), L("banned", t - 40_000_000), L("b", t - 30_000_000), L("c", t - 20_000_000))

    @Test
    fun `no list from the server - everything is shown as it was, nothing hidden on a guess`() {
        assertSame(phone, MarketOrder.arrange(phone, null, { it.id }, { it.createdAt }))
        assertEquals(listOf("a", "banned", "b", "c"), allowed(phone, null))
    }

    @Test
    fun `a listing the server left out is not shown - in the server's order`() {
        val order = MarketOrder(listOf("c", "a", "b"), t)
        assertEquals(listOf("c", "a", "b"), arrange(phone, order))
        assertEquals("a search keeps its own order", listOf("a", "b", "c"), allowed(phone, order))
    }

    @Test
    fun `a listing made after the list was fetched is shown, newest first, ahead of the rest`() {
        val order = MarketOrder(listOf("b", "a"), t)
        val items = phone + L("new1", t + 5_000) + L("new2", t + 9_000) + L("almost", t - 30_000) + L("old-unlisted", t - 61_000)
        assertEquals(listOf("new2", "new1", "almost", "b", "a"), arrange(items, order))
        assertEquals(listOf("a", "b", "new1", "new2", "almost"), allowed(items, order))
    }

    @Test
    fun `ids the server named that the phone does not hold are passed over, and an id named twice counts once`() {
        val order = MarketOrder(listOf("x", "b", "y", "b", "a"), t)
        assertEquals(listOf("b", "a"), arrange(phone, order))
    }

    @Test
    fun `the newer-than-the-list rule can be kept to some listings only - the app keeps it to my own`() {
        val order = MarketOrder(listOf("a"), t)
        val items = listOf(L("a", t - 50_000_000), L("mine-new", t + 5_000), L("theirs-new", t + 6_000))
        val mine = { l: L -> l.id.startsWith("mine") }
        assertEquals(listOf("mine-new", "a"), MarketOrder.arrange(items, order, { it.id }, { it.createdAt }, mine).map { it.id })
        assertEquals(listOf("a", "mine-new"), MarketOrder.allowed(items, order, { it.id }, { it.createdAt }, mine).map { it.id })
    }

    @Test
    fun `an empty list from the server means nothing older than it is shown`() {
        assertEquals(emptyList<String>(), arrange(phone, MarketOrder(emptyList(), t)))
    }

    @Test
    fun `a search answered with close matches stays one when its last page arrives, and a plain list is not one`() {
        val first = MarketOrder(listOf("a"), t, "samsong", complete = false, near = true, meant = "samsung")
        val whole = first.copy(ids = listOf("a", "b"), complete = true)   // as loadMarket finishes a list
        assertEquals(listOf(true, true), listOf(whole.near, whole.complete))
        assertEquals("samsung", whole.meant)
        val plain = MarketOrder(listOf("a"), t)
        assertEquals(listOf(false, true), listOf(plain.near, plain.meant.isEmpty()))
    }
}

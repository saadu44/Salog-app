package com.example.data.model

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Covers keptOrderTotalNgn: what the seller sees they keep, in "Review order", when removing lines
 * before accepting - the same rule as POST /api/orders/:id/accept (market-audit-2 DELIVERY-4..6 there).
 */
class KeptOrderTotalTest {

    private fun line(id: String, subtotal: Double, delivery: Double, escrow: Double, own: Double? = null) =
        OrderLineItem(id, id, "", 1, "", subtotal, subtotal, delivery, escrow, subtotal + delivery + escrow, own)

    @Test
    fun `a cart that paid one delivery keeps the dearest fee of the lines left`() {
        val a = line("A", 10_000.0, 1_250.0, 100.0, own = 1_500.0)
        val b = line("B", 2_000.0, 250.0, 20.0, own = 500.0)
        assertEquals("both kept: what was paid", 13_620.0, keptOrderTotalNgn(listOf(a, b), listOf(a, b)), 0.001)
        assertEquals("A removed: B and its own fee", 2_520.0, keptOrderTotalNgn(listOf(a, b), listOf(b)), 0.001)
        assertEquals("B removed: the parcel still costs A's fee", 11_600.0, keptOrderTotalNgn(listOf(a, b), listOf(a)), 0.001)
    }

    @Test
    fun `never more delivery than was paid`() {
        val a = line("A", 1_000.0, 200.0, 0.0, own = 900.0)
        val b = line("B", 1_000.0, 100.0, 0.0, own = 100.0)
        assertEquals(1_300.0, keptOrderTotalNgn(listOf(a, b), listOf(a)), 0.001)
    }

    @Test
    fun `an older cart keeps the kept lines' own fees, and nothing kept is nothing`() {
        val a = line("A", 10_000.0, 1_500.0, 0.0)
        val b = line("B", 2_000.0, 500.0, 0.0)
        assertEquals(2_500.0, keptOrderTotalNgn(listOf(a, b), listOf(b)), 0.001)
        assertEquals(0.0, keptOrderTotalNgn(listOf(a, b), emptyList()), 0.001)
    }

    @Test
    fun `the line's own fee is read from the order when the server wrote it`() {
        val items = parseOrderItems("""[{"productId":"A","subtotalNgn":10,"deliveryFeeNgn":5,"ownDeliveryFeeNgn":7},{"productId":"B","subtotalNgn":10,"deliveryFeeNgn":5}]""")
        assertEquals(listOf(7.0, null), items.map { it.ownDeliveryFeeNgn })
    }
}

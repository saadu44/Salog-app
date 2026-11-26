package com.example.util

import com.example.data.model.Order
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Covers OrderMoney: the amount the screens tell a seller they are paid for an order. The server
 * is the one that pays (sellerPayoutNgn() in functions/index.js); these cases hold the app's copy
 * of that rule to the same answers, worked out by hand in each test.
 *
 * What went wrong before: three screens each worked the seller's share out as "total - fee". For
 * an order shipped by GIG Logistics the server pays the price of the goods only (Salog pays GIG
 * with the delivery fee), so those screens promised the seller the delivery fee as well.
 *
 * Plain arithmetic only: no server, database or phone is involved in these tests.
 */
class OrderMoneyTest {

    private val kobo = 1e-9

    // --- an order the seller delivers themselves ---

    @Test
    fun `own delivery - the seller is paid the goods and the delivery fee, not Salog's fee`() {
        // goods 5,000 + delivery 1,000 + fee 75 = 6,075 paid by the buyer
        assertEquals(6000.0, OrderMoney.sellerPayoutNgn(6075.0, 75.0, 1000.0, false), kobo)
    }

    @Test
    fun `own delivery with no delivery fee - the seller is paid the goods`() {
        assertEquals(5000.0, OrderMoney.sellerPayoutNgn(5075.0, 75.0, 0.0, false), kobo)
    }

    // --- an order shipped by GIG Logistics ---

    @Test
    fun `GIG order - the seller is paid the goods only, the delivery fee is not theirs`() {
        assertEquals(5000.0, OrderMoney.sellerPayoutNgn(6075.0, 75.0, 1000.0, true), kobo)
    }

    @Test
    fun `GIG order - what the old screens showed was more than the server pays, by the delivery fee`() {
        val oldScreens = 6075.0 - 75.0
        assertEquals(1000.0, oldScreens - OrderMoney.sellerPayoutNgn(6075.0, 75.0, 1000.0, true), kobo)
    }

    // --- the fee is the order's own, whatever it is ---

    @Test
    fun `a fee of nothing is a real fee - nothing is taken off for it`() {
        assertEquals(6000.0, OrderMoney.sellerPayoutNgn(6000.0, 0.0, 1000.0, false), kobo)
        assertEquals(5000.0, OrderMoney.sellerPayoutNgn(6000.0, 0.0, 1000.0, true), kobo)
    }

    @Test
    fun `a bigger fee with a fixed part is taken off in full`() {
        // goods 5,000, fee 3 percent + 100 = 250, delivery 1,500: the buyer paid 6,750
        assertEquals(6500.0, OrderMoney.sellerPayoutNgn(6750.0, 250.0, 1500.0, false), kobo)
        assertEquals(5000.0, OrderMoney.sellerPayoutNgn(6750.0, 250.0, 1500.0, true), kobo)
    }

    @Test
    fun `amounts with kobo come out exact to the kobo`() {
        // goods 333.33 + delivery 250.50 + fee 5.00 = 588.83
        assertEquals(583.83, OrderMoney.sellerPayoutNgn(588.83, 5.0, 250.5, false), kobo)
        assertEquals(333.33, OrderMoney.sellerPayoutNgn(588.83, 5.0, 250.5, true), kobo)
    }

    // --- the same rule, asked of an order ---

    @Test
    fun `an order answers with the same rule - own delivery`() {
        assertEquals(6000.0, order(total = 6075.0, fee = 75.0, delivery = 1000.0, gig = false).sellerPayoutNgn(), kobo)
    }

    @Test
    fun `an order answers with the same rule - GIG`() {
        assertEquals(5000.0, order(total = 6075.0, fee = 75.0, delivery = 1000.0, gig = true).sellerPayoutNgn(), kobo)
    }

    @Test
    fun `adding up several orders gives what the server will credit for them together`() {
        val orders = listOf(
            order(total = 6075.0, fee = 75.0, delivery = 1000.0, gig = false),   // 6,000
            order(total = 6075.0, fee = 75.0, delivery = 1000.0, gig = true),    // 5,000
            order(total = 2030.0, fee = 30.0, delivery = 0.0, gig = true)        // 2,000
        )
        assertEquals(13000.0, orders.sumOf { it.sellerPayoutNgn() }, kobo)
        // what the screens added up before: total - fee for every order
        assertEquals(14000.0, orders.sumOf { it.totalNgn - it.escrowFeeNgn }, kobo)
    }

    // --- the table shared with the server's own test ---

    @Test
    fun `every case in the table shared with the server's test gives the same amount here`() {
        // functions/test/fixtures/seller-payout-cases.txt: hand-worked cases that the server's own
        // sellerPayoutNgn() is also held to (seller-payout-app-agreement.test.js). If the server's
        // rule and this app's copy of it ever come to differ, one of the two tests fails.
        val cases = sharedCases()
        assertTrue("the shared table should hold cases of both kinds", cases.any { it.gig } && cases.any { !it.gig })
        for (c in cases) {
            val total = Math.round((c.goods + c.delivery + c.fee) * 100.0) / 100.0
            assertEquals(c.line, c.sellerIsPaid, OrderMoney.sellerPayoutNgn(total, c.fee, c.delivery, c.gig), kobo)
        }
    }

    private class Case(val line: String, val goods: Double, val delivery: Double, val fee: Double, val gig: Boolean, val sellerIsPaid: Double)

    /** Reads the shared table. The tests run from the app folder; the table is under functions, beside it. */
    private fun sharedCases(): List<Case> {
        val name = "functions/test/fixtures/seller-payout-cases.txt"
        val start = File("").absoluteFile
        var dir: File? = start
        var table: File? = null
        while (dir != null && table == null) {
            val candidate = File(dir, name)
            if (candidate.isFile) table = candidate else dir = dir.parentFile
        }
        if (table == null) throw AssertionError("$name was not found in $start or any folder above it")
        return table.readLines().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }.map { line ->
            val p = line.split(Regex("\\s+"))
            if (p.size != 5 || (p[3] != "yes" && p[3] != "no")) throw AssertionError("cannot read this line of $name: $line")
            Case(line, p[0].toDouble(), p[1].toDouble(), p[2].toDouble(), p[3] == "yes", p[4].toDouble())
        }
    }

    // --- the unit price of an old order that did not record one ---

    @Test
    fun `unit price of an old order - the goods shared over the quantity, from the order's own numbers`() {
        // 2 units: goods 10,000 + delivery 1,000 + fee 150 = 11,150
        assertEquals(5000.0, OrderMoney.unitPriceFromTotalNgn(11150.0, 150.0, 1000.0, 2), kobo)
    }

    @Test
    fun `unit price of an old order - no percentage is assumed when no fee was recorded`() {
        // The screen used to take 95 percent of the total as the goods. With fee 0 and delivery 0
        // recorded, the goods ARE the total.
        assertEquals(10000.0, OrderMoney.unitPriceFromTotalNgn(10000.0, 0.0, 0.0, 1), kobo)
    }

    @Test
    fun `unit price of an old order - a quantity of 0 is treated as 1, and nothing is ever below 0`() {
        assertEquals(4000.0, OrderMoney.unitPriceFromTotalNgn(4000.0, 0.0, 0.0, 0), kobo)
        assertEquals(0.0, OrderMoney.unitPriceFromTotalNgn(500.0, 100.0, 1000.0, 1), kobo)
        assertEquals(0.0, OrderMoney.unitPriceFromTotalNgn(0.0, 0.0, 0.0, 3), kobo)
    }

    private fun order(total: Double, fee: Double, delivery: Double, gig: Boolean) = Order(
        id = "o1", orderNumber = "o1", productId = "p1", productTitle = "Item", productImage = "",
        unitPriceNgn = 0.0, quantity = 1, deliveryFeeNgn = delivery, escrowFeeNgn = fee, totalNgn = total,
        buyerId = "b1", buyerName = "Buyer", sellerId = "s1", sellerName = "Seller",
        deliveryAddress = "", shipViaGigLogistics = gig
    )
}

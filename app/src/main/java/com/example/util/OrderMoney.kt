package com.example.util

import com.example.data.model.Order

/**
 * What the seller is paid for an order when its money is released: the same rule as
 * sellerPayoutNgn() in functions/index.js. The server is the one that pays; this exists only so
 * that the screens show the seller the amount the server will really credit.
 *
 *   - An order the seller delivers themselves: everything the buyer paid except Salog's Buyer
 *     Protection fee - that is, the price of the goods AND the delivery fee.
 *   - An order shipped by GIG Logistics: the price of the goods only. There the delivery fee is
 *     not the seller's - Salog pays GIG with it.
 *
 * An order's total is always goods + delivery + fee (the server writes it that way, and again
 * after a seller removes an item), so "the price of the goods" is the total less the other two.
 *
 * Before this existed, each screen worked the seller's share out for itself as "total - fee",
 * which for a GIG order promised the seller the delivery fee as well.
 * (The server's own note dates this rule to 13 November 2026: a GIG order released before it was
 * paid the delivery fee too. An order does not record which rule paid it, so for such an order
 * the seller's wallet history - not this function - is the record of what was really credited.)
 */
object OrderMoney {
    fun sellerPayoutNgn(totalNgn: Double, escrowFeeNgn: Double, deliveryFeeNgn: Double, shipViaGigLogistics: Boolean): Double {
        val withoutFee = totalNgn - escrowFeeNgn
        val payout = if (shipViaGigLogistics) withoutFee - deliveryFeeNgn else withoutFee
        return Math.round(payout * 100.0) / 100.0
    }

    /**
     * The price of ONE unit of a single-item order whose own unit price was not recorded (an old
     * order): the price of the goods - total less delivery less fee - shared over the quantity.
     * Never less than 0. Nothing here is a percentage or a guess: every number is the order's own.
     */
    fun unitPriceFromTotalNgn(totalNgn: Double, escrowFeeNgn: Double, deliveryFeeNgn: Double, quantity: Int): Double {
        val goods = totalNgn - escrowFeeNgn - deliveryFeeNgn
        if (goods <= 0.0) return 0.0
        return goods / maxOf(quantity, 1)
    }
}

/** What the seller is paid for this order when it is released. See [OrderMoney.sellerPayoutNgn]. */
fun Order.sellerPayoutNgn(): Double =
    OrderMoney.sellerPayoutNgn(totalNgn, escrowFeeNgn, deliveryFeeNgn, shipViaGigLogistics)

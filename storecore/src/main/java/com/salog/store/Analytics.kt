package com.salog.store

import android.content.Context
import android.os.Bundle
import com.google.firebase.analytics.FirebaseAnalytics

/**
 * WHAT HAPPENS IN THE SHOP, COUNTED (Firebase Analytics, Google's standard shop events): a product looked at, put in
 * the basket, a checkout begun, an order bought. Only the products, the amounts and the currency - never a name,
 * a phone number, an address or anything the buyer wrote. The owner sees in the Firebase console which goods are
 * looked at but not bought, and where buyers stop. If analytics is not set up, or fails, nothing else is affected.
 */
object StoreAnalytics {
    @Volatile private var fa: FirebaseAnalytics? = null
    private var prefs: android.content.SharedPreferences? = null

    fun start(context: Context) {
        try { fa = FirebaseAnalytics.getInstance(context.applicationContext); prefs = context.applicationContext.getSharedPreferences("store_analytics", Context.MODE_PRIVATE) } catch (e: Exception) { }
    }

    private fun item(id: String, title: String, priceKobo: Long, qty: Int) = Bundle().apply {
        putString(FirebaseAnalytics.Param.ITEM_ID, id); putString(FirebaseAnalytics.Param.ITEM_NAME, title.take(100))
        putDouble(FirebaseAnalytics.Param.PRICE, priceKobo / 100.0); putLong(FirebaseAnalytics.Param.QUANTITY, qty.toLong())
    }
    private fun send(event: String, valueKobo: Long, items: List<Bundle>, extra: Bundle.() -> Unit = {}) {
        val a = fa ?: return
        try {
            a.logEvent(event, Bundle().apply {
                putString(FirebaseAnalytics.Param.CURRENCY, "NGN"); putDouble(FirebaseAnalytics.Param.VALUE, valueKobo / 100.0)
                val all: List<android.os.Parcelable> = items; putParcelableArray(FirebaseAnalytics.Param.ITEMS, all.toTypedArray()); extra()
            })
        } catch (e: Exception) { }
    }

    fun viewItem(p: Product) = send(FirebaseAnalytics.Event.VIEW_ITEM, p.priceKobo, listOf(item(p.id, p.title, p.priceKobo, 1)))
    fun addToCart(p: Product, qty: Int, unitKobo: Long) = send(FirebaseAnalytics.Event.ADD_TO_CART, unitKobo * qty, listOf(item(p.id, p.title, unitKobo, qty)))
    fun beginCheckout(lines: List<BasketLine>) =
        send(FirebaseAnalytics.Event.BEGIN_CHECKOUT, lines.sumOf { Pricing.unitPrice(it.priceKobo, it.tiers, it.qty) * it.qty }, lines.map { item(it.productId, it.title, Pricing.unitPrice(it.priceKobo, it.tiers, it.qty), it.qty) })

    /** An order bought (paid, or taken on credit) - counted once per order on this phone, however often it is opened. */
    fun purchase(o: Order) {
        val p = prefs ?: return
        val seen = p.getStringSet("bought", emptySet()) ?: emptySet()
        if (o.id in seen) return
        send(FirebaseAnalytics.Event.PURCHASE, o.totalKobo, o.items.map { item(it.productId, it.title, it.unitPriceKobo, it.qty) }) {
            putString(FirebaseAnalytics.Param.TRANSACTION_ID, o.id); putDouble(FirebaseAnalytics.Param.SHIPPING, o.deliveryKobo / 100.0)
        }
        p.edit().putStringSet("bought", (seen.toList().takeLast(99) + o.id).toSet()).apply()
    }
}

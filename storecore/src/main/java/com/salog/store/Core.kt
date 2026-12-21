package com.salog.store

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The app's two languages. Every sentence on a screen is written where it is used, once in each:
 * T.t("Basket", "Kwando"). [hausa] is Compose state, so changing it redraws whatever is showing.
 *
 * WHICH language: the phone's, as other apps do - Hausa on a phone set to Hausa, English on any
 * other - unless the person has chosen one here themselves ("Me" > Language), which is then kept.
 * They can also go back to following the phone.
 */
object T {
    var hausa by mutableStateOf(false)
    /** True while no language has been chosen in the app: the phone's is being followed. */
    var followsPhone by mutableStateOf(true)
    fun t(english: String, hausaText: String): String = if (hausa) hausaText else english

    private const val PREFS = "salog_store"
    /** Whether a phone set to [language] (as Locale gives it: "ha", "en", "fr"...) is a Hausa one. */
    fun phoneIsHausa(language: String?): Boolean = language == "ha"

    fun load(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        followsPhone = !prefs.contains("hausa")
        hausa = if (followsPhone) phoneIsHausa(Locale.getDefault().language) else prefs.getBoolean("hausa", false)
    }
    /** [useHausa] true or false: that language from now on. null: whatever the phone is set to. */
    fun choose(context: Context, useHausa: Boolean?) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (useHausa == null) prefs.remove("hausa") else prefs.putBoolean("hausa", useHausa)
        prefs.apply()
        followsPhone = useHausa == null
        hausa = useHausa ?: phoneIsHausa(Locale.getDefault().language)
    }
}

/** What a product is sold by, in words: unitWord("carton", 3) is "cartons" or "katan". */
fun unitWord(unit: String, count: Int): String {
    val one = count == 1
    return when (unit) {
        "carton" -> T.t(if (one) "carton" else "cartons", "katan")
        "dozen" -> T.t(if (one) "dozen" else "dozens", "dozin")
        "pack" -> T.t(if (one) "pack" else "packs", "fakiti")
        "bag" -> T.t(if (one) "bag" else "bags", "buhu")
        "bundle" -> T.t(if (one) "bundle" else "bundles", "dami")
        "roll" -> T.t(if (one) "roll" else "rolls", "nadi")
        "crate" -> T.t(if (one) "crate" else "crates", "kireti")
        else -> T.t(if (one) "piece" else "pieces", "guda")
    }
}

/**
 * Few left - said plainly, as the large shops do - unless the shop keeps its numbers to itself ("HIDDEN").
 * The same rule on a tile and on the product's own page.
 */
fun fewLeft(stock: Int, minQty: Int, show: String): Boolean = show != "HIDDEN" && stock >= minQty && stock <= 10 && stock < minQty * 5

/**
 * How much there is, in the words the shop chose ([show], from its settings): "EXACT" gives the number,
 * "FEW" gives it only when few are left, "HIDDEN" never does.
 */
fun stockWords(stock: Int, minQty: Int, unit: String, show: String): String = when {
    stock < minQty -> T.t("Sold out", "Ya ƙare")
    show == "EXACT" -> T.t("In stock: $stock ${unitWord(unit, stock)}", "Akwai: ${unitWord(unit, stock)} $stock")
    fewLeft(stock, minQty, show) -> T.t("Only $stock left", "Saura $stock kawai")
    else -> T.t("In stock", "Akwai")
}

/** Where an order stands, in words. An order on credit that is "PAID" has been accepted, not paid for. */
fun statusWord(status: String, onCredit: Boolean): String = when (status) {
    "AWAITING_PAYMENT" -> T.t("Waiting for payment", "Ana jiran biya")
    "PAID" -> if (onCredit) T.t("Accepted", "An karɓa") else T.t("Paid", "An biya")
    "PROCESSING" -> T.t("Being prepared", "Ana shiryawa")
    "SHIPPED" -> T.t("On its way", "Tana kan hanya")
    "READY_FOR_PICKUP" -> T.t("Ready to collect", "A shirye, zo ka ɗauka")
    "DELIVERED" -> T.t("Delivered", "An kai")
    "CANCELLED" -> T.t("Cancelled", "An soke")
    "EXPIRED" -> T.t("Not paid in time", "Lokacin biya ya wuce")
    "REFUND_PENDING" -> T.t("Money being returned", "Ana mayar da kuɗi")
    "REFUNDED" -> T.t("Money returned", "An mayar da kuɗi")
    else -> status
}

/** Where an order stands, in a word - one bought at the shop, or collected from it, says so, not "delivered". */
fun orderWord(o: Order, status: String = o.status): String = when {
    o.atShop && status == "DELIVERED" -> T.t("Bought at the shop", "An saya a shago")
    o.deliveryMethod == "PICKUP" && status == "DELIVERED" -> T.t("Collected", "An ɗauka")   // (as its steps say)
    else -> statusWord(status, o.onCredit)
}

fun dayText(at: Long): String = if (at <= 0L) "" else SimpleDateFormat("d MMM yyyy", Locale.US).format(Date(at))
fun dayTimeText(at: Long): String = if (at <= 0L) "" else SimpleDateFormat("d MMM, HH:mm", Locale.US).format(Date(at))

/**
 * The basket, kept on the phone so that it is still there tomorrow. It holds what was chosen and
 * enough of each product to draw the basket at once; the real price is always the server's, asked
 * for again at checkout.
 */
class BasketStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("salog_store_basket", Context.MODE_PRIVATE)
    var lines by mutableStateOf(read())
        private set

    val count: Int get() = lines.size

    fun put(p: Product, qty: Int) {
        val line = lineOf(p, qty)
        save(lines.filter { it.productId != p.id } + line)
    }
    fun setQty(productId: String, qty: Int) {
        save(lines.map { if (it.productId == productId) it.copy(qty = Pricing.clampQty(qty, it.minQty, it.stock)) else it })
    }
    fun remove(productId: String) = save(lines.filter { it.productId != productId })
    fun clear() = save(emptyList())

    companion object {
        /** One product at a quantity, as a line: what the basket keeps - and what "Buy now" takes to the checkout alone. */
        fun lineOf(p: Product, qty: Int) = BasketLine(p.id, p.title, p.listImage, Pricing.clampQty(qty, p.minQty, p.stock), p.priceKobo, p.unit, p.unitSize, p.minQty, p.stock, p.tiers)
    }
    fun qtyOf(productId: String): Int = lines.firstOrNull { it.productId == productId }?.qty ?: 0

    private fun save(next: List<BasketLine>) {
        lines = next
        val a = JSONArray()
        next.forEach { l ->
            a.put(JSONObject().put("productId", l.productId).put("title", l.title).put("image", l.image).put("qty", l.qty).put("priceKobo", l.priceKobo)
                .put("unit", l.unit).put("unitSize", l.unitSize).put("minQty", l.minQty).put("stock", l.stock)
                .put("tiers", JSONArray().apply { l.tiers.forEach { put(JSONObject().put("minQty", it.minQty).put("priceKobo", it.priceKobo)) } }))
        }
        prefs.edit().putString("lines", a.toString()).apply()
    }
    private fun read(): List<BasketLine> = try {
        val a = JSONArray(prefs.getString("lines", "[]") ?: "[]")
        (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val t = o.optJSONArray("tiers") ?: JSONArray()
            BasketLine(o.optString("productId"), o.optString("title"), o.optString("image"), o.optInt("qty", 1), o.optLong("priceKobo"), o.optString("unit", "piece"),
                o.optInt("unitSize", 1), o.optInt("minQty", 1), o.optInt("stock"), (0 until t.length()).mapNotNull { j -> t.optJSONObject(j)?.let { Tier(it.optInt("minQty"), it.optLong("priceKobo")) } })
        }.filter { it.productId.isNotEmpty() }
    } catch (e: Exception) { emptyList() }
}

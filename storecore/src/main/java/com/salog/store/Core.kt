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
    /** The languages the shop speaks: English and Hausa written beside each other in the code, the others from
     *  i18n/store-strings.json (Strings below). Their names, each in itself, for the list to choose from. */
    val LANGS = listOf("en", "ha", "fr", "ar", "yo", "ig")
    val NAMES = mapOf("en" to "English", "ha" to "Hausa", "fr" to "Français", "ar" to "العربية", "yo" to "Yorùbá", "ig" to "Igbo")
    var lang by mutableStateOf("en")
    /** Hausa showing (as before 22 Dec 2026, when there were two languages): setting it chooses Hausa or English. */
    var hausa: Boolean
        get() = lang == "ha"
        set(v) { lang = if (v) "ha" else "en" }
    /** Arabic is read from right to left: the screens are laid out so (StoreActivity). */
    val rtl: Boolean get() = lang == "ar"
    /** True while no language has been chosen in the app: the phone's is being followed. */
    var followsPhone by mutableStateOf(true)
    fun t(english: String, hausaText: String): String = when (lang) {
        "en" -> english
        "ha" -> hausaText
        else -> Strings.of(lang, english)
    }

    private const val PREFS = "salog_store"
    /** Whether a phone set to [language] (as Locale gives it: "ha", "en", "fr"...) is a Hausa one. */
    fun phoneIsHausa(language: String?): Boolean = language == "ha"
    /** The shop's language for a phone set to [language]: the same when the shop speaks it, else English. */
    fun phoneLang(language: String?): String = if (language != null && language in LANGS) language else "en"

    fun load(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        // (chosen before 22 Dec 2026, when the choice was kept as "hausa" true or false)
        val chosen = prefs.getString("lang", null) ?: if (prefs.contains("hausa")) (if (prefs.getBoolean("hausa", false)) "ha" else "en") else null
        followsPhone = chosen == null
        lang = chosen?.takeIf { it in LANGS } ?: phoneLang(Locale.getDefault().language)
    }
    /** [chosen] one of [LANGS]: that language from now on. null: whatever the phone is set to. */
    fun choose(context: Context, chosen: String?) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("hausa")
        if (chosen == null) prefs.remove("lang") else prefs.putString("lang", chosen)
        prefs.apply()
        followsPhone = chosen == null
        lang = chosen?.takeIf { it in LANGS } ?: phoneLang(Locale.getDefault().language)
    }
}

/**
 * THE SHOP'S WORDS IN FRENCH, ARABIC, YORUBA AND IGBO (22 Dec 2026), keyed by the English: i18n/store-strings.json, a
 * resource of this module. "exact" holds whole sentences; "patterns" those with something in them ("Only {1} left"),
 * found by matching the English as it was said. A sentence with no translation is said in English. Read once, the first
 * time it is needed; what was worked out is remembered (a screen redraws the same words many times).
 */
object Strings {
    private var langs: List<String> = emptyList()
    private var exact: Map<String, List<String>> = emptyMap()
    private var patterns: List<Pair<Regex, List<String>>> = emptyList()
    private val seen = java.util.concurrent.ConcurrentHashMap<String, String>()
    @Volatile private var loaded = false

    private fun load() {
        if (loaded) return
        synchronized(this) {
            if (loaded) return
            try {
                val text = Strings::class.java.classLoader!!.getResourceAsStream("i18n/store-strings.json")!!.bufferedReader(Charsets.UTF_8).use { it.readText() }
                val o = org.json.JSONObject(text)
                val ls = o.getJSONArray("langs"); langs = (0 until ls.length()).map { ls.getString(it) }
                val ex = o.getJSONObject("exact")
                exact = ex.keys().asSequence().associateWith { k -> ex.getJSONArray(k).let { a -> (0 until a.length()).map { a.getString(it) } } }
                val ps = o.getJSONArray("patterns")
                patterns = (0 until ps.length()).map { ps.getJSONObject(it) }.map { p ->
                    val en = p.getString("en")
                    // "Only {1} left" -> ^Only (.+?) left$ : the words as they are, each {n} anything
                    val re = Regex("^" + Regex("\\{(\\d)\\}").split(en).joinToString("(.+?)") { Regex.escape(it) } + "$", RegexOption.DOT_MATCHES_ALL)
                    val order = Regex("\\{(\\d)\\}").findAll(en).map { it.groupValues[1] }.toList()
                    val tr = p.getJSONArray("tr").let { a -> (0 until a.length()).map { a.getString(it) } }
                    // (written as {n} in the order of the English: put back in whatever order the language says them)
                    Triple(Regex("\\{\\d\\}").replace(en, "").length, re, tr.map { t -> order.foldIndexed(t) { i, acc, n -> acc.replace("{$n}", "\u0000${i + 1}\u0000") } })
                }
                    // the most particular first: the one with the most words of its own, then the longest. (Until 23 Dec 2026
                    // it was the longest pattern alone - and "{1} {2}", which matches almost anything, came before "{1} left",
                    // "Add {1}", "Basket ({1})" and a dozen more, and kept them in English.)
                    .sortedWith(compareByDescending<Triple<Int, Regex, List<String>>> { it.first }.thenByDescending { it.second.pattern.length })
                    .map { it.second to it.third }
            } catch (e: Exception) { /* none: English */ }
            loaded = true
        }
    }

    fun of(lang: String, english: String): String {
        load()
        val at = langs.indexOf(lang)
        if (at < 0) return english
        exact[english]?.let { return it[at] }
        return seen.getOrPut("$lang|$english") {
            for ((re, tr) in patterns) {
                val m = re.matchEntire(english) ?: continue
                var out = tr[at]
                m.groupValues.drop(1).forEachIndexed { i, v -> out = out.replace("\u0000${i + 1}\u0000", v) }
                return@getOrPut out
            }
            english
        }
    }
}

/** What a product is sold by, in the languages beyond English and Hausa: unit -> language -> (one, more than one). */
private val UNIT_WORDS: Map<String, Map<String, Pair<String, String>>> = mapOf(
    "carton" to mapOf("fr" to ("carton" to "cartons"), "ar" to ("كرتونة" to "كراتين"), "yo" to ("káàtọ̀nù" to "káàtọ̀nù"), "ig" to ("katọn" to "katọn")),
    "dozen" to mapOf("fr" to ("douzaine" to "douzaines"), "ar" to ("دزينة" to "دزينات"), "yo" to ("méjìlá" to "méjìlá"), "ig" to ("iri na abụọ" to "iri na abụọ")),
    "pack" to mapOf("fr" to ("paquet" to "paquets"), "ar" to ("علبة" to "علب"), "yo" to ("páàkì" to "páàkì"), "ig" to ("mkpọ" to "mkpọ")),
    "bag" to mapOf("fr" to ("sac" to "sacs"), "ar" to ("كيس" to "أكياس"), "yo" to ("àpò" to "àpò"), "ig" to ("akpa" to "akpa")),
    "bundle" to mapOf("fr" to ("lot" to "lots"), "ar" to ("حزمة" to "حزم"), "yo" to ("ìdì" to "ìdì"), "ig" to ("ùkwụ" to "ùkwụ")),
    "roll" to mapOf("fr" to ("rouleau" to "rouleaux"), "ar" to ("لفة" to "لفات"), "yo" to ("òṣùká" to "òṣùká"), "ig" to ("mpịakọta" to "mpịakọta")),
    "crate" to mapOf("fr" to ("caisse" to "caisses"), "ar" to ("صندوق" to "صناديق"), "yo" to ("àpótí" to "àpótí"), "ig" to ("igbe" to "igbe")),
    "piece" to mapOf("fr" to ("pièce" to "pièces"), "ar" to ("قطعة" to "قطع"), "yo" to ("ẹyọ" to "ẹyọ"), "ig" to ("iberibe" to "iberibe")),
)

/** What a product is sold by, in words: unitWord("carton", 3) is "cartons" or "katan". */
fun unitWord(unit: String, count: Int): String {
    val one = count == 1
    (UNIT_WORDS[unit] ?: UNIT_WORDS.getValue("piece"))[T.lang]?.let { (single, many) -> return if (one) single else many }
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

fun dayText(at: Long): String = if (at <= 0L) "" else isolated(SimpleDateFormat("d MMM yyyy", Locale.US).format(Date(at)))
fun dayTimeText(at: Long): String = if (at <= 0L) "" else isolated(SimpleDateFormat("d MMM, HH:mm", Locale.US).format(Date(at)))
/** On a right-to-left screen, a day kept left to right as one piece inside the sentence around it (24 Dec 2026: "22 Dec, 06:23" read "Dec, 06:23 22"). */
private fun isolated(s: String): String = if (T.rtl) "\u2066$s\u2069" else s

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

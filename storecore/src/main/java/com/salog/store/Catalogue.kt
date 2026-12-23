package com.salog.store

import androidx.compose.runtime.mutableIntStateOf
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import java.util.Locale
import java.util.concurrent.Executors

/**
 * THE SHOP'S GOODS, ON THE PHONE.
 *
 * Why the shop used to open on a turning circle while Salog opens at once: Salog reads its lists
 * straight from the database, which keeps a copy on the phone; the shop asked its server for every
 * list - a server that sleeps when idle and is far away. So the server now puts the shop's goods and
 * its public settings where the app can read them the same way (`store_public`, see functions/store.js
 * "the catalogue on the phone"), and this object reads them:
 *
 *  - at once, from the copy the database keeps on the phone - with no network at all;
 *  - again by itself whenever the shop changes anything (a price, the stock after a sale);
 *  - searched and filtered here, on the phone, so typing in the search box waits for nothing.
 *
 * NOTHING HERE DECIDES ANYTHING. What a product costs, whether it is in stock and what an order comes
 * to are worked out by the server when the basket is priced and the order made, exactly as before.
 * If the catalogue cannot be read (an old server, no permission, never yet fetched), every question
 * answers null and [Api] asks the server as it used to.
 */
object Catalogue {
    private class Item(val product: Product, val search: String, val category: String)

    @Volatile private var items: List<Item>? = null
    @Volatile private var settings: ShopConfig? = null
    private var listening: ListenerRegistration? = null
    private var listeningFor = ""
    private val reader = Executors.newSingleThreadExecutor()   // the goods are read off the screen's own thread

    /** Counts up each time what is on the phone changes: a screen that reads it is drawn again with the new goods. */
    val version = mutableIntStateOf(0)

    /** Begins reading, for whoever is signed in. Safe to call as often as one likes. */
    @Synchronized
    fun start() {
        val uid = try { FirebaseAuth.getInstance().currentUser?.uid ?: "" } catch (e: Exception) { "" }
        if (uid.isEmpty()) return
        if (listening != null && listeningFor == uid) return
        stopListening()
        listeningFor = uid
        listening = try {
            FirebaseFirestore.getInstance().collection("store_public").addSnapshotListener(reader) { snap, error ->
                // not readable just now: what is already here stays, and Api asks the server
                if (error == null && snap != null) read(snap.documents.associateBy { it.id })
            }
        } catch (e: Exception) { null }
    }

    /** On signing out: stops reading, and keeps nothing. */
    @Synchronized
    fun stop() { stopListening(); items = null; settings = null }

    private fun stopListening() {
        try { listening?.remove() } catch (e: Exception) { /* already gone */ }
        listening = null; listeningFor = ""
    }

    private fun read(docs: Map<String, DocumentSnapshot>) {
        try {
            docs["config"]?.getString("json")?.let { settings = Api.config(JSONObject(it)) }
            val parts = (docs["goods"]?.getLong("parts") ?: return).toInt()
            val out = ArrayList<Item>()
            for (i in 0 until parts) {
                // a piece not here yet: the list is not whole - wait for the reading that has them all
                val text = docs["goods_$i"]?.getString("json") ?: return
                val list = JSONArray(text)
                for (k in 0 until list.length()) {
                    val o = list.getJSONObject(k)
                    out.add(Item(Api.product(o), o.optString("s"), o.optString("c")))
                }
            }
            items = out
            version.intValue = version.intValue + 1
        } catch (e: Exception) { /* could not be read: what was here stays */ }
    }

    /** As the server folds text for searching: accents off, lower case, single spaces. */
    private fun fold(text: String): String =
        Normalizer.normalize(text, Normalizer.Form.NFKD).replace(Regex("\\p{Mn}+"), "").lowercase(Locale.ROOT).replace(Regex("\\s+"), " ").trim()

    /**
     * A page of the goods (24 to a page, newest first, as the server lists them) for this category
     * and search, and whether there are more - or null if the goods are not on the phone yet.
     */
    fun list(category: String, query: String, page: Int, sort: String = "new"): Pair<List<Product>, Boolean>? {
        val all = items ?: run { start(); return null }
        val wanted = fold(category)
        val terms = fold(query).split(' ').filter { it.isNotEmpty() }.take(6)
        val matching = all.filter { (wanted.isEmpty() || it.category == wanted) && terms.all { t -> it.search.contains(t) } }
        // (kept newest first; by price on asking - the price of one, before any lower price for more)
        val found = when (sort) { "price_asc" -> matching.sortedBy { it.product.priceKobo }; "price_desc" -> matching.sortedByDescending { it.product.priceKobo }; else -> matching }
        val size = 24
        val from = (page.coerceAtLeast(0)) * size
        return found.drop(from).take(size).map { it.product } to (from + size < found.size)
    }

    /** One product, if it is on sale and the goods are on the phone; else null. */
    fun product(id: String): Product? = (items ?: run { start(); return null }).firstOrNull { it.product.id == id }?.product

    /** The shop's public settings, if they are on the phone; else null. */
    fun config(): ShopConfig? = settings ?: run { start(); null }

    /**
     * For the pictures of the screens (StoreScreensTest): these goods and settings on the "phone", as if read from the
     * database - searched and paged exactly as real ones. Never called by the app.
     */
    internal fun showForTest(config: ShopConfig?, products: List<Product>) {
        settings = config
        items = products.map { Item(it, fold(it.title + " " + it.category), fold(it.category)) }
        version.intValue = version.intValue + 1
    }
}

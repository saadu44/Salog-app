package com.salog.store

import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/** The server said no (or could not be reached). [message] is for the person; [body] is what came with it, if anything. */
class ApiError(val status: Int, override val message: String, val body: JSONObject? = null) : Exception(message)

/**
 * Every call this app makes to the Salog server (functions/store.js). Each one carries the signed-in
 * person's Firebase ID token; the server decides everything - prices, stock, credit. Nothing here
 * is trusted by it beyond "which products, how many, delivered where".
 */
object Api {
    const val BASE_URL = "https://api.salogapp.com"

    private val http = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).writeTimeout(30, TimeUnit.SECONDS)   // the server may be waking up
        .build()
    private val json = "application/json; charset=utf-8".toMediaType()

    /** Firebase's App Check token for this app on this phone, or "" if there is none to be had (no Play services, no connection): the request goes without it, and the server decides. */
    private suspend fun appCheck(): String = suspendCancellableCoroutine { cont ->
        try {
            com.google.firebase.appcheck.FirebaseAppCheck.getInstance().getAppCheckToken(false).addOnCompleteListener { task ->
                val t = try { if (task.isSuccessful) task.result?.token ?: "" else "" } catch (e: Exception) { "" }
                if (cont.isActive) cont.resume(t)
            }
        } catch (e: Exception) { if (cont.isActive) cont.resume("") }
    }
    private suspend fun token(): String = suspendCancellableCoroutine { cont ->
        val user = FirebaseAuth.getInstance().currentUser
        if (user == null) { cont.resume(""); return@suspendCancellableCoroutine }
        user.getIdToken(false).addOnCompleteListener { task -> cont.resume(if (task.isSuccessful) task.result?.token ?: "" else "") }
    }

    // ---------------------------------------------------------------- what was last seen
    // Every screen used to open on a turning circle and wait for the server - each time, even for a
    // list seen a moment before. Now the last answer to each question is kept, and a screen shows
    // that AT ONCE while the fresh answer is fetched behind it (as Salog's own screens do, from the
    // copy they keep on the phone). Nothing here is believed about money: prices, stock and totals
    // are always decided by the server when an order is priced and made.
    //
    // In memory: the last 80 answers. On the phone (so that the app opens on goods, not on a
    // circle): the shop's settings, the first page of goods, one's orders and one's own details.
    // Each is kept under the account that asked, so one person's orders are never shown to another.
    private var kept: android.content.SharedPreferences? = null
    private val seen = object : LinkedHashMap<String, JSONObject>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, JSONObject>?): Boolean = size > 80
    }
    private const val GOODS = "/api/store/products?category=&q=&page=0"
    private val ON_PHONE = setOf("/api/store/config", "/api/store/orders", "/api/store/me", "/api/store/for-you", GOODS)

    /** Called once when the shop opens: where answers are kept between one opening of the app and the next. */
    fun init(context: android.content.Context) {
        if (kept == null) kept = context.applicationContext.getSharedPreferences("salog_store_seen", android.content.Context.MODE_PRIVATE)
        Catalogue.start()   // the goods, from the copy on the phone (if someone is signed in; if not, it starts with the first list asked for)
    }
    private fun who(): String = testUid ?: try { FirebaseAuth.getInstance().currentUser?.uid ?: "" } catch (e: Exception) { "" }
    /** For the pictures of the screens (StoreScreensTest): whose answers are kept, without signing in; and answers to keep. Never set by the app. */
    internal var testUid: String? = null
    internal fun keepForTest(path: String, answer: JSONObject) = keep(path, answer)
    private fun keep(path: String, answer: JSONObject) {
        val uid = who()
        if (uid.isEmpty()) return
        val key = "$uid $path"
        synchronized(seen) { seen[key] = answer }
        if (path in ON_PHONE) try {
            val text = answer.toString()
            if (text.length < 300_000) kept?.edit()?.putString(key, text)?.apply()
        } catch (e: Exception) { /* not kept this time: the next screen simply waits for the server */ }
    }
    private fun last(path: String): JSONObject? {
        val uid = who()
        if (uid.isEmpty()) return null
        val key = "$uid $path"
        synchronized(seen) { seen[key] }?.let { return it }
        if (path !in ON_PHONE) return null
        return try {
            kept?.getString(key, null)?.let { JSONObject(it) }?.also { synchronized(seen) { seen[key] = it } }
        } catch (e: Exception) { null }
    }
    private fun <R> lastAs(path: String, read: (JSONObject) -> R): R? = try { last(path)?.let(read) } catch (e: Exception) { null }

    /** The shop's settings as last seen; null if never. */
    fun configSeen(): ShopConfig? = Catalogue.config() ?: lastAs("/api/store/config") { config(it) }
    /** The goods last seen for this category and search; null if that list has not been fetched. */
    fun productsSeen(category: String, query: String): Pair<List<Product>, Boolean>? =
        Catalogue.list(category, query, 0) ?: lastAs("/api/store/products?category=${enc(category)}&q=${enc(query)}&page=0") { o -> o.optJSONArray("products").objects().map { product(it) } to o.optBoolean("more") }
    /** A product as last seen - on its own page, or in a list (which may know less about it). */
    fun productSeen(id: String): Product? = Catalogue.product(id) ?: lastAs("/api/store/products/${enc(id)}") { product(it.part("product")) }
    fun ordersSeen(): List<Order>? = lastAs("/api/store/orders") { o -> o.optJSONArray("orders").objects().map { order(it) } }
    fun orderSeen(id: String): Order? = lastAs("/api/store/orders/${enc(id)}") { order(it.part("order")) }
    fun meSeen(): Me? = lastAs("/api/store/me") { me(it) }
    /** The goods chosen for this buyer, as last answered; null if never asked. */
    fun forYouSeen(): ForYou? = lastAs("/api/store/for-you") { forYou(it) }
    /** On signing out: nothing of this account's is left in memory (what is on the phone is kept under its own account). */
    fun forgetSeen() { synchronized(seen) { seen.clear() }; Catalogue.stop() }

    /**
     * Wakes the server. It sleeps when nobody has used it for a while, and the first call after
     * that waits most of a minute. This is sent the moment the app opens - before sign-in, before
     * any screen asks for anything - so that the waiting is done while the person is still looking
     * at the first screen. No sign-in is sent, nothing is read from the answer, and a failure is nothing.
     */
    fun wake() {
        Thread {
            try { http.newCall(Request.Builder().url("$BASE_URL/store/paid").get().build()).execute().close() } catch (e: Exception) { /* no connection: the first real call will say so */ }
        }.start()
    }

    /**
     * For the pictures of the screens (StoreScreensTest): the server's answers by "METHOD /path" - every call is answered
     * from here, at once, with no network and nobody signed in (a call not in it fails as the server would: not found).
     * Never set by the app.
     */
    internal var testAnswers: Map<String, JSONObject>? = null
    private suspend fun call(method: String, path: String, body: JSONObject? = null): JSONObject {
        val answers = testAnswers ?: return callServer(method, path, body)
        val answer = answers["$method $path"] ?: throw ApiError(404, T.t("Something went wrong. Please try again.", "An sami matsala. Don Allah ka sake gwadawa."))
        if (method == "GET") keep(path, answer)
        return answer
    }

    private suspend fun callServer(method: String, path: String, body: JSONObject? = null): JSONObject = withContext(Dispatchers.IO) {
        val t = token()
        if (t.isEmpty()) throw ApiError(401, T.t("Please sign in again.", "Don Allah ka sake shiga."))
        val check = kotlinx.coroutines.withTimeoutOrNull(1500) { appCheck() } ?: ""   // (never holds a request up for long: without it the request goes as before)
        // X-Lang: which of the app's two languages is showing, so that what the server says back is said in it
        val builder = Request.Builder().url(BASE_URL + path).header("Authorization", "Bearer $t").header("X-Firebase-AppCheck", check).header("X-Lang", T.lang)
        when (method) {
            "GET" -> builder.get()
            else -> builder.method(method, (body ?: JSONObject()).toString().toRequestBody(json))
        }
        val response = try { http.newCall(builder.build()).execute() } catch (e: Exception) {
            throw ApiError(0, T.t("No connection. Check your internet and try again.", "Babu haɗi. Duba intanet ɗinka ka sake gwadawa."))
        }
        response.use { r ->
            val text = try { r.body?.string() ?: "" } catch (e: Exception) { "" }   // the connection dropped half-way: an answer that cannot be read
            val parsed = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
            if (!r.isSuccessful) {
                val said = parsed.optString("message").ifEmpty { parsed.optString("error") }
                val message = when {
                    said == "email_not_verified" || parsed.optString("error") == "email_not_verified" -> T.t("Verify your e-mail address first.", "Ka fara tabbatar da imel ɗinka.")
                    r.code == 401 -> T.t("Please sign in again.", "Don Allah ka sake shiga.")
                    r.code == 429 -> T.t("Too many tries. Wait a moment and try again.", "Ka yi yawa. Jira kaɗan ka sake gwadawa.")
                    said.isNotEmpty() -> said
                    else -> T.t("Something went wrong. Please try again.", "An sami matsala. Don Allah ka sake gwadawa.")
                }
                throw ApiError(r.code, message, parsed)
            }
            if (method == "GET") keep(path, parsed)
            parsed
        }
    }

    /** MAKING AN ACCOUNT: on the server, as Salog makes its own (POST /api/auth/signup, app "store": no @username). It asks
     *  for a phone number with the name, the e-mail address and the password, and obeys the company's "pause new
     *  accounts" switch. Nobody is signed in yet, so it carries no token. Then the app signs in with what was typed. */
    suspend fun signUp(name: String, email: String, password: String, phone: String, country: String) = withContext(Dispatchers.IO) {
        val body = JSONObject().put("app", "store").put("fullName", name).put("email", email).put("password", password).put("phone", phone).put("country", country)
        val request = Request.Builder().url(BASE_URL + "/api/auth/signup").header("X-Lang", T.lang).post(body.toString().toRequestBody(json)).build()
        val response = try { http.newCall(request).execute() } catch (e: Exception) {
            throw ApiError(0, T.t("No connection. Check your internet and try again.", "Babu haɗi. Duba intanet ɗinka ka sake gwadawa."))
        }
        response.use { r ->
            if (r.isSuccessful) return@use
            val parsed = try { JSONObject(r.body?.string() ?: "") } catch (e: Exception) { JSONObject() }
            val said = parsed.optString("message").ifEmpty { parsed.optString("error") }
            throw ApiError(r.code, if (r.code == 429) T.t("Too many tries. Wait a moment and try again.", "Ka yi yawa. Jira kaɗan ka sake gwadawa.") else said.ifEmpty { T.t("Could not make the account. Please try again.", "Ba a iya buɗe asusun ba. Don Allah ka sake gwadawa.") }, parsed)
        }
    }

    /** A mobile number of any country in one form, or "" when it is not one - as the server keeps it (functions/phones.js mobileOf):
     *  a Nigerian one as 0 and ten digits ("08031234567"), another country's as + and its code ("+447700900123"). */
    fun mobileNumber(typed: String): String {
        val raw = typed.trim()
        var d = raw.filter { it.isDigit() }
        // another country's: written with + (or 00) and its country code - kept as + and the digits ("+447700900123")
        val plus = raw.startsWith("+") || raw.startsWith("00")
        if (raw.startsWith("00")) d = d.drop(2)
        if (plus && !d.startsWith("234")) return if (Regex("^[1-9]\\d{6,14}$").matches(d)) "+$d" else ""
        // Nigeria's: a mobile number, kept as 0 and ten digits, however it was typed ("+234 0803..." too)
        if (d.length == 14 && d.startsWith("2340")) d = d.drop(4) else if (d.length == 13 && d.startsWith("234")) d = d.drop(3) else if (d.length == 11 && d.startsWith("0")) d = d.drop(1)
        return if (Regex("^[789][01]\\d{8}$").matches(d)) "0$d" else ""
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun JSONObject.long(key: String): Long = optLong(key, 0L)
    /** A part of an answer that must be there; an answer without it is treated as the call having failed. */
    private fun JSONObject.part(key: String): JSONObject = optJSONObject(key) ?: throw ApiError(0, T.t("Something went wrong. Please try again.", "An sami matsala. Don Allah ka sake gwadawa."))
    private fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
    private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { optString(it) }.filter { it.isNotEmpty() }

    // ---------------------------------------------------------------- reading what the server sends
    private fun tiers(a: JSONArray?) = a.objects().map { Tier(it.optInt("minQty"), it.long("priceKobo")) }.filter { it.minQty > 1 && it.priceKobo > 0 }
    internal fun product(o: JSONObject) = Product(
        id = o.optString("id"), title = o.optString("title"), description = o.optString("description"), category = o.optString("category"),
        priceKobo = o.long("priceKobo"), compareAtKobo = o.long("compareAtKobo"), images = o.optJSONArray("images").strings(), stock = o.optInt("stock"),
        unit = o.optString("unit").ifEmpty { "piece" }, unitSize = o.optInt("unitSize", 1).coerceAtLeast(1), minQty = o.optInt("minQty", 1).coerceAtLeast(1), tiers = tiers(o.optJSONArray("tiers")), thumb = o.optString("thumb"),
        sizes = o.optString("sizes"), colours = o.optJSONArray("colours").strings(),
    )
    private fun quote(o: JSONObject) = Quote(
        lines = o.optJSONArray("lines").objects().map { QuoteLine(it.optString("productId"), it.optString("title"), it.optInt("qty"), it.long("unitPriceKobo"), it.long("lineKobo"), it.optString("unit").ifEmpty { "piece" }, it.optBoolean("gone")) },
        subtotalKobo = o.long("subtotalKobo"), deliveryKobo = o.long("deliveryKobo"), totalKobo = o.long("totalKobo"), problems = o.optJSONArray("problems").strings(),
        discountKobo = o.long("discountKobo"), coupon = o.optString("coupon"), couponProblem = o.optString("couponProblem"),
    )
    private fun deliveryText(d: JSONObject?): String {
        if (d == null) return ""
        return when (d.optString("method")) {
            "PICKUP" -> T.t("Collect from the shop: ", "Zuwa ɗauka a shago: ") + d.optString("address")
            "COMPANY" -> T.t("Our delivery to ", "Kawowarmu zuwa ") + listOf(d.optString("address"), d.optString("city"), d.optString("state")).filter { it.isNotEmpty() }.joinToString(", ")
            "ABROAD" -> T.t("Delivery to ", "Kawowa zuwa ") + listOf(d.optString("address"), d.optString("city"), d.optString("state"), d.optString("countryName").ifEmpty { d.optString("country") }).filter { it.isNotEmpty() }.joinToString(", ")
            else -> "GIG Logistics: " + (if (d.optString("giglPickupMode") == "HOME") d.optString("address") else d.optString("giglStationName")) + ", " + d.optString("state")
        }
    }
    internal fun order(o: JSONObject) = Order(
        id = o.optString("id"), status = o.optString("status"), createdAt = o.long("createdAt"),
        items = o.optJSONArray("items").objects().map { OrderItem(it.optString("title"), it.optString("image"), it.optInt("qty"), it.long("unitPriceKobo"), it.long("lineKobo"), it.optString("unit").ifEmpty { "piece" }, it.optString("productId")) },
        subtotalKobo = o.long("subtotalKobo"), deliveryKobo = o.long("deliveryKobo"), totalKobo = o.long("totalKobo"),
        deliveryMethod = o.optJSONObject("delivery")?.optString("method") ?: "", deliveryText = deliveryText(o.optJSONObject("delivery")), tracking = o.optString("tracking"),
        timeline = o.optJSONArray("timeline").objects().map { Step(it.optString("status"), it.optString("text"), it.long("at")) }, payBy = o.long("payBy"),
        onCredit = o.optString("pay") == "CREDIT", creditState = o.optString("creditState"), creditDueAt = o.long("creditDueAt"),
        creditPaidKobo = o.long("creditPaidKobo"), creditRemainingKobo = o.long("creditRemainingKobo"), minPartKobo = o.long("minPartKobo"),
        payments = o.optJSONArray("creditPayments").objects().map { Payment(it.long("amountKobo"), it.optString("by"), it.long("at")) },
        payUrl = o.optString("payUrl"), cancelReason = o.optString("cancelReason"), invoiceNo = o.optString("invoiceNo"),
        creditNotes = o.optJSONArray("creditNotes").objects().map { OrderNote(it.optString("number"), it.optString("returnId")) }.filter { it.number.isNotEmpty() }, cancelNote = o.optBoolean("cancelNote"),
        discountKobo = o.long("discountKobo"), returnBy = o.long("returnBy"), ret = o.optJSONObject("ret")?.let { ReturnInfo(it.optString("id"), it.optString("status"), it.long("refundKobo"), it.optString("note"), it.optBoolean("sentBack"), it.optString("noteNo")) },
        track = (o.optJSONObject("track") ?: JSONObject()).let { Track(o.optString("stage"), it.optString("carrier"), it.long("etaAt"), it.optString("note"), it.optString("proof")) },
        disputeId = o.optString("disputeId"), atShop = o.optString("channel") == "COUNTER", payAtPickup = o.optBoolean("payAtPickup"),
    )
    internal fun me(o: JSONObject): Me {
        val p = o.optJSONObject("profile") ?: JSONObject()
        val c = o.optJSONObject("credit") ?: JSONObject()
        return Me(
            Profile(p.optString("shopName"), p.optString("market"), p.optString("state"), p.optString("phone"), p.optString("name")),
            Credit(c.optString("state").ifEmpty { "NONE" }, c.long("limitKobo"), c.optInt("termDays"), c.long("owedKobo"), c.long("availableKobo"), c.optString("note")),
            o.optBoolean("creditOffered"), o.optInt("overdue"), o.optBoolean("admin"), o.optBoolean("alerts"),
            // (a server from before says nothing: then what is shown is taken to be what is kept)
            joinAsked = o.optBoolean("joinAsked"),
            country = o.optString("country").ifEmpty { "NG" },
            detailsSaved = if (o.has("detailsSaved")) o.optBoolean("detailsSaved") else p.optString("shopName").isNotEmpty() && p.optString("phone").isNotEmpty() && p.optString("name").isNotEmpty(),
        )
    }
    private fun items(lines: List<BasketLine>) = JSONArray().apply { lines.forEach { put(JSONObject().put("productId", it.productId).put("qty", it.qty)) } }
    private fun delivery(d: Delivery) = JSONObject()
        .put("method", d.method).put("state", d.state).put("city", d.city).put("address", d.address).put("country", d.country)
        .put("giglStationId", d.giglStationId).put("giglStationName", d.giglStationName).put("giglStateName", d.state)
        .put("giglPickupMode", if (d.giglHome) "HOME" else "BRANCH")

    // ---------------------------------------------------------------- the calls
    // (the shop's settings and its goods are read from the copy on the phone when it is there - see Catalogue - and asked of the server only when it is not)
    suspend fun config(): ShopConfig = Catalogue.config() ?: config(call("GET", "/api/store/config"))
    internal fun config(o: JSONObject): ShopConfig {
        val pickup = o.optJSONObject("pickup")
        val company = o.optJSONObject("company")
        return ShopConfig(
            storeName = o.optString("storeName").ifEmpty { "Salog Store" }, open = o.optBoolean("open", true), closedNote = o.optString("closedNote"),
            categories = o.optJSONArray("categories").strings(), methods = o.optJSONArray("methods").strings(), credit = o.optBoolean("credit"),
            pickupAddress = pickup?.optString("address") ?: "", pickupNote = pickup?.optString("note") ?: "",
            companyFees = company?.optJSONArray("fees").objects().map { StateFee(it.optString("state"), it.long("feeKobo")) },
            companyOtherKobo = if (company == null || company.isNull("otherStatesKobo")) null else company.long("otherStatesKobo"),
            companyNote = company?.optString("note") ?: "",
            abroad = o.optJSONObject("abroad")?.optJSONArray("countries").objects().map { CountryFee(it.optString("code"), it.optString("name"), it.long("feeKobo"), it.optString("days")) },
            abroadNote = o.optJSONObject("abroad")?.optString("note") ?: "",
            contactPhone = o.optJSONObject("contact")?.optString("phone") ?: "", contactWhatsapp = o.optJSONObject("contact")?.optString("whatsapp") ?: "",
            minVersion = o.optInt("minVersion", 0),
            returnDays = o.optJSONObject("returns")?.optInt("days", 0) ?: 0, returnPolicy = o.optString("returnPolicy"),
            notice = o.optString("notice").trim(),
            stockShow = o.optString("stockShow").ifEmpty { "EXACT" },
            creditTerms = o.optString("creditTerms"), creditTermsVersion = o.optString("creditTermsVersion"),
            payLaterAtPickup = pickup?.optBoolean("payLater") ?: false, pickupHoldHours = pickup?.optInt("holdHours", 48) ?: 48,
        )
    }

    /** One page of goods (24). Answers the products and whether there are more after them. */
    /** [sort]: "new" (the newest first), "price_asc" or "price_desc". */
    suspend fun products(category: String, query: String, page: Int, sort: String = "new"): Pair<List<Product>, Boolean> {
        // on the phone already (and kept up to date by itself): no waiting, and no network needed
        Catalogue.list(category, query, page, sort)?.let { return it }
        val o = call("GET", "/api/store/products?category=${enc(category)}&q=${enc(query)}&page=$page&sort=${enc(sort)}")
        // each product in the list is remembered too, so that its own page opens at once when it is tapped
        // (unless that page has been seen already: it knows more than the list does)
        o.optJSONArray("products").objects().forEach { p ->
            val path = "/api/store/products/${enc(p.optString("id"))}"
            if (p.optString("id").isNotEmpty() && last(path) == null) keep(path, JSONObject().put("product", p))
        }
        return o.optJSONArray("products").objects().map { product(it) } to o.optBoolean("more")
    }

    suspend fun product(id: String): Product = Catalogue.product(id) ?: product(call("GET", "/api/store/products/${enc(id)}").part("product"))

    /** Whether I asked to be told when this product is back, and whether I saved it for later (asked of the server each time). */
    class Marks(val waiting: Boolean, val saved: Boolean)
    suspend fun marks(id: String): Marks { val o = call("GET", "/api/store/products/${enc(id)}"); return Marks(o.optBoolean("waiting"), o.optBoolean("saved")) }
    /** "Tell me when it is back" - asked ([on]) or let go of. */
    suspend fun waitFor(id: String, on: Boolean): Boolean = call("POST", "/api/store/products/${enc(id)}/wait", JSONObject().put("on", on)).optBoolean("waiting")
    /** Saved for later: the list (newest first), and saving or un-saving one. */
    suspend fun saved(): List<Product> = call("GET", "/api/store/saved").optJSONArray("products").objects().map { product(it) }
    suspend fun save(id: String, on: Boolean): Boolean = call("POST", "/api/store/saved", JSONObject().put("productId", id).put("on", on)).optBoolean("saved")

    /** [coupon]: a discount code the buyer typed, or "". The server decides what, if anything, it takes off. */
    suspend fun quote(lines: List<BasketLine>, d: Delivery, coupon: String = ""): Quote =
        quote(call("POST", "/api/store/quote", JSONObject().put("items", items(lines)).put("delivery", delivery(d)).put("coupon", coupon)))

    class Started(val orderId: String, val reference: String, val payUrl: String, val onCredit: Boolean, val payAtPickup: Boolean = false)

    /** Makes the order. If the price is no longer what the buyer was shown, throws [ApiError] 409 with the new quote in its body. */
    suspend fun checkout(lines: List<BasketLine>, d: Delivery, name: String, phone: String, expectTotalKobo: Long, onCredit: Boolean, coupon: String = "", key: String = "", atPickup: Boolean = false): Started {
        val body = JSONObject().put("items", items(lines)).put("delivery", delivery(d)).put("name", name).put("phone", phone).put("expectTotalKobo", expectTotalKobo)
        if (key.isNotEmpty()) body.put("key", key)   // the same press sent again gets the order already made (server: checkout)
        if (coupon.isNotEmpty()) body.put("coupon", coupon)
        if (onCredit) body.put("pay", "CREDIT") else if (atPickup) body.put("pay", "AT_PICKUP")
        if (inSalog) body.put("from", "salog")
        val o = call("POST", "/api/store/checkout", body)
        return Started(o.optString("orderId"), o.optString("reference"), o.optString("authorizationUrl"), o.optBoolean("onCredit"), o.optBoolean("payAtPickup"))
    }
    fun quoteIn(e: ApiError): Quote? = e.body?.optJSONObject("quote")?.let { quote(it) }

    suspend fun orders(): List<Order> {
        val o = call("GET", "/api/store/orders")
        // as with goods: each order in the list is what its own page shows first
        o.optJSONArray("orders").objects().forEach { x -> if (x.optString("id").isNotEmpty()) keep("/api/store/orders/${enc(x.optString("id"))}", JSONObject().put("order", x)) }
        return o.optJSONArray("orders").objects().map { order(it) }
    }
    /** Everything owed on credit: every order still owed, however old (the list of orders is only the last fifty), the one due first at the top. */
    class Owed(val orders: List<Order>, val owedKobo: Long, val minPartKobo: Long)
    suspend fun owed(): Owed {
        val o = call("GET", "/api/store/owed")
        return Owed(o.optJSONArray("orders").objects().map { order(it) }, o.optLong("owedKobo"), o.optLong("minPartKobo"))
    }
    /** "Pay what I owe": ONE payment towards everything owed - all of it, or [amountKobo] of it. The server spreads it over the orders when it arrives. */
    suspend fun payOwed(amountKobo: Long?): Started {
        val o = call("POST", "/api/store/owed/pay", JSONObject().apply { if (amountKobo != null) put("amountKobo", amountKobo); if (inSalog) put("from", "salog") })
        return Started("", o.optString("reference"), o.optString("authorizationUrl"), false)
    }
    /** How a payment towards everything owed went: whether it arrived, and what it paid on each order. */
    class OwedPart(val orderId: String, val amountKobo: Long)
    class OwedPaid(val paid: Boolean, val amountKobo: Long, val parts: List<OwedPart>, val returnKobo: Long, val receiptId: String)
    suspend fun verifyOwed(reference: String): OwedPaid {
        val o = call("POST", "/api/store/owed/verify", JSONObject().put("reference", reference))
        return OwedPaid(o.optBoolean("paid"), o.optLong("amountKobo"), o.optJSONArray("parts").objects().map { OwedPart(it.optString("orderId"), it.optLong("amountKobo")) }, o.optLong("returnKobo"), o.optString("receiptId"))
    }
    suspend fun order(id: String): Order = order(call("GET", "/api/store/orders/${enc(id)}").part("order"))
    /** "I have paid": asks the server to check with Paystack now. [reference] is the payment's name when paying off an order on credit. */
    suspend fun verify(id: String, reference: String = ""): Order {
        val o = call("POST", "/api/store/orders/${enc(id)}/verify", JSONObject().put("reference", reference))
        if (o.optJSONObject("order") != null) keep("/api/store/orders/${enc(id)}", o)   // the newest this phone knows of the order
        return order(o.part("order"))
    }
    suspend fun cancel(id: String) { call("POST", "/api/store/orders/${enc(id)}/cancel") }
    /** The buyer says the goods are in their hands: closes an order that has been sent or is ready to collect. */
    /** Sends one picture of goods being returned (a JPEG); answers the address it was stored at, to send with the request. */
    suspend fun returnPhoto(jpeg: ByteArray): String = upload("/api/store/return-photo", jpeg, "image/jpeg")
    /** A picture to go with a complaint or a message to support. */
    suspend fun supportPhoto(jpeg: ByteArray): String = upload("/api/store/support-file", jpeg, "image/jpeg")
    /** A short video of goods being returned ([mime]: "video/mp4" or "video/webm"). */
    suspend fun returnVideo(bytes: ByteArray, mime: String): String = upload("/api/store/return-video", bytes, mime)
    /** A PDF to go with a complaint or a message: answers the NAME to send with it (not an address). */
    suspend fun supportDoc(pdf: ByteArray): String = upload("/api/store/support-doc", pdf, "application/pdf", "doc")
    /** One document of one message of one's own complaint, as its bytes. */
    suspend fun ticketDoc(id: String, messageId: String, n: Int): ByteArray = withContext(Dispatchers.IO) {
        val t = token()
        if (t.isEmpty()) throw ApiError(401, T.t("Please sign in again.", "Don Allah ka sake shiga."))
        val check = kotlinx.coroutines.withTimeoutOrNull(1500) { appCheck() } ?: ""   // (never holds a request up for long: without it the request goes as before)
        val request = Request.Builder().url("$BASE_URL/api/store/tickets/${enc(id)}/messages/${enc(messageId)}/docs/$n").header("Authorization", "Bearer $t").header("X-Firebase-AppCheck", check).header("X-Lang", T.lang).get().build()
        val response = try { http.newCall(request).execute() } catch (e: Exception) {
            throw ApiError(0, T.t("No connection. Check your internet and try again.", "Babu haɗi. Duba intanet ɗinka ka sake gwadawa."))
        }
        response.use { r ->
            val bytes = try { r.body?.bytes() } catch (e: Exception) { null }
            if (!r.isSuccessful || bytes == null || bytes.size < 5) throw ApiError(r.code, T.t("The document could not be opened.", "Ba a iya buɗe takardar ba."))
            bytes
        }
    }
    private suspend fun upload(path: String, jpeg: ByteArray, mime: String, field: String = "url"): String = withContext(Dispatchers.IO) {
        val t = token()
        if (t.isEmpty()) throw ApiError(401, T.t("Please sign in again.", "Don Allah ka sake shiga."))
        val check = kotlinx.coroutines.withTimeoutOrNull(1500) { appCheck() } ?: ""   // (never holds a request up for long: without it the request goes as before)
        val request = Request.Builder().url("$BASE_URL$path").header("Authorization", "Bearer $t").header("X-Firebase-AppCheck", check).header("X-Lang", T.lang)
            .post(jpeg.toRequestBody(mime.toMediaType())).build()
        val response = try { http.newCall(request).execute() } catch (e: Exception) {
            throw ApiError(0, T.t("No connection. Check your internet and try again.", "Babu haɗi. Duba intanet ɗinka ka sake gwadawa."))
        }
        response.use { r ->
            val parsed = try { JSONObject(r.body?.string() ?: "") } catch (e: Exception) { JSONObject() }
            val url = parsed.optString(field)
            if (!r.isSuccessful || url.isEmpty()) throw ApiError(r.code, parsed.optString("message").ifEmpty { T.t("It could not be sent. Try again.", "Ba a iya aikawa ba. Sake gwadawa.") }, parsed)
            url
        }
    }
    /** Asks to return goods of a delivered order: [items] is product -> how many. Answers the order, with the return on it. */
    suspend fun askReturn(id: String, items: Map<String, Int>, reason: String, note: String, photos: List<String>, videos: List<String> = emptyList()): Order {
        val list = JSONArray()
        items.forEach { (productId, qty) -> list.put(JSONObject().put("productId", productId).put("qty", qty)) }
        val body = JSONObject().put("items", list).put("reason", reason).put("note", note).put("photos", JSONArray(photos)).put("videos", JSONArray(videos))
        return order(call("POST", "/api/store/orders/${enc(id)}/return", body).part("order"))
    }
    /** Takes back a return the shop has not yet answered. */
    suspend fun cancelReturn(id: String): Order = order(call("POST", "/api/store/orders/${enc(id)}/return/cancel").part("order"))
    /** "I have sent the goods back": how, so that the shop knows what to look for. */
    suspend fun returnSent(id: String, carrier: String, tracking: String, note: String): Order =
        order(call("POST", "/api/store/orders/${enc(id)}/return/sent", JSONObject().put("carrier", carrier).put("tracking", tracking).put("note", note)).part("order"))

    // ---- complaints and support, money returned, what the shop has told this account
    private fun ticket(o: JSONObject) = Ticket(o.optString("id"), o.optString("kind"), o.optString("category"), o.optString("subject"), o.optString("orderId"), o.optString("status"), o.long("createdAt"), o.long("lastMessageAt"), o.optString("last"), o.optInt("unread"), o.optString("resolution"))
    /** My complaints, newest first, and how many answers are unread in all. */
    suspend fun tickets(): Pair<List<Ticket>, Int> { val o = call("GET", "/api/store/tickets"); return o.optJSONArray("tickets").objects().map { ticket(it) } to o.optInt("unread") }
    suspend fun ticket(id: String): Pair<Ticket, List<TicketMessage>> {
        val o = call("GET", "/api/store/tickets/${enc(id)}")
        return ticket(o.part("ticket")) to o.optJSONArray("messages").objects().map { TicketMessage(it.optString("id"), it.optString("from"), it.optString("text"), it.optJSONArray("files").strings(), it.long("at"), it.optBoolean("read"), it.optInt("docs")) }
    }
    /** [key]: a name for this attempt - sent twice, it opens one. */
    suspend fun openTicket(category: String, subject: String, text: String, orderId: String, dispute: Boolean, files: List<String>, key: String, docs: List<String> = emptyList()): Ticket =
        ticket(call("POST", "/api/store/tickets", JSONObject().put("category", category).put("subject", subject).put("text", text).put("orderId", orderId).put("dispute", dispute).put("files", JSONArray(files)).put("docs", JSONArray(docs)).put("key", key)).part("ticket"))
    suspend fun writeTicket(id: String, text: String, files: List<String>, key: String, docs: List<String> = emptyList()) { call("POST", "/api/store/tickets/${enc(id)}/messages", JSONObject().put("text", text).put("files", JSONArray(files)).put("docs", JSONArray(docs)).put("key", key)) }
    suspend fun refunds(): List<Refund> = call("GET", "/api/store/refunds").optJSONArray("refunds").objects().map { Refund(it.optString("reference"), it.optString("orderId"), it.optString("why"), it.long("amountKobo"), it.long("offDebtKobo"), it.optString("status"), it.long("at")) }
    suspend fun notices(): Pair<List<NoticeItem>, Int> {
        val o = call("GET", "/api/store/notices")
        return o.optJSONArray("notices").objects().map { NoticeItem(it.optString("id"), it.optString("kind"), it.optString("title"), it.optString("body"), it.optString("orderId"), it.optString("ref"), it.long("at"), it.optBoolean("read")) } to o.optInt("unread")
    }
    suspend fun noticesRead() { call("POST", "/api/store/notices/read") }
    suspend fun received(id: String): Order = order(call("POST", "/api/store/orders/${enc(id)}/received").part("order"))
    // ---- invoices, receipts, the statement
    private fun party(o: JSONObject?): Party = if (o == null) Party() else Party(o.optString("name"), o.optString("legalName"), o.optString("address"), o.optString("taxId"), o.optString("phone"), o.optString("shopName"),
        rcNo = o.optString("rcNo"), businessAddress = o.optString("businessAddress"), state = o.optString("state"), country = o.optString("country"), email = o.optString("email"), website = o.optString("website"), logo = o.optString("logo"), seal = o.optString("seal"))
    /** The invoice of one of one's own orders, with the receipts of what has been paid on it. */
    suspend fun invoice(id: String): Invoice = paper(call("GET", "/api/store/orders/${enc(id)}/invoice").part("invoice"))
    /** The credit note of a return of one's own whose goods the shop has taken back: a paper of an invoice's shape. */
    suspend fun creditNote(returnId: String): Invoice = paper(call("GET", "/api/store/returns/${enc(returnId)}/credit-note").part("invoice"))
    /** The credit note that cancels the invoice of one's own cancelled order. */
    suspend fun cancelNote(orderId: String): Invoice = paper(call("GET", "/api/store/orders/${enc(orderId)}/credit-note").part("invoice"))
    private fun paper(o: JSONObject): Invoice {
        return Invoice(
            number = o.optString("number"), orderId = o.optString("orderId"), date = o.long("date"), status = o.optString("status"), onCredit = o.optBoolean("onCredit"), dueAt = o.long("dueAt"),
            seller = party(o.optJSONObject("seller")), buyer = party(o.optJSONObject("buyer")),
            lines = o.optJSONArray("lines").objects().map { InvoiceLine(it.optString("title"), it.optInt("qty"), it.optString("unit", "piece"), it.long("unitPriceKobo"), it.long("lineKobo")) },
            subtotalKobo = o.long("subtotalKobo"), deliveryKobo = o.long("deliveryKobo"), deliveryMethod = o.optString("deliveryMethod"), totalKobo = o.long("totalKobo"),
            paidKobo = o.long("paidKobo"), balanceKobo = o.long("balanceKobo"),
            receipts = o.optJSONArray("receipts").objects().map { Receipt(it.optString("number"), it.long("at"), it.long("amountKobo"), it.optString("by"), it.optString("method"), it.optString("reference")) }, footer = o.optString("footer"),
            payInstructions = o.optString("payInstructions"), returnPolicy = o.optString("returnPolicy"), officer = o.optString("officer"), returnedKobo = o.long("returnedKobo"), vatKobo = o.long("vatKobo"), vatBp = o.optInt("vatBp", 0), discountKobo = o.long("discountKobo"),
            title = when (o.optString("title")) { "SALES RECEIPT" -> "SALES RECEIPT"; "CREDIT NOTE" -> "CREDIT NOTE"; else -> "INVOICE" },
            kind = if (o.optString("kind") == "CREDIT_NOTE") "CREDIT_NOTE" else "INVOICE", words = o.optString("words"), against = o.optString("against"), reason = o.optString("reason"),
            settled = o.optJSONArray("settled").objects().map { Settled(it.optString("label"), it.long("amountKobo")) },
            creditNotes = o.optJSONArray("creditNotes").objects().map { it.optString("number") }.filter { it.isNotEmpty() },
            receiptNo = o.optString("receiptNo"), sumLabels = o.optJSONArray("sumLabels").let { a -> if (a == null) emptyList() else (0 until a.length()).map { a.optString(it) } },
            verifyUrl = o.optString("verifyUrl"), qr = o.optJSONArray("qr")?.let { rows -> (0 until rows.length()).map { i -> rows.optString(i) } } ?: emptyList(),
        )
    }
    /** One's account with the shop: what was taken on credit, what was paid, and what is owed. */
    /** My receipts of payments towards everything owed, newest first; and one of them as its paper. */
    suspend fun debtReceipts(): List<DebtReceiptBrief> = call("GET", "/api/store/debt-receipts").optJSONArray("receipts").objects().map {
        DebtReceiptBrief(it.optString("id"), it.optString("number"), it.long("at"), it.long("amountKobo"), it.long("afterKobo"), it.optString("by")) }
    suspend fun debtReceipt(id: String): DebtReceipt {
        val o = call("GET", "/api/store/debt-receipts/${enc(id)}").part("receipt")
        return DebtReceipt(o.optString("id"), o.optString("number"), o.long("date"), party(o.optJSONObject("seller")), party(o.optJSONObject("buyer")), o.optString("by"), o.optString("method"), o.optString("reference"), o.optString("receivedBy"),
            o.optJSONArray("rows").objects().map { x -> DebtReceiptRow(x.optString("orderId"), x.optString("invoiceNo"), x.optJSONArray("goods").objects().map { g -> DebtGoods(g.optString("title"), g.optInt("qty"), g.optString("unit", "piece")) },
                x.long("beforeKobo"), x.long("paidKobo"), x.long("afterKobo")) },
            o.long("beforeKobo"), o.long("amountKobo"), o.long("afterKobo"), o.long("returnKobo"), o.optString("words"), o.optString("officer"), o.optString("footer"),
            o.optJSONArray("qr").strings())
    }
    suspend fun statement(): Statement {
        val o = call("GET", "/api/store/statement").part("statement")
        return Statement(o.long("at"), party(o.optJSONObject("seller")), party(o.optJSONObject("buyer")), o.long("limitKobo"), o.long("owedKobo"),
            o.optJSONArray("rows").objects().map { StatementRow(it.long("at"), it.optString("kind"), it.optString("number"), it.long("amountKobo"), it.long("balanceKobo")) })
    }

    /** For the company's own people: be told on this phone when an order comes in, or stop being told. */
    suspend fun setAlerts(on: Boolean) { call("POST", "/api/admin/store/alerts", JSONObject().put("on", on)) }

    /**
     * Whether the shop is open inside Salog rather than in its own app. The server is told with each
     * payment it starts, so that the page Paystack sends the buyer to afterwards names the right app.
     */
    @Volatile var inSalog: Boolean = false
    /** Starts a payment towards an order on credit: [amountKobo] of it, or with null all that is left. */
    suspend fun repay(id: String, amountKobo: Long?): Started {
        val o = call("POST", "/api/store/orders/${enc(id)}/repay", JSONObject().apply { if (amountKobo != null) put("amountKobo", amountKobo); if (inSalog) put("from", "salog") })
        return Started(o.optString("orderId"), o.optString("reference"), o.optString("authorizationUrl"), false)
    }

    /** Goods for this buyer (their own, so asked of the server - not part of the catalogue everyone reads). */
    suspend fun forYou(): ForYou = forYou(call("GET", "/api/store/for-you"))
    private fun forYou(o: JSONObject) = ForYou(
        again = o.optJSONArray("again").objects().map { product(it) }, picked = o.optJSONArray("picked").objects().map { product(it) }, popular = o.optString("because") != "YOURS",
    )
    suspend fun me(): Me = me(call("GET", "/api/store/me"))
    suspend fun saveProfile(p: Profile, country: String = "") { call("PUT", "/api/store/me", JSONObject().put("name", p.name).put("shopName", p.shopName).put("market", p.market).put("state", p.state).put("phone", p.phone).also { if (country.isNotBlank()) it.put("country", country) }) }
    /** Everything the shop keeps about me, as one readable file (JSON): the right to see one's own data. */
    suspend fun myData(): String = call("GET", "/api/store/my-data").toString(2)
    suspend fun askForCredit(message: String, termsVersion: String = "") { call("POST", "/api/store/credit/request", JSONObject().put("message", message).put("termsVersion", termsVersion)) }

    /**
     * Deletes the account - the one account the person has in Salog and in Salog Store alike. The
     * server does it only for a sign-in made in the last few minutes (the screen asks for the
     * password again first), and refuses while money or an order is still outstanding.
     */
    suspend fun deleteAccount() { call("POST", "/api/account/delete") }

    /** Tells the server where this phone is reached with notices (its messaging token), and in which language to write them. */
    suspend fun registerDevice(token: String) { call("POST", "/api/store/device", JSONObject().put("token", token).put("lang", T.lang)) }
    /** On signing out: this phone is no longer this account's. */
    suspend fun forgetDevice(token: String) { call("POST", "/api/store/device/forget", JSONObject().put("token", token)) }

    suspend fun stations(): List<Station> = call("GET", "/api/gigl/stations").optJSONArray("stations").objects()
        .map { Station(it.opt("id")?.toString() ?: "", it.optString("name"), it.optString("stateName")) }.filter { it.id.isNotEmpty() && it.name.isNotEmpty() }
}

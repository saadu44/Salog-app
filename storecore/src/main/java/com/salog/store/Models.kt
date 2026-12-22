package com.salog.store

import java.text.NumberFormat
import java.util.Locale

// What the server sends, as plain values. Money is always whole kobo (Long); a quantity, a price
// and stock are always counted in what the product is sold by (a carton, a dozen...), never pieces.

data class Tier(val minQty: Int, val priceKobo: Long)

data class Product(
    val id: String, val title: String, val description: String, val category: String,
    val priceKobo: Long, val compareAtKobo: Long, val images: List<String>, val stock: Int,
    val unit: String, val unitSize: Int, val minQty: Int, val tiers: List<Tier>,
    /** A small copy of the first picture, for lists (a tenth of the weight on mobile data); "" for goods that have none. */
    val thumb: String = "",
    /** For goods sold in a pack with a run of sizes (shoes, clothes): the sizes the pack holds, as the shop writes them ("36 - 41"), and its colours. Empty when there are none. */
    val sizes: String = "", val colours: List<String> = emptyList(),
) {
    /** What a list shows for this product: the small picture if there is one, else the picture itself. */
    val listImage: String get() = thumb.ifEmpty { images.firstOrNull() ?: "" }
}

/** One product in the basket, with enough of the product kept to show the basket without the network. */
data class BasketLine(
    val productId: String, val title: String, val image: String, val qty: Int,
    val priceKobo: Long, val unit: String, val unitSize: Int, val minQty: Int, val stock: Int, val tiers: List<Tier>,
)

data class QuoteLine(val productId: String, val title: String, val qty: Int, val unitPriceKobo: Long, val lineKobo: Long, val unit: String, val gone: Boolean)
/**
 * What a basket comes to, as the server prices it. [discountKobo]: what a discount code took off the goods ([coupon]: the code, as the
 * server knows it). [couponProblem]: why a code that was sent took nothing off, in words for the buyer - the total is then the full one.
 */
data class Quote(
    val lines: List<QuoteLine>, val subtotalKobo: Long, val deliveryKobo: Long, val totalKobo: Long, val problems: List<String>,
    val discountKobo: Long = 0, val coupon: String = "", val couponProblem: String = "",
)

data class StateFee(val state: String, val feeKobo: Long)
/** A country outside Nigeria the shop delivers to: its code (ISO), its name, its fee, and how long it takes in the shop's words. */
data class CountryFee(val code: String, val name: String, val feeKobo: Long, val days: String)
data class ShopConfig(
    val storeName: String, val open: Boolean, val closedNote: String, val categories: List<String>, val methods: List<String>, val credit: Boolean,
    val pickupAddress: String, val pickupNote: String, val companyFees: List<StateFee>, val companyOtherKobo: Long?, val companyNote: String,
    /** How the shop is reached about an order: a number to call, and one for WhatsApp (digits only). Either may be empty. */
    val contactPhone: String = "", val contactWhatsapp: String = "",
    /** The oldest build of the Salog Store app (its version code) the shop still serves. 0: every build. */
    val minVersion: Int = 0,
    /** For how many days after delivery goods may be asked to be returned in the app; 0: the shop takes no returns here. And its own words on returns. */
    val returnDays: Int = 0, val returnPolicy: String = "",
    /** A short line the shop shows at the top of the app's front page, to everyone ("" = none). */
    val notice: String = "",
    /** How the number in stock is shown: "EXACT" (88 bags), "FEW" ("In stock"; "Only 4 left" when few remain), "HIDDEN" ("In stock"). */
    val stockShow: String = "EXACT",
    /** The shop's credit terms, accepted when asking for credit, and which version they are ("" = none written). */
    val creditTerms: String = "", val creditTermsVersion: String = "",
    /** Whoever collects may pay at the shop when they come; the order is held this many hours for them. */
    val payLaterAtPickup: Boolean = false, val pickupHoldHours: Int = 48,
    /** Delivery outside Nigeria: the countries offered (none: not offered), and the shop's note on it (the courier, customs). */
    val abroad: List<CountryFee> = emptyList(), val abroadNote: String = "",
)

/** Who the shop sells to: the shop, where it is, a number - and [name], the person's own name (on their papers, at the counter). */
data class Profile(val shopName: String, val market: String, val state: String, val phone: String, val name: String = "")
data class Credit(val state: String, val limitKobo: Long, val termDays: Int, val owedKobo: Long, val availableKobo: Long, val note: String)
// ---- invoices, receipts and the statement of a trader's account. The server draws each from the
// order and its payments as they stand; the app shows it and makes a PDF of it (Papers.kt).
/** The company at the head of a document, or the trader it is made out to. */
/** The company as it heads a paper, or the buyer it is for. Every line of the company is what its administrator wrote in the settings; one left empty is left off the paper. [logo]: the address of a picture. */
data class Party(
    val name: String = "", val legalName: String = "", val address: String = "", val taxId: String = "", val phone: String = "", val shopName: String = "",
    val rcNo: String = "", val businessAddress: String = "", val state: String = "", val country: String = "", val email: String = "", val website: String = "", val logo: String = "",
    /** The company's seal (its stamp): the address of a picture, or "". It stands on an invoice over the authorised officer's name. */
    val seal: String = "",
)
data class InvoiceLine(val title: String, val qty: Int, val unit: String, val unitPriceKobo: Long, val lineKobo: Long)
/** One payment towards an invoice, with the number of its receipt ("RCT-000045"). [by]: "PAYSTACK", or "HAND" for one the company took itself. */
data class Receipt(
    val number: String, val at: Long, val amountKobo: Long, val by: String,
    /** How one received by the company came: "CASH", "TRANSFER", "POS" - or "" if that was not written down. [reference]: the bank's or the machine's, if any. */
    val method: String = "", val reference: String = "",
)
/** [status]: "PAID", "PART_PAID", "UNPAID" or "CANCELLED". */
data class Invoice(
    val number: String, val orderId: String, val date: Long, val status: String, val onCredit: Boolean, val dueAt: Long,
    val seller: Party, val buyer: Party, val lines: List<InvoiceLine>,
    val subtotalKobo: Long, val deliveryKobo: Long, val deliveryMethod: String, val totalKobo: Long, val paidKobo: Long, val balanceKobo: Long,
    val receipts: List<Receipt>, val footer: String,
    /** How to pay what is owed (empty when nothing is), the company's words on returns, and who authorised the paper - each as the company wrote it, or "". */
    val payInstructions: String = "", val returnPolicy: String = "", val officer: String = "",
    /** For goods returned: on credit, what was taken off the debt for them; otherwise what was refunded for them. */
    val returnedKobo: Long = 0,
    /** VAT inside the total, as fixed when the order was made (0: none was charged), and its rate in hundredths of a percent. */
    val vatKobo: Long = 0, val vatBp: Int = 0,
    /** Where this paper can be checked by whoever is handed it, and that address as a QR code: its squares, row by row, '1' for dark (the server makes it). */
    val verifyUrl: String = "", val qr: List<String> = emptyList(),
    /** What the paper is called: "SALES RECEIPT" (paid in full when sold) or "INVOICE". The server says; an older server says nothing, and it is an invoice. */
    val title: String = "INVOICE",
    /** What was taken off the goods by a discount. */
    val discountKobo: Long = 0,
    /**
     * "INVOICE", or "CREDIT_NOTE": the paper for goods taken back. A credit note has an invoice's shape - [subtotalKobo] what the
     * goods that came back were worth, [discountKobo] what the company kept of that, [deliveryKobo] the delivery fee given back,
     * [totalKobo] what was given back in all - and [status] "CREDITED", "REFUNDED", "REFUNDING" or "REFUND_DUE".
     */
    val kind: String = "INVOICE",
    /** The total in words ("One hundred thousand naira only"), as the server wrote it; "" from an older server. */
    val words: String = "",
    /** On a credit note: the number of the invoice it is given against, why, and what became of the money - line by line. */
    val against: String = "", val reason: String = "", val settled: List<Settled> = emptyList(),
    /** On an invoice: the numbers of the credit notes given for goods returned from it - or of the one that cancelled it. */
    val creditNotes: List<String> = emptyList(),
    /** On a sales receipt paid by one payment: that payment's receipt number ("RCT-000010") - the paper is that receipt. "" otherwise. */
    val receiptNo: String = "",
    /** On a credit note: what the three lines above its total are called (goods, what was kept or discounted, delivery). */
    val sumLabels: List<String> = emptyList(),
) {
    /** The names of a credit note's three lines above its total, as the server gave them - or those of a note for goods returned. */
    val noteLabels: List<String> get() = if (sumLabels.size == 3) sumLabels else listOf("Goods returned", "Deduction", "Delivery fee returned")
    val isNote: Boolean get() = kind == "CREDIT_NOTE"
}
/** A credit note of an order: its number, and the return it is for ("" for the one that cancels the order's invoice). */
data class OrderNote(val number: String, val returnId: String)
/** One line of what became of a credit note's money: "Taken off what is owed", "Refunded by the company" - in the server's words. */
data class Settled(val label: String, val amountKobo: Long)
/** One line of a statement: an invoice (what was taken) or a payment, and what was owed after it. */
/** One order on the receipt of a payment towards everything owed: what it owed before, what the payment put on it, what is left. */
data class DebtReceiptRow(val orderId: String, val invoiceNo: String, val goods: List<DebtGoods>, val beforeKobo: Long, val paidKobo: Long, val afterKobo: Long)
data class DebtGoods(val title: String, val qty: Int, val unit: String)
/** The receipt of ONE payment towards everything owed. [by]: "PAYSTACK", or "HAND" (taken at the shop: [method] says how). */
data class DebtReceipt(
    val id: String, val number: String, val date: Long, val seller: Party, val buyer: Party, val by: String, val method: String, val reference: String,
    val receivedBy: String,
    val rows: List<DebtReceiptRow>, val beforeKobo: Long, val amountKobo: Long, val afterKobo: Long, val returnKobo: Long, val words: String,
    val officer: String, val footer: String, val qr: List<String>,
)
/** One of my receipts, in the list of them. */
data class DebtReceiptBrief(val id: String, val number: String, val at: Long, val amountKobo: Long, val afterKobo: Long, val by: String)
data class StatementRow(val at: Long, val kind: String, val number: String, val amountKobo: Long, val balanceKobo: Long)
data class Statement(val at: Long, val seller: Party, val buyer: Party, val limitKobo: Long, val owedKobo: Long, val rows: List<StatementRow>)

/** [admin]: this account is one of the company's own; [alerts]: it has asked to be told on this phone when an order comes in. */
/**
 * Goods for this buyer, worked out by the server from their own orders: [again] what they have bought before,
 * [picked] other goods they are likely to want. [popular]: they have bought nothing yet, so [picked] is simply what sells best.
 */
data class ForYou(val again: List<Product>, val picked: List<Product>, val popular: Boolean)

/** [detailsSaved]: the shop has the trader's name, shop name and number on its own record (what [profile] shows may be only offered: from Salog). */
data class Me(val profile: Profile, val credit: Credit, val creditOffered: Boolean, val overdue: Int, val admin: Boolean = false, val alerts: Boolean = false, val detailsSaved: Boolean = true,
    /** The number they gave is on a customer record of the shop's: waiting for the shop to join it to this account. */
    val joinAsked: Boolean = false,
    /** The country they live in (chosen at sign-up; for an account from before, its number's): delivery starts there. */
    val country: String = "NG")

data class OrderItem(val title: String, val image: String, val qty: Int, val unitPriceKobo: Long, val lineKobo: Long, val unit: String, val productId: String = "")
data class Step(val status: String, val text: String, val at: Long)
data class Payment(val amountKobo: Long, val by: String, val at: Long)
data class Order(
    val id: String, val status: String, val createdAt: Long, val items: List<OrderItem>,
    val subtotalKobo: Long, val deliveryKobo: Long, val totalKobo: Long,
    val deliveryMethod: String, val deliveryText: String, val tracking: String, val timeline: List<Step>, val payBy: Long,
    val onCredit: Boolean, val creditState: String, val creditDueAt: Long, val creditPaidKobo: Long, val creditRemainingKobo: Long, val minPartKobo: Long,
    val payments: List<Payment>,
    /** Paystack's page for paying this order, while it is still waiting to be paid; "" otherwise. */
    val payUrl: String = "",
    /** Why the company cancelled the order, in its own words; "" if it did not, or gave none. */
    val cancelReason: String = "",
    /** The number of this order's invoice ("INV-000123"); "" until the order is sold - there is an invoice to open only then. */
    val invoiceNo: String = "",
    /** Until when goods of this order may still be asked to be returned; 0: they cannot (not delivered, too late, returns off, or already asked). */
    /** What was taken off the goods of this order by a discount code. */
    val discountKobo: Long = 0,
    val returnBy: Long = 0,
    /** The return asked for on this order, if any, and where it stands. */
    val ret: ReturnInfo? = null,
    /** Every credit note given on this order: for goods returned ([OrderNote.returnId]) - or, with none, the one that cancelled its invoice. */
    val creditNotes: List<OrderNote> = emptyList(),
    /** A cancelled order that had an invoice: there is a credit note that cancels it, to open. */
    val cancelNote: Boolean = false,
    /** Where it is between its states, and what is known of its journey. */
    val track: Track = Track(),
    /** Bought at the shop's counter, not in the app: nothing was sent or collected, so there is no journey to show. */
    val atShop: Boolean = false,
    /** To be paid at the shop when it is collected (by [payBy]), not in the app. */
    val payAtPickup: Boolean = false,
    /** The report made of this order (a ticket's number), if there is one. */
    val disputeId: String = "",
)
/** [stage]: "PACKED", "OUT_FOR_DELIVERY" or "". [proof]: a picture taken when the order was handed over. */
data class Track(val stage: String = "", val carrier: String = "", val etaAt: Long = 0, val note: String = "", val proof: String = "")
/** A complaint, or a report of an order ([kind] "DISPUTE"), and where it stands. [unread]: answers not yet read. */
data class Ticket(val id: String, val kind: String, val category: String, val subject: String, val orderId: String, val status: String, val createdAt: Long, val lastMessageAt: Long, val last: String, val unread: Int, val resolution: String)
/** [from]: "BUYER", "STAFF" or "SYSTEM" (how it was settled). */
data class TicketMessage(val id: String, val from: String, val text: String, val files: List<String>, val at: Long, val read: Boolean, /** how many documents (PDF) came with it: each is fetched by its place, never by an address */ val docs: Int = 0)
/** Money given back, or on its way. [status]: "PENDING", "PROCESSING", "REFUNDED" or "FAILED". [why]: "RETURN" or "CANCELLED". */
data class Refund(val reference: String, val orderId: String, val why: String, val amountKobo: Long, val offDebtKobo: Long, val status: String, val at: Long)
/** Something the shop told this account. [ref]: a ticket's number, when it is about one. */
data class NoticeItem(val id: String, val kind: String, val title: String, val body: String, val orderId: String, val ref: String, val at: Long, val read: Boolean)
/** [status]: "REQUESTED", "APPROVED", "REJECTED", "REFUNDING", "REFUND_DUE" or "REFUNDED". [note]: the shop's answer, if it wrote one. */
data class ReturnInfo(val id: String, val status: String, val refundKobo: Long, val note: String, val sentBack: Boolean = false,
    /** The number of the credit note given for it ("CN-000004"), once its goods are back; "" before that. */
    val noteNo: String = "")

data class Station(val id: String, val name: String, val stateName: String)

/** What the buyer chose for receiving the order, as the server wants it. */
data class Delivery(
    val method: String = "", val state: String = "", val city: String = "", val address: String = "",
    /** ABROAD: the country's code and name ([state] is then the region or province, written by the buyer). */
    val country: String = "", val countryName: String = "",
    val giglStationId: String = "", val giglStationName: String = "", val giglHome: Boolean = false,
)

// ---------------------------------------------------------------- links into the app

/** Links that open this app from outside - the Salog app's "Salog Store" row sends people here. */
object StoreLinks {
    private val ID = Regex("^[A-Za-z0-9_-]{1,80}$")

    /** The product a link names: salogstore://product/<id>. Null for any other link, and for an id that is not one. */
    fun productId(scheme: String?, host: String?, lastSegment: String?, path: String? = null): String? {
        // the product's own web page (webPage below), opened in the app when Android has verified the app for that
        // address (an App Link: the server's /.well-known/assetlinks.json names this app)
        if (scheme == "https" && host == WEB_HOST && path != null) {
            val m = WEB_PRODUCT.matchEntire(path) ?: return null
            return m.groupValues[1].takeIf { ID.matches(it) }
        }
        if (scheme != "salogstore" || host != "product" || lastSegment == null) return null
        return if (ID.matches(lastSegment)) lastSegment else null
    }
    private const val WEB_HOST = "api.salogapp.com"
    private val WEB_PRODUCT = Regex("^/shop/p/([^/]+)/?$")

    /** The product's own page on the web (server: GET /shop/p/<id>), to send to someone: it shows the product and its
     *  prices to anyone, in a browser, and opens the app on it. "" for an id that is not one. */
    fun webPage(productId: String, hausa: Boolean): String =
        if (ID.matches(productId)) "${Api.BASE_URL}/shop/p/$productId" + (if (hausa) "?lang=ha" else "") else ""

    private val ACCESS_CODE = Regex("^[A-Za-z0-9_-]{6,64}$")

    /**
     * The access code of a payment, from the address of Paystack's page for it
     * ("https://checkout.paystack.com/<code>"): what the in-app payment window gives to Paystack's
     * script. "" for an address that is not Paystack's, or whose last part is not shaped like a code.
     */
    fun accessCode(url: String?): String {
        if (url == null || !isPaymentPage(url)) return ""
        val path = url.substringBefore('#').substringBefore('?').trimEnd('/')
        val last = path.substringAfterLast('/')
        return if (path.count { it == '/' } == 3 && ACCESS_CODE.matches(last)) last else ""
    }

    private val ORDER = Regex("^STO-[0-9A-Z]{1,20}-[0-9A-F]{10}$")

    /** Whether [id] has the shape of a shop order's name ("STO-..."), as a notice carries it. Anything else is not opened. */
    fun isOrderId(id: String?): Boolean = id != null && ORDER.matches(id)
    private val TICKET = Regex("^TKT-\\d{6,9}$")
    /** A complaint's number, as the server makes them. Nothing else is ever opened as one. */
    fun isTicketId(id: String?): Boolean = id != null && TICKET.matches(id)

    private val HTTPS_PAGE = Regex("^https://([a-z0-9.-]+)(/.*)?$")

    /**
     * Whether [url] is a page of Paystack's (https, on paystack.com or a name under it) - the only
     * kind of address the app opens for paying. "paystack.com.evil.example", "evil.example/paystack.com"
     * and "paystack.com@evil.example" are not.
     */
    fun isPaymentPage(url: String): Boolean {
        val host = HTTPS_PAGE.find(url)?.groupValues?.get(1) ?: return false
        return host == "paystack.com" || host.endsWith(".paystack.com")
    }
}

// ---------------------------------------------------------------- prices (the server decides; this is only to show)

object Pricing {
    /** The price of ONE unit when [qty] are bought: the last tier reached, or the plain price. Same rule as the server's. */
    fun unitPrice(priceKobo: Long, tiers: List<Tier>, qty: Int): Long {
        var price = priceKobo
        for (t in tiers.sortedBy { it.minQty }) if (qty >= t.minQty && t.priceKobo < price) price = t.priceKobo
        return price
    }

    /** The next lower price this quantity has not reached yet, if there is one. */
    fun nextTier(priceKobo: Long, tiers: List<Tier>, qty: Int): Tier? {
        val now = unitPrice(priceKobo, tiers, qty)
        return tiers.sortedBy { it.minQty }.firstOrNull { it.minQty > qty && it.priceKobo < now }
    }

    fun lineTotal(line: BasketLine): Long = unitPrice(line.priceKobo, line.tiers, line.qty) * line.qty

    fun subtotal(lines: List<BasketLine>): Long = lines.sumOf { lineTotal(it) }

    /** A quantity the product can actually be ordered in: not below its least, not above what is in stock. */
    fun clampQty(wanted: Int, minQty: Int, stock: Int): Int {
        val least = if (minQty < 1) 1 else minQty
        if (stock < least) return least          // sold out or nearly: the screen says so; the number stays a valid order size
        return wanted.coerceIn(least, stock)
    }

    /** "₦12,000" or "₦12,000.50": kobo shown only when there are some. */
    fun naira(kobo: Long): String {
        val f = NumberFormat.getNumberInstance(Locale.US)
        f.minimumFractionDigits = if (kobo % 100L == 0L) 0 else 2
        f.maximumFractionDigits = 2
        return "₦" + f.format(kobo / 100.0)
    }

    /** What the buyer typed as naira, in kobo; null if it is not an amount. */
    fun parseNaira(text: String): Long? {
        val clean = text.replace(",", "").trim()
        if (clean.isEmpty() || !Regex("^\\d{1,12}(\\.\\d{1,2})?$").matches(clean)) return null
        val parts = clean.split(".")
        val kobo = if (parts.size == 2) parts[1].padEnd(2, '0').toLong() else 0L
        return parts[0].toLong() * 100L + kobo
    }
}

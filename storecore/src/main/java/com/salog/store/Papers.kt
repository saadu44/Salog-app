package com.salog.store

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * The shop's papers as PDF: an invoice with its receipts, and the statement of a trader's account.
 *
 * Drawn here, on the phone, with Android's own PDF writer - no library, and nothing sent anywhere
 * to be made. What is drawn is exactly what the server said (an [Invoice] or a [Statement]): this
 * file works nothing out about money. Every figure on the page was a figure in the answer.
 *
 * A BUSINESS PAPER IS ALWAYS IN ENGLISH, whatever language the app is in: it is shown to a bank,
 * an accountant, a tax officer, and kept for years. So nothing here asks [T] for a word.
 *
 * The layout is the one the company prints from its admin page (store-admin.html, `showInvoice`):
 * the company at the head with the paper's name against it, who it is for beside its numbers and
 * dates, the goods in a table, the sums at the right with what is still owed in a filled bar, and
 * the payments received below. A4, in points (595 x 842); a long list runs on to further pages.
 */
object Papers {
    // THE PAPER IS THE ADMIN PAGE'S PAPER. Every measure below is that paper's own (functions/store-admin.html, ".paper",
    // as it is drawn 720 wide for its picture): the same sizes of letters, the same heights of rows, the same places -
    // so that the invoice a customer saves from the app and the one the company saves from the admin page are one
    // paper. The page keeps A4's shape (720 by 1018), and prints on A4 as it is. A change to one is a change to both;
    // the drawing was laid beside the admin page's picture when it was written (16 December 2026).
    private const val W = 720
    private const val H = 1018
    private const val M = 26f            // margin at the sides
    private const val TOP = 28f          // where the stripe at the head of a page begins
    private const val RIGHT = W - M
    private const val SX = 404f          // where the sums begin: a block 290 wide against the right margin
    private const val BRAND = 0xFF6D28D9.toInt()
    private const val INK = 0xFF14171A.toInt()
    private const val GREY = 0xFF657786.toInt()
    private const val LINE = 0xFFE5E7EB.toInt()
    private const val SUNK = 0xFFF3F4F6.toInt()
    private const val WHITE = 0xFFFFFFFF.toInt()
    private const val BLACK = 0xFF000000.toInt()
    private const val GREEN = 0xFF15803D.toInt()
    private const val AMBER = 0xFFB45309.toInt()
    private const val RED = 0xFFDC2626.toInt()

    /** Where the foot of a letter stands, in a line that begins at [top]: letters of [size] in a line [lh] times as tall. */
    private fun base(top: Float, size: Float, lh: Float = 1.5f): Float = top + size * (lh / 2f + 0.345f)

    /**
     * WHERE A PAPER'S PAGES ARE DRAWN. On a phone: the pages of a PDF. In the test of the drawing (PaperDrawingTest): one
     * picture - so that what is drawn can be looked at, dot by dot, without a PDF being written and read back.
     */
    private interface Pages { fun start(w: Int, h: Int, no: Int): Canvas; fun finish() }
    private class PdfPages(private val doc: PdfDocument) : Pages {
        private var page: PdfDocument.Page? = null
        override fun start(w: Int, h: Int, no: Int): Canvas { val pg = doc.startPage(PdfDocument.PageInfo.Builder(w, h, no).create()); page = pg; return pg.canvas }
        override fun finish() { page?.let { doc.finishPage(it) }; page = null }
    }
    /**
     * FOR THE TEST OF THE DRAWING: the invoice (or credit note) drawn on [canvas] as on one long page - exactly the drawing
     * a saved picture is made from. Answers how far down the page the paper reached. Nothing in the app calls this.
     */
    internal fun drawOn(canvas: Canvas, inv: Invoice, logo: Bitmap? = null, seal: Bitmap? = null): Float {
        val sheet = Sheet(object : Pages { override fun start(w: Int, h: Int, no: Int) = canvas; override fun finish() {} }, 20000, breaks = false)
        drawInvoice(sheet, inv, logo, seal)
        val end = sheet.y
        sheet.finish()
        return end
    }
    /** The paper's own measures, for the test of the drawing: how wide a page is, its side margin, and where the sums begin. */
    internal const val PAGE_W = W
    internal const val SIDE = M
    internal const val SUMS_X = SX

    /** A column of a table: where its words start (or end, if [right]) and how wide they may be. */
    private class Col(val x: Float, val w: Float, val right: Boolean = false)

    /**
     * One document being drawn: where the pen is, and a new page when it runs off the foot of this one.
     * [breaks] false: one page as long as the paper, for a picture - nothing is ever carried over.
     */
    private class Sheet(private val pages: Pages, private val pageH: Int, private val breaks: Boolean) {
        constructor(doc: PdfDocument, pageH: Int, breaks: Boolean) : this(PdfPages(doc), pageH, breaks)
        private var open = false
        private var no = 0
        private lateinit var c: Canvas
        var y = TOP
        private val p = Paint(Paint.ANTI_ALIAS_FLAG)

        init { next() }

        private fun next() {
            close(false)
            no++
            c = pages.start(W, pageH, no); open = true
            fill(M, TOP, RIGHT, TOP + 6f, BRAND, 3f)
            y = TOP + 6f + 18f
        }
        /** [last]: no page follows. A paper of one page carries no page number (the admin page's has none); one of several numbers each. */
        private fun close(last: Boolean) {
            if (!open) return
            if (no > 1 || !last) centre("Page $no", (M + RIGHT) / 2f, pageH - 16f, 10f, GREY)
            pages.finish(); open = false
        }
        fun finish() = close(true)

        private fun style(size: Float, color: Int, bold: Boolean) {
            p.style = Paint.Style.FILL; p.textSize = size; p.color = color
            p.typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT; p.textAlign = Paint.Align.LEFT
        }
        /** [text] cut to what fits in [width], with "..." where it was cut. */
        private fun fit(text: String, width: Float): String {
            if (width <= 0f || p.measureText(text) <= width) return text
            val n = p.breakText(text, true, (width - p.measureText("...")).coerceAtLeast(0f), null)
            return text.take(n.coerceAtLeast(0)).trimEnd() + "..."
        }
        /** How wide [text] is at this size. [spacing]: air between its letters, as a part of their size. */
        fun width(text: String, size: Float, bold: Boolean = false, spacing: Float = 0f): Float {
            style(size, INK, bold); p.letterSpacing = spacing
            val w = p.measureText(text)
            p.letterSpacing = 0f
            return w
        }
        /** Words with their baseline at ([x], [at]); ending at [x] if [right]. Cut to [maxW] if one is given. */
        fun put(text: String, x: Float, at: Float, size: Float, color: Int, bold: Boolean = false, right: Boolean = false, maxW: Float = 0f, spacing: Float = 0f) {
            if (text.isEmpty()) return
            style(size, color, bold)
            val words = fit(text, maxW)
            p.letterSpacing = spacing
            if (right) p.textAlign = Paint.Align.RIGHT
            c.drawText(words, x, at, p)
            p.textAlign = Paint.Align.LEFT; p.letterSpacing = 0f
        }
        /** Words with their middle at [cx]. */
        fun centre(text: String, cx: Float, at: Float, size: Float, color: Int, bold: Boolean = false) = put(text, cx - width(text, size, bold) / 2f, at, size, color, bold)
        /** [text] broken at spaces into lines no wider than [maxW]; at most [most] lines (the last takes what is left). */
        fun wrap(text: String, size: Float, maxW: Float, most: Int = 2, bold: Boolean = false): List<String> {
            style(size, INK, bold)
            val out = ArrayList<String>()
            var cur = ""
            for (w in text.split(' ').filter { it.isNotEmpty() }) {
                val t = if (cur.isEmpty()) w else "$cur $w"
                if (cur.isEmpty() || p.measureText(t) <= maxW) cur = t else { out.add(cur); cur = w }
            }
            if (cur.isNotEmpty()) out.add(cur)
            return if (out.size <= most) out else out.take(most - 1) + out.drop(most - 1).joinToString(" ")
        }
        /**
         * A square of a QR code: filled to whole dots, with no soft edge. Squares that touch must make one solid dark
         * area - with soft edges, the dots where two of them meet come out grey, and the code is crossed by pale lines.
         */
        fun block(l: Float, t: Float, r: Float, b: Float, color: Int) {
            p.style = Paint.Style.FILL; p.color = color; p.isAntiAlias = false
            c.drawRect(l, t, r, b, p)
            p.isAntiAlias = true
        }
        fun fill(l: Float, t: Float, r: Float, b: Float, color: Int, radius: Float = 0f) {
            p.style = Paint.Style.FILL; p.color = color
            c.drawRoundRect(l, t, r, b, radius, radius, p)
        }
        fun outline(l: Float, t: Float, r: Float, b: Float, color: Int, radius: Float, thick: Float = 1.5f) {
            p.style = Paint.Style.STROKE; p.strokeWidth = thick; p.color = color
            c.drawRoundRect(l, t, r, b, radius, radius, p)
            p.style = Paint.Style.FILL
        }
        fun line(x1: Float, y1: Float, x2: Float, y2: Float, color: Int, thick: Float = 1f) {
            p.style = Paint.Style.FILL; p.color = color; p.strokeWidth = thick
            c.drawLine(x1, y1, x2, y2, p)
        }
        /** Room for [h] more on this page, or a new page. */
        fun need(h: Float) { if (breaks && y + h > pageH - 40f) next() }
        fun gap(h: Float) { y += h }
        /** A hairline across the page where the pen is. */
        fun rule() { line(M, y + 0.5f, RIGHT, y + 0.5f, LINE); y += 1f }

        /**
         * THE COLUMNS OF A TABLE, AS A BROWSER SETS THEM (the admin page's paper is an HTML table): each column as wide as
         * its widest word needs; what is left over is shared out in proportion - or, when the words need more than there is,
         * the column of words ([flex]) takes what the others leave and breaks its lines. [fixed]: a column that takes only
         * what it needs (the "#"), or -1.
         */
        fun columns(heads: List<String>, rows: List<List<String>>, right: List<Boolean>, flex: Int, fixed: Int): List<Col> {
            val needs = heads.mapIndexed { i, h -> maxOf(width(h, 11.5f, true), rows.maxOfOrNull { width(it[i], 13.5f) } ?: 0f) + 16f }
            val whole = RIGHT - M
            val held = if (fixed >= 0) needs[fixed] else 0f
            val rest = whole - held
            val sum = needs.sum() - held
            val w = needs.mapIndexed { i, n -> if (i == fixed) n else if (sum <= rest) n + (rest - sum) * n / sum else n }.toMutableList()
            if (sum > rest) w[flex] = maxOf(60f, rest - (sum - needs[flex]))
            var x = M
            return w.mapIndexed { i, cw -> val col = Col(if (right[i]) x + cw - 8f else x + 8f, cw - 16f, right[i]); x += cw; col }
        }
        /** The head of a table: its columns' names on a grey bar. */
        fun headRow(cols: List<Col>, words: List<String>) {
            need(31.25f + 40f)   // never a head alone at the foot of a page
            fill(M, y, RIGHT, y + 31.25f, SUNK, 6f)
            cols.forEachIndexed { i, col -> put(words[i], col.x, base(y + 7f, 11.5f), 11.5f, GREY, bold = true, right = col.right, maxW = col.w) }
            y += 31.25f
        }
        /** One row of a table, with a hairline under it. [under]: the rest of a long second column, on a line of its own beneath it. */
        fun bodyRow(cols: List<Col>, words: List<String>, dim: Int = -1, under: String = "") {
            val h = if (under.isEmpty()) 36.25f else 56.5f
            need(h + 2f)
            cols.forEachIndexed { i, col -> put(words[i], col.x, base(y + 8f, 13.5f), 13.5f, if (i == dim) GREY else INK, right = col.right, maxW = col.w) }
            if (under.isNotEmpty() && cols.size > 1) put(under, cols[1].x, base(y + 28.25f, 13.5f), 13.5f, INK, maxW = cols[1].w)
            y += h
            rule()
        }
        /**
         * One line of the sums at the right: what it is, and the amount. A name too long for the room the amount leaves
         * goes on to a second line, as the admin page's paper does - never cut short ("Delivery (collected at th...").
         */
        fun sum(label: String, amount: String, strong: Boolean = false) {
            val room = (RIGHT - 8f) - (SX + 8f) - 14f - width(amount, 13.5f, strong)
            val parts = wrap(label, 13.5f, room, most = 3, bold = strong)
            val more = 20.25f * (parts.size - 1).coerceAtLeast(0)
            need(27f + more)
            parts.forEachIndexed { i, part -> put(part, SX + 8f, base(y + 3f + 20.25f * i, 13.5f), 13.5f, if (strong) INK else GREY, bold = strong, maxW = room) }
            put(amount, RIGHT - 8f, base(y + 3f, 13.5f), 13.5f, INK, bold = strong, right = true)
            y += 26.25f + more
        }
        /** The total: under a dark line, larger and bold. */
        fun total(label: String, amount: String) {
            need(36f)
            y += 5f
            line(SX, y + 0.75f, RIGHT, y + 0.75f, INK, 1.5f)
            put(label, SX + 8f, base(y + 8.5f, 15f), 15f, INK, bold = true)
            put(amount, RIGHT - 8f, base(y + 8.5f, 15f), 15f, INK, bold = true, right = true)
            y += 34f
        }
        /** The filled bar at the foot of the sums: the one figure the reader is looking for. */
        fun bar(label: String, amount: String) {
            need(44f)
            y += 7f
            fill(SX, y, RIGHT, y + 36.25f, BRAND, 6f)
            put(label, SX + 8f, base(y + 8f, 13.5f), 13.5f, WHITE, bold = true)
            put(amount, RIGHT - 8f, base(y + 8f, 13.5f), 13.5f, WHITE, bold = true, right = true)
            y += 36.25f
        }
        /** How tall [bitmap] stands when made to fit in [maxW] by [maxH] without changing its shape (0 for none). */
        fun fitH(bitmap: Bitmap?, maxW: Float, maxH: Float): Float =
            if (bitmap == null || bitmap.width <= 0 || bitmap.height <= 0) 0f else bitmap.height * minOf(maxW / bitmap.width, maxH / bitmap.height)
        /** A picture with its top left corner at ([x], [top]), made to fit in [maxW] by [maxH] without changing its shape. Answers how tall it was drawn. */
        fun picture(bitmap: Bitmap, x: Float, top: Float, maxW: Float, maxH: Float): Float {
            if (bitmap.width <= 0 || bitmap.height <= 0) return 0f
            val k = minOf(maxW / bitmap.width, maxH / bitmap.height)
            val w = bitmap.width * k; val h = bitmap.height * k
            c.drawBitmap(bitmap, null, RectF(x, top, x + w, top + h), Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
            return h
        }
    }

    /**
     * A day as a paper writes it: "05 Dec 2025", the day it is in Nigeria - whatever country the phone's clock is set to.
     * The admin page's paper and the page a paper is checked on write it the same way (store.js, paperDay).
     */
    fun day(at: Long): String = if (at <= 0L) "" else SimpleDateFormat("dd MMM yyyy", Locale.ENGLISH).apply { timeZone = TimeZone.getTimeZone("Africa/Lagos") }.format(Date(at))

    /** "bags", "cartons" - or "bag", "carton" for one - in English, as on every paper. */
    fun unit(unit: String, count: Int): String {
        val many = when (unit) { "carton" -> "cartons"; "dozen" -> "dozens"; "pack" -> "packs"; "bag" -> "bags"; "bundle" -> "bundles"; "roll" -> "rolls"; else -> "pcs" }
        return if (count == 1 && many != "pcs") many.dropLast(1) else many
    }

    /**
     * The head of a paper: the company on the left (its logo, its name, its lines), the paper's name and its state
     * on the right. Leaves the pen under whichever side ran longer, below a line across the page.
     */
    private fun head(s: Sheet, seller: Party, logo: Bitmap?, title: String, state: String = "", stateColor: Int = GREY) {
        val top = s.y
        val room = RIGHT - M - s.width(title, 26f, true, 0.05f) - 16f
        var yl = top
        if (logo != null) { val h = s.picture(logo, M, yl, 180f, 54f); if (h > 0f) yl += h + 8f }
        val name = seller.legalName.ifEmpty { seller.name.ifEmpty { "Salog Store" } }
        s.wrap(name, 17f, room, most = 3, bold = true).forEach { part -> s.put(part, M, base(yl, 17f, 1.25f), 17f, INK, bold = true, maxW = room); yl += 21.25f }
        yl += 3f
        val small = ArrayList<String>()
        if (seller.name.isNotEmpty() && seller.name != name) small.add(seller.name)
        if (seller.address.isNotEmpty()) small.addAll(s.wrap(seller.address, 12f, room))
        listOf(seller.state, seller.country).filter { it.isNotEmpty() }.joinToString(", ").let { if (it.isNotEmpty()) small.add(it) }
        if (seller.businessAddress.isNotEmpty() && seller.businessAddress != seller.address) small.addAll(s.wrap("Business address: " + seller.businessAddress, 12f, room))
        listOfNotNull(seller.rcNo.takeIf { it.isNotEmpty() }?.let { "RC: $it" }, seller.taxId.takeIf { it.isNotEmpty() }?.let { "TIN: $it" }).joinToString(" ").let { if (it.isNotEmpty()) small.add(it) }
        listOfNotNull(seller.phone.takeIf { it.isNotEmpty() }?.let { "Tel: $it" }, seller.email.takeIf { it.isNotEmpty() }).joinToString(" ").let { if (it.isNotEmpty()) small.add(it) }
        if (seller.website.isNotEmpty()) small.add(seller.website)
        small.forEach { s.put(it, M, base(yl, 12f), 12f, GREY, maxW = room); yl += 18f }

        s.put(title, RIGHT, base(top, 26f, 1f), 26f, BRAND, bold = true, right = true, spacing = 0.05f)
        var yr = top + 26f
        if (state.isNotEmpty()) {
            val pt = yr + 9f
            val w = s.width(state, 11.5f, true) + 25f
            s.outline(RIGHT - w + 0.75f, pt + 0.75f, RIGHT - 0.75f, pt + 23.5f, stateColor, 12f)
            s.put(state, RIGHT - 12.5f, base(pt + 3.5f, 11.5f), 11.5f, stateColor, bold = true, right = true)
            yr = pt + 24.25f
        }
        s.y = maxOf(yl, yr) + 18f
        s.rule()
    }

    /** Who the paper is for, on the left; the paper's numbers and dates, on the right. Then a line across. */
    private fun parties(s: Sheet, label: String, buyer: Party, facts: List<Pair<String, String>>) {
        val top = s.y + 14f
        var yl = top
        s.put(label, M, base(yl, 11f), 11f, GREY, bold = true)
        yl += 19.5f
        val who = buyer.shopName.ifEmpty { buyer.name }
        s.put(who, M, base(yl, 14.5f), 14.5f, INK, bold = true, maxW = 300f)
        yl += 21.75f
        val small = ArrayList<String>()
        if (buyer.name.isNotEmpty() && buyer.name != who) small.add(buyer.name)
        if (buyer.phone.isNotEmpty()) small.add(buyer.phone)
        if (buyer.address.isNotEmpty()) small.addAll(s.wrap(buyer.address, 12.5f, 300f))
        small.forEach { s.put(it, M, base(yl, 12.5f), 12.5f, GREY, maxW = 300f); yl += 18.75f }

        // the facts stand against the right margin: their names in one column, as wide as the widest, their values ending at the margin
        val kw = facts.maxOfOrNull { s.width(it.first, 12.5f) } ?: 0f
        val vw = facts.maxOfOrNull { s.width(it.second, 12.5f, true) } ?: 0f
        val kx = RIGHT - (kw + 16f + vw)
        var yr = top
        facts.forEach { (k, v) ->
            s.put(k, kx, base(yr, 12.5f), 12.5f, GREY)
            s.put(v, RIGHT, base(yr, 12.5f), 12.5f, INK, bold = true, right = true)
            yr += 21.75f
        }
        yr -= 3f
        s.y = maxOf(yl, yr) + 14f
        s.rule()
        s.gap(16f)
    }

    /** The word in the oval at the head of a paper: where an invoice stands - or, for a credit note, what became of its money. */
    fun stateWord(status: String) = when (status) { "PAID" -> "Paid"; "PART_PAID" -> "Part paid"; "CANCELLED" -> "Cancelled"; "CREDITED" -> "Credited"; "REFUNDED" -> "Refunded"; "REFUNDING" -> "Refund on its way"; "REFUND_DUE" -> "Refund due"; "VOIDED" -> "Invoice cancelled"; else -> "Unpaid" }
    private fun stateColor(status: String) = when (status) { "PAID", "CREDITED", "REFUNDED" -> GREEN; "CANCELLED", "VOIDED" -> RED; else -> AMBER }
    /** What a cancelled invoice says of itself - and, when there is one, the number of the credit note that cancelled it. */
    fun cancelledWords(inv: Invoice): String = "This invoice was cancelled. Nothing is owed on it." + (if (inv.creditNotes.isEmpty()) "" else " Credit note: " + inv.creditNotes.joinToString(", ") + ".")
    /** " (CN-000004, CN-000009)": the credit notes given for goods returned from an invoice, named where it speaks of them. */
    fun notesOf(inv: Invoice): String = if (inv.creditNotes.isEmpty()) "" else " (" + inv.creditNotes.joinToString(", ") + ")"
    private fun deliveryWord(method: String) = when (method) { "PICKUP" -> "Delivery (collected at the shop)"; "GIGL" -> "Delivery (GIG Logistics)"; else -> "Delivery" }

    /** How a payment came, as its receipt says it: in the app, or to the company - in cash, by a transfer, on its POS machine - with the reference if one was written. */
    fun paidHow(r: Receipt): String = if (r.by == "PAYSTACK") "Paid online (Paystack)" else
        (when (r.method) { "CASH" -> "Cash"; "TRANSFER" -> "Bank transfer"; "POS" -> "POS"; else -> "Paid to the company" }) + (if (r.reference.isNotEmpty()) " · Ref ${r.reference}" else "")

    /**
     * The company's logo, fetched to be drawn on a paper - or null (none set, no network, not a picture):
     * a paper is made without it then, never held up for it. Call off the main thread.
     */
    private fun logoOf(url: String): Bitmap? {
        if (!url.startsWith("https://")) return null
        return try {
            val c = URL(url).openConnection() as HttpURLConnection
            c.connectTimeout = 6000; c.readTimeout = 8000
            try { c.inputStream.use { BitmapFactory.decodeStream(it) } } finally { c.disconnect() }
        } catch (e: Exception) { null }
    }

    /** A few lines of the company's own words under a small label: how to pay, its policy on returns. */
    private fun say(s: Sheet, label: String, text: String) {
        val lines = text.split('\n').flatMap { s.wrap(it.trim(), 12.5f, RIGHT - M, most = 4) }.filter { it.isNotEmpty() }.take(8)
        if (lines.isEmpty()) return
        s.need(18f + 19.5f + 18.75f * lines.size)
        s.gap(18f)
        s.put(label, M, base(s.y, 11f), 11f, GREY, bold = true)
        s.gap(19.5f)
        lines.forEach { s.put(it, M, base(s.y, 12.5f), 12.5f, INK, maxW = RIGHT - M); s.gap(18.75f) }
    }

    /** The foot of every paper: the company's own closing words, if it wrote any, and what kind of document this is - under a line, in the middle. */
    private fun foot(s: Sheet, words: String, signed: Boolean = false) {
        // (a paper that names who authorised it, or bears the company's seal, does not go on to say that nobody need sign it)
        val lines = (if (words.isNotEmpty()) s.wrap(words, 11.5f, RIGHT - M, most = 3) else emptyList()) + (if (signed) "This is a computer-generated document." else "This is a computer-generated document. No signature is required.")
        s.need(24f + 12f + 17.25f * lines.size)
        s.gap(24f)
        s.line(M, s.y + 0.5f, RIGHT, s.y + 0.5f, LINE)
        s.gap(12f)
        lines.forEach { s.centre(it, (M + RIGHT) / 2f, base(s.y, 11.5f), 11.5f, GREY); s.gap(17.25f) }
    }

    /**
     * The invoice as a PDF file in the app's own cache, ready to share or to save. [long]: on one page as long as the
     * paper (for the picture made of it), not on pages of a sheet's height. Fetches the logo and the seal: call off the main thread.
     */
    fun invoice(context: Context, inv: Invoice, long: Boolean = false): File {
        val logo = logoOf(inv.seller.logo)
        val seal = if (inv.seller.seal.isNotEmpty()) logoOf(inv.seller.seal) else null
        return write(context, "${inv.number.ifEmpty { "invoice" }}.pdf", long) { s -> drawInvoice(s, inv, logo, seal) }
    }

    private fun drawInvoice(s: Sheet, inv: Invoice, logo: Bitmap?, seal: Bitmap?) {
        // A CREDIT NOTE (the paper for goods taken back) has an invoice's shape and is drawn here too: only its words differ
        val note = inv.isNote
        head(s, inv.seller, logo, if (note) "CREDIT NOTE" else if (inv.title == "SALES RECEIPT") "SALES RECEIPT" else "INVOICE", stateWord(inv.status), stateColor(inv.status))
        val facts = if (note) arrayListOf("Credit note no" to inv.number, "Date" to day(inv.date)).also { if (inv.against.isNotEmpty()) it.add("Against invoice" to inv.against); it.add("Order ref" to inv.orderId) }
            // (a sales receipt paid by one payment says that payment's receipt number first: it IS that receipt)
            else (if (inv.receiptNo.isNotEmpty()) arrayListOf("Receipt no" to inv.receiptNo) else arrayListOf<Pair<String, String>>()).also { it.addAll(listOf("Invoice no" to inv.number, "Date" to day(inv.date), "Order ref" to inv.orderId,
                "Terms" to (if (inv.onCredit) "Credit" else if (inv.deliveryMethod == "COUNTER") "Paid at the counter" else "Paid in advance"))) }
        if (inv.dueAt > 0) facts.add("Due date" to day(inv.dueAt))
        parties(s, if (note) "Credited to" else "Billed to", inv.buyer, facts)

        val heads = listOf("#", "Description", "Qty", "Unit price", "Amount")
        val cells = inv.lines.mapIndexed { i, l -> listOf("${i + 1}", l.title, "${l.qty} ${unit(l.unit, l.qty)}", Pricing.naira(l.unitPriceKobo), Pricing.naira(l.lineKobo)) }
        val cols = s.columns(heads, cells, listOf(false, false, true, true, true), flex = 1, fixed = 0)
        s.headRow(cols, heads)
        cells.forEach { row ->
            // a long name is carried onto a second line, not cut short: an invoice says in full what was sold
            val name = s.wrap(row[1], 13.5f, cols[1].w + 0.5f, most = 2)
            s.bodyRow(cols, listOf(row[0], name.getOrElse(0) { row[1] }, row[2], row[3], row[4]), dim = 0, under = name.getOrElse(1) { "" })
        }

        s.gap(10f)
        if (note) {
            s.sum(inv.noteLabels[0], Pricing.naira(inv.subtotalKobo))
            if (inv.discountKobo > 0) s.sum(inv.noteLabels[1], "−" + Pricing.naira(inv.discountKobo))
            if (inv.deliveryKobo > 0) s.sum(inv.noteLabels[2], Pricing.naira(inv.deliveryKobo))
            s.total("Total credit", Pricing.naira(inv.totalKobo))
            inv.settled.forEach { s.sum(it.label, Pricing.naira(it.amountKobo)) }
        } else {
        s.sum("Subtotal", Pricing.naira(inv.subtotalKobo))
        if (inv.discountKobo > 0) s.sum("Discount", "−" + Pricing.naira(inv.discountKobo))
        // (sold at the counter: nothing was delivered, and the paper does not speak of delivery)
        if (inv.deliveryMethod != "COUNTER") s.sum(deliveryWord(inv.deliveryMethod), if (inv.deliveryKobo == 0L) "Free" else Pricing.naira(inv.deliveryKobo))
        s.total("Total", Pricing.naira(inv.totalKobo))
        // prices include VAT when the company charges it: the invoice says how much of the total it is
        if (inv.vatKobo > 0) s.sum("Includes VAT" + (if (inv.vatBp > 0) " (${(inv.vatBp / 100.0).toString().removeSuffix(".0")}%)" else ""), Pricing.naira(inv.vatKobo))
        if (inv.status != "CANCELLED") {
            if (inv.returnedKobo > 0 && inv.onCredit) s.sum("Goods returned" + notesOf(inv), "−" + Pricing.naira(inv.returnedKobo))
            s.sum("Amount paid", Pricing.naira(inv.paidKobo))
            if (inv.returnedKobo > 0 && !inv.onCredit) s.sum("Refunded for goods returned" + notesOf(inv), Pricing.naira(inv.returnedKobo))
            s.bar("Balance due", Pricing.naira(inv.balanceKobo))
        } else {
            s.need(30f); s.gap(8f)
            s.put(cancelledWords(inv), RIGHT, base(s.y, 13.5f), 13.5f, RED, bold = true, right = true)
            s.gap(20.25f)
        }
        }
        // the total again, in words: figures can be altered with a stroke, the words say what was meant
        say(s, "Amount in words", inv.words)
        if (note) say(s, "Reason for credit", inv.reason)

        if (inv.receipts.isNotEmpty()) {
            s.need(22f + 28.25f + 31.25f + 38f)
            s.gap(22f)
            s.put("Payments received", M, base(s.y, 13.5f), 13.5f, INK, bold = true)
            s.gap(28.25f)
            val rh = listOf("Receipt no", "Date", "Method", "Amount")
            val rr = inv.receipts.map { r -> listOf(r.number, day(r.at), paidHow(r), Pricing.naira(r.amountKobo)) }
            val rc = s.columns(rh, rr, listOf(false, false, false, true), flex = 2, fixed = -1)
            s.headRow(rc, rh)
            rr.forEach { row -> s.bodyRow(rc, row) }
        }

        say(s, "How to pay", inv.payInstructions)
        say(s, "Returns and refunds", inv.returnPolicy)

        // The foot: who stands behind the paper - the company's seal over the authorised officer's name - and, on the
        // right, the code that leads to the page where the paper can be checked (the server made its pattern; here its
        // squares are drawn, with the white a reader needs round them). The two stand on one line, their feet level.
        // A pattern that is not a square is not drawn.
        signoff(s, inv.officer, seal, inv.qr)
        foot(s, inv.footer, signed = inv.officer.isNotEmpty() || inv.seller.seal.isNotEmpty())
    }

    /** The statement of a trader's account as a PDF file. [long]: on one page as long as the paper, for its picture. */
    fun statement(context: Context, st: Statement, long: Boolean = false): File {
        val logo = logoOf(st.seller.logo)
        val seal = if (st.seller.seal.isNotEmpty()) logoOf(st.seller.seal) else null
        return write(context, "statement-${day(st.at).replace(' ', '-')}.pdf", long) { s ->
            head(s, st.seller, logo, "STATEMENT OF ACCOUNT")
            val facts = arrayListOf("Statement date" to day(st.at))
            if (st.limitKobo > 0) facts.add("Credit limit" to Pricing.naira(st.limitKobo))
            facts.add("Amount owed" to Pricing.naira(st.owedKobo))
            parties(s, "Account of", st.buyer, facts)

            val heads = listOf("Date", "Document", "Details", "Invoiced", "Paid", "Balance")
            val cells = st.rows.map { r ->
                val taken = r.kind == "INVOICE"
                listOf(day(r.at), r.number, if (taken) "Goods on credit" else if (r.kind == "RETURN") "Goods returned" else "Payment", if (taken) Pricing.naira(r.amountKobo) else "", if (taken) "" else Pricing.naira(r.amountKobo), Pricing.naira(r.balanceKobo))
            }
            val cols = s.columns(heads, cells, listOf(false, false, false, true, true, true), flex = 2, fixed = -1)
            s.headRow(cols, heads)
            if (cells.isEmpty()) { s.put("Nothing has been taken on credit.", M + 8f, base(s.y + 8f, 13.5f), 13.5f, GREY); s.gap(36.25f) }
            cells.forEach { row -> s.bodyRow(cols, row) }
            s.gap(10f)
            s.bar("Amount owed", Pricing.naira(st.owedKobo))
            // the company's seal under the statement, as under an invoice: whose statement this is
            if (seal != null) {
                val sealH = s.fitH(seal, 150f, 84f)
                s.need(22f + 19.5f + 6f + sealH + 4f)
                s.gap(22f)
                s.put("For " + st.seller.legalName.ifEmpty { st.seller.name.ifEmpty { "Salog Store" } }, M, base(s.y, 11f), 11f, GREY, bold = true, maxW = RIGHT - M)
                s.gap(19.5f + 6f)
                s.gap(s.picture(seal, M, s.y, 150f, 84f) + 4f)
            }
            foot(s, "")
        }
    }

    /**
     * The receipt of ONE payment towards everything a trader owed: every order owed then, what it owed before, what this
     * payment put on it, what is left - and the totals. One payment, one paper, one number. Fetches the logo and the seal.
     */
    fun debtReceipt(context: Context, r: DebtReceipt, long: Boolean = false): File {
        val logo = logoOf(r.seller.logo)
        val seal = if (r.seller.seal.isNotEmpty()) logoOf(r.seller.seal) else null
        return write(context, "${r.number.ifEmpty { "receipt" }}.pdf", long) { s ->
            head(s, r.seller, logo, "PAYMENT RECEIPT", "Payment received", GREEN)
            val facts = arrayListOf("Receipt no" to r.number.ifEmpty { "-" }, "Date" to day(r.date), "Paid by" to debtHow(r))
            if (r.by != "PAYSTACK" && r.reference.isNotEmpty()) facts.add("Reference" to r.reference)
            if (r.receivedBy.isNotEmpty()) facts.add("Received by" to r.receivedBy)
            parties(s, "Received from", r.buyer, facts)
            val heads = listOf("Invoice", "Goods", "Owed before", "Paid", "Left")
            val cells = r.rows.map { x ->
                listOf(x.invoiceNo.ifEmpty { x.orderId }, x.goods.joinToString(", ") { "${it.qty} ${unit(it.unit, it.qty)} ${it.title}" }, Pricing.naira(x.beforeKobo),
                    if (x.paidKobo > 0) Pricing.naira(x.paidKobo) else "-", if (x.afterKobo > 0) Pricing.naira(x.afterKobo) else "Paid off")
            }
            val cols = s.columns(heads, cells, listOf(false, false, true, true, true), flex = 1, fixed = -1)
            s.headRow(cols, heads)
            cells.forEach { row -> s.bodyRow(cols, row) }
            s.gap(10f)
            s.sum("Owed before this payment", Pricing.naira(r.beforeKobo))
            s.bar("Amount paid", Pricing.naira(r.amountKobo))
            s.gap(6f)
            s.sum("Still owed", Pricing.naira(r.afterKobo), strong = true)
            if (r.returnKobo > 0) s.sum("Paid beyond what was owed: being returned", Pricing.naira(r.returnKobo))
            if (r.words.isNotEmpty()) say(s, "Amount in words", r.words)
            signoff(s, r.officer, seal, r.qr)
            foot(s, r.footer, signed = r.officer.isNotEmpty() || r.seller.seal.isNotEmpty())
        }
    }
    fun debtHow(r: DebtReceipt): String = if (r.by == "PAYSTACK") "Paid online (Paystack)" else when (r.method) { "CASH" -> "Cash"; "TRANSFER" -> "Bank transfer"; "POS" -> "POS"; else -> "Paid to the company" }

    /** The foot of a paper: the seal over the authorised officer's name, and on the right the code to check it (see drawInvoice). */
    private fun signoff(s: Sheet, officer: String, seal: Bitmap?, qr: List<String>) {
        val code = qr.takeIf { rows -> rows.size >= 21 && rows.all { it.length == rows.size } }
        val signed = officer.isNotEmpty() || seal != null
        if (signed || code != null) {
            val sealH = s.fitH(seal, 150f, 84f)
            val signH = if (signed) 19.5f + (if (seal != null) 6f + sealH + 4f else 0f) + (if (officer.isNotEmpty()) 19.5f else 0f) else 0f
            val qrH = if (code != null) 92f + 4f + 13.65f else 0f
            val rowH = maxOf(signH, qrH)
            s.need(22f + rowH + 4f)
            s.gap(22f)
            val bottom = s.y + rowH
            if (signed) {
                var at = bottom - signH
                s.put("Authorised by", M, base(at, 11f), 11f, GREY, bold = true)
                at += 19.5f
                if (seal != null) { at += 6f; at += s.picture(seal, M, at, 150f, 84f) + 4f }
                if (officer.isNotEmpty()) s.put(officer, M, base(at, 13f), 13f, INK, bold = true, maxW = 330f)
            }
            if (code != null) {
                val words = "Scan to check this paper"
                val boxW = maxOf(92f, s.width(words, 10.5f))
                val cx = RIGHT - boxW / 2f
                val left = cx - 46f; val up = bottom - qrH; val cell = 92f / (code.size + 8)
                s.fill(left, up, left + 92f, up + 92f, WHITE)
                for ((r, row) in code.withIndex()) for (col in row.indices) if (row[col] == '1')
                    s.block(left + (col + 4) * cell, up + (r + 4) * cell, left + (col + 5) * cell + 0.06f, up + (r + 5) * cell + 0.06f, BLACK)
                s.centre(words, cx, base(up + 96f, 10.5f, 1.3f), 10.5f, GREY)
            }
            s.y = bottom
        }
    }

    /**
     * Draws a paper into a PDF file among the app's papers. [long]: one page as long as the paper - it is drawn once on a
     * page that cannot run out, to learn its length, and then on a page of exactly that length.
     */
    private fun write(context: Context, name: String, long: Boolean, draw: (Sheet) -> Unit): File {
        val dir = File(context.cacheDir, "papers").apply { mkdirs() }
        val file = File(dir, name.replace(Regex("[^A-Za-z0-9._-]"), "_"))
        var pageH = H
        if (long) {
            val probe = PdfDocument()
            try {
                val sheet = Sheet(probe, 20000, breaks = false)
                draw(sheet)
                pageH = (sheet.y + TOP).toInt() + 1
                sheet.finish()
            } finally { probe.close() }
        }
        val doc = PdfDocument()
        try {
            val sheet = Sheet(doc, pageH, breaks = !long)
            draw(sheet)
            sheet.finish()
            FileOutputStream(file).use { doc.writeTo(it) }
        } finally { doc.close() }
        return file
    }

    /**
     * THE SAME PAPER AS A PICTURE (PNG), for where a picture serves better than a file to open - a chat, a status.
     * The PDF given - made on one long page for this ([invoice] and [statement] with long = true) - is read back and set,
     * at twice its size so that the small print stays sharp, on white: 1440 across, as the admin page's picture is.
     * A paper too long for a picture a phone can hold (more than 12,000 high) stays a PDF.
     */
    fun picture(pdf: File): File {
        val out = File(pdf.parentFile, pdf.nameWithoutExtension + ".png")
        val pages = ArrayList<Bitmap>()
        try {
            val fd = ParcelFileDescriptor.open(pdf, ParcelFileDescriptor.MODE_READ_ONLY)
            try {
                val reader = PdfRenderer(fd)
                try {
                    if (reader.pageCount > 6) throw IllegalStateException("too long for a picture")
                    for (i in 0 until reader.pageCount) {
                        val page = reader.openPage(i)
                        try {
                            if (page.height * 2 > 12000) throw IllegalStateException("too long for a picture")
                            val bmp = Bitmap.createBitmap(page.width * 2, page.height * 2, Bitmap.Config.ARGB_8888)
                            bmp.eraseColor(WHITE)
                            page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            pages.add(bmp)
                        } finally { page.close() }
                    }
                } finally { reader.close() }
            } finally { fd.close() }
            if (pages.isEmpty()) throw IllegalStateException("no page")
            // the last page, down to its last line that is not white - and a margin under it
            val last = pages[pages.size - 1]
            val row = IntArray(last.width)
            var used = last.height
            while (used > 1) {
                last.getPixels(row, 0, last.width, 0, used - 1, last.width, 1)
                if (row.any { it != WHITE }) break
                used--
            }
            val lastHeight = minOf(last.height, used + 72)
            val width = pages.maxOf { it.width }
            val height = pages.dropLast(1).sumOf { it.height } + lastHeight
            val whole = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            whole.eraseColor(WHITE)
            val canvas = Canvas(whole)
            var top = 0f
            for (p in pages) { canvas.drawBitmap(p, 0f, top, null); top += p.height }
            FileOutputStream(out).use { whole.compress(Bitmap.CompressFormat.PNG, 100, it) }
            whole.recycle()
        } finally { for (p in pages) p.recycle() }
        return out
    }

    /** What kind of file a paper is, by its name: a picture or a PDF. */
    fun kindOf(file: File): String = when {
        file.name.endsWith(".png", ignoreCase = true) -> "image/png"
        file.name.endsWith(".json", ignoreCase = true) -> "application/json"   // (one's own data, "Download my data")
        else -> "application/pdf"
    }

    /** Hands a paper to another app - WhatsApp, e-mail, a printer - without giving that app anything else of ours. */
    fun share(context: Context, file: File) {
        val uri: Uri = FileProvider.getUriForFile(context, context.packageName + ".storepapers", file)
        val send = Intent(Intent.ACTION_SEND).setType(kindOf(file)).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }

    /** Keeps bytes fetched from the server (a document of a complaint) as a file among the papers, to be opened or handed on. */
    fun keep(context: Context, name: String, bytes: ByteArray): File {
        val dir = File(context.cacheDir, "papers").apply { mkdirs() }
        val file = File(dir, name.replace(Regex("[^A-Za-z0-9._-]"), "_"))
        FileOutputStream(file).use { it.write(bytes) }
        return file
    }

    /** Opens a PDF in whatever on the phone reads them; if nothing does, offers to hand it to another app instead. */
    fun open(context: Context, file: File) {
        val uri: Uri = FileProvider.getUriForFile(context, context.packageName + ".storepapers", file)
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/pdf").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
        } catch (e: Exception) { share(context, file) }
    }

    /** Copies a paper to a place the person chose (the phone's "save as" screen gave [to]). */
    fun saveTo(context: Context, file: File, to: Uri) {
        context.contentResolver.openOutputStream(to)?.use { out -> file.inputStream().use { it.copyTo(out) } }
    }
}

/** The door through which another app is handed one of the shop's papers, and nothing else: only files in the app's "papers" cache. */
class PapersProvider : FileProvider()

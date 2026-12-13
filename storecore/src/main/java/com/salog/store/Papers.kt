package com.salog.store

import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream

/**
 * The shop's papers as PDF: an invoice with its receipts, and the statement of a trader's account.
 *
 * Drawn here, on the phone, with Android's own PDF writer - no library, and nothing sent anywhere
 * to be made. What is drawn is exactly what the server said (an [Invoice] or a [Statement]): this
 * file works nothing out about money. Every figure on the page was a figure in the answer.
 *
 * A4, in points (595 x 842). A long list of goods or of payments runs on to further pages.
 */
object Papers {
    private const val W = 595
    private const val H = 842
    private const val M = 42f          // margin
    private const val BRAND = 0xFF6D28D9.toInt()
    private const val INK = 0xFF14171A.toInt()
    private const val GREY = 0xFF657786.toInt()
    private const val LINE = 0xFFE5E7EB.toInt()

    /** One document being drawn: where the pen is, and a new page when it runs off the foot of this one. */
    private class Sheet(private val doc: PdfDocument, private val footer: String) {
        private var page: PdfDocument.Page? = null
        private var no = 0
        lateinit var c: Canvas
        var y = M
        private val p = Paint(Paint.ANTI_ALIAS_FLAG)

        init { next() }

        private fun next() {
            close()
            no++
            val pg = doc.startPage(PdfDocument.PageInfo.Builder(W, H, no).create())
            page = pg; c = pg.canvas; y = M
        }
        private fun close() {
            val pg = page ?: return
            // the foot of every page: the company's closing line, and which page this is
            style(8f, GREY, false)
            if (footer.isNotEmpty()) c.drawText(fit(footer, W - 2 * M - 60f), M, H - 24f, p)
            p.textAlign = Paint.Align.RIGHT; c.drawText("$no", W - M, H - 24f, p); p.textAlign = Paint.Align.LEFT
            doc.finishPage(pg); page = null
        }
        fun finish() = close()

        private fun style(size: Float, color: Int, bold: Boolean) { p.textSize = size; p.color = color; p.typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT; p.textAlign = Paint.Align.LEFT }
        /** [text] cut to what fits in [width], with "..." where it was cut. */
        private fun fit(text: String, width: Float): String {
            if (p.measureText(text) <= width) return text
            val n = p.breakText(text, true, width - p.measureText("..."), null)
            return text.take(n.coerceAtLeast(0)).trimEnd() + "..."
        }
        /** Room for [h] more points on this page, or a new page. */
        fun need(h: Float) { if (y + h > H - 44f) next() }
        fun gap(h: Float) { y += h }
        fun rule() { need(10f); p.color = LINE; p.strokeWidth = 1f; c.drawLine(M, y, W - M, y, p); y += 10f }
        /** A line of words on the left and, if given, words set against the right margin. */
        fun row(left: String, right: String = "", size: Float = 10f, bold: Boolean = false, color: Int = INK, rightColor: Int = color, lead: Float = size + 6f) {
            need(lead)
            y += size
            style(size, rightColor, bold)
            val rw = if (right.isEmpty()) 0f else p.measureText(right) + 12f
            if (right.isNotEmpty()) { p.textAlign = Paint.Align.RIGHT; c.drawText(right, W - M, y, p); p.textAlign = Paint.Align.LEFT }
            style(size, color, bold)
            if (left.isNotEmpty()) c.drawText(fit(left, W - 2 * M - rw), M, y, p)
            y += lead - size
        }
        /** Four columns: what, how many, each, and what it comes to - the lines of an invoice. */
        fun cols(a: String, b: String, c2: String, d: String, bold: Boolean = false, color: Int = INK) {
            need(18f)
            y += 10f
            style(9.5f, color, bold)
            c.drawText(fit(a, 250f), M, y, p)
            p.textAlign = Paint.Align.RIGHT
            c.drawText(b, M + 320f, y, p); c.drawText(c2, M + 410f, y, p); c.drawText(d, W - M, y, p)
            p.textAlign = Paint.Align.LEFT
            y += 8f
        }
        /** A filled band across the page with a word in it: the document's name. */
        fun band(text: String) {
            need(34f)
            p.color = BRAND; p.style = Paint.Style.FILL
            c.drawRect(M, y, W - M, y + 26f, p)
            style(13f, 0xFFFFFFFF.toInt(), true)
            c.drawText(text, M + 10f, y + 18f, p)
            y += 36f
        }
    }

    private fun head(s: Sheet, seller: Party) {
        s.row(seller.legalName.ifEmpty { seller.name.ifEmpty { "Salog Store" } }, size = 16f, bold = true, color = BRAND, lead = 22f)
        if (seller.legalName.isNotEmpty() && seller.name.isNotEmpty() && seller.name != seller.legalName) s.row(seller.name, size = 10f, color = GREY)
        if (seller.address.isNotEmpty()) s.row(seller.address, size = 9f, color = GREY, lead = 13f)
        val more = listOfNotNull(seller.phone.takeIf { it.isNotEmpty() }?.let { T.t("Tel: ", "Waya: ") + it }, seller.taxId.takeIf { it.isNotEmpty() }?.let { "TIN: $it" }).joinToString("   ")
        if (more.isNotEmpty()) s.row(more, size = 9f, color = GREY, lead = 13f)
        s.gap(10f)
    }

    private fun statusWord(status: String) = when (status) {
        "PAID" -> T.t("PAID", "AN BIYA"); "PART_PAID" -> T.t("PART PAID", "AN BIYA WANI SASHE"); "CANCELLED" -> T.t("CANCELLED", "AN SOKE"); else -> T.t("NOT YET PAID", "BA A BIYA BA")
    }
    private fun payWord(by: String) = if (by == "PAYSTACK") T.t("Paid in the app", "An biya a manhaja") else T.t("Paid to the shop", "An biya a shago")
    private fun deliveryWord(method: String) = when (method) {
        "PICKUP" -> T.t("Delivery (collected at the shop)", "Kawowa (an ɗauka a shago)"); "GIGL" -> T.t("Delivery (GIG Logistics)", "Kawowa (GIG Logistics)"); else -> T.t("Delivery", "Kawowa")
    }

    /** The invoice as a PDF file in the app's own cache, ready to share or to save. */
    fun invoice(context: Context, inv: Invoice): File = write(context, "${inv.number.ifEmpty { "invoice" }}.pdf", inv.footer) { s ->
        head(s, inv.seller)
        s.band(T.t("INVOICE", "TAKARDAR ODA"))
        s.row(T.t("Invoice no: ", "Lamba: ") + inv.number, statusWord(inv.status), size = 11f, bold = true,
            rightColor = when (inv.status) { "PAID" -> 0xFF15803D.toInt(); "CANCELLED" -> 0xFFDC2626.toInt(); else -> 0xFF92400E.toInt() })
        s.row(T.t("Date: ", "Rana: ") + dayText(inv.date), T.t("Order: ", "Oda: ") + inv.orderId, size = 9.5f, color = GREY)
        if (inv.dueAt > 0) s.row(T.t("To be paid by: ", "A biya kafin: ") + dayText(inv.dueAt), size = 9.5f, color = GREY)
        s.gap(8f)
        s.row(T.t("Billed to", "Zuwa ga"), size = 9f, color = GREY, lead = 13f)
        s.row(inv.buyer.shopName.ifEmpty { inv.buyer.name }, size = 11f, bold = true)
        if (inv.buyer.shopName.isNotEmpty() && inv.buyer.name.isNotEmpty() && inv.buyer.name != inv.buyer.shopName) s.row(inv.buyer.name, size = 9.5f, color = GREY, lead = 13f)
        if (inv.buyer.phone.isNotEmpty()) s.row(inv.buyer.phone, size = 9.5f, color = GREY, lead = 13f)
        if (inv.buyer.address.isNotEmpty()) s.row(inv.buyer.address, size = 9.5f, color = GREY, lead = 13f)
        s.gap(10f)
        s.cols(T.t("Goods", "Kaya"), T.t("Qty", "Adadi"), T.t("Each", "Kowanne"), T.t("Amount", "Kuɗi"), bold = true, color = GREY)
        s.rule()
        inv.lines.forEach { l -> s.cols(l.title, "${l.qty} ${unitWord(l.unit, l.qty)}", Pricing.naira(l.unitPriceKobo), Pricing.naira(l.lineKobo)) }
        s.rule()
        s.row(T.t("Goods", "Kaya"), Pricing.naira(inv.subtotalKobo))
        s.row(deliveryWord(inv.deliveryMethod), if (inv.deliveryKobo == 0L) T.t("None", "Babu") else Pricing.naira(inv.deliveryKobo))
        s.row(T.t("Total", "Jimilla"), Pricing.naira(inv.totalKobo), size = 12f, bold = true, lead = 20f)
        if (inv.status != "CANCELLED") {
            s.row(T.t("Paid", "An biya"), Pricing.naira(inv.paidKobo))
            s.row(T.t("Balance to pay", "Saura a biya"), Pricing.naira(inv.balanceKobo), size = 11f, bold = true, lead = 18f)
        } else s.row(T.t("This invoice was cancelled. Nothing is owed on it.", "An soke wannan takarda. Ba a bin komai a kanta."), color = 0xFFDC2626.toInt())
        if (inv.receipts.isNotEmpty()) {
            s.gap(12f)
            s.row(T.t("Receipts", "Rasit"), size = 11f, bold = true, lead = 18f)
            s.rule()
            inv.receipts.forEach { r -> s.row("${r.number}   ${dayText(r.at)}   ${payWord(r.by)}", Pricing.naira(r.amountKobo), size = 9.5f) }
        }
    }

    /** The statement of a trader's account as a PDF file. */
    fun statement(context: Context, st: Statement): File = write(context, "statement-${dayText(st.at).replace(' ', '-')}.pdf", "") { s ->
        head(s, st.seller)
        s.band(T.t("STATEMENT OF ACCOUNT", "BAYANIN ASUSU"))
        s.row(st.buyer.shopName, T.t("As at ", "Zuwa ") + dayText(st.at), size = 11f, bold = true)
        if (st.buyer.phone.isNotEmpty()) s.row(st.buyer.phone, size = 9.5f, color = GREY, lead = 13f)
        s.gap(8f)
        s.row(T.t("Owed now", "Ana bi yanzu"), Pricing.naira(st.owedKobo), size = 12f, bold = true, lead = 20f)
        if (st.limitKobo > 0) s.row(T.t("Credit limit", "Iyakar bashi"), Pricing.naira(st.limitKobo), color = GREY)
        s.gap(10f)
        s.cols(T.t("Date and document", "Rana da takarda"), T.t("Taken", "An ɗauka"), T.t("Paid", "An biya"), T.t("Owed after", "Saura"), bold = true, color = GREY)
        s.rule()
        if (st.rows.isEmpty()) s.row(T.t("Nothing has been taken on credit.", "Ba a ɗauki komai a bashi ba."), color = GREY)
        st.rows.forEach { r ->
            val taken = r.kind == "INVOICE"
            s.cols("${dayText(r.at)}   ${r.number}", if (taken) Pricing.naira(r.amountKobo) else "", if (taken) "" else Pricing.naira(r.amountKobo), Pricing.naira(r.balanceKobo))
        }
    }

    private fun write(context: Context, name: String, footer: String, draw: (Sheet) -> Unit): File {
        val dir = File(context.cacheDir, "papers").apply { mkdirs() }
        val file = File(dir, name.replace(Regex("[^A-Za-z0-9._-]"), "_"))
        val doc = PdfDocument()
        try {
            val sheet = Sheet(doc, footer)
            draw(sheet)
            sheet.finish()
            FileOutputStream(file).use { doc.writeTo(it) }
        } finally { doc.close() }
        return file
    }

    /** Hands a paper to another app - WhatsApp, e-mail, a printer - without giving that app anything else of ours. */
    fun share(context: Context, file: File) {
        val uri: Uri = FileProvider.getUriForFile(context, context.packageName + ".storepapers", file)
        val send = Intent(Intent.ACTION_SEND).setType("application/pdf").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }

    /** Copies a paper to a place the person chose (the phone's "save as" screen gave [to]). */
    fun saveTo(context: Context, file: File, to: Uri) {
        context.contentResolver.openOutputStream(to)?.use { out -> file.inputStream().use { it.copyTo(out) } }
    }
}

/** The door through which another app is handed one of the shop's papers, and nothing else: only files in the app's "papers" cache. */
class PapersProvider : FileProvider()

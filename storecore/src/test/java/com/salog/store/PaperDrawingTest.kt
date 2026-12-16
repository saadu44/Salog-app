package com.salog.store

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

// THE DRAWING OF A PAPER, LOOKED AT DOT BY DOT. The app draws its invoice itself (Papers.kt), with measures taken from
// the admin page's paper; nothing used to check that drawing but a person with a phone. Here the same drawing is made on
// a picture, for real (Robolectric's own graphics, not stand-ins), and the picture is examined: nothing may be drawn in
// the margins, nothing below the paper's end, and a part that is added must make the paper longer by exactly its height.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PaperDrawingTest {
    private val pageH = 2400
    private val seller = Party(name = "Salog Store", legalName = "Salog Technologies and Commerce Limited", address = "24 Wambai Road, Kano", taxId = "12345678-0001", phone = "08030000000",
        rcNo = "RC 0000000", state = "Kano", country = "Nigeria", email = "accounts@example.com", website = "https://example.com")
    private val buyer = Party(name = "Amina Bello", shopName = "Bello Stores", phone = "08031234567", address = "5 Market Road, Kano")
    private fun invoice(
        lines: List<InvoiceLine> = listOf(InvoiceLine("Rice 50kg", 10, "bag", 5000000, 50000000), InvoiceLine("Sugar 50kg", 2, "bag", 7800000, 15600000)),
        words: String = "", qr: List<String> = emptyList(), creditNotes: List<String> = emptyList(), returnedKobo: Long = 0, officer: String = "", buyer: Party = this.buyer,
    ) = Invoice(number = "INV-000012", orderId = "STO-MJ2K9X1-0A1B2C3D4E", date = 1765400000000L, status = "PAID", onCredit = false, dueAt = 0, seller = seller, buyer = buyer, lines = lines,
        subtotalKobo = 65600000, deliveryKobo = 0, deliveryMethod = "PICKUP", totalKobo = 65600000, paidKobo = 65600000, balanceKobo = 0,
        receipts = listOf(Receipt("RCT-000031", 1765500000000L, 65600000, "HAND", "TRANSFER", "GTB-778812")), footer = "Thank you for your order.",
        returnPolicy = "Goods may be returned within 7 days.", officer = officer, returnedKobo = returnedKobo, title = "SALES RECEIPT", words = words, qr = qr, creditNotes = creditNotes)

    private class Drawn(val bitmap: Bitmap, val end: Float) {
        private val px = IntArray(bitmap.width * bitmap.height).also { bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height) }
        /** How many dots in the columns [x0]..[x1] and rows [y0]..[y1] pass [test]. */
        fun count(x0: Int, x1: Int, y0: Int, y1: Int, test: (Int) -> Boolean): Int {
            var n = 0
            for (y in y0..minOf(y1, bitmap.height - 1)) for (x in x0..x1) if (test(px[y * bitmap.width + x])) n++
            return n
        }
        fun at(x: Int, y: Int) = px[y * bitmap.width + x]
    }
    private fun draw(inv: Invoice): Drawn {
        val bitmap = Bitmap.createBitmap(Papers.PAGE_W, pageH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        return Drawn(bitmap, Papers.drawOn(canvas, inv))
    }
    private val notWhite: (Int) -> Boolean = { it != Color.WHITE }
    /** Nothing in the side margins, nothing under the paper's end - and something on the paper. */
    private fun clean(d: Drawn, what: String) {
        val side = Papers.SIDE.toInt()
        assertTrue("$what: the paper ends on the page (${d.end})", d.end > 400f && d.end < pageH - 50f)
        assertEquals("$what: nothing in the left margin", 0, d.count(0, side - 2, 0, pageH - 1, notWhite))
        assertEquals("$what: nothing in the right margin", 0, d.count(Papers.PAGE_W - side + 2, Papers.PAGE_W - 1, 0, pageH - 1, notWhite))
        assertEquals("$what: nothing under the paper's end", 0, d.count(0, Papers.PAGE_W - 1, d.end.toInt() + 4, pageH - 1, notWhite))
        assertTrue("$what: the paper is drawn", d.count(side, Papers.PAGE_W - side, 0, d.end.toInt(), notWhite) > 5000)
    }

    @Test fun `the paper is drawn inside its margins, under the stripe of the brand's colour`() {
        val d = draw(invoice())
        clean(d, "an invoice")
        assertEquals("the stripe at the head", 0xFF6D28D9.toInt(), d.at(Papers.PAGE_W / 2, 31))
    }

    @Test fun `long words never leave the page - a long name, a long product, a long address`() {
        val long = "Extra Long Grain Parboiled Rice Premium Quality Export Grade Fifty Kilogram Bag With Free Measuring Cup Inside"
        val d = draw(invoice(lines = listOf(InvoiceLine(long, 1200, "carton", 999999900, 119999988000L)), officer = "A Very Long Name Of An Authorised Officer Of The Company Indeed And More",
            buyer = Party(name = "Alhaji Abdulrahman Muhammad Sani Abdullahi", shopName = "Alhaji Abdulrahman Muhammad Sani Abdullahi and Sons General Merchants Nigeria Limited", phone = "08031234567",
                address = "Shop 14, Line 3, Behind The Old Motor Park, Opposite The Central Mosque, Kantin Kwari Market, Fagge, Kano")))
        clean(d, "a paper of long words")
    }

    @Test fun `a part that is added makes the paper longer by exactly its height`() {
        val plain = draw(invoice()).end
        // the total in words: a small label and one line under it
        assertEquals("the amount in words", 18f + 19.5f + 18.75f, draw(invoice(words = "One naira only")).end - plain, 0.01f)
        // a product's name too long for its column goes on to a second line of the row - not cut short
        val longName = "Extra Long Grain Parboiled Rice Premium Quality Export Grade Fifty Kilogram Bag With Free Measuring Cup Inside"
        assertEquals("a second line in a row", 56.5f - 36.25f, draw(invoice(lines = listOf(InvoiceLine(longName, 10, "bag", 5000000, 50000000), InvoiceLine("Sugar 50kg", 2, "bag", 7800000, 15600000)))).end - plain, 0.01f)
        // in the sums: a name too long for the room the amount leaves goes on to more lines - whole lines, never cut
        val one = draw(invoice(returnedKobo = 5000000)).end
        val named = draw(invoice(returnedKobo = 5000000, creditNotes = listOf("CN-000001", "CN-000002", "CN-000003"))).end
        val more = (named - one) / 20.25f
        assertTrue("the credit notes' numbers take whole lines ($more)", more >= 0.99f && kotlin.math.abs(more - Math.round(more)) < 0.01f)
    }

    @Test fun `the code that leads to where the paper is checked is drawn in black, and only when there is one`() {
        val black: (Int) -> Boolean = { it == Color.BLACK }
        val without = draw(invoice())
        assertEquals("no code, no black", 0, without.count(0, Papers.PAGE_W - 1, 0, pageH - 1, black))
        // 25 rows of 25 dark squares: a filled square of 92 x 25/33 a side
        val with = draw(invoice(qr = List(25) { "1".repeat(25) }))
        clean(with, "a paper with its code")
        val side = 92f * 25f / 33f
        val dots = with.count(Papers.SUMS_X.toInt(), Papers.PAGE_W - 1, 0, pageH - 1, black)
        assertTrue("the code's squares ($dots)", dots > side * side * 0.92f && dots < side * side * 1.08f)
        assertEquals("the code is at the right", 0, with.count(0, Papers.SUMS_X.toInt() - 1, 0, pageH - 1, black))
        // a pattern that is not a square is not drawn
        assertEquals(0, draw(invoice(qr = List(25) { "1".repeat(24) })).count(0, Papers.PAGE_W - 1, 0, pageH - 1, black))
    }

    @Test fun `a credit note is drawn with the same drawing, in its own words`() {
        val note = Invoice(number = "CN-000001", orderId = "STO-MJ2K9X1-0A1B2C3D4E", date = 1765600000000L, status = "REFUND_DUE", onCredit = false, dueAt = 0, seller = seller, buyer = buyer,
            lines = listOf(InvoiceLine("Sugar 50kg", 1, "bag", 7800000, 7800000)), subtotalKobo = 7800000, deliveryKobo = 150000, deliveryMethod = "", totalKobo = 7950000, paidKobo = 0, balanceKobo = 0,
            receipts = emptyList(), footer = "Thank you.", title = "CREDIT NOTE", kind = "CREDIT_NOTE", words = "Seventy-nine thousand, five hundred naira only", against = "INV-000012", reason = "Wrong item sent",
            settled = listOf(Settled("To be refunded by the company", 7950000)))
        val d = draw(note)
        clean(d, "a credit note")
        // what became of the money is a line of the sums: one more of them makes the note longer by a line of the sums
        val two = draw(note.copy(settled = listOf(Settled("Taken off what is owed", 5000000), Settled("Refunded", 2950000))))
        assertEquals(26.25f, two.end - d.end, 0.01f)
        assertEquals("Refund due", Papers.stateWord("REFUND_DUE"))
        assertEquals(" (CN-000004, CN-000009)", Papers.notesOf(invoice(creditNotes = listOf("CN-000004", "CN-000009"))))
    }

    @Test fun `a credit note that cancels an invoice uses the names the server gives its lines - and a receipt says its own number`() {
        val cancel = Invoice(number = "CN-000002", orderId = "STO-MJ2K9X1-0A1B2C3D4E", date = 1765600000000L, status = "VOIDED", onCredit = false, dueAt = 0, seller = seller, buyer = buyer,
            lines = listOf(InvoiceLine("Sugar 50kg", 1, "bag", 7800000, 7800000)), subtotalKobo = 7800000, deliveryKobo = 150000, deliveryMethod = "PICKUP", totalKobo = 7950000, paidKobo = 0, balanceKobo = 0,
            receipts = emptyList(), footer = "", title = "CREDIT NOTE", kind = "CREDIT_NOTE", words = "Seventy-nine thousand, five hundred naira only", against = "INV-000012", reason = "Out of stock after all",
            settled = listOf(Settled("Amount paid, for the company to return", 7950000)), sumLabels = listOf("Goods", "Discount", "Delivery"), officer = "Amina Bello")
        clean(draw(cancel), "a credit note that cancels an invoice")
        assertEquals(listOf("Goods", "Discount", "Delivery"), cancel.noteLabels)
        assertEquals(listOf("Goods returned", "Deduction", "Delivery fee returned"), cancel.copy(sumLabels = listOf("only one")).noteLabels)
        assertEquals("Invoice cancelled", Papers.stateWord("VOIDED"))
        assertEquals("This invoice was cancelled. Nothing is owed on it.", Papers.cancelledWords(invoice()))
        assertEquals("This invoice was cancelled. Nothing is owed on it. Credit note: CN-000002.", Papers.cancelledWords(invoice(creditNotes = listOf("CN-000002"))))
        // the receipt's number is one more line among the paper's facts: drawn, and inside the page
        clean(draw(invoice().copy(receiptNo = "RCT-000031")), "a receipt with its number")
        // a cancelled invoice names the note that cancelled it, on one line, inside the page
        clean(draw(invoice(creditNotes = listOf("CN-000002")).copy(status = "CANCELLED")), "a cancelled invoice")
    }
}

package com.salog.store.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.salog.store.Api
import com.salog.store.ApiError
import com.salog.store.AppState
import com.salog.store.Invoice
import com.salog.store.Papers
import com.salog.store.Party
import com.salog.store.Pricing
import com.salog.store.Statement
import com.salog.store.DebtReceipt
import com.salog.store.DebtReceiptBrief
import com.salog.store.Screen
import com.salog.store.T
import com.salog.store.unitWord
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

// The shop's papers on the screen: an order's invoice with its receipts, and the statement of a
// trader's account. Each is what the server said, set out as the paper it becomes; the two buttons
// at the foot make the PDF (Papers.kt) and either hand it to another app or save it where the
// person chooses. Nothing about money is worked out here.

/** The company's name and address, as at the head of a paper. */
@Composable
private fun Letterhead(seller: Party) {
    Text(seller.legalName.ifEmpty { seller.name.ifEmpty { "Salog Store" } }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
    if (seller.legalName.isNotEmpty() && seller.name.isNotEmpty() && seller.name != seller.legalName) Text(seller.name, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    if (seller.address.isNotEmpty()) Text(seller.address, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    // every line is the company's own, from its settings; one it left empty is not shown
    val more = listOf(
        listOf(seller.state, seller.country).filter { it.isNotEmpty() }.joinToString(", "),
        listOfNotNull(seller.rcNo.takeIf { it.isNotEmpty() }?.let { "RC: $it" }, seller.taxId.takeIf { it.isNotEmpty() }?.let { "TIN: $it" }).joinToString("   "),
        listOfNotNull(seller.phone.takeIf { it.isNotEmpty() }?.let { "Tel: $it" }, seller.email.takeIf { it.isNotEmpty() }).joinToString("   "),
        seller.website,
    ).filter { it.isNotEmpty() }
    more.forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
}

/** The paper's name on a band of the brand's colour. */
@Composable
private fun Band(text: String) {
    Text(text, color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold,
        modifier = Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 10.dp).background(MaterialTheme.colorScheme.primary, RoundedCornerShape(8.dp)).padding(horizontal = 12.dp, vertical = 8.dp))
}

/**
 * "Save" and "Share" at the foot of a paper, and over them the choice of what it is saved or shared AS: a PDF (a file
 * to keep, to print) or a picture (seen at once in a chat). [make] draws the PDF; it is made only when one of the two is
 * pressed, and the picture is made from that PDF.
 */
@Composable
private fun PaperActions(name: String, make: (long: Boolean) -> File) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf<File?>(null) }
    var asPicture by remember { mutableStateOf(false) }
    // the phone's own "save as" screen: the person chooses where the file goes, and no permission is asked of them
    val saved: (android.net.Uri?) -> Unit = { to ->
        val file = pending
        pending = null
        if (to != null && file != null) scope.launch {
            said = try { withContext(Dispatchers.IO) { Papers.saveTo(context, file, to) }; T.t("Saved.", "An adana.") } catch (e: Exception) { T.t("It could not be saved there.", "Ba a iya adanawa a wurin ba.") }
        }
    }
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/pdf"), saved)
    val pictureSaver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("image/png"), saved)
    fun withFile(then: (File) -> Unit) {
        busy = true; said = ""
        scope.launch {
            val picture = asPicture
            // a picture is made of the paper on ONE long page (as the admin page's picture is); a PDF is on pages of a sheet's shape, to print
            try { then(withContext(Dispatchers.IO) { val pdf = make(picture); if (picture) Papers.picture(pdf) else pdf }) }
            catch (e: Exception) { said = if (picture) T.t("The picture could not be made. Choose PDF.", "Ba a iya yin hoton ba. Zaɓi PDF.") else T.t("The PDF could not be made.", "Ba a iya yin PDF ɗin ba.") }
            busy = false
        }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Column(Modifier.background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 12.dp)) {
        if (said.isNotEmpty()) Text(said, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 8.dp))
        // what it is saved or shared as: the person's choice
        Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(T.t("Format", "Tsari"), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.width(12.dp))
            FormatChoice("PDF", !asPicture) { asPicture = false }
            Spacer(Modifier.width(8.dp))
            FormatChoice(T.t("Picture", "Hoto"), asPicture) { asPicture = true }
        }
        Row {
            OutlinedButton(enabled = !busy, modifier = Modifier.weight(1f).height(50.dp), shape = RoundedCornerShape(12.dp), onClick = { withFile { file -> pending = file; try { if (file.name.endsWith(".png")) pictureSaver.launch(name.removeSuffix(".pdf") + ".png") else saver.launch(name) } catch (e: Exception) { said = T.t("This phone has nowhere to save it. Use Share.", "Wannan wayar ba ta da wurin adanawa. Yi amfani da Tura.") } } }) { Text(T.t("Save", "Adana")) }
            Spacer(Modifier.width(10.dp))
            Button(enabled = !busy, modifier = Modifier.weight(1f).height(50.dp), shape = RoundedCornerShape(12.dp), onClick = { withFile { file -> try { Papers.share(context, file) } catch (e: Exception) { said = T.t("No app on this phone can take it.", "Babu manhajar da za ta karɓa a wannan wayar.") } } }) { Text(T.t("Share", "Tura"), fontWeight = FontWeight.Bold) }
        }
    }
}

/** One of the two formats: filled in the brand's colour when it is the one chosen. */
@Composable
private fun FormatChoice(text: String, chosen: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(50)
    Text(text, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold,
        color = if (chosen) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.clip(shape).background(if (chosen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant, shape)
            .clickable(onClick = onClick).padding(horizontal = 18.dp, vertical = 9.dp))
}

private fun invoiceStatus(status: String) = when (status) {
    "PAID" -> "Amount paid"; "PART_PAID" -> "Part paid"; "CANCELLED" -> "Cancelled"; "CREDITED", "REFUNDED", "REFUNDING", "REFUND_DUE", "VOIDED" -> Papers.stateWord(status); else -> "Unpaid"
}

/**
 * The invoice of one order, with the receipts of what has been paid on it - or, with [returnId], the credit note of that
 * return (the paper for goods the shop took back): the same paper in other words.
 */
@Composable
fun InvoiceScreen(state: AppState, orderId: String, returnId: String = "", note: Boolean = returnId.isNotEmpty()) {
    val context = LocalContext.current
    var invoice by remember(orderId, returnId) { mutableStateOf<Invoice?>(null) }
    var error by remember(orderId, returnId) { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(orderId, returnId, attempt) {
        error = ""
        // [note] with no return: the credit note that cancels this (cancelled) order's invoice
        try { invoice = if (returnId.isNotEmpty()) Api.creditNote(returnId) else if (note) Api.cancelNote(orderId) else Api.invoice(orderId) } catch (e: ApiError) { error = e.message }
    }
    val inv = invoice
    Column(Modifier.fillMaxSize()) {
        Header(if (note) "Credit note" else T.t("Invoice", "Takardar oda"), onBack = { state.back() })
        when {
            inv == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            inv == null -> Loading()
            else -> {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
                    Card {
                        Letterhead(inv.seller)
                        Band(inv.title)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(inv.number, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                            // the same colours as an order's own label: green done, amber owing, red undone
                            StatusChip(invoiceStatus(inv.status), when (inv.status) { "PAID", "CREDITED", "REFUNDED" -> "DELIVERED"; "CANCELLED", "VOIDED" -> "CANCELLED"; else -> "AWAITING_PAYMENT" })
                        }
                        Text(Papers.day(inv.date) + " · " + inv.orderId, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (inv.receiptNo.isNotEmpty()) Text("Receipt no: " + inv.receiptNo, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (inv.isNote && inv.against.isNotEmpty()) Text("Against invoice: " + inv.against, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (inv.dueAt > 0) Text("Due date: " + Papers.day(inv.dueAt), style = MaterialTheme.typography.bodySmall, color = Color(0xFF92400E))
                        Spacer(Modifier.height(12.dp))
                        Text(if (inv.isNote) "Credited to" else "Billed to", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(inv.buyer.shopName.ifEmpty { inv.buyer.name }, style = MaterialTheme.typography.titleSmall)
                        listOf(inv.buyer.name.takeIf { it != inv.buyer.shopName } ?: "", inv.buyer.phone, inv.buyer.address).filter { it.isNotEmpty() }.forEach {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Spacer(Modifier.height(12.dp))
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        inv.lines.forEach { l ->
                            Row(Modifier.padding(vertical = 8.dp)) {
                                Column(Modifier.weight(1f)) {
                                    Text(l.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                                    Text("${l.qty} ${Papers.unit(l.unit, l.qty)} × ${Pricing.naira(l.unitPriceKobo)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Text(Pricing.naira(l.lineKobo), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                            }
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        }
                        Spacer(Modifier.height(6.dp))
                        if (inv.isNote) {
                            MoneyRow(inv.noteLabels[0], Pricing.naira(inv.subtotalKobo))
                            if (inv.discountKobo > 0) MoneyRow(inv.noteLabels[1], "-" + Pricing.naira(inv.discountKobo))
                            if (inv.deliveryKobo > 0) MoneyRow(inv.noteLabels[2], Pricing.naira(inv.deliveryKobo))
                            MoneyRow("Total credit", Pricing.naira(inv.totalKobo), strong = true)
                            inv.settled.forEach { MoneyRow(it.label, Pricing.naira(it.amountKobo)) }
                        } else {
                        MoneyRow("Subtotal", Pricing.naira(inv.subtotalKobo))
                        if (inv.discountKobo > 0) MoneyRow("Discount", "-" + Pricing.naira(inv.discountKobo))
                        if (inv.deliveryMethod != "COUNTER") MoneyRow("Delivery", if (inv.deliveryKobo == 0L) "Free" else Pricing.naira(inv.deliveryKobo))
                        MoneyRow("Total", Pricing.naira(inv.totalKobo), strong = true)
                        if (inv.vatKobo > 0) MoneyRow("Includes VAT", Pricing.naira(inv.vatKobo))
                        if (inv.status != "CANCELLED") {
                            if (inv.returnedKobo > 0) MoneyRow((if (inv.onCredit) "Goods returned" else "Refunded for goods returned") + Papers.notesOf(inv), Pricing.naira(inv.returnedKobo))
                            MoneyRow("Amount paid", Pricing.naira(inv.paidKobo))
                            MoneyRow("Balance due", Pricing.naira(inv.balanceKobo), strong = true)
                        } else Notice(Papers.cancelledWords(inv))
                        }
                        // the total again, in words - as the saved paper has it
                        if (inv.words.isNotEmpty()) {
                            Spacer(Modifier.height(8.dp))
                            Text("Amount in words", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(inv.words, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    if (inv.receipts.isNotEmpty()) {
                        Spacer(Modifier.height(12.dp))
                        Card {
                            Text("Payments received", style = MaterialTheme.typography.titleMedium)
                            inv.receipts.forEachIndexed { i, r ->
                                if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                Row(Modifier.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(r.number, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                                        Text(Papers.day(r.at) + " · " + Papers.paidHow(r),
                                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                    Text(Pricing.naira(r.amountKobo), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.tertiary)
                                }
                            }
                        }
                    }
                    listOf("Reason for credit" to inv.reason, "How to pay" to inv.payInstructions, "Returns and refunds" to inv.returnPolicy, "Authorised by" to inv.officer).filter { it.second.isNotEmpty() }.forEach { (label, words) ->
                        Spacer(Modifier.height(12.dp))
                        Card {
                            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(words, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    // the foot of the paper, as it will be saved: the company's seal, and the code that leads to where the paper can be checked
                    val code = inv.qr.takeIf { rows -> rows.size >= 21 && rows.all { it.length == rows.size } }
                    if (inv.seller.seal.isNotEmpty() || code != null) Row(Modifier.fillMaxWidth().padding(top = 14.dp, start = 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (inv.seller.seal.isNotEmpty()) AsyncImage(model = inv.seller.seal, contentDescription = "Company seal", contentScale = ContentScale.Fit, modifier = Modifier.size(84.dp).background(Color.White))
                        Spacer(Modifier.weight(1f))
                        if (code != null) Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Canvas(Modifier.size(96.dp).background(Color.White)) {
                                val cell = size.width / (code.size + 8)
                                for ((r, row) in code.withIndex()) for (c in row.indices) if (row[c] == '1')
                                    drawRect(Color.Black, topLeft = Offset((c + 4) * cell, (r + 4) * cell), size = Size(cell + 0.5f, cell + 0.5f))
                            }
                            Text("Scan to check this paper", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                        }
                    }
                    if (inv.footer.isNotEmpty()) Text(inv.footer, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 12.dp, start = 4.dp))
                    Spacer(Modifier.height(12.dp))
                }
                PaperActions("${inv.number}.pdf") { long -> Papers.invoice(context, inv, long) }
            }
        }
    }
}

/** A trader's account with the shop: every invoice taken on credit and every payment, with what was owed after each. */
@Composable
fun StatementScreen(state: AppState) {
    val context = LocalContext.current
    var statement by remember { mutableStateOf<Statement?>(null) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) {
        error = ""
        try { statement = Api.statement() } catch (e: ApiError) { error = e.message }
    }
    val st = statement
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Credit statement", "Bayanin bashi"), onBack = { state.back() })
        when {
            st == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            st == null -> Loading()
            else -> {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
                    Card {
                        Letterhead(st.seller)
                        Band("STATEMENT OF ACCOUNT")
                        Text(st.buyer.shopName, style = MaterialTheme.typography.titleSmall)
                        Text("As at " + Papers.day(st.at), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Spacer(Modifier.height(10.dp))
                        MoneyRow("Amount owed", Pricing.naira(st.owedKobo), strong = true)
                        if (st.limitKobo > 0) MoneyRow("Credit limit", Pricing.naira(st.limitKobo))
                    }
                    Spacer(Modifier.height(12.dp))
                    Card {
                        if (st.rows.isEmpty()) Text("Nothing has been taken on credit.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                        st.rows.forEachIndexed { i, r ->
                            if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            val taken = r.kind == "INVOICE"
                            Row(Modifier.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text((if (taken) "Invoice · " else if (r.kind == "RETURN") "Goods returned · " else "Payment · ") + r.number, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                                    Text(Papers.day(r.at) + " · " + "balance: " + Pricing.naira(r.balanceKobo), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Text((if (taken) "+" else "−") + Pricing.naira(r.amountKobo), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold,
                                    color = if (taken) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.tertiary)
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                }
                PaperActions("statement.pdf") { long -> Papers.statement(context, st, long) }
            }
        }
    }
}

/**
 * The receipt of ONE payment towards everything owed: every order owed then, what each owed before, what the payment put
 * on it and what is left, with the totals - one paper, one number. Save or share it as a PDF or a picture.
 */
@Composable
fun DebtReceiptScreen(state: AppState, id: String) {
    val context = LocalContext.current
    var receipt by remember(id) { mutableStateOf<DebtReceipt?>(null) }
    var error by remember(id) { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(id, attempt) {
        error = ""
        try { receipt = Api.debtReceipt(id) } catch (e: ApiError) { error = e.message }
    }
    val r = receipt
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Receipt", "Rasit"), onBack = { state.back() })
        when {
            r == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            r == null -> Loading()
            else -> {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
                    Card {
                        Letterhead(r.seller)
                        Band("PAYMENT RECEIPT")
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(r.number.ifEmpty { "-" }, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                            StatusChip("Payment received", "DELIVERED")
                        }
                        Text(Papers.day(r.date) + " · " + Papers.debtHow(r) + (if (r.by != "PAYSTACK" && r.reference.isNotEmpty()) " · Ref " + r.reference else "") + (if (r.receivedBy.isNotEmpty()) " · Received by " + r.receivedBy else ""),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Spacer(Modifier.height(12.dp))
                        Text("Received from", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(r.buyer.shopName.ifEmpty { r.buyer.name }, style = MaterialTheme.typography.titleSmall)
                        listOf(r.buyer.name.takeIf { it != r.buyer.shopName } ?: "", r.buyer.phone).filter { it.isNotEmpty() }.forEach {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Spacer(Modifier.height(12.dp))
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        // each order owed then: what it owed, what this payment put on it, what is left
                        r.rows.forEach { x ->
                            Column(Modifier.padding(vertical = 8.dp)) {
                                Text(x.goods.joinToString(", ") { "${it.qty} ${Papers.unit(it.unit, it.qty)} ${it.title}" }, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                                Text(x.invoiceNo.ifEmpty { x.orderId }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Row(Modifier.padding(top = 4.dp)) {
                                    Text("Owed " + Pricing.naira(x.beforeKobo), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Text(if (x.paidKobo > 0) "Paid " + Pricing.naira(x.paidKobo) else "Not paid now", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                                    Text(if (x.afterKobo > 0) "Left " + Pricing.naira(x.afterKobo) else "Paid off", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold,
                                        color = if (x.afterKobo > 0) MaterialTheme.colorScheme.onSurface else Color(0xFF15803D))
                                }
                            }
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        }
                        Spacer(Modifier.height(10.dp))
                        MoneyRow("Owed before this payment", Pricing.naira(r.beforeKobo))
                        MoneyRow("Amount paid", Pricing.naira(r.amountKobo), strong = true)
                        MoneyRow("Still owed", Pricing.naira(r.afterKobo), strong = true)
                        if (r.returnKobo > 0) MoneyRow("Paid beyond what was owed: being returned", Pricing.naira(r.returnKobo))
                        if (r.words.isNotEmpty()) Text(r.words, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
                    }
                    Spacer(Modifier.height(12.dp))
                }
                PaperActions("${r.number.ifEmpty { "receipt" }}.pdf") { long -> Papers.debtReceipt(context, r, long) }
            }
        }
    }
}

/** My receipts of payments towards everything owed, newest first. */
@Composable
fun DebtReceiptsScreen(state: AppState) {
    var list by remember { mutableStateOf<List<DebtReceiptBrief>?>(null) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) {
        error = ""
        try { list = Api.debtReceipts() } catch (e: ApiError) { error = e.message }
    }
    val l = list
    Column(Modifier.fillMaxSize()) {
        Header(T.t("My payments", "Biyan da na yi"), onBack = { state.back() })
        when {
            l == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            l == null -> Loading()
            l.isEmpty() -> Empty(T.t("No payments towards your debt yet.", "Babu biyan bashi tukuna."))
            else -> Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
                l.forEach { x ->
                    Card(onClick = { state.open(Screen.DebtReceiptPage(x.id)) }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconChip(Icons.Filled.CheckCircle, size = 40.dp)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(Pricing.naira(x.amountKobo), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                Text(Papers.day(x.at) + " · " + (if (x.by == "HAND") T.t("at the shop", "a shago") else "Paystack") + (if (x.number.isNotEmpty()) " · " + x.number else ""),
                                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Text(T.t("Receipt", "Rasit"), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                }
            }
        }
    }
}

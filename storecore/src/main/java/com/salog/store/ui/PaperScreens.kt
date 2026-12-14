package com.salog.store.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.salog.store.Api
import com.salog.store.ApiError
import com.salog.store.AppState
import com.salog.store.Invoice
import com.salog.store.Papers
import com.salog.store.Party
import com.salog.store.Pricing
import com.salog.store.Statement
import com.salog.store.T
import com.salog.store.dayText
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

/** "Save PDF" and "Share" at the foot of a paper. [make] draws the PDF; it is made only when one of the two is pressed. */
@Composable
private fun PaperActions(name: String, make: () -> File) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf<File?>(null) }
    // the phone's own "save as" screen: the person chooses where the file goes, and no permission is asked of them
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/pdf")) { to ->
        val file = pending
        pending = null
        if (to != null && file != null) scope.launch {
            said = try { withContext(Dispatchers.IO) { Papers.saveTo(context, file, to) }; T.t("Saved.", "An adana.") } catch (e: Exception) { T.t("It could not be saved there.", "Ba a iya adanawa a wurin ba.") }
        }
    }
    fun withFile(then: (File) -> Unit) {
        busy = true; said = ""
        scope.launch {
            try { then(withContext(Dispatchers.IO) { make() }) } catch (e: Exception) { said = T.t("The PDF could not be made.", "Ba a iya yin PDF ɗin ba.") }
            busy = false
        }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Column(Modifier.background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 12.dp)) {
        if (said.isNotEmpty()) Text(said, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 8.dp))
        Row {
            OutlinedButton(enabled = !busy, modifier = Modifier.weight(1f).height(50.dp), shape = RoundedCornerShape(12.dp), onClick = { withFile { file -> pending = file; try { saver.launch(name) } catch (e: Exception) { said = T.t("This phone has nowhere to save it. Use Share.", "Wannan wayar ba ta da wurin adanawa. Yi amfani da Tura.") } } }) { Text(T.t("Save PDF", "Adana PDF")) }
            Spacer(Modifier.width(10.dp))
            Button(enabled = !busy, modifier = Modifier.weight(1f).height(50.dp), shape = RoundedCornerShape(12.dp), onClick = { withFile { file -> try { Papers.share(context, file) } catch (e: Exception) { said = T.t("No app on this phone can take it.", "Babu manhajar da za ta karɓa a wannan wayar.") } } }) { Text(T.t("Share", "Tura"), fontWeight = FontWeight.Bold) }
        }
    }
}

private fun invoiceStatus(status: String) = when (status) {
    "PAID" -> "Amount paid"; "PART_PAID" -> "Part paid"; "CANCELLED" -> "Cancelled"; else -> "Unpaid"
}

/** The invoice of one order, with the receipts of what has been paid on it. */
@Composable
fun InvoiceScreen(state: AppState, orderId: String) {
    val context = LocalContext.current
    var invoice by remember(orderId) { mutableStateOf<Invoice?>(null) }
    var error by remember(orderId) { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(orderId, attempt) {
        error = ""
        try { invoice = Api.invoice(orderId) } catch (e: ApiError) { error = e.message }
    }
    val inv = invoice
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Invoice", "Takardar oda"), onBack = { state.back() })
        when {
            inv == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            inv == null -> Loading()
            else -> {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
                    Card {
                        Letterhead(inv.seller)
                        Band("INVOICE")
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(inv.number, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                            // the same colours as an order's own label: green done, amber owing, red undone
                            StatusChip(invoiceStatus(inv.status), when (inv.status) { "PAID" -> "DELIVERED"; "CANCELLED" -> "CANCELLED"; else -> "AWAITING_PAYMENT" })
                        }
                        Text(dayText(inv.date) + " · " + inv.orderId, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (inv.dueAt > 0) Text("Due date: " + dayText(inv.dueAt), style = MaterialTheme.typography.bodySmall, color = Color(0xFF92400E))
                        Spacer(Modifier.height(12.dp))
                        Text("Billed to", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
                        MoneyRow("Subtotal", Pricing.naira(inv.subtotalKobo))
                        if (inv.discountKobo > 0) MoneyRow("Discount", "-" + Pricing.naira(inv.discountKobo))
                        MoneyRow("Delivery", if (inv.deliveryKobo == 0L) "Free" else Pricing.naira(inv.deliveryKobo))
                        MoneyRow("Total", Pricing.naira(inv.totalKobo), strong = true)
                        if (inv.vatKobo > 0) MoneyRow("Includes VAT", Pricing.naira(inv.vatKobo))
                        if (inv.status != "CANCELLED") {
                            if (inv.returnedKobo > 0) MoneyRow(if (inv.onCredit) "Goods returned" else "Refunded for goods returned", Pricing.naira(inv.returnedKobo))
                            MoneyRow("Amount paid", Pricing.naira(inv.paidKobo))
                            MoneyRow("Balance due", Pricing.naira(inv.balanceKobo), strong = true)
                        } else Notice("This invoice was cancelled. Nothing is owed on it.")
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
                                        Text(dayText(r.at) + " · " + Papers.paidHow(r),
                                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                    Text(Pricing.naira(r.amountKobo), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.tertiary)
                                }
                            }
                        }
                    }
                    listOf("How to pay" to inv.payInstructions, "Returns and refunds" to inv.returnPolicy, "Authorised by" to inv.officer).filter { it.second.isNotEmpty() }.forEach { (label, words) ->
                        Spacer(Modifier.height(12.dp))
                        Card {
                            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(words, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    if (inv.footer.isNotEmpty()) Text(inv.footer, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 12.dp, start = 4.dp))
                    Spacer(Modifier.height(12.dp))
                }
                PaperActions("${inv.number}.pdf") { Papers.invoice(context, inv) }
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
                        Text("As at " + dayText(st.at), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
                                    Text(dayText(r.at) + " · " + "balance: " + Pricing.naira(r.balanceKobo), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Text((if (taken) "+" else "−") + Pricing.naira(r.amountKobo), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold,
                                    color = if (taken) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.tertiary)
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                }
                PaperActions("statement.pdf") { Papers.statement(context, st) }
            }
        }
    }
}

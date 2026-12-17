package com.salog.store.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.salog.store.Api
import com.salog.store.ApiError
import com.salog.store.AppState
import com.salog.store.Delivery
import com.salog.store.Me
import com.salog.store.Pricing
import com.salog.store.Quote
import com.salog.store.ShopConfig
import com.salog.store.Station
import com.salog.store.T
import com.salog.store.openPayment
import com.salog.store.unitWord
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A choice in a list: the whole box is the button, and the one chosen is drawn round in the brand's colour. */
@Composable
private fun Choice(selected: Boolean, title: String, detail: String = "", onClick: () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Row(Modifier.fillMaxWidth().padding(top = 8.dp).clip(shape)
        .background(if (selected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f) else MaterialTheme.colorScheme.surface)
        .border(if (selected) 2.dp else 1.dp, if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, shape)
        .clickable(onClick = onClick).padding(start = 2.dp, end = 12.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = selected, onClick = onClick)
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
            if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** Picks one thing from a long list by typing a few letters of it. */
@Composable
private fun <X> PickDialog(title: String, all: List<X>, label: (X) -> String, onPick: (X) -> Unit, onClose: () -> Unit) {
    var typed by remember { mutableStateOf("") }
    val shown = remember(typed, all) { all.filter { label(it).contains(typed.trim(), ignoreCase = true) }.take(200) }
    AlertDialog(onDismissRequest = onClose, confirmButton = { TextButton(onClick = onClose) { Text(T.t("Close", "Rufe")) } }, title = { Text(title) }, text = {
        Column {
            OutlinedTextField(typed, { typed = it }, singleLine = true, modifier = Modifier.fillMaxWidth(), placeholder = { Text(T.t("Type to search", "Rubuta don nema")) })
            LazyColumn(Modifier.heightIn(max = 320.dp)) {
                items(shown) { x -> Text(label(x), Modifier.fillMaxWidth().clickable { onPick(x) }.padding(vertical = 14.dp)) }
            }
        }
    })
}

/** Checkout in three plain parts on one page: who, how it reaches them, how it is paid for. */
@Composable
fun CheckoutScreen(state: AppState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val lines = state.basket.lines
    // The form opens at once on what was last seen of the shop and of oneself, and both are fetched
    // again behind it. What is shown decides nothing: the server prices the order and makes it.
    var config by remember { mutableStateOf(Api.configSeen()) }
    var me by remember { mutableStateOf(Api.meSeen()) }
    var loadError by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }

    var name by remember { mutableStateOf(me?.profile?.shopName ?: "") }
    var phone by remember { mutableStateOf(me?.profile?.phone ?: "") }
    var delivery by remember { mutableStateOf(Delivery()) }
    var onCredit by remember { mutableStateOf(false) }
    var quote by remember { mutableStateOf<Quote?>(null) }
    // a discount code: what is being typed, and what was last sent to be priced (the server decides what it takes off)
    var code by remember { mutableStateOf("") }
    var codeSent by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    // ONE KEY FOR ONE ORDER. Pressing again after an answer that never came (no signal, a server slow to wake) sends the
    // same key, and the server gives back the order it already made instead of making a second one. A different order
    // (other goods, another total, credit or not) is a new key.
    val tryKey = remember(quote?.totalKobo, onCredit, delivery, codeSent, lines.map { it.productId to it.qty }) { java.util.UUID.randomUUID().toString().replace("-", "") }
    var stations by remember { mutableStateOf<List<Station>>(emptyList()) }
    var pickState by remember { mutableStateOf(false) }
    var pickStation by remember { mutableStateOf(false) }

    LaunchedEffect(attempt) {
        loadError = ""
        try {
            // asked side by side: one wait, not two
            val (c, m) = coroutineScope { val shop = async { Api.config() }; val self = async { Api.me() }; shop.await() to self.await() }
            config = c; me = m
            if (name.isEmpty()) name = m.profile.shopName
            if (phone.isEmpty()) phone = m.profile.phone
            if (delivery.method.isEmpty() && c.methods.size == 1) delivery = delivery.copy(method = c.methods[0])
        } catch (e: ApiError) { if (config == null || me == null) loadError = e.message }
    }
    // the list of GIG Logistics branches is long and only needed by those who choose it
    LaunchedEffect(delivery.method) {
        if (delivery.method == "GIGL" && stations.isEmpty()) try { stations = Api.stations() } catch (e: ApiError) { message = e.message }
    }
    // whatever is changed, the price shown before is no longer the price: it must be asked for again
    fun changed(d: Delivery) { delivery = d; quote = null; message = "" }
    // What is still missing before a price can be asked for, in the words the button then shows; "" when nothing is.
    val missing = when {
        delivery.method.isEmpty() -> T.t("Choose how you receive it", "Zaɓi yadda za ka karɓa")
        delivery.method == "PICKUP" -> ""
        delivery.state.isEmpty() -> T.t("Choose your state", "Zaɓi jiharka")
        delivery.method == "GIGL" && !delivery.giglHome && delivery.giglStationId.isEmpty() -> T.t("Choose a GIG branch", "Zaɓi ofishin GIG")
        (delivery.method == "COMPANY" || delivery.giglHome) && delivery.address.trim().length < 5 -> T.t("Write your address", "Rubuta adireshinka")
        else -> ""
    }
    // The total works itself out: as soon as there is enough to price, a moment after the last change,
    // the server is asked. (Until 11 December 2026 the person had to press "See the total", and could
    // press it with nothing chosen - and was shown "Delivery: Free" beside an error.)
    var quoting by remember { mutableStateOf(false) }
    var asks by remember { mutableIntStateOf(0) }
    LaunchedEffect(delivery, lines, missing, asks, config == null, codeSent) {
        if (missing.isNotEmpty() || lines.isEmpty() || config == null) { quoting = false; return@LaunchedEffect }
        delay(350)   // long enough that a price is not asked for on every letter of an address
        quoting = true
        try { quote = Api.quote(lines, delivery, codeSent) } catch (e: ApiError) { message = e.message } finally { quoting = false }
    }

    val c = config
    val m = me
    Column(Modifier.fillMaxSize().imePadding()) {
        Header(T.t("Checkout", "Kammala oda"), onBack = { state.back() })
        if (c == null || m == null) { if (loadError.isNotEmpty()) Failed(loadError) { attempt++ } else Loading() }
        else if (lines.isEmpty()) Empty(T.t("Your basket is empty.", "Kwandonka babu komai."))
        else {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 10.dp)) {
                // A closed shop says so in plain words, with the company's own note after them - at the top
                // and again beside the button. (11 December 2026: a note that read "Salog" was shown by
                // itself under the total, and the button said "Try again".)
                val closedWords = T.t("The shop is not taking orders right now.", "Shagon ba ya karɓar oda a yanzu.") + if (c.closedNote.isNotEmpty()) " " + c.closedNote else ""
                if (!c.open) Notice(closedWords)
                Section(T.t("1. Who is ordering", "1. Mai oda")) {
                OutlinedTextField(name, { name = it }, label = { Text(T.t("Name or shop name", "Suna ko sunan shago")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 6.dp))
                OutlinedTextField(phone, { phone = it }, label = { Text(T.t("Phone number", "Lambar waya")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))
                }

                Section(T.t("2. How you receive it", "2. Yadda za ka karɓa")) {
                if (c.methods.isEmpty()) Text(T.t("The shop has not set up delivery yet. Please check back later.", "Shagon bai shirya hanyar kawowa ba tukuna. Ka dawo anjima."), color = MaterialTheme.colorScheme.error)
                if ("PICKUP" in c.methods) Choice(delivery.method == "PICKUP", T.t("I will collect it", "Zan zo in ɗauka"), listOf(c.pickupAddress, c.pickupNote).filter { it.isNotEmpty() }.joinToString(" · ")) { changed(Delivery(method = "PICKUP")) }
                if ("COMPANY" in c.methods) Choice(delivery.method == "COMPANY", T.t("The shop delivers to me", "Shago ya kawo min"), c.companyNote) { changed(Delivery(method = "COMPANY", state = m.profile.state)) }
                if ("GIGL" in c.methods) Choice(delivery.method == "GIGL", "GIG Logistics", T.t("Priced by GIG for your order", "GIG ne zai faɗi kuɗin odarka")) { changed(Delivery(method = "GIGL")) }

                // what belongs to the way chosen sits under it, set in: it is part of that choice, not another one beside it
                if (delivery.method == "COMPANY") Column(Modifier.padding(start = 12.dp, top = 4.dp)) {
                    OutlinedButton(onClick = { pickState = true }, modifier = Modifier.fillMaxWidth().padding(top = 6.dp)) { Text(delivery.state.ifEmpty { T.t("Choose your state", "Zaɓi jiharka") }) }
                    OutlinedTextField(delivery.city, { changed(delivery.copy(city = it)) }, label = { Text(T.t("Town", "Gari")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                    OutlinedTextField(delivery.address, { changed(delivery.copy(address = it)) }, label = { Text(T.t("Address to deliver to", "Adireshin da za a kai")) }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                }
                if (delivery.method == "GIGL") Column(Modifier.padding(start = 12.dp, top = 4.dp).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(horizontal = 8.dp, vertical = 8.dp)) {
                    Choice(!delivery.giglHome, T.t("I collect from a GIG branch", "Zan ɗauka a ofishin GIG")) { changed(delivery.copy(giglHome = false, address = "")) }
                    Choice(delivery.giglHome, T.t("GIG brings it to my address", "GIG ya kawo adireshina")) { changed(delivery.copy(giglHome = true, giglStationId = "", giglStationName = "")) }
                    OutlinedButton(onClick = { pickState = true }, modifier = Modifier.fillMaxWidth().padding(top = 6.dp)) { Text(delivery.state.ifEmpty { T.t("Choose your state", "Zaɓi jiharka") }) }
                    if (delivery.giglHome) OutlinedTextField(delivery.address, { changed(delivery.copy(address = it)) }, label = { Text(T.t("Your address", "Adireshinka")) }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                    else OutlinedButton(enabled = delivery.state.isNotEmpty(), onClick = { pickStation = true }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) { Text(delivery.giglStationName.ifEmpty { T.t("Choose a GIG branch", "Zaɓi ofishin GIG") }) }
                }
                }

                Section(T.t("3. How you pay", "3. Yadda za ka biya")) {
                Choice(!onCredit, T.t("Pay now", "Biya yanzu"), T.t("Card, bank transfer or USSD, through Paystack", "Kati, transfer ko USSD, ta Paystack")) { onCredit = false }
                // credit is neither offered nor mentioned inside Salog: there, an order is paid for when it is made.
                // And in the shop's own app it is not mentioned HERE to anyone the company has not allowed it to: only a
                // trader with credit sees that there is such a way to pay. (Asking for it is on the account page.)
                val creditHere = c.credit && state.options.offerCredit
                val canCredit = creditHere && m.credit.state == "APPROVED"
                if (canCredit) Choice(onCredit, T.t("On credit", "Bashi"), T.t("You can take up to ${Pricing.naira(m.credit.availableKobo)} more. Pay within ${m.credit.termDays} days, in parts if you like.",
                    "Za ka iya ɗaukar har ${Pricing.naira(m.credit.availableKobo)}. Ka biya cikin kwana ${m.credit.termDays}, ko kaɗan-kaɗan.")) { onCredit = true }
                }

                Section(T.t("4. Your order", "4. Odarka")) {
                val q = quote
                // a price for delivery is shown only once there is one: with nothing chosen, or with something
                // wrong, "Free" would be a promise nobody made
                val priced = q != null && q.problems.isEmpty()
                if (q == null) lines.forEach { l -> MoneyRow("${l.qty} ${unitWord(l.unit, l.qty)} × ${l.title}", Pricing.naira(Pricing.lineTotal(l))) }
                else q.lines.filter { !it.gone }.forEach { l -> MoneyRow("${l.qty} ${unitWord(l.unit, l.qty)} × ${l.title}", Pricing.naira(l.lineKobo)) }
                MoneyRow(T.t("Delivery", "Kawowa"), when {
                    delivery.method == "PICKUP" -> T.t("You collect it", "Za ka ɗauka")
                    q != null && priced -> if (q.deliveryKobo == 0L) T.t("Free", "Kyauta") else Pricing.naira(q.deliveryKobo)
                    quoting -> T.t("Working it out...", "Ana lissafi...")
                    else -> "—"
                })
                if (q != null && q.discountKobo > 0) MoneyRow(T.t("Discount", "Rangwame") + " (${q.coupon})", "−" + Pricing.naira(q.discountKobo))
                HorizontalDivider(Modifier.padding(vertical = 6.dp))
                MoneyRow(T.t("Total", "Jimilla"), if (q != null && priced) Pricing.naira(q.totalKobo) else "—", strong = true)
                // a discount code, if the buyer has one: sent to be priced, and what the server says of it shown
                Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(value = code, onValueChange = { if (it.length <= 20) code = it.uppercase().filter { ch -> ch.isLetterOrDigit() } }, singleLine = true, modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(12.dp), label = { Text(T.t("Discount code", "Lambar rangwame")) })
                    TextButton(enabled = code != codeSent, onClick = { codeSent = code }) { Text(if (code.isEmpty() && codeSent.isNotEmpty()) T.t("Remove", "Cire") else T.t("Apply", "Yi amfani")) }
                }
                if (q != null && codeSent.isNotEmpty() && q.couponProblem.isNotEmpty()) Text(q.couponProblem, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 4.dp))
                }
                if (!c.open) Notice(closedWords)
                // (what the server says about a closed shop is the same thing again: said once, above)
                quote?.problems?.filter { c.open || (it != c.closedNote && !it.startsWith("The shop is not taking orders") && !it.startsWith("Shagon ba ya karɓar oda")) }?.forEach { Notice(it) }
                if (message.isNotEmpty()) Notice(message)
                Spacer(Modifier.height(16.dp))
            }
            HorizontalDivider()
            val q = quote
            Column(Modifier.background(MaterialTheme.colorScheme.surface).padding(horizontal = 14.dp, vertical = 10.dp)) {
                // the one figure, beside the one button, wherever the page has been scrolled to
                if (q != null && q.problems.isEmpty()) Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(T.t("Total to pay", "Jimillar da za a biya"), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                    Text(Pricing.naira(q.totalKobo), style = MaterialTheme.typography.titleLarge)
                }
                // until there is a price, the button says what is still needed; if the price could not be had, it asks again
                if (q == null || q.problems.isNotEmpty()) Button(enabled = !quoting && missing.isEmpty() && c.open, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp), onClick = { message = ""; quote = null; asks++ }) {
                    Text(when { !c.open -> T.t("The shop is closed", "An rufe shagon"); missing.isNotEmpty() -> missing; quoting || (q == null && message.isEmpty()) -> T.t("Working it out...", "Ana lissafi..."); else -> T.t("Try again", "Sake gwadawa") })
                }
                else Button(enabled = !busy && c.open, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp), onClick = {
                    if (name.trim().length < 2) { message = T.t("Write your name.", "Rubuta sunanka."); return@Button }
                    if (phone.filter { it.isDigit() }.length < 10) { message = T.t("Write a phone number we can reach you on.", "Rubuta lambar wayar da za a same ka."); return@Button }
                    busy = true; message = ""
                    scope.launch {
                        try {
                            val started = Api.checkout(lines, delivery, name.trim(), phone.trim(), q.totalKobo, onCredit, q.coupon, tryKey)
                            state.basket.clear()
                            if (!started.onCredit && started.payUrl.isNotEmpty()) openPayment(context, started.payUrl)
                            state.finishCheckout(started.orderId)
                        } catch (e: ApiError) {
                            // the price moved, or something sold out, between seeing the total and pressing: show the new one
                            val fresh = Api.quoteIn(e)
                            if (fresh != null) quote = fresh
                            message = when {
                                e.status == 409 && fresh != null -> T.t("The price has changed. Check the new total, then confirm again.", "Farashi ya canza. Duba sabuwar jimilla, sannan ka sake tabbatarwa.")
                                // no answer: the order may have been made all the same - pressing again is safe (the same key), it is never made twice
                                e.status == 0 -> T.t("No answer from the shop. Press again: if your order was already made, you will be taken to it - it is never made twice.", "Shagon bai amsa ba. Sake dannawa: idan an riga an yi odarka, za a kai ka gare ta - ba za a yi ta sau biyu ba.")
                                else -> e.message
                            }
                        }
                        busy = false
                    }
                }) { Text(fontWeight = FontWeight.Bold, text = if (busy) T.t("One moment...", "Jira kaɗan...") else if (onCredit) T.t("Take on credit · ", "Ɗauka bashi · ") + Pricing.naira(q.totalKobo) else T.t("Pay ", "Biya ") + Pricing.naira(q.totalKobo)) }
            }
        }
    }

    if (pickState && c != null) {
        // for the shop's own delivery: the states it has a price for; for GIG: the states GIG has branches in
        val states = if (delivery.method == "COMPANY") (c.companyFees.map { it.state } + (if (c.companyOtherKobo != null) NIGERIA_STATES else emptyList())).distinct()
        else stations.map { it.stateName }.filter { it.isNotEmpty() }.distinct().sorted().ifEmpty { NIGERIA_STATES }
        PickDialog(T.t("Your state", "Jiharka"), states, { it }, onPick = { changed(delivery.copy(state = it, giglStationId = "", giglStationName = "")); pickState = false }, onClose = { pickState = false })
    }
    if (pickStation) {
        val inState = stations.filter { it.stateName.equals(delivery.state, ignoreCase = true) }
        PickDialog(T.t("GIG branch", "Ofishin GIG"), inState, { it.name }, onPick = { changed(delivery.copy(giglStationId = it.id, giglStationName = it.name)); pickStation = false }, onClose = { pickStation = false })
    }
}

val NIGERIA_STATES = listOf("Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue", "Borno", "Cross River", "Delta", "Ebonyi", "Edo", "Ekiti", "Enugu", "FCT", "Gombe", "Imo",
    "Jigawa", "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa", "Niger", "Ogun", "Ondo", "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba", "Yobe", "Zamfara")

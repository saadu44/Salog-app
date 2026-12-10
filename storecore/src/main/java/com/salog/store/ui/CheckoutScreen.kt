package com.salog.store.ui

import androidx.compose.foundation.clickable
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
import kotlinx.coroutines.launch

/** A choice in a list: the whole row is the button. */
@Composable
private fun Choice(selected: Boolean, title: String, detail: String = "", onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = selected, onClick = onClick)
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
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
    var config by remember { mutableStateOf<ShopConfig?>(null) }
    var me by remember { mutableStateOf<Me?>(null) }
    var loadError by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }

    var name by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var delivery by remember { mutableStateOf(Delivery()) }
    var onCredit by remember { mutableStateOf(false) }
    var quote by remember { mutableStateOf<Quote?>(null) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var stations by remember { mutableStateOf<List<Station>>(emptyList()) }
    var pickState by remember { mutableStateOf(false) }
    var pickStation by remember { mutableStateOf(false) }

    LaunchedEffect(attempt) {
        loadError = ""
        try {
            val c = Api.config(); val m = Api.me()
            config = c; me = m
            if (name.isEmpty()) name = m.profile.shopName
            if (phone.isEmpty()) phone = m.profile.phone
            if (delivery.method.isEmpty() && c.methods.size == 1) delivery = delivery.copy(method = c.methods[0])
        } catch (e: ApiError) { loadError = e.message }
    }
    // the list of GIG Logistics branches is long and only needed by those who choose it
    LaunchedEffect(delivery.method) {
        if (delivery.method == "GIGL" && stations.isEmpty()) try { stations = Api.stations() } catch (e: ApiError) { message = e.message }
    }
    // whatever is changed, the price shown before is no longer the price: it must be asked for again
    fun changed(d: Delivery) { delivery = d; quote = null; message = "" }

    val c = config
    val m = me
    Column(Modifier.fillMaxSize().imePadding()) {
        Header(T.t("Checkout", "Kammala oda"), onBack = { state.back() })
        if (c == null || m == null) { if (loadError.isNotEmpty()) Failed(loadError) { attempt++ } else Loading() }
        else if (lines.isEmpty()) Empty(T.t("Your basket is empty.", "Kwandonka babu komai."))
        else {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                Text(T.t("Who is ordering", "Mai oda"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                OutlinedTextField(name, { name = it }, label = { Text(T.t("Name or shop name", "Suna ko sunan shago")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 6.dp))
                OutlinedTextField(phone, { phone = it }, label = { Text(T.t("Phone number", "Lambar waya")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))

                Spacer(Modifier.height(18.dp))
                Text(T.t("How you receive it", "Yadda za ka karɓa"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                if (c.methods.isEmpty()) Text(T.t("The shop has not set up delivery yet. Please check back later.", "Shagon bai shirya hanyar kawowa ba tukuna. Ka dawo anjima."), color = MaterialTheme.colorScheme.error)
                if ("PICKUP" in c.methods) Choice(delivery.method == "PICKUP", T.t("I will collect it", "Zan zo in ɗauka"), listOf(c.pickupAddress, c.pickupNote).filter { it.isNotEmpty() }.joinToString(" · ")) { changed(Delivery(method = "PICKUP")) }
                if ("COMPANY" in c.methods) Choice(delivery.method == "COMPANY", T.t("The shop delivers to me", "Shago ya kawo min"), c.companyNote) { changed(Delivery(method = "COMPANY", state = m.profile.state)) }
                if ("GIGL" in c.methods) Choice(delivery.method == "GIGL", "GIG Logistics", T.t("Priced by GIG for your order", "GIG ne zai faɗi kuɗin odarka")) { changed(Delivery(method = "GIGL")) }

                if (delivery.method == "COMPANY") {
                    OutlinedButton(onClick = { pickState = true }, modifier = Modifier.fillMaxWidth().padding(top = 6.dp)) { Text(delivery.state.ifEmpty { T.t("Choose your state", "Zaɓi jiharka") }) }
                    OutlinedTextField(delivery.city, { changed(delivery.copy(city = it)) }, label = { Text(T.t("Town", "Gari")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                    OutlinedTextField(delivery.address, { changed(delivery.copy(address = it)) }, label = { Text(T.t("Address to deliver to", "Adireshin da za a kai")) }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                }
                if (delivery.method == "GIGL") {
                    Choice(!delivery.giglHome, T.t("I collect from a GIG branch", "Zan ɗauka a ofishin GIG")) { changed(delivery.copy(giglHome = false, address = "")) }
                    Choice(delivery.giglHome, T.t("GIG brings it to my address", "GIG ya kawo adireshina")) { changed(delivery.copy(giglHome = true, giglStationId = "", giglStationName = "")) }
                    OutlinedButton(onClick = { pickState = true }, modifier = Modifier.fillMaxWidth().padding(top = 6.dp)) { Text(delivery.state.ifEmpty { T.t("Choose your state", "Zaɓi jiharka") }) }
                    if (delivery.giglHome) OutlinedTextField(delivery.address, { changed(delivery.copy(address = it)) }, label = { Text(T.t("Your address", "Adireshinka")) }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                    else OutlinedButton(enabled = delivery.state.isNotEmpty(), onClick = { pickStation = true }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) { Text(delivery.giglStationName.ifEmpty { T.t("Choose a GIG branch", "Zaɓi ofishin GIG") }) }
                }

                Spacer(Modifier.height(18.dp))
                Text(T.t("How you pay", "Yadda za ka biya"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Choice(!onCredit, T.t("Pay now", "Biya yanzu"), T.t("Card, bank transfer or USSD, through Paystack", "Kati, transfer ko USSD, ta Paystack")) { onCredit = false }
                // credit is neither offered nor mentioned inside Salog: there, an order is paid for when it is made
                val creditHere = c.credit && state.options.offerCredit
                val canCredit = creditHere && m.credit.state == "APPROVED"
                if (canCredit) Choice(onCredit, T.t("On credit", "Bashi"), T.t("You can take up to ${Pricing.naira(m.credit.availableKobo)} more. Pay within ${m.credit.termDays} days, in parts if you like.",
                    "Za ka iya ɗaukar har ${Pricing.naira(m.credit.availableKobo)}. Ka biya cikin kwana ${m.credit.termDays}, ko kaɗan-kaɗan.")) { onCredit = true }
                else if (creditHere) Text(T.t("To buy on credit, ask for it under \"Me\".", "Don sayen bashi, ka nemi dama a shafin \"Ni\"."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 12.dp))

                Spacer(Modifier.height(18.dp))
                HorizontalDivider()
                val q = quote
                if (q == null) lines.forEach { l -> MoneyRow("${l.qty} ${unitWord(l.unit, l.qty)} × ${l.title}", Pricing.naira(Pricing.lineTotal(l))) }
                else {
                    q.lines.filter { !it.gone }.forEach { l -> MoneyRow("${l.qty} ${unitWord(l.unit, l.qty)} × ${l.title}", Pricing.naira(l.lineKobo)) }
                    MoneyRow(T.t("Delivery", "Kawowa"), if (q.deliveryKobo == 0L) T.t("Free", "Kyauta") else Pricing.naira(q.deliveryKobo))
                    MoneyRow(T.t("Total", "Jimilla"), Pricing.naira(q.totalKobo), strong = true)
                    q.problems.forEach { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 4.dp)) }
                }
                if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 6.dp))
                Spacer(Modifier.height(12.dp))
            }
            HorizontalDivider()
            val q = quote
            Column(Modifier.padding(16.dp)) {
                if (q == null || q.problems.isNotEmpty()) Button(enabled = !busy && delivery.method.isNotEmpty(), modifier = Modifier.fillMaxWidth().height(52.dp), onClick = {
                    busy = true; message = ""
                    scope.launch {
                        try { quote = Api.quote(lines, delivery) } catch (e: ApiError) { message = e.message }
                        busy = false
                    }
                }) { Text(if (busy) T.t("Working it out...", "Ana lissafi...") else T.t("See the total", "Duba jimilla")) }
                else Button(enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp), onClick = {
                    if (name.trim().length < 2) { message = T.t("Write your name.", "Rubuta sunanka."); return@Button }
                    if (phone.filter { it.isDigit() }.length < 10) { message = T.t("Write a phone number we can reach you on.", "Rubuta lambar wayar da za a same ka."); return@Button }
                    busy = true; message = ""
                    scope.launch {
                        try {
                            val started = Api.checkout(lines, delivery, name.trim(), phone.trim(), q.totalKobo, onCredit)
                            state.basket.clear()
                            if (!started.onCredit && started.payUrl.isNotEmpty()) openPayment(context, started.payUrl)
                            state.finishCheckout(started.orderId)
                        } catch (e: ApiError) {
                            // the price moved, or something sold out, between seeing the total and pressing: show the new one
                            val fresh = Api.quoteIn(e)
                            if (fresh != null) quote = fresh
                            message = if (e.status == 409) T.t("The price has changed. Check the new total, then confirm again.", "Farashi ya canza. Duba sabuwar jimilla, sannan ka sake tabbatarwa.") else e.message
                        }
                        busy = false
                    }
                }) { Text(if (busy) T.t("One moment...", "Jira kaɗan...") else if (onCredit) T.t("Take on credit · ", "Ɗauka bashi · ") + Pricing.naira(q.totalKobo) else T.t("Pay ", "Biya ") + Pricing.naira(q.totalKobo)) }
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

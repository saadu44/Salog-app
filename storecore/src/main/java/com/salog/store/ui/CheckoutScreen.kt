package com.salog.store.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.Icon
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
import androidx.compose.ui.unit.dp
import com.salog.store.BasketLine
import com.salog.store.Api
import com.salog.store.StoreAnalytics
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
private fun Choice(selected: Boolean, title: String, detail: String = "", price: String = "", onClick: () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Row(Modifier.fillMaxWidth().padding(top = 8.dp).clip(shape)
        .background(if (selected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f) else MaterialTheme.colorScheme.surface)
        .border(if (selected) 2.dp else 1.dp, if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, shape)
        .clickable(onClick = onClick).padding(start = 2.dp, end = 12.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = selected, onClick = onClick)
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
            if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.bodySmall.ownWords(), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // what this way costs, on the right, as the large shops show it
        if (price.isNotEmpty()) Text(price, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 8.dp))
    }
}

/** A field that is chosen from a list, not typed: it looks like the other fields (its name above, the value in it, an arrow), and opens the list. */
@Composable
private fun PickField(label: String, value: String, empty: String, onClick: () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(top = 8.dp)) {
        OutlinedTextField(value = value, onValueChange = {}, readOnly = true, singleLine = true, label = { Text(label) }, placeholder = { Text(empty) },
            trailingIcon = { Icon(Icons.Filled.ArrowDropDown, null) }, modifier = Modifier.fillMaxWidth())
        // the whole field is the button (a read-only field would otherwise take the touch and do nothing)
        Box(Modifier.matchParentSize().clip(RoundedCornerShape(12.dp)).clickable(onClick = onClick))
    }
}

/** Picks one thing from a long list by typing a few letters of it. */
@Composable
internal fun <X> PickDialog(title: String, all: List<X>, label: (X) -> String, onPick: (X) -> Unit, onClose: () -> Unit) {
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
fun CheckoutScreen(state: AppState, only: BasketLine? = null) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    // the basket - or, after "Buy now" on a product, that product alone (the basket is left as it is)
    val lines = if (only != null) listOf(only) else state.basket.lines
    LaunchedEffect(Unit) { if (lines.isNotEmpty()) StoreAnalytics.beginCheckout(lines) }
    // The form opens at once on what was last seen of the shop and of oneself, and both are fetched
    // again behind it. What is shown decides nothing: the server prices the order and makes it.
    var config by remember { mutableStateOf(Api.configSeen()) }
    var me by remember { mutableStateOf(Api.meSeen()) }
    var loadError by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }

    var name by remember { mutableStateOf(me?.profile?.let { it.name.ifEmpty { it.shopName } } ?: "") }
    var phone by remember { mutableStateOf(me?.profile?.phone ?: "") }
    // who is buying is being written (or was asked to be changed): what they write stays open and is not replaced
    var editWho by remember { mutableStateOf(false) }
    var delivery by remember { mutableStateOf(Delivery()) }
    var onCredit by remember { mutableStateOf(false) }
    // paying at the shop when collecting: only for collection, and only when the shop offers it (Settings)
    var atPickup by remember { mutableStateOf(false) }
    var quote by remember { mutableStateOf<Quote?>(null) }
    // a discount code: what is being typed, and what was last sent to be priced (the server decides what it takes off)
    var code by remember { mutableStateOf("") }
    var codeSent by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    // ONE KEY FOR ONE ORDER. Pressing again after an answer that never came (no signal, a server slow to wake) sends the
    // same key, and the server gives back the order it already made instead of making a second one. A different order
    // (other goods, another total, credit or not) is a new key.
    val tryKey = remember(quote?.totalKobo, onCredit, atPickup, delivery, codeSent, lines.map { it.productId to it.qty }) { java.util.UUID.randomUUID().toString().replace("-", "") }
    var stations by remember { mutableStateOf<List<Station>>(emptyList()) }
    var pickState by remember { mutableStateOf(false) }
    var pickCountry by remember { mutableStateOf(false) }
    var pickStation by remember { mutableStateOf(false) }

    LaunchedEffect(attempt) {
        loadError = ""
        try {
            // asked side by side: one wait, not two
            val (c, m) = coroutineScope { val shop = async { Api.config() }; val self = async { Api.me() }; shop.await() to self.await() }
            config = c; me = m
            if (name.isEmpty()) name = m.profile.name.ifEmpty { m.profile.shopName }
            // (not while the buyer is writing one: a number half typed is kept as "" until it is whole, and is not theirs to lose)
            if (phone.isEmpty() && !editWho) phone = m.profile.phone
            // one who lives outside Nigeria, in a country the shop delivers to: delivery there is chosen for them to begin with
            val home = c.abroad.firstOrNull { it.code == m.country }
            if (delivery.method.isEmpty() && m.country != "NG" && "ABROAD" in c.methods && home != null) delivery = Delivery(method = "ABROAD", country = home.code, countryName = home.name)
            else if (delivery.method.isEmpty() && c.methods.size == 1) delivery = delivery.copy(method = c.methods[0])
        } catch (e: ApiError) { if (config == null || me == null) loadError = e.message }
    }
    // the list of GIG Logistics branches is long and only needed by those who choose it
    LaunchedEffect(delivery.method) {
        if (delivery.method == "GIGL" && stations.isEmpty()) try { stations = Api.stations() } catch (e: ApiError) { message = e.message }
    }
    // whatever is changed, the price shown before is no longer the price: it must be asked for again
    fun changed(d: Delivery) { delivery = d; quote = null; message = ""; if (d.method != "PICKUP") atPickup = false }
    // What is still missing before a price can be asked for, in the words the button then shows; "" when nothing is.
    val missing = when {
        delivery.method.isEmpty() -> T.t("Choose how you receive it", "Zaɓi yadda za ka karɓa")
        delivery.method == "PICKUP" -> ""
        // outside Nigeria: the country, a town, an address (a region is the buyer's to write or not)
        delivery.method == "ABROAD" && delivery.country.isEmpty() -> T.t("Choose the country", "Zaɓi ƙasa")
        delivery.method == "ABROAD" && delivery.city.isBlank() -> T.t("Write your town or city", "Rubuta garinka ko birninka")
        delivery.method == "ABROAD" && delivery.address.trim().length < 5 -> T.t("Write your address", "Rubuta adireshinka")
        delivery.method == "ABROAD" -> ""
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
    // the parts the button says are missing, and whether the person has already been told (pressing the button tells them)
    var showMissing by remember { mutableStateOf(false) }
    var showLines by remember { mutableStateOf(false) }
    var codeOpen by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().imePadding()) {
        Header(if (only != null) T.t("Buy now", "Saya yanzu") else T.t("Checkout", "Kammala oda"), onBack = { state.back() })
        if (c == null || m == null) { if (loadError.isNotEmpty()) Failed(loadError) { attempt++ } else Loading() }
        else if (lines.isEmpty()) Empty(T.t("Your basket is empty.", "Kwandonka babu komai."))
        else {
            val q = quote
            val priced = q != null && q.problems.isEmpty()
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 12.dp)) {
                // A closed shop says so in plain words, with the company's own note after them - at the top.
                val closedWords = T.t("The shop is not taking orders right now.", "Shagon ba ya karɓar oda a yanzu.") + if (c.closedNote.isNotEmpty()) " " + c.closedNote else ""
                if (!c.open) Notice(closedWords)

                // WHAT IS BEING BOUGHT, first and short: the pictures, how many, what they come to - the lines on a tap
                Section(T.t("Your order", "Odarka")) {
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable { showLines = !showLines }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        lines.take(4).forEach { l -> ProductImage(l.image, Modifier.padding(end = 6.dp).size(44.dp), corner = 8.dp) }
                        if (lines.size > 4) Text("+${lines.size - 4}", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(end = 6.dp))
                        Spacer(Modifier.weight(1f))
                        Column(horizontalAlignment = Alignment.End) {
                            Text(Pricing.naira(q?.subtotalKobo ?: lines.sumOf { Pricing.lineTotal(it) }), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                            Text(if (showLines) T.t("Hide", "Ɓoye") else T.t("${lines.size} goods · See", "Kaya ${lines.size} · Duba"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                    if (showLines) {
                        if (q == null) lines.forEach { l -> MoneyRow("${l.qty} ${unitWord(l.unit, l.qty)} × ${l.title}", Pricing.naira(Pricing.lineTotal(l))) }
                        else q.lines.filter { !it.gone }.forEach { l -> MoneyRow("${l.qty} ${unitWord(l.unit, l.qty)} × ${l.title}", Pricing.naira(l.lineKobo)) }
                    }
                }

                // WHO: known already - one line, with the way to change it; asked for only when it is not known
                // (the three things to choose, numbered: the page is a sequence to go through, as the large shops' checkouts are)
                Section(T.t("Contact", "Mai oda"), step = 1) {
                    if (!editWho && name.trim().length >= 2 && Api.mobileNumber(phone).isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                            Text(leftToRight(com.salog.store.Phones.pretty(phone)), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        TextButton(onClick = { editWho = true }) { Text(T.t("Change", "Canza")) }
                    } else {
                        // (typing keeps this open: a name becoming long enough as it is typed does not fold it away either)
                        OutlinedTextField(name, { name = it; editWho = true }, label = { Text(T.t("Name or shop name", "Suna ko sunan shago")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 4.dp))
                        // the number with its country's code in front, written as that country writes it; kept in the server's form
                        // (typing keeps this open: a number becoming right as it is typed does not fold it away)
                        val start = remember { com.salog.store.Phones.split(phone, m.country) }
                        var whoCountry by remember { mutableStateOf(if (phone.isBlank()) m.country else start.first) }
                        var whoNumber by remember { mutableStateOf(if (phone.isBlank()) "" else start.second) }
                        PhoneNumberField(whoCountry, { whoCountry = it; editWho = true; phone = Api.mobileNumber(com.salog.store.Phones.full(whoNumber, it)) },
                            whoNumber, { whoNumber = it; editWho = true; phone = Api.mobileNumber(com.salog.store.Phones.full(it, whoCountry)) },
                            T.lang, shopPhoneWords(), modifier = Modifier.padding(top = 8.dp))
                    }
                }

                Section(T.t("Delivery", "Yadda za ka karɓa"), step = 2) {
                    if (c.methods.isEmpty()) Text(T.t("The shop has not set up delivery yet. Please check back later.", "Shagon bai shirya hanyar kawowa ba tukuna. Ka dawo anjima."), color = MaterialTheme.colorScheme.error)
                    if ("PICKUP" in c.methods) Choice(delivery.method == "PICKUP", T.t("I will collect it", "Zan zo in ɗauka"),
                        listOf(c.pickupAddress, c.pickupNote).filter { it.isNotEmpty() }.joinToString("\n"), T.t("Free", "Kyauta")) { changed(Delivery(method = "PICKUP")) }
                    if ("COMPANY" in c.methods) {
                        // the least it costs to the buyer's own state, from the shop's own prices (a heavy order pays more: the total says exactly)
                        val toState = delivery.state.ifEmpty { m.profile.state }
                        val from = c.companyFees.firstOrNull { it.state.equals(toState, ignoreCase = true) }?.feeKobo ?: c.companyOtherKobo
                        val price = when {
                            delivery.method == "COMPANY" && priced -> if (q!!.deliveryKobo == 0L) T.t("Free", "Kyauta") else Pricing.naira(q.deliveryKobo)
                            toState.isNotEmpty() && from != null -> if (from == 0L) T.t("Free", "Kyauta") else T.t("from ", "daga ") + Pricing.naira(from)
                            else -> ""
                        }
                        Choice(delivery.method == "COMPANY", T.t("Deliver to me", "A kawo min"),
                            listOf(if (toState.isNotEmpty()) T.t("To $toState", "Zuwa $toState") else "", c.companyNote).filter { it.isNotEmpty() }.joinToString("\n"), price) { changed(Delivery(method = "COMPANY", state = m.profile.state)) }
                    }
                    // OUTSIDE NIGERIA: to one of the countries the shop chose, at its fee
                    if ("ABROAD" in c.methods && c.abroad.isNotEmpty()) {
                        val least = c.abroad.minOf { it.feeKobo }
                        Choice(delivery.method == "ABROAD", T.t("Deliver outside Nigeria", "A kawo a wajen Najeriya"),
                            listOf(if (delivery.method == "ABROAD" && delivery.countryName.isNotEmpty()) T.t("To ${delivery.countryName}", "Zuwa ${delivery.countryName}") else c.abroad.joinToString(", ") { it.name }, c.abroadNote).filter { it.isNotEmpty() }.joinToString("\n"),
                            if (delivery.method == "ABROAD" && priced) Pricing.naira(q!!.deliveryKobo) else T.t("from ", "daga ") + Pricing.naira(least)) {
                            // their own country first, when the shop delivers there; the only one, when there is one
                            val home = c.abroad.firstOrNull { it.code == m.country } ?: c.abroad.singleOrNull()
                            changed(Delivery(method = "ABROAD").let { d -> if (home != null) d.copy(country = home.code, countryName = home.name) else d })
                        }
                    }
                    if ("GIGL" in c.methods) Choice(delivery.method == "GIGL", "GIG Logistics", T.t("Priced by GIG for your order", "GIG ne zai faɗi kuɗin odarka"),
                        if (delivery.method == "GIGL" && priced) Pricing.naira(q!!.deliveryKobo) else "") { changed(Delivery(method = "GIGL")) }

                    // what belongs to the way chosen sits under it: it is part of that choice
                    if (delivery.method == "COMPANY") Column(Modifier.padding(top = 4.dp)) {
                        PickField(T.t("State", "Jiha"), delivery.state, T.t("Choose your state", "Zaɓi jiharka")) { pickState = true }
                        OutlinedTextField(delivery.city, { changed(delivery.copy(city = it)) }, label = { Text(T.t("Town or area", "Gari ko unguwa")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                        OutlinedTextField(delivery.address, { changed(delivery.copy(address = it)) }, label = { Text(T.t("Street address, shop or landmark", "Adireshi, shago ko alama")) },
                            isError = showMissing && delivery.address.trim().length < 5, minLines = 2, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                    }
                    if (delivery.method == "ABROAD") Column(Modifier.padding(top = 4.dp)) {
                        val chosen = c.abroad.firstOrNull { it.code == delivery.country }
                        PickField(T.t("Country", "Ƙasa"), delivery.countryName, T.t("Choose the country", "Zaɓi ƙasa")) { pickCountry = true }
                        if (chosen != null && chosen.days.isNotEmpty()) Text(T.t("Takes ${chosen.days}", "Yana ɗaukar ${chosen.days}"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                        OutlinedTextField(delivery.state, { changed(delivery.copy(state = it.take(60))) }, label = { Text(T.t("Region or province (if any)", "Yanki ko lardi (idan akwai)")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                        OutlinedTextField(delivery.city, { changed(delivery.copy(city = it.take(80))) }, label = { Text(T.t("Town or city", "Gari ko birni")) }, singleLine = true,
                            isError = showMissing && delivery.city.isBlank(), modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                        OutlinedTextField(delivery.address, { changed(delivery.copy(address = it)) }, label = { Text(T.t("Street address and postcode", "Adireshi da lambar gidan waya")) },
                            isError = showMissing && delivery.address.trim().length < 5, minLines = 2, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                    }
                    if (delivery.method == "GIGL") Column(Modifier.padding(top = 4.dp).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f)).padding(horizontal = 8.dp, vertical = 8.dp)) {
                        Choice(!delivery.giglHome, T.t("I collect from a GIG branch", "Zan ɗauka a ofishin GIG")) { changed(delivery.copy(giglHome = false, address = "")) }
                        Choice(delivery.giglHome, T.t("GIG brings it to my address", "GIG ya kawo adireshina")) { changed(delivery.copy(giglHome = true, giglStationId = "", giglStationName = "")) }
                        PickField(T.t("State", "Jiha"), delivery.state, T.t("Choose your state", "Zaɓi jiharka")) { pickState = true }
                        if (delivery.giglHome) OutlinedTextField(delivery.address, { changed(delivery.copy(address = it)) }, label = { Text(T.t("Your address", "Adireshinka")) }, minLines = 2, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                        else if (delivery.state.isNotEmpty()) PickField(T.t("GIG branch", "Ofishin GIG"), delivery.giglStationName, T.t("Choose a GIG branch", "Zaɓi ofishin GIG")) { pickStation = true }
                    }
                }

                Section(T.t("Payment", "Yadda za ka biya"), step = 3) {
                    Choice(!onCredit && !atPickup, T.t("Pay now", "Biya yanzu"), T.t("Card, bank transfer or USSD, through Paystack", "Kati, transfer ko USSD, ta Paystack")) { onCredit = false; atPickup = false }
                    if (c.payLaterAtPickup && delivery.method == "PICKUP") Choice(atPickup, T.t("Pay when I collect", "Zan biya idan na zo ɗauka"),
                        T.t("Pay at the shop within ${c.pickupHoldHours} hours. The goods are set aside for you only once it is paid.",
                            "Ka biya a shago cikin awa ${c.pickupHoldHours}. Sai an biya ake ware maka kayan.")) { atPickup = true; onCredit = false }
                    // credit is neither offered nor mentioned inside Salog: there, an order is paid for when it is made.
                    // And in the shop's own app it is not mentioned HERE to anyone the company has not allowed it to.
                    val creditHere = c.credit && state.options.offerCredit
                    val canCredit = creditHere && m.credit.state == "APPROVED"
                    if (canCredit) Choice(onCredit, T.t("On credit", "Bashi"), T.t("Up to ${Pricing.naira(m.credit.availableKobo)}. Pay within ${m.credit.termDays} days, in parts if you like.",
                        "Har ${Pricing.naira(m.credit.availableKobo)}. Ka biya cikin kwana ${m.credit.termDays}, ko kaɗan-kaɗan.")) { onCredit = true; atPickup = false }
                }

                // WHAT IT COMES TO: each part, then the total - and the discount code, folded away until it is wanted
                Section(T.t("Summary", "Jimilla")) {
                    MoneyRow(T.t("Goods", "Kaya"), Pricing.naira(q?.subtotalKobo ?: lines.sumOf { Pricing.lineTotal(it) }))
                    MoneyRow(T.t("Delivery", "Kawowa"), when {
                        delivery.method == "PICKUP" -> T.t("Free", "Kyauta")
                        priced -> if (q!!.deliveryKobo == 0L) T.t("Free", "Kyauta") else Pricing.naira(q.deliveryKobo)
                        quoting -> T.t("Working it out...", "Ana lissafi...")
                        missing.isNotEmpty() -> T.t("After the address", "Bayan adireshi")
                        else -> "—"
                    })
                    if (q != null && q.discountKobo > 0) MoneyRow(T.t("Discount", "Rangwame") + " (${q.coupon})", "−" + Pricing.naira(q.discountKobo))
                    HorizontalDivider(Modifier.padding(vertical = 6.dp))
                    MoneyRow(T.t("Total", "Jimilla"), if (priced) Pricing.naira(q!!.totalKobo) else "—", strong = true)
                    if (!codeOpen && codeSent.isEmpty()) TextButton(onClick = { codeOpen = true }, modifier = Modifier.padding(top = 2.dp)) { Text(T.t("Have a discount code?", "Kana da lambar rangwame?")) }
                    else Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(value = code, onValueChange = { if (it.length <= 20) code = it.uppercase().filter { ch -> ch.isLetterOrDigit() } }, singleLine = true, modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(12.dp), label = { Text(T.t("Discount code", "Lambar rangwame")) })
                        TextButton(enabled = code != codeSent, onClick = { codeSent = code }) { Text(if (code.isEmpty() && codeSent.isNotEmpty()) T.t("Remove", "Cire") else T.t("Apply", "Yi amfani")) }
                    }
                    if (q != null && codeSent.isNotEmpty() && q.couponProblem.isNotEmpty()) Text(q.couponProblem, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 4.dp))
                }
                // (what the server says about a closed shop is the same thing again: said once, above)
                quote?.problems?.filter { c.open || (it != c.closedNote && !it.startsWith("The shop is not taking orders") && !it.startsWith("Shagon ba ya karɓar oda")) }?.forEach { Notice(it) }
                if (message.isNotEmpty()) Notice(message)
                Spacer(Modifier.height(16.dp))
            }
            HorizontalDivider()
            Column(Modifier.background(MaterialTheme.colorScheme.surface).padding(horizontal = 14.dp, vertical = 10.dp)) {
                // the one figure, beside the one button, wherever the page has been scrolled to
                Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(T.t("Total", "Jimilla"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        // what is still missing, said in red once the person has pressed: not a grey button that only says it
                        if (showMissing && missing.isNotEmpty()) Text(missing, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
                    }
                    Text(if (priced) Pricing.naira(q!!.totalKobo) else if (quoting) "…" else "—", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                }
                if (!priced && missing.isEmpty() && !quoting && q != null) Button(enabled = c.open, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp), onClick = { message = ""; quote = null; asks++ }) {
                    Text(T.t("Try again", "Sake gwadawa"))
                }
                else Button(enabled = !busy && c.open && !quoting, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp), onClick = {
                    if (missing.isNotEmpty()) { showMissing = true; return@Button }
                    if (name.trim().length < 2 || !Regex("\\p{L}.*\\p{L}").containsMatchIn(name)) { editWho = true; message = T.t("Write your name.", "Rubuta sunanka."); return@Button }
                    // a mobile number (any country's, with its code): the delivery company and the shop call it (the same rule as the server's)
                    if (Api.mobileNumber(phone).isEmpty()) { editWho = true; message = T.t("Write a mobile number we can reach you on, like 0803 123 4567 (outside Nigeria, with its country code: +44 7700 900123).", "Rubuta lambar wayar da za a same ka, kamar 0803 123 4567 (a wajen Najeriya, da lambar ƙasar: +44 7700 900123)."); return@Button }
                    // no price yet (asking for it failed): ask again
                    val pq = quote ?: run { message = ""; asks++; return@Button }
                    busy = true; message = ""
                    scope.launch {
                        try {
                            val started = Api.checkout(lines, delivery, name.trim(), Api.mobileNumber(phone), pq.totalKobo, onCredit, pq.coupon, tryKey, atPickup = atPickup && delivery.method == "PICKUP")
                            if (only == null) state.basket.clear()   // (bought from the basket: it is emptied; "Buy now" leaves it be)
                            if (!started.onCredit && !started.payAtPickup && started.payUrl.isNotEmpty()) openPayment(context, started.payUrl)
                            state.finishCheckout(started.orderId)
                        } catch (e: ApiError) {
                            // the price moved, or something sold out, between seeing the total and pressing: show the new one
                            val fresh = Api.quoteIn(e)
                            if (fresh != null) quote = fresh
                            message = when {
                                e.status == 409 && fresh != null -> T.t("The price has changed. Check the new total, then confirm again.", "Farashi ya canza. Duba sabuwar jimilla, sannan ka sake tabbatarwa.")
                                // no answer: the order may have been made all the same - pressing again is safe (the same key), it is never made twice
                                e.status == 0 -> T.t("No answer yet. Press again - your order is never made twice.", "Ba a samu amsa ba tukuna. Sake dannawa - ba za a yi odarka sau biyu ba.")
                                else -> e.message
                            }
                        }
                        busy = false
                    }
                }) {
                    Text(fontWeight = FontWeight.Bold, text = when {
                        !c.open -> T.t("The shop is closed", "An rufe shagon")
                        busy -> T.t("One moment...", "Jira kaɗan...")
                        quoting -> T.t("Working it out...", "Ana lissafi...")
                        !priced -> T.t("Continue", "Ci gaba")
                        onCredit -> T.t("Take on credit · ", "Ɗauka bashi · ") + Pricing.naira(q!!.totalKobo)
                        atPickup -> T.t("Order · pay ", "Yi oda · biya ") + Pricing.naira(q!!.totalKobo) + T.t(" when you collect", " idan ka zo")
                        else -> T.t("Pay ", "Biya ") + Pricing.naira(q!!.totalKobo)
                    })
                }
            }
        }
    }

    if (pickState && c != null) {
        // for the shop's own delivery: the states it has a price for; for GIG: the states GIG has branches in
        val states = if (delivery.method == "COMPANY") (c.companyFees.map { it.state } + (if (c.companyOtherKobo != null) NIGERIA_STATES else emptyList())).distinct()
        else stations.map { it.stateName }.filter { it.isNotEmpty() }.distinct().sorted().ifEmpty { NIGERIA_STATES }
        PickDialog(T.t("Your state", "Jiharka"), states, { it }, onPick = { changed(delivery.copy(state = it, giglStationId = "", giglStationName = "")); pickState = false }, onClose = { pickState = false })
    }
    if (pickCountry && c != null) PickDialog(T.t("Country", "Ƙasa"), c.abroad, { it.name + " · " + Pricing.naira(it.feeKobo) },
        onPick = { changed(delivery.copy(country = it.code, countryName = it.name)); pickCountry = false }, onClose = { pickCountry = false })
    if (pickStation) {
        val inState = stations.filter { it.stateName.equals(delivery.state, ignoreCase = true) }
        PickDialog(T.t("GIG branch", "Ofishin GIG"), inState, { it.name }, onPick = { changed(delivery.copy(giglStationId = it.id, giglStationName = it.name)); pickStation = false }, onClose = { pickStation = false })
    }
}

val NIGERIA_STATES = listOf("Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue", "Borno", "Cross River", "Delta", "Ebonyi", "Edo", "Ekiti", "Enugu", "FCT", "Gombe", "Imo",
    "Jigawa", "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa", "Niger", "Ogun", "Ondo", "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba", "Yobe", "Zamfara")

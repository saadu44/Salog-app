package com.salog.store.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Share
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import com.salog.store.ReturnInfo
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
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
import com.salog.store.StoreAnalytics
import com.salog.store.ApiError
import com.salog.store.AppState
import com.salog.store.Order
import com.salog.store.Pricing
import com.salog.store.Screen
import com.salog.store.T
import com.salog.store.dayText
import com.salog.store.dayTimeText
import com.salog.store.openPayment
import com.salog.store.orderWord
import com.salog.store.unitWord
import kotlinx.coroutines.launch

/** An order as words, to send to someone (a partner, the shop's book-keeper, oneself on WhatsApp). */
private fun receiptText(o: Order): String = buildString {
    append("Salog Store\n").append(T.t("Order ", "Oda ")).append(o.id).append("\n").append(dayTimeText(o.createdAt)).append("\n\n")
    o.items.forEach { append(it.qty).append(' ').append(unitWord(it.unit, it.qty)).append(" x ").append(it.title).append(" = ").append(Pricing.naira(it.lineKobo)).append("\n") }
    append(T.t("Delivery: ", "Kawowa: ")).append(Pricing.naira(o.deliveryKobo)).append("\n")
    append(T.t("Total: ", "Jimilla: ")).append(Pricing.naira(o.totalKobo)).append("\n")
    if (o.onCredit) {
        append(T.t("Paid: ", "An biya: ")).append(Pricing.naira(o.creditPaidKobo)).append("\n")
        if (o.creditRemainingKobo > 0) append(T.t("Left to pay: ", "Saura: ")).append(Pricing.naira(o.creditRemainingKobo)).append(T.t(", by ", ", kafin ")).append(dayText(o.creditDueAt)).append("\n")
    }
    append(orderWord(o))
}

/** An order on credit that still has something to pay, and whether its day to pay has passed. */
private fun owes(o: Order) = o.onCredit && o.creditState == "OWED" && o.creditRemainingKobo > 0
private fun overdue(o: Order) = owes(o) && o.creditDueAt > 0 && o.creditDueAt < System.currentTimeMillis()

@Composable
fun OrdersScreen(state: AppState) {
    var orders by remember { mutableStateOf(Api.ordersSeen()) }   // as last seen, at once; the fresh list replaces it
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    var refreshing by remember { mutableStateOf(false) }
    LaunchedEffect(attempt, state.resumes) {
        error = ""
        try { orders = Api.orders() } catch (e: ApiError) { if (orders == null) error = e.message }
        refreshing = false
    }
    // ALL, ON ITS WAY (not finished yet), DONE: the buyer looks for what is still coming far more than for the past
    var show by remember { mutableIntStateOf(0) }
    val done = listOf("DELIVERED", "CANCELLED", "EXPIRED", "REFUNDED")
    val list = orders?.let { all -> when (show) { 1 -> all.filter { it.status !in done || owes(it) }; 2 -> all.filter { it.status in done && !owes(it) }; else -> all } }
    Column(Modifier.fillMaxSize()) {
        // (the way to help, and to what the shop has said, is here too: inside Salog the shop has no account page of its own)
        Header(T.t("My orders", "Odar da na yi"), onBack = { state.back() }, trailing = {
            TextButton(onClick = { state.open(Screen.NoticesPage) }) { Text(T.t("Notices", "Sanarwa")) }
            TextButton(onClick = { state.open(Screen.SupportPage) }) { Text(T.t("Help", "Taimako")) }
        })
        when {
            list == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            list == null -> Loading()
            orders.isNullOrEmpty() -> Empty(T.t("You have not ordered anything yet.", "Ba ka yi oda ba tukuna."), T.t("Go to the shop", "Je shago")) { state.tab(Screen.Home) }
            // each order a card: where it stands as a coloured label, the day, what is in it, and what it came to
            else -> Column(Modifier.fillMaxSize()) {
              // ALL, ONGOING, FINISHED: chips as the goods' order is chosen - the one chosen filled with the brand's colour
              // (a row that moves sideways when the chips are wider than the screen - with the phone's letters made big they were
              // squeezed, and "Finished" stood a syllable a line: 24 Dec 2026)
              Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, top = 12.dp), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
                listOf(T.t("All", "Duka"), T.t("Ongoing", "Masu gudana"), T.t("Finished", "An gama")).forEachIndexed { i, w ->
                    val on = show == i
                    Text(w, style = MaterialTheme.typography.labelLarge, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium, color = if (on) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface, maxLines = 1, softWrap = false,
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface)
                            .border(1.dp, if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(50)).clickable { show = i }.padding(horizontal = 16.dp, vertical = 9.dp))
                }
              }
              if (list.isNullOrEmpty()) Text(T.t("No orders here.", "Babu oda a nan."), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(24.dp))
              else Refreshable(refreshing, { refreshing = true; attempt++ }) { LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp), verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(10.dp)) {
                items(list, key = { it.id }) { o -> OrderCard(o) { state.open(Screen.OrderPage(o.id)) } }
            } }
            }
        }
    }
}

/**
 * One order in the list (23 December 2026), as the large shops show theirs: where it stands and the day; the pictures of
 * its goods, and what it came to with how many goods; what is in it, in a line; and, on credit, what is left to pay.
 */
@Composable
private fun OrderCard(o: Order, onClick: () -> Unit) {
    Card(onClick = onClick) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatusChip(orderWord(o), o.status)
            Spacer(Modifier.weight(1f))
            Text(dayText(o.createdAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            o.items.take(4).forEach { i -> ProductImage(i.image, Modifier.padding(end = 6.dp).size(46.dp), corner = 10.dp) }
            if (o.items.size > 4) Box(Modifier.size(46.dp).clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surfaceVariant), contentAlignment = Alignment.Center) {
                Text("+${o.items.size - 4}", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.weight(1f))
            Column(horizontalAlignment = Alignment.End) {
                Text(Pricing.naira(o.totalKobo), style = MaterialTheme.typography.titleMedium.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.Bold, maxLines = 1)
                Text(if (o.items.size == 1) T.t("1 item", "Kaya ɗaya") else T.t("${o.items.size} items", "Kaya ${o.items.size}"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Spacer(Modifier.height(10.dp))
        Text(o.items.joinToString(", ") { "${it.qty} ${unitWord(it.unit, it.qty)} ${it.title}" }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (owes(o)) { Spacer(Modifier.height(10.dp)); Tag(T.t("${Pricing.naira(o.creditRemainingKobo)} left to pay by ${dayText(o.creditDueAt)}", "Saura ${Pricing.naira(o.creditRemainingKobo)}, kafin ${dayText(o.creditDueAt)}"), warn = overdue(o)) }
    }
}

/**
 * "Pay what I owe": ONE payment towards everything owed - all of it with one press, or a part the buyer writes. Nobody
 * picks orders: the server spreads the money when it arrives, the order due first paid first. The orders are listed below
 * only to be seen. On coming back from the payment page, that payment is asked about and what it paid is shown.
 */
@Composable
fun OwedScreen(state: AppState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var owed by remember { mutableStateOf<Api.Owed?>(null) }
    var error by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var payPart by remember { mutableStateOf(false) }
    // the payment last started here, so that on coming back THAT payment is asked about; and what it was found to have done
    var lastReference by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<Api.OwedPaid?>(null) }
    var titles by remember { mutableStateOf(mapOf<String, String>()) }   // each order's goods, as it was before the payment
    LaunchedEffect(attempt, state.resumes) {
        error = ""
        try {
            if (lastReference.isNotEmpty()) try { result = Api.verifyOwed(lastReference) } catch (e: ApiError) { }
            val now = Api.owed()
            titles = titles + now.orders.associate { o -> o.id to o.items.joinToString(", ") { "${it.qty} ${unitWord(it.unit, it.qty)} ${it.title}" } }
            owed = now
        } catch (e: ApiError) { if (owed == null) error = e.message }
    }
    fun pay(amountKobo: Long?) {
        busy = true; message = ""; result = null
        scope.launch {
            try {
                val started = Api.payOwed(amountKobo)
                lastReference = started.reference
                if (started.payUrl.isNotEmpty()) openPayment(context, started.payUrl)
            } catch (e: ApiError) { message = e.message }
            busy = false
        }
    }
    val w = owed
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Pay what I owe", "Biya bashina"), onBack = { state.back() })
        when {
            w == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            w == null -> Loading()
            w.owedKobo <= 0L && result?.paid != true -> Empty(T.t("You owe nothing. Thank you.", "Ba a binka komai. Mun gode."), T.t("My payments", "Biyan da na yi")) { state.open(Screen.DebtReceiptsPage) }
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp), verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(10.dp)) {
                // what the last payment did - or that it has not arrived (yet)
                val r = result
                if (r != null && r.paid) item {
                    Card {
                        Text(T.t("Received ", "An karɓi ") + Pricing.naira(r.amountKobo), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        r.parts.forEach { p ->
                            val still = w.orders.firstOrNull { it.id == p.orderId }?.creditRemainingKobo ?: 0L
                            MoneyRow((titles[p.orderId] ?: p.orderId).take(40), if (still > 0) T.t("${Pricing.naira(still)} left", "saura ${Pricing.naira(still)}") else T.t("paid off", "an gama"))
                        }
                        if (r.receiptId.isNotEmpty()) TextButton(onClick = { state.open(Screen.DebtReceiptPage(r.receiptId)) }) { Text(T.t("See the receipt", "Duba rasit")) }
                        if (r.returnKobo > 0) Text(T.t("${Pricing.naira(r.returnKobo)} more than you owed is being returned to you.", "${Pricing.naira(r.returnKobo)} da ya wuce abin da ake binka ana mayar maka da shi."),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                } else if (r != null && lastReference.isNotEmpty() && w.owedKobo > 0) item { Column {
                    Notice(T.t("We have not received this payment. What you owe has not changed. If you paid, check again in a minute.", "Ba mu karɓi wannan biyan ba. Bashinka bai canza ba. Idan ka biya, sake dubawa nan da minti ɗaya."), bad = false)
                    TextButton(enabled = !busy, onClick = { attempt++ }) { Text(T.t("I have paid: check now", "Na biya: duba yanzu")) }
                } }
                if (w.owedKobo <= 0L) item {
                    Text(T.t("You owe nothing now. Thank you.", "Yanzu ba a binka komai. Mun gode."), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = 8.dp))
                } else {
                    // WHAT IS OWED, in one card: the figure, what of it is late, and the two ways to pay
                    item { Card {
                        Text(T.t("You owe", "Ana binka"), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(Pricing.naira(w.owedKobo), style = MaterialTheme.typography.headlineMedium.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.Bold)
                        val late = w.orders.filter { overdue(it) }.sumOf { it.creditRemainingKobo }
                        if (late > 0) Text(T.t("${Pricing.naira(late)} of it is overdue", "${Pricing.naira(late)} daga ciki lokacinsa ya wuce"), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.error)
                        if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 6.dp))
                        Spacer(Modifier.height(16.dp))
                        MainButton(T.t("Pay all · ", "Biya duka · ") + Pricing.naira(w.owedKobo), { pay(null) }, enabled = !busy)
                        if (w.owedKobo > w.minPartKobo) OtherButton(T.t("Pay a part", "Biya wani ɓangare"), { payPart = true }, Modifier.padding(top = 8.dp), enabled = !busy)
                        Text(T.t("Paying by transfer? Send exactly the amount shown. To pay less, choose Pay a part.", "Za ka biya da transfer? Tura daidai adadin da aka nuna. Don biyan ƙasa da haka, zaɓi Biya wani ɓangare."),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 10.dp))
                    } }
                    item { Card { MenuRow(T.t("My payments and receipts", "Biyan da na yi da rasit"), icon = Icons.AutoMirrored.Filled.List) { state.open(Screen.DebtReceiptsPage) } } }
                    // what is owed, only to be seen: the money goes to the one due first
                    item { Text(T.t("What you owe", "Abin da ake binka"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp, start = 4.dp)) }
                    items(w.orders, key = { it.id }) { o ->
                        Card(onClick = { state.open(Screen.OrderPage(o.id)) }) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                ProductImage(o.items.firstOrNull()?.image ?: "", Modifier.size(46.dp), corner = 10.dp)
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(o.items.joinToString(", ") { "${it.qty} ${unitWord(it.unit, it.qty)} ${it.title}" }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                                    Text(if (overdue(o)) T.t("Overdue since ${dayText(o.creditDueAt)}", "Lokaci ya wuce tun ${dayText(o.creditDueAt)}") else T.t("By ${dayText(o.creditDueAt)}", "Kafin ${dayText(o.creditDueAt)}"),
                                        style = MaterialTheme.typography.bodySmall, fontWeight = if (overdue(o)) FontWeight.SemiBold else FontWeight.Normal,
                                        color = if (overdue(o)) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Spacer(Modifier.width(8.dp))
                                Text(Pricing.naira(o.creditRemainingKobo), style = MaterialTheme.typography.titleSmall.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }
        }
    }

    val ow = owed
    if (payPart && ow != null) {
        var typed by remember { mutableStateOf("") }
        var wrong by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest = { payPart = false }, title = { Text(T.t("Pay a part", "Biya wani ɓangare")) },
            text = {
                Column(Modifier.imePadding()) {
                    Text(T.t("You owe ${Pricing.naira(ow.owedKobo)}. Write how much you are paying.", "Ana binka ${Pricing.naira(ow.owedKobo)}. Rubuta nawa za ka biya."))
                    OutlinedTextField(typed, { typed = it; wrong = "" }, label = { Text(T.t("Amount (₦)", "Adadi (₦)")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                    if (wrong.isNotEmpty()) Text(wrong, color = MaterialTheme.colorScheme.error)
                }
            },
            confirmButton = { TextButton(onClick = {
                val kobo = Pricing.parseNaira(typed)
                if (kobo == null || kobo <= 0L) wrong = T.t("Write an amount, like 5000.", "Rubuta adadi, misali 5000.")
                else if (kobo > ow.owedKobo) wrong = T.t("That is more than you owe.", "Wannan ya fi abin da ake binka.")
                else if (kobo < ow.minPartKobo) wrong = T.t("Pay at least ${Pricing.naira(ow.minPartKobo)}.", "Ka biya aƙalla ${Pricing.naira(ow.minPartKobo)}.")
                else { payPart = false; pay(kobo) }
            }) { Text(T.t("Pay", "Biya")) } },
            dismissButton = { TextButton(onClick = { payPart = false }) { Text(T.t("Close", "Rufe")) } })
    }
}

/** One order: where it stands, what is in it, and - when something is owed on it - paying. */
@Composable
fun OrderScreen(state: AppState, id: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var order by remember(id) { mutableStateOf(Api.orderSeen(id)) }   // as last seen; the server is asked straight away all the same
    var error by remember(id) { mutableStateOf("") }
    var message by remember(id) { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var sentHow by remember(id) { mutableStateOf("") }   // for a return that was approved: how the goods were sent back
    var attempt by remember { mutableIntStateOf(0) }
    var refreshing by remember { mutableStateOf(false) }
    // the name of the payment last started towards a debt, so that on coming back the server can be asked about THAT payment
    var lastReference by remember(id) { mutableStateOf("") }
    var payPart by remember { mutableStateOf(false) }
    var confirmCancel by remember { mutableStateOf(false) }
    var confirmReceived by remember { mutableStateOf(false) }

    // on opening, and every time the app comes back to the front (from the payment page, usually):
    // an order still waiting for money is checked with Paystack, not just read again
    LaunchedEffect(id, attempt, state.resumes) {
        error = ""
        try {
            val seen = order ?: Api.order(id)
            order = if ((seen.status == "AWAITING_PAYMENT" && !seen.payAtPickup) || (owes(seen) && lastReference.isNotEmpty())) Api.verify(id, lastReference) else Api.order(id)
        } catch (e: ApiError) { if (order == null) error = e.message }
        refreshing = false
    }
    fun act(work: suspend () -> Unit) {
        busy = true; message = ""
        scope.launch {
            try { work() } catch (e: ApiError) { message = e.message }
            busy = false
        }
    }
    // how to reach the shop, for the buttons under the bill; if it cannot be fetched they are simply not shown
    LaunchedEffect(Unit) { try { state.shop() } catch (e: ApiError) { } }
    fun startPayment(amountKobo: Long?) = act {
        val started = Api.repay(id, amountKobo)
        lastReference = started.reference
        if (started.payUrl.isNotEmpty()) openPayment(context, started.payUrl)
    }

    val o = order
    // counted once as bought, when this phone first sees it paid for (or taken on credit) - only an order made in the app, in the last day
    LaunchedEffect(o?.id, o?.status) {
        if (o != null && !o.atShop && o.status in setOf("PAID", "PROCESSING", "SHIPPED", "READY_FOR_PICKUP", "DELIVERED") && System.currentTimeMillis() - o.createdAt < 86_400_000L) StoreAnalytics.purchase(o)
    }
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Order", "Oda"), onBack = { state.back() })
        if (o == null) { if (error.isNotEmpty()) Failed(error) { attempt++ } else Loading() }
        else Refreshable(refreshing, { refreshing = true; attempt++ }) { Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            // WHERE IT STANDS (23 December 2026: the page is cards on the grey page, each one matter - before, one long white
            // page of lines and buttons): the label and the day, the figure, the steps, what happens next, and what can be done now
            Card {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    StatusChip(orderWord(o), o.status)
                    Spacer(Modifier.weight(1f))
                    Text(dayTimeText(o.createdAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Spacer(Modifier.height(10.dp))
                Text(Pricing.naira(o.totalKobo), style = MaterialTheme.typography.headlineSmall.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.Bold)   // where it stands is the label above; the figure is what the eye wants next
                Text(o.id, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                // WHERE IT IS ON ITS WAY, as the large shops show it: four steps, and in one line what happens next
                val pickup = o.deliveryMethod == "PICKUP"
                val at = when (o.status) { "AWAITING_PAYMENT", "PAID" -> 0; "PROCESSING" -> 1; "SHIPPED", "READY_FOR_PICKUP" -> 2; "DELIVERED" -> 3; else -> -1 }
                // bought at the shop: paid and taken there and then - no journey to show
                if (o.atShop) Text(T.t("Bought at the shop and taken there.", "An saya a shago kuma an karɓa a can."), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.fillMaxWidth().padding(top = 12.dp).clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant).padding(12.dp))
                if (at >= 0 && !o.atShop) {
                    Steps(listOf(T.t("Ordered", "An yi oda"), T.t("Preparing", "Ana shiryawa"), if (pickup) T.t("Ready", "A shirye") else T.t("On the way", "A hanya"), if (pickup) T.t("Collected", "An ɗauka") else T.t("Delivered", "An kawo")), at)
                    val next = when (o.status) {
                        "AWAITING_PAYMENT" -> if (o.payAtPickup) T.t("Come to the shop, pay and collect it.", "Ka zo shago, ka biya ka ɗauka.") else T.t("Waiting for your payment.", "Ana jiran biyanka.")
                        "PAID" -> T.t("The shop has your order and will start preparing it.", "Shago ya karɓi odarka, zai fara shirya ta.")
                        "PROCESSING" -> if (pickup) T.t("Being prepared. You will be told when it is ready to collect.", "Ana shirya ta. Za a sanar da kai idan ta shirya ka zo ka ɗauka.") else T.t("Being prepared. You will be told when it leaves the shop.", "Ana shirya ta. Za a sanar da kai idan ta fita daga shago.")
                        "SHIPPED" -> T.t("On its way to you. Press \"I have received it\" when it arrives.", "Tana kan hanya zuwa gare ka. Danna \"Na karɓa\" idan ta iso.")
                        "READY_FOR_PICKUP" -> T.t("Ready: come and collect it. Press \"I have received it\" once you have it.", "A shirye take: ka zo ka ɗauka. Danna \"Na karɓa\" bayan ka karɓa.")
                        else -> ""
                    }
                    if (next.isNotEmpty()) Text(next, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onPrimaryContainer, modifier = Modifier.fillMaxWidth().padding(top = 14.dp)
                        .clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f)).padding(12.dp))
                }
                // why the company cancelled it, in the company's own words (as written: it is not ours to translate)
                if (o.cancelReason.isNotEmpty()) Notice(T.t("Why it was cancelled: ", "Dalilin sokewa: ") + o.cancelReason, bad = false)
                if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 8.dp))

                // TO BE PAID AT THE SHOP: nothing to pay here - where, by when, and that the goods wait only once it is paid
                if (o.status == "AWAITING_PAYMENT" && o.payAtPickup) {
                    // (two whole sentences, not one put together: each language words it its own way)
                    Notice(if (o.payBy > 0) T.t("Pay at the shop when you collect, by ${dayTimeText(o.payBy)}. Until it is paid the goods are not set aside, and after that time the order closes.",
                        "Ka biya a shago idan ka zo ɗauka, kafin ${dayTimeText(o.payBy)}. Kafin a biya ba a ware kayan ba, kuma bayan lokacin oda za ta rufe.")
                        else T.t("Pay at the shop when you collect. Until it is paid the goods are not set aside.", "Ka biya a shago idan ka zo ɗauka. Kafin a biya ba a ware kayan ba."), bad = false)
                    state.config?.pickupAddress?.takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium.ownWords(), fontWeight = FontWeight.Medium, modifier = Modifier.padding(top = 8.dp)) }
                    OtherButton(T.t("Cancel this order", "Soke wannan oda"), { confirmCancel = true }, Modifier.padding(top = 12.dp), enabled = !busy)
                } else if (o.status == "AWAITING_PAYMENT") {
                    Text(T.t("We have not received your payment yet. If you have paid, press the button; it can take a minute to arrive.", "Ba mu karɓi biyanka ba tukuna. Idan ka biya, danna maɓallin; yana iya ɗaukar minti ɗaya."),
                        style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 12.dp))
                    if (o.payBy > 0) Text(T.t("Pay before ${dayTimeText(o.payBy)} or the order closes.", "Ka biya kafin ${dayTimeText(o.payBy)}, idan ba haka ba oda za ta rufe."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 2.dp))
                    Spacer(Modifier.height(12.dp))
                    // paying is the first thing offered: the payment page may have been closed, or never have opened
                    if (o.payUrl.isNotEmpty()) {
                        MainButton(T.t("Pay ", "Biya ") + Pricing.naira(o.totalKobo), { openPayment(context, o.payUrl) }, enabled = !busy)
                        OtherButton(T.t("I have paid: check now", "Na biya: duba yanzu"), { act { order = Api.verify(id) } }, Modifier.padding(top = 8.dp), enabled = !busy)
                    } else MainButton(T.t("I have paid: check now", "Na biya: duba yanzu"), { act { order = Api.verify(id) } }, enabled = !busy)
                    TextButton(enabled = !busy, modifier = Modifier.fillMaxWidth().padding(top = 4.dp), onClick = { confirmCancel = true }) { Text(T.t("Cancel this order", "Soke wannan oda"), color = MaterialTheme.colorScheme.error) }
                }

                // paid for, and nobody has begun on it: the buyer may still change their mind, and is given the money back
                if (!o.onCredit && o.status == "PAID") {
                    OtherButton(T.t("Cancel this order", "Soke wannan oda"), { confirmCancel = true }, Modifier.padding(top = 12.dp), enabled = !busy)
                    Text(T.t("You can cancel until we start preparing it. Your money is returned the way you paid.", "Za ka iya sokewa har sai mun fara shiryawa. Za a mayar maka da kuɗinka ta hanyar da ka biya."),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
                }
                // the goods have been sent, or are waiting to be collected: the buyer can say they have them
                if (o.status == "SHIPPED" || o.status == "READY_FOR_PICKUP") MainButton(T.t("I have received it", "Na karɓa"), { confirmReceived = true }, Modifier.padding(top = 14.dp), enabled = !busy)
            }

            // ON CREDIT: what has been paid, what is left and by when, and paying it
            if (o.onCredit) Card {
                Text(T.t("On credit", "Bashi"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                if (owes(o)) {
                    MoneyRow(T.t("Paid so far", "An biya zuwa yanzu"), Pricing.naira(o.creditPaidKobo))
                    MoneyRow(T.t("Left to pay", "Saura"), Pricing.naira(o.creditRemainingKobo), strong = true)
                    Text(if (overdue(o)) T.t("This was due on ${dayText(o.creditDueAt)}. Pay it to buy on credit again.", "Ranar biya ta wuce tun ${dayText(o.creditDueAt)}. Ka biya don sake ɗaukar bashi.")
                        else T.t("Pay by ${dayText(o.creditDueAt)}. You may pay in parts.", "Ka biya kafin ${dayText(o.creditDueAt)}. Za ka iya biya kaɗan-kaɗan."),
                        style = MaterialTheme.typography.bodyMedium, color = if (overdue(o)) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 2.dp))
                    Spacer(Modifier.height(12.dp))
                    MainButton(T.t("Pay all · ", "Biya duka · ") + Pricing.naira(o.creditRemainingKobo), { startPayment(null) }, enabled = !busy)
                    if (o.creditRemainingKobo > o.minPartKobo) OtherButton(T.t("Pay a part", "Biya wani ɓangare"), { payPart = true }, Modifier.padding(top = 8.dp), enabled = !busy)
                    if (lastReference.isNotEmpty()) TextButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { act { order = Api.verify(id, lastReference) } }) { Text(T.t("I have paid: check now", "Na biya: duba yanzu")) }
                    if (o.status == "PAID" && o.creditPaidKobo == 0L) TextButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { confirmCancel = true }) { Text(T.t("Cancel this order", "Soke wannan oda"), color = MaterialTheme.colorScheme.error) }
                } else if (o.creditState == "SETTLED") Text(T.t("Paid in full. Thank you.", "An biya duka. Mun gode."), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.tertiary)
                if (o.payments.isNotEmpty()) HorizontalDivider(Modifier.padding(vertical = 8.dp), color = MaterialTheme.colorScheme.outlineVariant)
                o.payments.forEach { p -> MoneyRow(dayTimeText(p.at) + if (p.by == "ADMIN") T.t(" · at the shop", " · a shago") else "", Pricing.naira(p.amountKobo)) }
            }

            // THE GOODS: each with its picture, how many and what it came to; then delivery, the discount and the total
            Card {
                Text(T.t("Goods", "Kaya"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                o.items.forEach { i ->
                    Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        ProductImage(i.image, Modifier.size(48.dp), corner = 10.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(i.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Text("${i.qty} ${unitWord(i.unit, i.qty)} × ${Pricing.naira(i.unitPriceKobo)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Spacer(Modifier.width(8.dp))
                        Text(Pricing.naira(i.lineKobo), style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.SemiBold)
                    }
                }
                HorizontalDivider(Modifier.padding(top = 14.dp, bottom = 6.dp), color = MaterialTheme.colorScheme.outlineVariant)
                if (!o.atShop) MoneyRow(T.t("Delivery", "Kawowa"), if (o.deliveryKobo == 0L) T.t("Free", "Kyauta") else Pricing.naira(o.deliveryKobo))
                if (o.discountKobo > 0) MoneyRow(T.t("Discount", "Rangwame"), "−" + Pricing.naira(o.discountKobo))
                MoneyRow(T.t("Total", "Jimilla"), Pricing.naira(o.totalKobo), strong = true)
            }

            // HOW IT REACHES THEM: the way chosen, the tracking number, and - between its states - where it is: packed, out
            // for delivery; who carries it; when it is expected; the picture taken when it was handed over
            val tr = o.track
            if (!o.atShop) Card {
                Text(T.t("Delivery", "Kawowa"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text(o.deliveryText, style = MaterialTheme.typography.bodyMedium)
                if (o.tracking.isNotEmpty()) Text(T.t("Tracking number: ", "Lambar bin sawu: ") + o.tracking, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 6.dp))
                if (tr.stage == "PACKED") Text(T.t("Packed: waiting to leave the shop", "An ɗaure: tana jiran fita daga shago"), fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(top = 8.dp))
                if (tr.stage == "OUT_FOR_DELIVERY") Text(T.t("Out for delivery: on its way to you", "Tana hanyar isowa gare ka"), fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(top = 8.dp))
                if (tr.carrier.isNotEmpty()) Text(T.t("Carried by: ", "Mai kawowa: ") + tr.carrier, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 4.dp))
                if (tr.etaAt > 0 && o.status != "DELIVERED") Text(T.t("Expected: ", "Ana sa ran isowa: ") + dayText(tr.etaAt), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 2.dp))
                if (tr.note.isNotEmpty()) Text(tr.note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                if (tr.proof.isNotEmpty()) {
                    Text(T.t("Picture taken at delivery", "Hoton da aka ɗauka lokacin kaiwa"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
                    ProductImage(tr.proof, Modifier.padding(top = 4.dp).height(160.dp).width(160.dp))
                }
            }

            // GOODS RETURNED: where a return asked for on this order stands (its own card)
            o.ret?.let { r -> ReturnCard(o, r, busy, sentHow, { sentHow = it }, onCancel = { act { order = Api.cancelReturn(o.id) } }, onSent = { how -> act { order = Api.returnSent(o.id, "", "", how) } }) }

            // BUY IT AGAIN, HELP, THE PAPERS: a trader buys the same things again and again; then returns and reports; then the invoice
            Card {
                // one press puts this order back in the basket (as many of each as the shop still has; what it no longer sells is left out and said so)
                OtherButton(T.t("Order these again", "Sake wannan oda"), {
                    act {
                        var missing = 0
                        for (i in o.items) {
                            if (i.productId.isEmpty()) { missing++; continue }
                            try { val p = Api.product(i.productId); if (p.stock >= p.minQty) state.basket.put(p, i.qty) else missing++ } catch (e: ApiError) { missing++ }
                        }
                        if (missing == o.items.size) message = T.t("None of these goods can be bought right now.", "Babu ɗaya daga cikin waɗannan kayan da ake iya saya yanzu.")
                        else state.tab(Screen.Basket)
                    }
                }, enabled = !busy, icon = Icons.Filled.Refresh)   // (outlined: the main thing to press on this page is in the card above it)
                if (o.ret != null || o.returnBy > System.currentTimeMillis() || o.disputeId.isNotEmpty() || o.status in listOf("PAID", "PROCESSING", "SHIPPED", "READY_FOR_PICKUP", "DELIVERED"))
                    Text(T.t("Need help with this order?", "Kana buƙatar taimako da wannan oda?"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 18.dp))
                // (a new return only when none is open: one at a time)
                if (o.returnBy > System.currentTimeMillis() && (o.ret == null || o.ret.status in listOf("REJECTED", "CANCELLED", "REFUNDED"))) {
                    OtherButton(T.t("Return goods", "Mayar da kaya") + " · " + T.t("until ", "har zuwa ") + dayText(o.returnBy), { state.open(Screen.ReturnPage(o.id)) }, Modifier.padding(top = 8.dp))
                    Text(T.t("For goods that are damaged, wrong or not wanted: send them back and get your money back.", "Don kayan da suka lalace, ba daidai ba, ko ba ka so: ka mayar da su a mayar maka da kuɗinka."),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp, start = 4.dp))
                }
                // SOMETHING WENT WRONG with this order: a report the shop must answer and settle (one for an order; once made, the way back to it)
                if (o.disputeId.isNotEmpty()) OtherButton(T.t("Your report of this order", "Ƙarar da ka kai kan wannan oda") + " · " + o.disputeId, { state.open(Screen.TicketPage(o.disputeId)) }, Modifier.padding(top = 8.dp))
                else if (o.status in listOf("PAID", "PROCESSING", "SHIPPED", "READY_FOR_PICKUP", "DELIVERED")) {
                    OtherButton(T.t("Report a problem with this order", "Kai ƙarar matsalar wannan oda"), { state.open(Screen.NewTicketPage(o.id, true)) }, Modifier.padding(top = 8.dp))
                    Text(T.t("For anything else: it has not arrived, it is late, the bill is wrong. The shop answers here.", "Don wani abu dabam: bai iso ba, ya jinkirta, kuɗin ba daidai ba. Shago zai amsa a nan."),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp, start = 4.dp))
                }
                // EVERY CREDIT NOTE of this order, to read, save or send: one for each lot of goods the shop took back - and, for a
                // cancelled order that had an invoice, the one that cancels it (numbered when first opened, if it was not yet)
                if (o.creditNotes.isNotEmpty() || o.cancelNote || o.invoiceNo.isNotEmpty()) Text(T.t("Papers", "Takardu"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 18.dp))
                o.creditNotes.forEach { n -> MenuRow(T.t("Credit note", "Takardar mayar da kuɗi"), n.number, icon = Icons.AutoMirrored.Filled.List) { state.open(Screen.CreditNotePage(o.id, n.returnId)) } }
                if (o.cancelNote && o.creditNotes.none { it.returnId.isEmpty() }) MenuRow(T.t("Credit note", "Takardar mayar da kuɗi"), icon = Icons.AutoMirrored.Filled.List) { state.open(Screen.CreditNotePage(o.id, "")) }
                // a sold order has an invoice, with a receipt for each payment: to read, save as PDF, or send
                if (o.invoiceNo.isNotEmpty()) MenuRow(T.t("Invoice and receipts", "Takardar oda da rasit"), o.invoiceNo, icon = Icons.AutoMirrored.Filled.List) { state.open(Screen.InvoicePage(o.id)) }
                // (an order not yet sold has none: its details can still be sent as words)
                else OtherButton(T.t("Share receipt", "Tura rasit"), {
                    val text = receiptText(o)
                    try { context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { }
                }, Modifier.padding(top = 12.dp), icon = Icons.Filled.Share)
                Text(T.t("A question about this order?", "Kana da tambaya game da wannan oda?"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 16.dp))
                ContactShop(state.config, Modifier.padding(top = 8.dp))
            }

            // WHAT HAS HAPPENED, newest first, on a line of dots
            Card {
                Text(T.t("What has happened", "Abin da ya faru"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(10.dp))
                // each change of state once: a payment towards a debt is written into the history under the
                // state the order was in, and is already listed above with its amount
                val steps = o.timeline.filterIndexed { i, s -> i == 0 || s.status != o.timeline[i - 1].status }.reversed()
                steps.forEachIndexed { i, s ->
                    Row(Modifier.height(androidx.compose.foundation.layout.IntrinsicSize.Min)) {
                        Column(Modifier.width(18.dp).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                            Box(Modifier.padding(top = 5.dp).size(10.dp).clip(CircleShape).background(if (i == 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline))
                            if (i < steps.size - 1) Box(Modifier.padding(top = 3.dp).width(2.dp).weight(1f).background(MaterialTheme.colorScheme.outlineVariant))
                        }
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.padding(bottom = 14.dp)) {
                            Text(orderWord(o, s.status), style = MaterialTheme.typography.bodyMedium, fontWeight = if (i == 0) FontWeight.SemiBold else FontWeight.Normal)
                            Text(dayTimeText(s.at), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
        } }
    }

    if (confirmCancel) AlertDialog(onDismissRequest = { confirmCancel = false }, title = { Text(T.t("Cancel this order?", "A soke wannan oda?")) },
        text = { Text(if (order?.status == "PAID" && order?.onCredit == false) T.t("The goods go back to the shop, and your money is returned the way you paid. That can take a few days to reach you.", "Kayan za su koma shago, kuma za a mayar maka da kuɗinka ta hanyar da ka biya. Yana iya ɗaukar ƴan kwanaki kafin ya iso.")
            else T.t("The goods go back to the shop for others to buy.", "Kayan za su koma shago don wasu su saya.")) },
        confirmButton = { TextButton(onClick = { confirmCancel = false; act { Api.cancel(id); order = Api.order(id) } }) { Text(T.t("Cancel order", "Soke oda"), color = MaterialTheme.colorScheme.error) } },   // (what cannot be undone, in the colour of harm)
        dismissButton = { TextButton(onClick = { confirmCancel = false }) { Text(T.t("Keep it", "A bar ta")) } })

    // said once, and it closes the order: asked about first, so that a slip of the thumb does not
    if (confirmReceived) AlertDialog(onDismissRequest = { confirmReceived = false }, title = { Text(T.t("You have the goods?", "Kayan sun iso hannunka?")) },
        text = { Text(T.t("Say yes only when everything in this order is with you. It closes the order.", "Ka ce eh ne kawai idan duk kayan wannan oda suna hannunka. Wannan zai rufe odar.")) },
        confirmButton = { TextButton(onClick = { confirmReceived = false; act { order = Api.received(id) } }) { Text(T.t("Yes, I have them", "Eh, na karɓa")) } },
        dismissButton = { TextButton(onClick = { confirmReceived = false }) { Text(T.t("Not yet", "Tukuna")) } })

    if (payPart && o != null) {
        var typed by remember { mutableStateOf("") }
        var wrong by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest = { payPart = false }, title = { Text(T.t("Pay a part", "Biya wani ɓangare")) },
            text = {
                Column(Modifier.imePadding()) {
                    Text(T.t("${Pricing.naira(o.creditRemainingKobo)} is left. Pay at least ${Pricing.naira(o.minPartKobo)}.", "Saura ${Pricing.naira(o.creditRemainingKobo)}. Ka biya aƙalla ${Pricing.naira(o.minPartKobo)}."))
                    OutlinedTextField(typed, { typed = it; wrong = "" }, label = { Text(T.t("Amount (₦)", "Adadi (₦)")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                    if (wrong.isNotEmpty()) Text(wrong, color = MaterialTheme.colorScheme.error)
                }
            },
            confirmButton = { TextButton(onClick = {
                val kobo = Pricing.parseNaira(typed)
                if (kobo == null || kobo <= 0L) wrong = T.t("Write an amount, like 5000.", "Rubuta adadi, misali 5000.")
                else if (kobo > o.creditRemainingKobo) wrong = T.t("That is more than what is left.", "Wannan ya fi abin da ya rage.")
                else if (kobo < o.creditRemainingKobo && kobo < o.minPartKobo) wrong = T.t("Pay at least ${Pricing.naira(o.minPartKobo)}.", "Ka biya aƙalla ${Pricing.naira(o.minPartKobo)}.")
                else { payPart = false; startPayment(kobo) }
            }) { Text(T.t("Pay", "Biya")) } },
            dismissButton = { TextButton(onClick = { payPart = false }) { Text(T.t("Close", "Rufe")) } })
    }
}


/**
 * WHERE A RETURN STANDS, for the buyer (18 December 2026): the four steps every return goes through, the one it is
 * at, and - in one box - what the buyer has to do now, if anything. Approved: where to bring the goods (the shop's own
 * address and numbers) and two plain ways to say they are on their way. Money: how much, and which way it comes.
 */
@Composable
private fun ReturnCard(o: Order, r: ReturnInfo, busy: Boolean, sentHow: String, onSentHow: (String) -> Unit, onCancel: () -> Unit, onSent: (String) -> Unit) {
    val shop = Api.configSeen()
    val ended = r.status == "REJECTED" || r.status == "CANCELLED"
    val at = when (r.status) { "REQUESTED" -> 0; "APPROVED" -> 1; "REFUNDING", "REFUND_DUE" -> 2; "REFUNDED" -> 3; else -> -1 }
    var byCarrier by remember(r.id) { mutableStateOf(false) }
    Card {
        Text(T.t("Your return", "Mayar da kayanka"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(returnWord(r.status), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold,
            color = if (r.status == "REJECTED") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
        if (!ended) ReturnSteps(at)
        // WHAT TO DO NOW - one box, in plain words
        val now: String = when (r.status) {
            "REQUESTED" -> T.t("The shop is looking at your request. Keep the goods as they are until it answers.", "Shago yana duba buƙatarka. Ka bar kayan yadda suke har ya amsa.")
            "APPROVED" -> if (r.sentBack) T.t("You said the goods are on their way. The shop will check them when they arrive, then return your money.", "Ka ce kayan suna kan hanya. Shago zai duba su idan sun iso, sannan ya mayar maka da kuɗinka.")
                else T.t("Bring or send the goods back to the shop, then tell us below.", "Kai ko aika kayan zuwa shago, sannan ka sanar da mu a ƙasa.")
            "REFUNDING" -> T.t("${Pricing.naira(r.refundKobo)} is on its way back to the card or account you paid with. Banks can take a few working days.", "${Pricing.naira(r.refundKobo)} yana kan hanyar komawa katin ko asusun da ka biya da shi. Bankuna kan ɗauki 'yan kwanakin aiki.")
            "REFUND_DUE" -> T.t("The shop will hand ${Pricing.naira(r.refundKobo)} back to you itself, by transfer or in cash.", "Shago zai mayar maka da ${Pricing.naira(r.refundKobo)} da kansa, ta transfer ko kuɗi a hannu.")
            "REFUNDED" -> if (r.refundKobo <= 0) T.t("The goods were received. Nothing was due to be given back.", "An karɓi kayan. Babu kuɗin da ya kamata a mayar.")
                else if (o.onCredit) T.t("${Pricing.naira(r.refundKobo)} was given for the goods: taken off what you owe (and anything you had paid beyond it returned to you).", "An ba da ${Pricing.naira(r.refundKobo)} na kayan: an rage daga bashinka (abin da ka riga ka biya fiye da haka an mayar maka).")
                else T.t("${Pricing.naira(r.refundKobo)} was returned to you.", "An mayar maka da ${Pricing.naira(r.refundKobo)}.")
            "REJECTED" -> T.t("The shop did not accept this return.", "Shago bai karɓi wannan mayarwa ba.")
            else -> ""
        }
        if (now.isNotEmpty()) Text(now, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onPrimaryContainer, modifier = Modifier.fillMaxWidth().padding(top = 14.dp)
            .clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f)).padding(12.dp))
        if (r.note.isNotEmpty()) Text(T.t("The shop says: ", "Shago ya ce: ") + r.note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))

        if (r.status == "APPROVED" && !r.sentBack) {
            // where to bring them: the shop's own address and numbers
            if (shop != null && shop.pickupAddress.isNotEmpty()) {
                Text(T.t("Bring them to", "Kai su zuwa"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 10.dp))
                Text(shop.pickupAddress, style = MaterialTheme.typography.bodyMedium.ownWords(), fontWeight = FontWeight.Medium)
            }
            ContactShop(shop, Modifier.padding(top = 8.dp))
            Text(T.t("How are the goods coming back?", "Ta yaya kayan za su dawo?"), style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(top = 12.dp))
            MainButton(T.t("I brought them to the shop", "Na kai su shago da kaina"), { onSent("Brought to the shop by the buyer") }, Modifier.padding(top = 8.dp), enabled = !busy)
            if (!byCarrier) OtherButton(T.t("I sent them by a carrier", "Na aiko su ta mai kawowa"), { byCarrier = true }, Modifier.padding(top = 8.dp), enabled = !busy)
            else {
                OutlinedTextField(value = sentHow, onValueChange = { if (it.length <= 120) onSentHow(it) }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp), singleLine = true,
                    label = { Text(T.t("Carrier and waybill number", "Mai kawowa da lambar waybill")) }, placeholder = { Text(T.t("e.g. GIG, 123456789", "misali GIG, 123456789")) })
                OtherButton(T.t("Tell the shop", "Sanar da shago"), { onSent(sentHow.trim()) }, Modifier.padding(top = 8.dp), enabled = !busy && sentHow.trim().length >= 3)
            }
        }
        // not yet answered: it can be taken back
        if (r.status == "REQUESTED") TextButton(enabled = !busy, onClick = onCancel) { Text(T.t("Cancel this request", "Soke wannan buƙatar")) }
    }
}

/** The four steps of every return, as dots on a line: done, now, to come. */
@Composable
private fun ReturnSteps(at: Int) = Steps(listOf(T.t("Asked", "An nema"), T.t("Approved", "An amince"), T.t("Goods back", "Kaya sun dawo"), T.t("Money back", "Kuɗi sun dawo")), at)

/** Steps as dots on a line - done, now, to come - each with its word under it. */
@Composable
private fun Steps(words: List<String>, at: Int) {
    Row(Modifier.fillMaxWidth().padding(top = 12.dp)) {
        words.forEachIndexed { i, w ->
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f).height(2.dp).background(if (i == 0) Color.Transparent else if (i <= at) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant))
                    Box(Modifier.size(if (i == at) 14.dp else 10.dp).clip(CircleShape).background(if (i <= at) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant))
                    Box(Modifier.weight(1f).height(2.dp).background(if (i == words.size - 1) Color.Transparent else if (i < at) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant))
                }
                // (up to two lines, each under its own dot: on one line a long step ran into the next with big letters - 24 Dec 2026)
                Text(w, style = MaterialTheme.typography.labelSmall, fontWeight = if (i == at) FontWeight.Bold else FontWeight.Normal, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    color = if (i <= at) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp, start = 2.dp, end = 2.dp))
            }
        }
    }
}

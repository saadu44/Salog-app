package com.salog.store.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.ui.draw.shadow
import androidx.compose.foundation.clickable
import androidx.compose.material3.Checkbox
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.google.firebase.auth.EmailAuthProvider
import com.google.firebase.auth.FirebaseAuth
import com.salog.store.Api
import com.salog.store.ApiError
import com.salog.store.AppState
import com.salog.store.Me
import com.salog.store.Pricing
import com.salog.store.Profile
import com.salog.store.Screen
import com.salog.store.T
import kotlinx.coroutines.launch

/*
 * THE TRADER'S OWN PAGE, laid out as the large shopping apps lay theirs out (17 December 2026):
 *   - who this is, at the top: a round mark, the shop's name, the e-mail, the number and the place - and "Edit";
 *   - credit, when it applies, as one card that says first what can still be taken;
 *   - then the rest in named groups of plain lines, each leading somewhere: what has happened (notices, money given
 *     back, help), the app's settings (language, and for the company's own people the order alerts), reaching the
 *     shop, and the account itself (privacy, sign out, delete - last, in the colour of harm).
 * Changing the shop's details, and asking for credit, are pages of their own within this one (EDIT, ASK), opened from
 * their lines and closed by "back"; the page no longer opens on a form. (Before: the form at the top, always open, and
 * every other matter in a card of its own, one after another down a long page.)
 */
private enum class Part { MAIN, EDIT, ASK }

@Composable
fun AccountScreen(state: AppState, onSignOut: () -> Unit, onLanguage: (String?) -> Unit) {
    val before = remember { Api.meSeen() }   // one's own details as last seen: the page opens on them, then asks the server
    var me by remember { mutableStateOf(before) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    var part by remember { mutableStateOf(Part.MAIN) }
    var said by remember { mutableStateOf("") }        // what the last change came to, said once at the top of the page
    // how to reach the shop; if it cannot be fetched its lines are simply not shown
    LaunchedEffect(Unit) { try { state.shop() } catch (e: ApiError) { } }
    LaunchedEffect(attempt, state.resumes) {
        error = ""
        try { me = Api.me() } catch (e: ApiError) { if (me == null) error = e.message }
    }
    // "back" closes a page of this page first
    BackHandler(enabled = part != Part.MAIN) { part = Part.MAIN }

    val m = me
    when {
        m == null -> Column(Modifier.fillMaxSize()) {
            Header(T.t("My account", "Asusuna"), onBack = { state.back() })
            if (error.isNotEmpty()) Failed(error) { attempt++ } else Loading()
        }
        part == Part.EDIT -> EditDetails(m, onBack = { part = Part.MAIN }) { saved -> me = saved; said = T.t("Your details are saved.", "An adana bayananka."); part = Part.MAIN }
        part == Part.ASK -> AskForCredit(m, onBack = { part = Part.MAIN }, onEdit = { part = Part.EDIT }) { saved -> me = saved; said = T.t("Your request has been sent.", "An aika buƙatarka."); part = Part.MAIN }
        else -> AccountMain(state, m, said, onSignOut, onLanguage, onEdit = { said = ""; part = Part.EDIT }, onAsk = { said = ""; part = Part.ASK }) { me = it }
    }
}

@Composable
private fun AccountMain(state: AppState, m: Me, said: String, onSignOut: () -> Unit, onLanguage: (String?) -> Unit,
                        onEdit: () -> Unit, onAsk: () -> Unit, changed: (Me) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var deleting by remember { mutableStateOf(false) }
    var fetchingData by remember { mutableStateOf(false) }
    var choosingLanguage by remember { mutableStateOf(false) }
    var alertsBusy by remember { mutableStateOf(false) }
    var alertsSaid by remember { mutableStateOf("") }
    val email = FirebaseAuth.getInstance().currentUser?.email ?: ""
    val p = m.profile

    val tones = LocalStoreTones.current
    Column(Modifier.fillMaxSize()) {
        // (23 December 2026) the account wears the brand's band at its top, as the shop's front does: the two places a
        // trader comes back to most are one family
        BandHeader(T.t("My account", "Asusuna"), onBack = { state.back() })
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 12.dp)) {
            // ---- who this is, on the band: the person's name first (when given), the shop's under it; then, in a white
            // card half on the band, how they are reached and where they are, and the way to change it
            val called = p.name.ifEmpty { p.shopName.ifEmpty { email.substringBefore('@') } }
            val under = if (p.name.isNotEmpty() && p.shopName.isNotEmpty()) p.shopName else email
            Column(Modifier.fillMaxWidth().bleed(16.dp)) {
                Row(Modifier.fillMaxWidth().background(tones.band).padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 18.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(60.dp).clip(CircleShape).background(tones.onBand), contentAlignment = Alignment.Center) {
                        Text(called.take(1).uppercase(), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = tones.band)
                    }
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(called, style = MaterialTheme.typography.titleLarge, color = tones.onBand, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(under, style = MaterialTheme.typography.bodyMedium, color = tones.onBandQuiet, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (under != email && email.isNotEmpty()) Text(email, style = MaterialTheme.typography.bodySmall, color = tones.onBandQuiet, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                Box(Modifier.fillMaxWidth()) {
                    // the band goes on behind the top of the card: the card sits half on it
                    Box(Modifier.fillMaxWidth().height(30.dp).background(tones.band))
                    Column(Modifier.padding(horizontal = 16.dp).fillMaxWidth().shadow(4.dp, RoundedCornerShape(18.dp)).clip(RoundedCornerShape(18.dp)).background(MaterialTheme.colorScheme.surface)
                        .padding(horizontal = 16.dp, vertical = 8.dp)) {
                        Fact(Icons.Filled.Phone, if (p.phone.isEmpty()) T.t("No phone number yet", "Babu lambar waya tukuna") else leftToRight(com.salog.store.Phones.pretty(p.phone)), missing = p.phone.isEmpty())
                        // (the state for one who lives in Nigeria; for one who lives elsewhere, their country)
                        Fact(Icons.Filled.Place, listOf(p.market, if (m.country == "NG") p.state else com.salog.store.Phones.name(m.country, T.lang)).filter { it.isNotEmpty() }.joinToString(", ").ifEmpty { T.t("No market or state yet", "Babu kasuwa ko jiha tukuna") }, missing = p.market.isEmpty() && p.state.isEmpty())
                        OtherButton(T.t("Edit details", "Gyara bayanai"), onEdit, Modifier.padding(top = 6.dp, bottom = 8.dp), icon = Icons.Filled.Edit)
                    }
                }
            }
            if (said.isNotEmpty()) { Notice(said, bad = false) }
            // WAITING FOR THE SHOP: the number they gave is on their record at the shop (they bought there before the app) -
            // the shop joins the two once it sees it is them; then what they bought and owe there shows here
            if (m.joinAsked) {
                Spacer(Modifier.height(12.dp))
                Card {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.Info, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(T.t("Your shop record is being joined", "Ana haɗa rikodinka na shago"), fontWeight = FontWeight.SemiBold)
                            Text(T.t("Your number is on a customer record at the shop. The shop has been told and will join it to this account once it sees it is you. Then what you bought and owe at the shop shows here.",
                                "Lambarka tana a rikodin abokin ciniki a shago. An sanar da shagon, kuma zai haɗa shi da wannan asusun idan ya tabbatar kai ne. Sannan abin da ka saya da bashinka a shago za su bayyana a nan."),
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            } else if (!m.detailsSaved) {
                Spacer(Modifier.height(12.dp))
                Card(onClick = onEdit) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.Info, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(T.t("Complete your shop details", "Kammala bayanan shagonka"), fontWeight = FontWeight.SemiBold)
                            Text(T.t("Your name, your shop's name and a phone number, for orders and credit.", "Sunanka, sunan shagonka da lambar waya, don oda da bashi."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.outline)
                    }
                }
            }

            // ---- credit
            if (m.creditOffered || m.credit.state != "NONE") {
                Group(T.t("Credit", "Bashi"))
                CreditCard(state, m, onAsk)
            }

            // ---- what has happened
            Group(T.t("Activity", "Abubuwan da suka faru"))
            Card(Modifier, null) {
                Line(Icons.Filled.ShoppingCart, T.t("My orders", "Odata")) { state.tab(Screen.Orders) }
                Divider()
                Line(Icons.Filled.Favorite, T.t("Saved for later", "Kayan da na ajiye")) { state.open(Screen.SavedPage) }
                Divider()
                Line(Icons.Filled.Notifications, T.t("Notifications", "Sanarwa")) { state.open(Screen.NoticesPage) }
                Divider()
                Line(Icons.Filled.Refresh, T.t("Money returned to me", "Kuɗin da aka mayar min")) { state.open(Screen.RefundsPage) }
                // what was paid towards the debt, each with its receipt
                if (m.credit.state == "APPROVED" || m.credit.state == "SUSPENDED") { Divider(); Line(Icons.AutoMirrored.Filled.List, T.t("Debt payments and receipts", "Biyan bashi da rasit")) { state.open(Screen.DebtReceiptsPage) } }
                Divider()
                Line(Icons.Filled.Info, T.t("Help and complaints", "Taimako da ƙorafi")) { state.open(Screen.SupportPage) }
            }

            // ---- the app's settings
            Group(T.t("Settings", "Saituna"))
            Card(Modifier, null) {
                Line(Icons.Filled.Settings, T.t("Language", "Harshe"), value = if (T.followsPhone) T.t("Phone's language", "Yaren waya") else T.NAMES[T.lang] ?: "English") { choosingLanguage = true }
                // only the company's own people see this: a notice on this phone whenever there is an order to prepare
                if (m.admin) {
                    Divider()
                    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.Notifications, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        Spacer(Modifier.width(16.dp))
                        Column(Modifier.weight(1f)) {
                            Text(T.t("New order alerts", "Sanarwar sabbin oda"), style = MaterialTheme.typography.bodyLarge)
                            Text(alertsSaid.ifEmpty { T.t("For the company: on this phone", "Na kamfani: a wannan wayar") }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Switch(checked = m.alerts, enabled = !alertsBusy, onCheckedChange = { on ->
                            alertsBusy = true; alertsSaid = ""
                            scope.launch {
                                try { Api.setAlerts(on); changed(Api.me()) } catch (e: ApiError) { alertsSaid = e.message }
                                alertsBusy = false
                            }
                        })
                    }
                }
            }

            // ---- reaching the shop (only when the company has given a way)
            val shop = state.config
            if (shop != null && (shop.contactPhone.isNotEmpty() || shop.contactWhatsapp.isNotEmpty())) {
                Group(T.t("Contact the shop", "Tuntuɓi shago"))
                Card(Modifier, null) {
                    // (the numbers read left to right on every screen: on an Arabic one "+234..." read "234...+" - 24 Dec 2026)
                    if (shop.contactPhone.isNotEmpty()) Line(Icons.Filled.Call, T.t("Call the shop", "Kira shago"), value = leftToRight(shop.contactPhone)) { openLink(context, "tel:" + shop.contactPhone) }
                    if (shop.contactPhone.isNotEmpty() && shop.contactWhatsapp.isNotEmpty()) Divider()
                    if (shop.contactWhatsapp.isNotEmpty()) Line(Icons.AutoMirrored.Filled.Send, "WhatsApp", value = leftToRight("+" + shop.contactWhatsapp)) { openLink(context, "https://wa.me/" + shop.contactWhatsapp) }
                }
            }

            // ---- the account itself
            Group(T.t("Account", "Asusu"))
            Card(Modifier, null) {
                Line(Icons.Filled.Lock, T.t("Privacy policy", "Manufar sirri")) { openLink(context, Api.BASE_URL + "/privacy") }
                Divider()
                // EVERYTHING THE SHOP KEEPS ABOUT ME, as one file - kept, or sent where they choose (the right to see one's data)
                Line(Icons.Filled.Info, if (fetchingData) T.t("Getting your data...", "Ana karɓo bayananka...") else T.t("Download my data", "Sauke bayanaina"), arrow = false) {
                    if (fetchingData) return@Line
                    fetchingData = true
                    scope.launch {
                        try {
                            val file = com.salog.store.Papers.keep(context, "salog-store-my-data.json", Api.myData().toByteArray(Charsets.UTF_8))
                            com.salog.store.Papers.share(context, file)
                        } catch (e: ApiError) { android.widget.Toast.makeText(context, e.message, android.widget.Toast.LENGTH_LONG).show() }
                        catch (e: Exception) { android.widget.Toast.makeText(context, T.t("Could not get your data. Try again.", "Ba a iya karɓo bayananka ba. Sake gwadawa."), android.widget.Toast.LENGTH_LONG).show() }
                        fetchingData = false
                    }
                }
                Divider()
                Line(Icons.AutoMirrored.Filled.ExitToApp, T.t("Sign out", "Fita"), arrow = false, onClick = onSignOut)
                Divider()
                Line(Icons.Filled.Delete, T.t("Delete my account", "Share asusuna"), danger = true, arrow = false) { deleting = true }
            }

            // which build this is: what the company asks for when someone reports a problem
            Text("Salog Store ${com.salog.store.buildName(context)}", modifier = Modifier.fillMaxWidth().padding(top = 16.dp),
                textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(24.dp))
        }
    }

    if (choosingLanguage) LanguageDialog(onPick = { onLanguage(it); choosingLanguage = false }, onClose = { choosingLanguage = false })
    if (deleting) DeleteAccountDialog(onClose = { deleting = false })
}

/** Credit, as one card: what can still be taken first, then how much of the limit is used, then what to do. */
@Composable
private fun CreditCard(state: AppState, m: Me, onAsk: () -> Unit) {
    val c = m.credit
    Card {
        when (c.state) {
            "APPROVED" -> {
                Text(T.t("You can still take", "Za ka iya ɗauka"), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(Pricing.naira(c.availableKobo), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                val used = if (c.limitKobo > 0) (c.owedKobo.toFloat() / c.limitKobo.toFloat()).coerceIn(0f, 1f) else 0f
                Box(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 6.dp).height(8.dp).clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.outlineVariant)) {
                    Box(Modifier.fillMaxWidth(used).height(8.dp).clip(RoundedCornerShape(50)).background(if (m.overdue > 0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary))
                }
                Text(T.t("You owe ${Pricing.naira(c.owedKobo)} of your ${Pricing.naira(c.limitKobo)} limit · ${c.termDays} days to pay each order",
                    "Ana binka ${Pricing.naira(c.owedKobo)} cikin iyakar ${Pricing.naira(c.limitKobo)} · kwana ${c.termDays} na biyan kowace oda"),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (m.overdue > 0) {
                    Spacer(Modifier.height(10.dp))
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.errorContainer).padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.Warning, contentDescription = null, tint = MaterialTheme.colorScheme.onErrorContainer)
                        Spacer(Modifier.width(10.dp))
                        Text(T.t("A payment is overdue. Pay it to take more on credit.", "Akwai biyan da lokacinsa ya wuce. Ka biya don sake ɗaukar bashi."), Modifier.weight(1f),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onErrorContainer)
                    }
                }
                if (c.owedKobo > 0) MainButton(T.t("Pay what I owe", "Biya bashina"), { state.open(Screen.OwedPage) }, Modifier.padding(top = 12.dp))
                Divider()
                Line(Icons.AutoMirrored.Filled.List, T.t("Credit statement", "Bayanin bashi"), value = "PDF") { state.open(Screen.StatementPage) }
            }
            "REQUESTED" -> Status(T.t("Request sent", "An aika buƙata"), T.t("The company is looking at your request. The answer will be here.", "Kamfani yana duba buƙatarka. Amsar za ta bayyana a nan."))
            "SUSPENDED" -> {
                Status(T.t("Credit on hold", "An dakatar da bashi"), T.t("Contact the company.", "Tuntuɓi kamfani.") + if (c.note.isNotEmpty()) " (${c.note})" else "", bad = true)
                if (c.owedKobo > 0) {
                    MoneyRow(T.t("You owe", "Ana binka"), Pricing.naira(c.owedKobo), strong = true)
                    MainButton(T.t("Pay what I owe", "Biya bashina"), { state.open(Screen.OwedPage) }, Modifier.padding(top = 8.dp))
                    Divider()
                    Line(Icons.AutoMirrored.Filled.List, T.t("Credit statement", "Bayanin bashi"), value = "PDF") { state.open(Screen.StatementPage) }
                }
            }
            else -> {
                if (c.state == "REFUSED") { Status(T.t("Not accepted", "Ba a amince ba"), T.t("Your last request was not accepted.", "Ba a amince da buƙatarka ta ƙarshe ba.") + if (c.note.isNotEmpty()) " (${c.note})" else "", bad = true); Spacer(Modifier.height(10.dp)) }
                Text(T.t("Buy now, pay later", "Saya yanzu, biya daga baya"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(T.t("The company decides who may, and how much.", "Kamfani ne ke yanke wanda zai iya, da adadin."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (c.owedKobo > 0) { Spacer(Modifier.height(6.dp)); MoneyRow(T.t("You owe", "Ana binka"), Pricing.naira(c.owedKobo), strong = true) }
                MainButton(T.t("Ask to buy on credit", "Nemi damar sayen bashi"), onAsk, Modifier.padding(top = 12.dp))
            }
        }
    }
}

/** Changing the shop's details: a page of its own, each field with what it is for, checked before it is sent. */
@Composable
private fun EditDetails(m: Me, onBack: () -> Unit, onSaved: (Me) -> Unit) {
    val scope = rememberCoroutineScope()
    var personName by remember { mutableStateOf(m.profile.name) }
    var shopName by remember { mutableStateOf(m.profile.shopName) }
    var market by remember { mutableStateOf(m.profile.market) }
    var stateName by remember { mutableStateOf(m.profile.state) }
    // the country they live in (chosen at sign-up): changed here too, for Salog and the shop alike
    var country by remember { mutableStateOf(m.country) }
    // the number shown as its country writes it, with that country's code in front (a Nigerian one as "0803 123 4567")
    val shown = remember { com.salog.store.Phones.split(m.profile.phone, m.country) }
    var phoneCountry by remember { mutableStateOf(if (m.profile.phone.isBlank()) m.country else shown.first) }
    var phone by remember { mutableStateOf(if (m.profile.phone.isBlank()) "" else shown.second) }
    var tried by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf("") }
    var pickState by remember { mutableStateOf(false) }
    val nameBad = shopName.trim().length < 2
    val personBad = personName.trim().length < 2 || !Regex("\\p{L}.*\\p{L}").containsMatchIn(personName)   // (letters: the server's rule too)
    val number = Api.mobileNumber(com.salog.store.Phones.full(phone, phoneCountry))
    val phoneBad = number.isEmpty()

    Column(Modifier.fillMaxSize().imePadding()) {
        BandHeader(T.t("Shop details", "Bayanan shago"), onBack = onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            // the person first, then their shop: the shop knows a trader by both, and finds them by either
            OutlinedTextField(personName, { personName = it.take(80) }, label = { Text(T.t("Your full name", "Cikakken sunanka")) }, singleLine = true,
                isError = tried && personBad, keyboardOptions = KeyboardOptions(capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Words),
                leadingIcon = { Icon(Icons.Filled.Person, contentDescription = null) },
                supportingText = { if (tried && personBad) Text(T.t("Write your name.", "Rubuta sunanka.")) else Text(T.t("The shop knows you by it, at the counter too.", "Da shi shago zai gane ka, har a kanta.")) },
                modifier = Modifier.fillMaxWidth())
            OutlinedTextField(shopName, { shopName = it.take(80) }, label = { Text(T.t("Shop or business name", "Sunan shago ko kasuwanci")) }, singleLine = true,
                isError = tried && nameBad, supportingText = { if (tried && nameBad) Text(T.t("Write the name of your shop.", "Rubuta sunan shagonka.")) else Text(T.t("As it should appear on your papers.", "Yadda zai fito a takardunka.")) },
                modifier = Modifier.fillMaxWidth())
            // where they live, then their number with its country's code in front (the code follows the country while no number is written)
            CountryField(country, { country = it; if (phone.isBlank()) phoneCountry = it }, T.lang, shopPhoneWords())
            Column {
                PhoneNumberField(phoneCountry, { phoneCountry = it }, phone, { phone = it }, T.lang, shopPhoneWords(), isError = tried && phoneBad)
                Text(if (tried && phoneBad) T.t("That is not a mobile number of the country in front of it. Check the number, or choose its country.", "Wannan ba lambar wayar hannu ta ƙasar da ke gabanta ba ce. Duba lambar, ko ka zaɓi ƙasarta.") else T.t("The shop calls this number about your orders.", "Shago zai kira wannan lambar game da odarka."),
                    style = MaterialTheme.typography.bodySmall, color = if (tried && phoneBad) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 16.dp, top = 4.dp))
            }
            OutlinedTextField(market, { market = it.take(80) }, label = { Text(T.t("Market", "Kasuwa")) }, placeholder = { Text(T.t("e.g. Kantin Kwari", "misali Kantin Kwari")) }, singleLine = true,
                leadingIcon = { Icon(Icons.Filled.Place, contentDescription = null) }, modifier = Modifier.fillMaxWidth())
            // the state, chosen from the list (typed names went in every spelling) - Nigeria's states: asked of those who live there
            if (country == "NG") Box {
                OutlinedTextField(stateName, {}, readOnly = true, label = { Text(T.t("State", "Jiha")) }, singleLine = true,
                    trailingIcon = { Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null) }, modifier = Modifier.fillMaxWidth())
                Box(Modifier.matchParentSize().clip(RoundedCornerShape(12.dp)).clickable { pickState = true })
            }
            // said before, not found out after: the shop that gives credit is told when its trader's name or number changes
            if (m.credit.state in setOf("APPROVED", "SUSPENDED") || m.credit.owedKobo > 0)
                Text(T.t("You buy on credit, so if you change your name or number the shop is told, and keeps what it was.",
                    "Kana sayen bashi, don haka idan ka canza sunanka ko lambarka za a sanar da shago, kuma zai ajiye na da."),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (failed.isNotEmpty()) Notice(failed)
        }
        // the one action of the page, always in reach at the foot
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(16.dp)) {
            MainButton(if (busy) T.t("Saving...", "Ana adanawa...") else T.t("Save", "Adana"), {
                tried = true; failed = ""
                if (!(nameBad || phoneBad || personBad)) {
                    busy = true
                    scope.launch {
                        try { Api.saveProfile(Profile(shopName.trim(), market.trim(), stateName.trim(), number, personName.trim().replace(Regex("\\s+"), " ")), country); onSaved(Api.me()) } catch (e: ApiError) { failed = e.message }
                        busy = false
                    }
                }
            }, enabled = !busy)
        }
    }
    if (pickState) PickDialog(T.t("Your state", "Jiharka"), NIGERIA_STATES, { it }, onPick = { stateName = it; pickState = false }, onClose = { pickState = false })
}

/** Asking for credit: a page of its own - what it is, what to tell, and the one button. */
@Composable
private fun AskForCredit(m: Me, onBack: () -> Unit, onEdit: () -> Unit, onSent: (Me) -> Unit) {
    val scope = rememberCoroutineScope()
    var why by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf("") }
    val ready = m.detailsSaved
    // THE CREDIT TERMS: when the shop has written some, they are shown in full and the request goes only once they are
    // accepted - and with the version that was shown, so the shop knows exactly which words were agreed to
    var terms by remember { mutableStateOf(Api.configSeen()?.creditTerms ?: "") }
    var termsVersion by remember { mutableStateOf(Api.configSeen()?.creditTermsVersion ?: "") }
    LaunchedEffect(Unit) { try { val c = Api.config(); terms = c.creditTerms; termsVersion = c.creditTermsVersion } catch (e: Exception) { } }
    var accepted by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().imePadding()) {
        BandHeader(T.t("Ask for credit", "Nemi bashi"), onBack = onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(T.t("Take goods now and pay later", "Ɗauki kaya yanzu ka biya daga baya"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Text(T.t("The company looks at each request and decides how much you may take and in how many days you pay.", "Kamfani yana duba kowace buƙata ya yanke adadin da za ka iya ɗauka da kwanakin biya."),
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (!ready) {
                Card(onClick = onEdit) {
                    Text(T.t("First give your shop's name and phone number", "Ka fara bayar da sunan shagonka da lambar waya"), fontWeight = FontWeight.SemiBold)
                    Text(T.t("Tap here to add them.", "Taɓa nan don ƙara su."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
            }
            OutlinedTextField(why, { why = it.take(500) }, label = { Text(T.t("About your business", "Game da kasuwancinka")) },
                placeholder = { Text(T.t("What you sell, for how long, how much you buy in a month", "Abin da kake sayarwa, tun yaushe, nawa kake saya a wata")) },
                supportingText = { Text("${why.length}/500") }, minLines = 4, modifier = Modifier.fillMaxWidth())
            if (terms.isNotEmpty()) {
                Text(T.t("Credit terms", "Sharuɗɗan bashi"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(terms, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant).padding(12.dp))
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable { accepted = !accepted }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = accepted, onCheckedChange = { accepted = it })
                    Text(T.t("I have read the credit terms and I accept them", "Na karanta sharuɗɗan bashi kuma na amince da su"), style = MaterialTheme.typography.bodyMedium)
                }
            }
            if (failed.isNotEmpty()) Notice(failed)
        }
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(16.dp)) {
            MainButton(if (busy) T.t("Sending...", "Ana aikawa...") else T.t("Send request", "Aika buƙata"), {
                busy = true; failed = ""
                scope.launch {
                    try { Api.askForCredit(why.trim(), if (terms.isNotEmpty()) termsVersion else ""); onSent(Api.me()) } catch (e: ApiError) { failed = e.message }
                    busy = false
                }
            }, enabled = !busy && ready && (terms.isEmpty() || accepted))
        }
    }
}

/** The language: the phone's, or one of the shop's (each named in itself), as a list to pick from. */
@Composable
private fun LanguageDialog(onPick: (String?) -> Unit, onClose: () -> Unit) {
    val choices = listOf<Pair<String?, String>>(null to T.t("Phone's language", "Yaren waya")) + T.LANGS.map { it to (T.NAMES[it] ?: it) }
    val now: String? = if (T.followsPhone) null else T.lang
    AlertDialog(onDismissRequest = onClose, title = { Text(T.t("Language", "Harshe")) },
        text = {
            Column {
                choices.forEach { (v, name) ->
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable { onPick(v) }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = now == v, onClick = { onPick(v) })
                        Spacer(Modifier.width(8.dp))
                        Text(name, style = MaterialTheme.typography.bodyLarge)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text(T.t("Close", "Rufe")) } })
}

// ---- the parts the page is built of

/** The name of a group of lines, above them. */
@Composable
private fun Group(title: String) {
    Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 4.dp, top = 22.dp, bottom = 8.dp))
}

/** One line that leads somewhere: an icon, what it is, what it is set to (if anything), and an arrow. 48dp and more. */
@Composable
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
private fun Line(icon: ImageVector, title: String, value: String = "", danger: Boolean = false, arrow: Boolean = true, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(onClick = onClick).padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        IconChip(icon, danger)
        Spacer(Modifier.width(14.dp))
        // the name and its value on one line where both fit; where they do not (big letters, a long number) the value goes under
        // the name - never the name squeezed to a few letters a line beside it (24 Dec 2026: "WhatsApp" stood as "Wh / ats / App")
        androidx.compose.foundation.layout.FlowRow(Modifier.weight(1f), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(title, Modifier.padding(end = 8.dp).align(Alignment.CenterVertically), style = MaterialTheme.typography.bodyLarge, color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
            if (value.isNotEmpty()) Text(value, Modifier.align(Alignment.CenterVertically), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
        }
        if (arrow) { Spacer(Modifier.width(4.dp)); Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.outline) }
    }
}

/** A fact about the person under their name: an icon and the words (muted when it is still missing). */
@Composable
private fun Fact(icon: ImageVector, text: String, missing: Boolean = false) {
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(12.dp))
        Text(text, style = MaterialTheme.typography.bodyMedium, color = if (missing) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
            fontWeight = if (missing) FontWeight.Normal else FontWeight.Medium)
    }
}

/** Where a request stands: a word in a coloured pill, and a line under it. */
@Composable
private fun Status(word: String, line: String, bad: Boolean = false) {
    val (bg, fg) = if (bad) MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.primaryContainer to MaterialTheme.colorScheme.onPrimaryContainer
    Text(word, color = fg, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(bg).padding(horizontal = 12.dp, vertical = 5.dp))
    Text(line, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
}

@Composable
private fun ColumnScope.Divider() = HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

/**
 * Deleting the account, from inside the app. It is the person's one account - the same in Salog -
 * and that is said before anything else. The password is asked for again (Firebase checks it; it
 * is never sent to our server), because the server deletes only for a sign-in made moments ago.
 * The server refuses while a debt, an order or a refund is outstanding, and its reason is shown.
 */
@Composable
private fun DeleteAccountDialog(onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var wrong by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = { if (!busy) onClose() }, title = { Text(T.t("Delete your account?", "A share asusunka?")) },
        text = {
            Column {
                Text(T.t("This deletes your account for good - in Salog Store and in Salog, which use the same account. Your shop details, posts and listings go with it. It cannot be undone.",
                    "Wannan zai share asusunka har abada - a Salog Store da a Salog, waɗanda suke amfani da asusu ɗaya. Bayanan shagonka, posts da tallace-tallacenka za su tafi tare da shi. Ba za a iya dawo da shi ba."))
                OutlinedTextField(password, { password = it; wrong = "" }, label = { Text(T.t("Your password, to confirm", "Kalmar sirrinka, don tabbatarwa")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                    visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                if (wrong.isNotEmpty()) Text(wrong, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 6.dp))
            }
        },
        confirmButton = { TextButton(enabled = !busy, onClick = {
            val auth = FirebaseAuth.getInstance()
            val user = auth.currentUser
            val email = user?.email
            if (user == null || email.isNullOrEmpty()) { wrong = T.t("Sign in again first.", "Ka fara sake shiga."); return@TextButton }
            if (password.isEmpty()) { wrong = T.t("Write your password.", "Rubuta kalmar sirrinka."); return@TextButton }
            busy = true; wrong = ""
            scope.launch {
                val failed = user.reauthenticate(EmailAuthProvider.getCredential(email, password)).failure()
                if (failed != null) wrong = T.t("That password is not right.", "Kalmar sirrin ba daidai ba ce.")
                else {
                    user.getIdToken(true).failure()   // the server looks at WHEN the sign-in was made: it must see this one
                    try { Api.deleteAccount(); auth.signOut(); onClose() } catch (e: ApiError) { wrong = e.message }
                }
                busy = false
            }
        }) { Text(if (busy) T.t("One moment...", "Jira kaɗan...") else T.t("Delete for good", "Share har abada"), color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(enabled = !busy, onClick = onClose) { Text(T.t("Keep my account", "A bar asusuna")) } })
}

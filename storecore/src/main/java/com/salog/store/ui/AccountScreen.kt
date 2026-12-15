package com.salog.store.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.TextButton
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import com.google.firebase.auth.EmailAuthProvider
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.google.firebase.auth.FirebaseAuth
import com.salog.store.Api
import com.salog.store.ApiError
import com.salog.store.AppState
import com.salog.store.Me
import com.salog.store.Pricing
import com.salog.store.Profile
import com.salog.store.T
import kotlinx.coroutines.launch

/** The trader's own page: their shop, their credit, the language, signing out. */
@Composable
fun AccountScreen(state: AppState, onSignOut: () -> Unit, onLanguage: (Boolean?) -> Unit) {
    val scope = rememberCoroutineScope()
    val before = remember { Api.meSeen() }   // one's own details as last seen: the page opens on them, then asks the server
    var me by remember { mutableStateOf(before) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    var shopName by remember { mutableStateOf(before?.profile?.shopName ?: "") }
    var market by remember { mutableStateOf(before?.profile?.market ?: "") }
    var stateName by remember { mutableStateOf(before?.profile?.state ?: "") }
    var phone by remember { mutableStateOf(before?.profile?.phone ?: "") }
    var why by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var good by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    val context = LocalContext.current
    // how to reach the shop; if it cannot be fetched the buttons are simply not shown
    LaunchedEffect(Unit) { try { state.shop() } catch (e: ApiError) { } }

    LaunchedEffect(attempt, state.resumes) {
        error = ""
        try {
            val m = Api.me()
            if (me == null) { shopName = m.profile.shopName; market = m.profile.market; stateName = m.profile.state; phone = m.profile.phone }
            me = m
        } catch (e: ApiError) { if (me == null) error = e.message }
    }
    fun act(done: String, work: suspend () -> Unit) {
        busy = true; message = ""
        scope.launch {
            try { work(); me = Api.me(); message = done; good = true } catch (e: ApiError) { message = e.message; good = false }
            busy = false
        }
    }

    val m = me
    Column(Modifier.fillMaxSize().imePadding()) {
        Header(T.t("My account", "Asusuna"), onBack = { state.back() })
        if (m == null) { if (error.isNotEmpty()) Failed(error) { attempt++ } else Loading() }
        else Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 12.dp)) {
            // Who this is, at the top, as every app's own page has it: a round mark with the first
            // letter, the shop's name, the e-mail. Then each matter in a card of its own.
            // (13 December 2026: the page opened on a bare form, with everything after it loose on white.)
            val email = FirebaseAuth.getInstance().currentUser?.email ?: ""
            val called = m.profile.shopName.ifEmpty { email.substringBefore('@') }
            Card {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(52.dp).clip(androidx.compose.foundation.shape.CircleShape).background(MaterialTheme.colorScheme.primaryContainer), contentAlignment = Alignment.Center) {
                        Text(called.take(1).uppercase(), style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onPrimaryContainer)
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(called, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                        Text(email, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                    }
                }
            }
            if (message.isNotEmpty()) Notice(message, bad = !good)

            Spacer(Modifier.height(12.dp))
            Card {
            Text(T.t("Shop details", "Bayanan shago"), style = MaterialTheme.typography.titleMedium)
            OutlinedTextField(shopName, { shopName = it }, label = { Text(T.t("Name of your shop or business", "Sunan shagonka ko kasuwancinka")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 6.dp))
            OutlinedTextField(market, { market = it }, label = { Text(T.t("Market", "Kasuwa")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
            OutlinedTextField(stateName, { stateName = it }, label = { Text(T.t("State", "Jiha")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
            OutlinedTextField(phone, { phone = it }, label = { Text(T.t("Phone number", "Lambar waya")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))
            Button(enabled = !busy, modifier = Modifier.fillMaxWidth().padding(top = 10.dp).height(52.dp), onClick = {
                act(T.t("Saved.", "An adana.")) { Api.saveProfile(Profile(shopName.trim(), market.trim(), stateName.trim(), phone.trim())) }
            }) { Text(T.t("Save", "Adana")) }
            }

            if (m.creditOffered || m.credit.state != "NONE") {
                Spacer(Modifier.height(12.dp))
                Card {
                Text(T.t("Buying on credit", "Sayen bashi"), style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(6.dp))
                when (m.credit.state) {
                    "APPROVED" -> {
                        // how much of the limit is taken, at a glance
                        val used = if (m.credit.limitKobo > 0) (m.credit.owedKobo.toFloat() / m.credit.limitKobo.toFloat()).coerceIn(0f, 1f) else 0f
                        Box(Modifier.fillMaxWidth().padding(bottom = 8.dp).height(8.dp).clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceVariant)) {
                            Box(Modifier.fillMaxWidth(used).height(8.dp).clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.primary))
                        }
                        MoneyRow(T.t("Your limit", "Iyakarka"), Pricing.naira(m.credit.limitKobo))
                        MoneyRow(T.t("You owe", "Ana binka"), Pricing.naira(m.credit.owedKobo))
                        MoneyRow(T.t("You can still take", "Za ka iya ɗauka"), Pricing.naira(m.credit.availableKobo), strong = true)
                        Text(T.t("Each order on credit is to be paid within ${m.credit.termDays} days. You may pay in parts.", "Kowace oda ta bashi ana biyanta cikin kwana ${m.credit.termDays}. Za ka iya biya kaɗan-kaɗan."), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (m.overdue > 0) Text(T.t("You have a payment that is overdue. Pay it under \"Orders\" to buy on credit again.", "Kana da biyan da lokacinsa ya wuce. Ka biya a shafin \"Oda\" don sake ɗaukar bashi."), color = MaterialTheme.colorScheme.error)
                    }
                    "REQUESTED" -> Text(T.t("Your request is with the company. You will see the answer here.", "Buƙatarka tana wurin kamfani. Za ka ga amsar a nan."))
                    "SUSPENDED" -> {
                        Text(T.t("Your credit is on hold. Contact the company.", "An dakatar da bashinka. Tuntuɓi kamfani.") + if (m.credit.note.isNotEmpty()) " (${m.credit.note})" else "", color = MaterialTheme.colorScheme.error)
                        if (m.credit.owedKobo > 0) MoneyRow(T.t("You owe", "Ana binka"), Pricing.naira(m.credit.owedKobo), strong = true)
                    }
                    else -> {
                        if (m.credit.state == "REFUSED") Text(T.t("Your last request was not accepted.", "Ba a amince da buƙatarka ta ƙarshe ba.") + if (m.credit.note.isNotEmpty()) " (${m.credit.note})" else "", color = MaterialTheme.colorScheme.error)
                        Text(T.t("Take goods now and pay later. The company decides who may, and how much.", "Ka ɗauki kaya yanzu ka biya daga baya. Kamfani ne yake yanke wanda zai iya, da adadin."), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        OutlinedTextField(why, { why = it.take(500) }, label = { Text(T.t("Tell the company about your business", "Gaya wa kamfani game da kasuwancinka")) }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp), minLines = 2)
                        OutlinedButton(enabled = !busy, modifier = Modifier.fillMaxWidth().padding(top = 8.dp), onClick = {
                            act(T.t("Your request has been sent.", "An aika buƙatarka.")) { Api.askForCredit(why.trim()) }
                        }) { Text(T.t("Ask to buy on credit", "Nemi damar sayen bashi")) }
                        Text(T.t("Save your shop's details above first.", "Ka fara adana bayanan shagonka a sama."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                }
            }

            // only the company's own people see this: a notice on this phone whenever there is an order to prepare
            val mine = me
            if (mine != null && mine.admin) {
                Spacer(Modifier.height(12.dp))
                Card {
                Text(T.t("For the company", "Na kamfani"), style = MaterialTheme.typography.titleMedium)
                Text(if (mine.alerts) T.t("This phone is told when an order comes in.", "Ana sanar da wannan wayar idan oda ta shigo.") else T.t("Be told on this phone when an order is paid for or taken on credit.", "A sanar da kai a wannan wayar idan an biya oda ko an ɗauka a bashi."),
                    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp, bottom = 8.dp))
                if (mine.alerts) OutlinedButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { act(T.t("You will no longer be told about new orders.", "Ba za a ƙara sanar da kai sabbin oda ba.")) { Api.setAlerts(false) } }) { Text(T.t("Stop telling me", "A daina sanar da ni")) }
                else Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { act(T.t("You will be told about new orders on this phone.", "Za a sanar da kai sabbin oda a wannan wayar.")) { Api.setAlerts(true) } }) { Text(T.t("Tell me about new orders", "A sanar da ni sabbin oda")) }
            } }

            Spacer(Modifier.height(12.dp))
            Card {
            Text(T.t("Language", "Harshe"), style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(4.dp))
            // the phone's language unless one is chosen here - and a way back to following the phone
            Row {
                FilterChip(selected = T.followsPhone, onClick = { onLanguage(null) }, label = { Text(T.t("Phone's language", "Yaren waya")) })
                Spacer(Modifier.width(8.dp))
                FilterChip(selected = !T.followsPhone && T.hausa, onClick = { onLanguage(true) }, label = { Text("Hausa") })
                Spacer(Modifier.width(8.dp))
                FilterChip(selected = !T.followsPhone && !T.hausa, onClick = { onLanguage(false) }, label = { Text("English") })
            }
            }

            // a way to reach the company is shown only when the company has given one (an empty heading said nothing)
            val shop = state.config
            if (shop != null && (shop.contactPhone.isNotEmpty() || shop.contactWhatsapp.isNotEmpty())) {
                Spacer(Modifier.height(12.dp))
                Card {
                    Text(T.t("Reach the shop", "Tuntuɓi shago"), style = MaterialTheme.typography.titleMedium)
                    ContactShop(shop, Modifier.padding(top = 8.dp))
                }
            }

            // the rest, as a menu: each a line that leads somewhere
            Spacer(Modifier.height(12.dp))
            Card {
                MenuRow(T.t("Notifications", "Sanarwa"), T.t("What the shop has told you", "Abin da shago ya gaya maka")) { state.open(com.salog.store.Screen.NoticesPage) }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                MenuRow(T.t("Help and complaints", "Taimako da ƙorafi"), T.t("Write to the shop; follow your complaints", "Rubuta wa shago; bi sawun ƙorafinka")) { state.open(com.salog.store.Screen.SupportPage) }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                MenuRow(T.t("Money returned to me", "Kuɗin da aka mayar min")) { state.open(com.salog.store.Screen.RefundsPage) }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                // for anyone who has ever been given credit: their account with the shop, as a paper they can keep
                if (m.credit.state == "APPROVED" || m.credit.state == "SUSPENDED" || m.credit.owedKobo > 0) {
                    MenuRow(T.t("Credit statement", "Bayanin bashi"), T.t("Everything taken on credit and paid, as a PDF", "Duk abin da aka ɗauka a bashi da abin da aka biya, a PDF")) { state.open(com.salog.store.Screen.StatementPage) }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
                MenuRow(T.t("Privacy policy", "Manufar sirri")) { openLink(context, Api.BASE_URL + "/privacy") }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                MenuRow(T.t("Sign out", "Fita"), onClick = onSignOut)
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                MenuRow(T.t("Delete my account", "Share asusuna"), T.t("For good, in Salog Store and in Salog", "Har abada, a Salog Store da a Salog"), danger = true) { deleting = true }
            }
            // which build this is: what the company asks for when someone reports a problem
            Text("Salog Store ${com.salog.store.buildName(androidx.compose.ui.platform.LocalContext.current)}", modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                textAlign = androidx.compose.ui.text.style.TextAlign.Center, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(24.dp))
        }
    }

    if (deleting) DeleteAccountDialog(onClose = { deleting = false })
}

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

package com.salog.store.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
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
import androidx.compose.material3.Button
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
fun AccountScreen(state: AppState, onSignOut: () -> Unit, onLanguage: (Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    var me by remember { mutableStateOf<Me?>(null) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    var shopName by remember { mutableStateOf("") }
    var market by remember { mutableStateOf("") }
    var stateName by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var why by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var good by remember { mutableStateOf(false) }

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
        Header(T.t("Me", "Ni"))
        if (m == null) { if (error.isNotEmpty()) Failed(error) { attempt++ } else Loading() }
        else Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            Text(FirebaseAuth.getInstance().currentUser?.email ?: "", color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (message.isNotEmpty()) Text(message, color = if (good) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 6.dp))

            Spacer(Modifier.height(14.dp))
            Text(T.t("My shop", "Shagona"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            OutlinedTextField(shopName, { shopName = it }, label = { Text(T.t("Name of your shop or business", "Sunan shagonka ko kasuwancinka")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 6.dp))
            OutlinedTextField(market, { market = it }, label = { Text(T.t("Market", "Kasuwa")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
            OutlinedTextField(stateName, { stateName = it }, label = { Text(T.t("State", "Jiha")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
            OutlinedTextField(phone, { phone = it }, label = { Text(T.t("Phone number", "Lambar waya")) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))
            Button(enabled = !busy, modifier = Modifier.fillMaxWidth().padding(top = 10.dp).height(52.dp), onClick = {
                act(T.t("Saved.", "An adana.")) { Api.saveProfile(Profile(shopName.trim(), market.trim(), stateName.trim(), phone.trim())) }
            }) { Text(T.t("Save", "Adana")) }

            if (m.creditOffered || m.credit.state != "NONE") {
                Spacer(Modifier.height(20.dp))
                HorizontalDivider()
                Spacer(Modifier.height(14.dp))
                Text(T.t("Buying on credit", "Sayen bashi"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                when (m.credit.state) {
                    "APPROVED" -> {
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

            Spacer(Modifier.height(20.dp))
            HorizontalDivider()
            Spacer(Modifier.height(14.dp))
            Text(T.t("Language", "Harshe"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Row {
                FilterChip(selected = T.hausa, onClick = { onLanguage(true) }, label = { Text("Hausa") })
                Spacer(Modifier.width(8.dp))
                FilterChip(selected = !T.hausa, onClick = { onLanguage(false) }, label = { Text("English") })
            }
            Spacer(Modifier.height(20.dp))
            OutlinedButton(onClick = onSignOut, modifier = Modifier.fillMaxWidth()) { Text(T.t("Sign out", "Fita")) }
            Spacer(Modifier.height(24.dp))
        }
    }
}

package com.example.ui.auth

import com.example.util.tr
import android.content.Context
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.example.data.repository.SalogRepository
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * A PHONE NUMBER FOR AN ACCOUNT THAT HAS NONE. Every account made from 17 December 2026 gives one at sign-up; one made
 * before then is asked for it once it is signed in (users/{uid}/private/profile.phone - only the person and the
 * server can read it). "Later" puts the question off for a day; nothing is held back from someone who does not answer.
 * Saved through the server (POST /api/account/phone), which checks the number and keeps it in one form.
 */
@Composable
fun PhonePrompt(repository: SalogRepository, uid: String) {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("salog_auth_prefs", Context.MODE_PRIVATE) }
    var ask by remember { mutableStateOf(false) }
    var phone by remember { mutableStateOf("") }
    // the country they live in, and their number's code (first guessed from the phone, as at sign-up)
    var country by remember { mutableStateOf(com.salog.store.Phones.guess(context)) }
    var phoneCountry by remember { mutableStateOf(country) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    // the list of countries, while it is open: "country" (where they live) or "code" (their number's). It covers the whole
    // screen (storecore's Overlay), so the question below is put away meanwhile - it is a dialog, a window above the screen
    var picking by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()

    LaunchedEffect(uid) {
        if (uid.isBlank()) return@LaunchedEffect
        val putOffUntil = prefs.getLong("phone_prompt_later_$uid", 0L)
        if (System.currentTimeMillis() < putOffUntil) return@LaunchedEffect
        val has = try {
            withTimeoutOrNull(10_000L) {
                FirebaseFirestore.getInstance().collection("users").document(uid)
                    .collection("private").document("profile").get().await()
            }?.getString("phone").orEmpty().isNotBlank()
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { true }   // (not known: do not ask)
        ask = !has
    }
    if (!ask) return

    if (picking.isNotEmpty()) {
        com.salog.store.ui.CountryPicker(if (picking == "country") country else phoneCountry, com.salog.store.T.lang, com.example.util.salogPhoneWords(),
            onPick = { if (picking == "country") { country = it; phoneCountry = it } else phoneCountry = it; picking = ""; message = "" },
            onClose = { picking = "" })
        return
    }

    AlertDialog(
        onDismissRequest = { },
        title = { Text(tr("Add your phone number")) },
        text = {
            Column {
                Text(tr("Salog now keeps a phone number for every account. Only you and Salog can see it."), style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(12.dp))
                com.salog.store.ui.CountryField(country, { country = it; phoneCountry = it; message = "" }, com.salog.store.T.lang, words = com.example.util.salogPhoneWords(), onOpen = { picking = "country" })
                Spacer(Modifier.height(8.dp))
                com.salog.store.ui.PhoneNumberField(phoneCountry, { phoneCountry = it; message = "" }, phone, { phone = it; message = "" }, com.salog.store.T.lang, words = com.example.util.salogPhoneWords(), onOpen = { picking = "code" })
                if (message.isNotEmpty()) {
                    Spacer(Modifier.height(6.dp))
                    Text(tr(message), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            TextButton(enabled = !busy, onClick = {
                // checked by its own country's rules, then put in the form the server keeps
                val number = mobileNumber(com.salog.store.Phones.full(phone, phoneCountry))
                if (number.isEmpty()) { message = "That is not a mobile number in ${com.salog.store.Phones.name(phoneCountry, com.salog.store.T.lang)}. Check the number, or choose its country."; return@TextButton }
                busy = true
                scope.launch {
                    val saved = repository.callRenderBackend("/api/account/phone", "POST", JSONObject().put("phone", number).put("country", country))
                    busy = false
                    if (saved.isSuccess) ask = false
                    else message = saved.exceptionOrNull()?.message ?: "Could not save your number. Please try again."
                }
            }) { Text(if (busy) tr("Saving...") else tr("Save")) }
        },
        dismissButton = {
            TextButton(enabled = !busy, onClick = {
                prefs.edit().putLong("phone_prompt_later_$uid", System.currentTimeMillis() + 24L * 3600_000L).apply()
                ask = false
            }) { Text(tr("Later")) }
        }
    )
}

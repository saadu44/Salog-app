package com.example.ui.auth

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.ui.theme.ColorTheme
import com.example.util.tr
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * WHATSAPP, AS THE BIG APPS' CODE BY SMS - BUT FREE (25 Dec 2026; functions/phoneCheck.js says how).
 * The message to send Salog's WhatsApp number, with its code, already written: the person only presses send. Sent by
 * the person to a business, it costs no one anything, and Salog answers in the app, not by WhatsApp.
 */
object WhatsAppProof {
    /** The message to send for [purpose] ("login" or "verify"), in the app's language, with [code] in it. */
    fun message(purpose: String, code: String): String =
        if (purpose == "login") tr("Salog code: $code. I am signing in to my Salog account. Do not send this message if someone else gave you this code.")
        else tr("Salog code: $code. This number is mine and I am confirming it on Salog. Do not send this message if someone else gave you this code.")

    /** Opens WhatsApp on a chat with Salog's [number], the message written. False when nothing could open it. */
    fun open(context: Context, number: String, text: String): Boolean = try {
        val uri = Uri.parse("https://wa.me/" + number.filter { it.isDigit() } + "?text=" + Uri.encode(text))
        context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: Exception) { false }

    /** What a state the server answers means for the person (English; shown with tr). "" for waiting. */
    fun said(state: String): String = when (state) {
        "other_number" -> "That message came from another WhatsApp number. Send it from the WhatsApp of the number you wrote here."
        "no_account" -> "This number is not confirmed on any Salog account. Log in with your email and password, then confirm your number in Settings."
        "stale" -> "It has been a long time since this number was confirmed on your account. Log in with your email and password, then confirm your number again in Settings."
        "blocked" -> "This account cannot be opened. Write to Salog Support."
        "email_unverified" -> "Verify your email address first, then try again."
        "changed" -> "Your number changed while we were waiting. Try again."
        "expired" -> "The code has run out. Start again."
        else -> ""
    }
}

/**
 * SIGN IN WITH WHATSAPP: the number, then WhatsApp opens with the message written; when it arrives from that number,
 * the server signs the person in ([onToken]). Waits while they are away in WhatsApp, and up to ten minutes.
 */
@Composable
fun WhatsAppSignInDialog(authViewModel: AuthViewModel, onToken: (String) -> Unit, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var phoneCountry by remember { mutableStateOf(com.salog.store.Phones.guess(context)) }
    var phone by remember { mutableStateOf("") }
    var picking by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    // the check under way: its code, the ticket only this phone knows, and Salog's WhatsApp number
    var code by remember { mutableStateOf("") }
    var ticket by remember { mutableStateOf("") }
    var number by remember { mutableStateOf("") }
    var state by remember { mutableStateOf("") }

    LaunchedEffect(code) {
        if (code.isEmpty()) return@LaunchedEffect
        val until = System.currentTimeMillis() + 10 * 60_000L
        while (System.currentTimeMillis() < until) {
            delay(3000)
            val r = authViewModel.publicCall("/api/auth/whatsapp/finish", JSONObject().put("code", code).put("ticket", ticket)).getOrNull() ?: continue
            val s = r.optString("state")
            if (s == "approved" && r.optString("token").isNotBlank()) { onToken(r.optString("token")); return@LaunchedEffect }
            if (s.isNotEmpty() && s != "waiting") { state = s; if (s != "other_number") return@LaunchedEffect }
        }
        state = "expired"
    }

    if (picking) {
        com.salog.store.ui.CountryPicker(phoneCountry, com.salog.store.T.lang, com.example.util.salogPhoneWords(),
            onPick = { phoneCountry = it; picking = false; message = "" }, onClose = { picking = false })
        return
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("Log in with WhatsApp"), fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.testTag("whatsapp_sign_in")) {
                if (code.isEmpty()) {
                    Text(tr("Write the number confirmed on your Salog account. WhatsApp will open with a message to Salog already written: just send it."),
                        style = MaterialTheme.typography.bodyMedium, color = ColorTheme.textSecondary)
                    com.salog.store.ui.PhoneNumberField(phoneCountry, { phoneCountry = it; message = "" }, phone, { phone = it; message = "" },
                        com.salog.store.T.lang, words = com.example.util.salogPhoneWords(), onOpen = { picking = true })
                } else {
                    Text(tr("Send the message in WhatsApp, then come back here. You will be signed in automatically."),
                        style = MaterialTheme.typography.bodyMedium, color = ColorTheme.textSecondary)
                    Text(tr("Your code: $code"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    val said = WhatsAppProof.said(state)
                    if (said.isEmpty()) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = ColorTheme.primary)
                        Text(tr("Waiting for your message..."), style = MaterialTheme.typography.bodyMedium)
                    } else Text(tr(said), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
                if (message.isNotEmpty()) Text(tr(message), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = {
            if (code.isEmpty()) Button(
                enabled = !busy,
                onClick = {
                    val full = com.salog.store.Phones.full(phone, phoneCountry)
                    if (full.isEmpty()) { message = "That is not a mobile number in ${com.salog.store.Phones.name(phoneCountry, com.salog.store.T.lang)}. Check the number, or choose its country."; return@Button }
                    busy = true
                    scope.launch {
                        val r = authViewModel.publicCall("/api/auth/whatsapp/start", JSONObject().put("phone", full))
                        busy = false
                        val j = r.getOrNull()
                        if (j == null || j.optString("code").isEmpty()) { message = r.exceptionOrNull()?.message ?: "Could not start. Please try again."; return@launch }
                        code = j.optString("code"); ticket = j.optString("ticket"); number = j.optString("number"); state = ""
                        if (!WhatsAppProof.open(context, number, WhatsAppProof.message("login", code))) message = "WhatsApp could not be opened on this phone."
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary),
                shape = RoundedCornerShape(10.dp)
            ) { Text(if (busy) tr("Please wait...") else tr("Open WhatsApp")) }
            else if (state == "" || state == "other_number") Button(
                onClick = { if (!WhatsAppProof.open(context, number, WhatsAppProof.message("login", code))) message = "WhatsApp could not be opened on this phone." },
                colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary),
                shape = RoundedCornerShape(10.dp)
            ) { Text(tr("Open WhatsApp")) }
            else TextButton(onClick = { code = ""; ticket = ""; state = ""; message = "" }) { Text(tr("Start again")) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(tr("Cancel"), color = ColorTheme.textSecondary) } },
        shape = RoundedCornerShape(16.dp),
        containerColor = ColorTheme.surface
    )
}

package com.example.ui.profile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.data.repository.SalogRepository
import com.example.ui.auth.WhatsAppProof
import com.example.ui.components.rememberNavBarSafeBottom
import com.example.ui.theme.ColorTheme
import com.example.util.tr
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthRecentLoginRequiredException
import com.google.firebase.auth.FirebaseAuthWeakPasswordException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import org.json.JSONObject

/** What the server says of one's number (GET /api/account/phone). */
data class PhoneState(
    val phone: String = "",
    val verified: Boolean = false,
    /** WhatsApp proofs are open (the server has Salog's WhatsApp number). */
    val whatsapp: Boolean = false,
    val number: String = ""
)

/**
 * PHONE NUMBER AND SIGNING IN, from Settings (25 Dec 2026): the number (only the person and Salog see it), confirmed
 * or not; confirming it with WhatsApp (no SMS, nothing paid); changing it; and the password. A confirmed number is
 * the person's alone - one account at a time - and lets them sign in with WhatsApp.
 */
@Composable
fun PhoneSettingsDialog(repository: SalogRepository, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val (safeModifier, navBottom) = rememberNavBarSafeBottom()
    var state by remember { mutableStateOf<PhoneState?>(null) }
    var failed by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    var verifyCode by remember { mutableStateOf("") }
    var verifyState by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }

    LaunchedEffect(reload) {
        val r = repository.callRenderBackend("/api/account/phone", "GET").getOrNull()
        if (r == null) { failed = state == null; return@LaunchedEffect }
        failed = false
        state = PhoneState(r.optString("phone"), r.optBoolean("verified"), r.optBoolean("whatsapp"), r.optString("number"))
    }
    // while a confirmation waits: asked every three seconds, for up to ten minutes (the person is away in WhatsApp)
    LaunchedEffect(verifyCode) {
        if (verifyCode.isEmpty()) return@LaunchedEffect
        val until = System.currentTimeMillis() + 10 * 60_000L
        while (System.currentTimeMillis() < until) {
            delay(3000)
            val s = repository.callRenderBackend("/api/account/phone/verify/$verifyCode", "GET").getOrNull()?.optString("state") ?: continue
            if (s == "done") { verifyCode = ""; verifyState = ""; note = "Your number is confirmed."; reload++; return@LaunchedEffect }
            if (s != "waiting") { verifyState = s; if (s != "other_number") { verifyCode = ""; return@LaunchedEffect } }
        }
        verifyState = "expired"; verifyCode = ""
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = true)) {
        Surface(modifier = Modifier.fillMaxSize().then(safeModifier).testTag("phone_settings"), color = ColorTheme.background) {
            Column(Modifier.fillMaxSize().padding(bottom = navBottom).imePadding()) {
                Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onDismiss) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = ColorTheme.textPrimary) }
                    Text(tr("Phone number and sign-in"), fontWeight = FontWeight.Bold, fontSize = 17.sp, color = ColorTheme.textPrimary)
                }
                HorizontalDivider(color = ColorTheme.border)
                PhoneSettingsBody(
                    state = state, failed = failed,
                    waiting = verifyCode.isNotEmpty(), waitSaid = WhatsAppProof.said(verifyState), note = note,
                    onRetry = { reload++ },
                    onConfirm = {
                        note = ""; verifyState = ""
                        scope.launch {
                            val r = repository.callRenderBackend("/api/account/phone/verify", "POST", JSONObject())
                            val j = r.getOrNull()
                            if (j == null || j.optString("code").isEmpty()) { note = r.exceptionOrNull()?.message ?: "Could not start. Please try again."; return@launch }
                            verifyCode = j.optString("code")
                            if (!WhatsAppProof.open(context, j.optString("number"), WhatsAppProof.message("verify", verifyCode))) note = "WhatsApp could not be opened on this phone."
                        }
                    },
                    onSaveNumber = { full, done ->
                        scope.launch {
                            val r = repository.callRenderBackend("/api/account/phone", "POST", JSONObject().put("phone", full))
                            if (r.isSuccess) { verifyCode = ""; verifyState = ""; note = "Your new number is saved. Confirm it to sign in with it."; reload++ }
                            done(r.exceptionOrNull()?.message ?: "")
                        }
                    },
                    onSavePassword = { password, done ->
                        scope.launch {
                            val user = FirebaseAuth.getInstance().currentUser
                            val said = try {
                                if (user == null) "Session expired. Please sign in again." else { user.updatePassword(password).await(); "" }
                            } catch (e: FirebaseAuthRecentLoginRequiredException) {
                                "For your safety, log out and log in again, then change your password."
                            } catch (e: FirebaseAuthWeakPasswordException) {
                                "That password is too easy to guess. Use at least 8 characters with letters and numbers."
                            } catch (e: Exception) { "Could not change your password. Please try again." }
                            if (said.isEmpty()) note = "Your password is changed."
                            done(said)
                        }
                    }
                )
            }
        }
    }
}

/** The screen's content, drawn by itself in the screen pictures (SalogScreensTest) with a made-up [state]. */
@Composable
fun PhoneSettingsBody(
    state: PhoneState?,
    failed: Boolean = false,
    waiting: Boolean = false,
    waitSaid: String = "",
    note: String = "",
    onRetry: () -> Unit = {},
    onConfirm: () -> Unit = {},
    onSaveNumber: (String, (String) -> Unit) -> Unit = { _, _ -> },
    onSavePassword: (String, (String) -> Unit) -> Unit = { _, _ -> }
) {
    val context = LocalContext.current
    var editing by remember { mutableStateOf(false) }
    var phoneCountry by remember { mutableStateOf(com.salog.store.Phones.guess(context)) }
    var phone by remember { mutableStateOf("") }
    var numberSaid by remember { mutableStateOf("") }
    var numberBusy by remember { mutableStateOf(false) }
    var changingPassword by remember { mutableStateOf(false) }
    var password by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var passwordSaid by remember { mutableStateOf("") }
    var passwordBusy by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Card {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(Icons.Filled.PhoneAndroid, contentDescription = null, tint = ColorTheme.primary, modifier = Modifier.size(22.dp))
                Text(tr("Your phone number"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
            }
            when {
                state == null && failed -> {
                    Text(tr("Could not load your number. Check your connection."), color = ColorTheme.textSecondary, fontSize = 13.sp)
                    TextButton(onClick = onRetry) { Text(tr("Try again")) }
                }
                state == null -> CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = ColorTheme.primary)
                else -> {
                    if (state.phone.isBlank()) Text(tr("No phone number yet"), color = ColorTheme.textSecondary)
                    else Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        val region = com.salog.store.Phones.split(state.phone, "NG").first
                        Text("\u2066${com.salog.store.Phones.flag(region)} ${com.salog.store.Phones.pretty(state.phone)}\u2069", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = ColorTheme.textPrimary)
                        if (state.verified) Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = ColorTheme.successText, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.size(4.dp))
                            Text(tr("Confirmed"), color = ColorTheme.successText, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        } else Text(tr("Not confirmed"), color = ColorTheme.warningText, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Text(tr("Only you and Salog can see your number."), color = ColorTheme.textSecondary, fontSize = 13.sp)
                    if (state.phone.isNotBlank() && !state.verified) {
                        if (state.whatsapp) {
                            Text(tr("Confirm it with WhatsApp: WhatsApp opens with a message to Salog already written. Send it, then come back here. It costs nothing."),
                                color = ColorTheme.textSecondary, fontSize = 13.sp)
                            if (waiting && waitSaid.isEmpty()) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = ColorTheme.primary)
                                Text(tr("Waiting for your message..."), color = ColorTheme.textPrimary, fontSize = 13.sp)
                            }
                            if (waitSaid.isNotEmpty()) Text(tr(waitSaid), color = ColorTheme.errorText, fontSize = 13.sp)
                            Button(onClick = onConfirm, colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary),
                                shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth().testTag("btn_confirm_whatsapp")) {
                                Text(tr(if (waiting) "Open WhatsApp again" else "Confirm with WhatsApp"))
                            }
                        } else Text(tr("Confirming numbers with WhatsApp is not open yet."), color = ColorTheme.textMuted, fontSize = 13.sp)
                    }
                    if (note.isNotEmpty()) Text(tr(note), color = ColorTheme.successText, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    if (!editing) OutlinedButton(onClick = { editing = true; numberSaid = "" }, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Text(tr(if (state.phone.isBlank()) "Add a number" else "Change number"), color = ColorTheme.primary)
                    } else {
                        com.salog.store.ui.PhoneNumberField(phoneCountry, { phoneCountry = it; numberSaid = "" }, phone, { phone = it; numberSaid = "" },
                            com.salog.store.T.lang, words = com.example.util.salogPhoneWords())
                        if (numberSaid.isNotEmpty()) Text(tr(numberSaid), color = ColorTheme.errorText, fontSize = 12.sp)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(onClick = { editing = false; phone = ""; numberSaid = "" }, enabled = !numberBusy) { Text(tr("Cancel"), color = ColorTheme.textSecondary) }
                            Button(enabled = !numberBusy, onClick = {
                                val full = com.salog.store.Phones.full(phone, phoneCountry)
                                if (full.isEmpty()) { numberSaid = "That is not a mobile number in ${com.salog.store.Phones.name(phoneCountry, com.salog.store.T.lang)}. Check the number, or choose its country."; return@Button }
                                numberBusy = true
                                onSaveNumber(full) { said -> numberBusy = false; numberSaid = said; if (said.isEmpty()) { editing = false; phone = "" } }
                            }, colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary), shape = RoundedCornerShape(10.dp)) {
                                Text(if (numberBusy) tr("Saving...") else tr("Save"))
                            }
                        }
                    }
                }
            }
        }
        Card {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(Icons.Filled.Lock, contentDescription = null, tint = ColorTheme.primary, modifier = Modifier.size(22.dp))
                Text(tr("Signing in"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
            }
            Text(tr("With a confirmed number you can log in with WhatsApp, without your password. It is also the way back in if you forget your password."),
                color = ColorTheme.textSecondary, fontSize = 13.sp)
            if (!changingPassword) OutlinedButton(onClick = { changingPassword = true; passwordSaid = "" }, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                Text(tr("Change password"), color = ColorTheme.primary)
            } else {
                OutlinedTextField(password, { password = it; passwordSaid = "" }, label = { Text(tr("New password")) }, singleLine = true,
                    visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(again, { again = it; passwordSaid = "" }, label = { Text(tr("Confirm new password")) }, singleLine = true,
                    visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
                if (passwordSaid.isNotEmpty()) Text(tr(passwordSaid), color = ColorTheme.errorText, fontSize = 12.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = { changingPassword = false; password = ""; again = ""; passwordSaid = "" }, enabled = !passwordBusy) { Text(tr("Cancel"), color = ColorTheme.textSecondary) }
                    Button(enabled = !passwordBusy, onClick = {
                        if (password.length < 8) { passwordSaid = "Password must be at least 8 characters long."; return@Button }
                        if (password != again) { passwordSaid = "Passwords do not match. Please re-enter."; return@Button }
                        passwordBusy = true
                        onSavePassword(password) { said -> passwordBusy = false; passwordSaid = said; if (said.isEmpty()) { changingPassword = false; password = ""; again = "" } }
                    }, colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary), shape = RoundedCornerShape(10.dp)) {
                        Text(if (passwordBusy) tr("Saving...") else tr("Save"))
                    }
                }
            }
        }
    }
}

@Composable
private fun Card(content: @Composable () -> Unit) {
    Surface(shape = RoundedCornerShape(16.dp), color = ColorTheme.surface, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) { content() }
    }
}

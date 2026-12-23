package com.salog.store.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.google.android.gms.tasks.Task
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthInvalidCredentialsException
import com.google.firebase.auth.FirebaseAuthInvalidUserException
import com.google.firebase.auth.FirebaseAuthUserCollisionException
import com.google.firebase.auth.FirebaseAuthWeakPasswordException
import com.salog.store.Api
import com.salog.store.ApiError
import com.salog.store.T
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/** Waits for a Firebase task; answers the reason it failed, or null if it did not. */
internal suspend fun <R> Task<R>.failure(): Exception? = suspendCancellableCoroutine { cont ->
    addOnCompleteListener { task -> cont.resume(if (task.isSuccessful) null else (task.exception ?: Exception("failed"))) }
}

private fun why(e: Exception): String = when (e) {
    is FirebaseAuthWeakPasswordException -> T.t("Choose a password of at least 6 characters.", "Zaɓi kalmar sirri mai haruffa 6 ko fiye.")
    is FirebaseAuthInvalidCredentialsException -> T.t("The e-mail address or password is not right.", "Imel ko kalmar sirri ba daidai ba ne.")
    // the same words as for a wrong password: this screen does not tell a stranger which addresses have an account
    is FirebaseAuthInvalidUserException -> T.t("The e-mail address or password is not right.", "Imel ko kalmar sirri ba daidai ba ne.")
    is FirebaseAuthUserCollisionException -> T.t("There is already an account with that e-mail address. Sign in instead.", "Akwai asusu mai wannan imel tuni. Ka shiga kawai.")
    else -> T.t("That did not work. Check your internet and try again.", "Bai yi aiki ba. Duba intanet ɗinka ka sake gwadawa.")
}

/** The build has no Firebase configuration: nobody can sign in, and saying so beats a blank screen. */
@Composable
fun NotSetUpScreen() {
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text("Salog Store", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(12.dp))
        Text(T.t("This build is not connected to Salog accounts yet (google-services.json for com.salog.store is missing).",
            "Wannan sigar ba a haɗa ta da asusun Salog ba tukuna (babu google-services.json na com.salog.store)."), textAlign = TextAlign.Center)
    }
}

/** Sign in with a Salog account, or make one. One screen, two modes. */
@Composable
fun AuthScreen() {
    val scope = rememberCoroutineScope()
    var creating by remember { mutableStateOf(false) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    // the country the person lives in, and their number's: first guessed from the phone (its SIM, its network), as the
    // world's apps do - the person can choose another; choosing where they live moves the number's code there too
    val context = androidx.compose.ui.platform.LocalContext.current
    var country by remember { mutableStateOf(com.salog.store.Phones.guess(context)) }
    var phoneCountry by remember { mutableStateOf(country) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    val auth = remember { FirebaseAuth.getInstance() }

    // (23 December 2026) the first thing anyone sees of the shop wears its band, as its front does: the mark, the name,
    // what it is - and the form in a white card half on the band. The strip behind the clock is the band's colour here
    // too, so its marks are drawn light.
    val tones = LocalStoreTones.current
    val view = androidx.compose.ui.platform.LocalView.current
    androidx.compose.runtime.SideEffect {
        (view.context as? android.app.Activity)?.window?.let { w -> androidx.core.view.WindowCompat.getInsetsController(w, view).isAppearanceLightStatusBars = false }
    }
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
        Column(Modifier.fillMaxWidth().background(tones.band).windowInsetsPadding(WindowInsets.statusBars).padding(start = 24.dp, end = 24.dp, top = 36.dp, bottom = 72.dp)) {
            Box(Modifier.size(56.dp).clip(RoundedCornerShape(16.dp)).background(tones.onBand), contentAlignment = Alignment.Center) {
                Text("S", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Black, color = tones.band)
            }
            Spacer(Modifier.height(18.dp))
            Text("Salog Store", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold, color = tones.onBand)
            Text(T.t("Wholesale, straight from the company.", "Sari, kai tsaye daga kamfani."), style = MaterialTheme.typography.bodyLarge, color = tones.onBandQuiet)
        }
      Column(Modifier.offset(y = (-44).dp).padding(horizontal = 16.dp).fillMaxWidth().shadow(6.dp, RoundedCornerShape(20.dp)).clip(RoundedCornerShape(20.dp))
          .background(MaterialTheme.colorScheme.surface).padding(20.dp)) {
        Text(if (creating) T.t("Make an account", "Buɗe asusu") else T.t("Sign in with your Salog account", "Shiga da asusunka na Salog"), style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(16.dp))
        // a new account: the person's name and phone number as well (the number is kept privately, and filled in for orders)
        if (creating) {
            OutlinedTextField(name, { name = it.take(100) }, label = { Text(T.t("Full name", "Cikakken suna")) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text))
            Spacer(Modifier.height(10.dp))
            val words = shopPhoneWords()
            CountryField(country, { country = it; phoneCountry = it }, T.lang, words)
            Spacer(Modifier.height(10.dp))
            PhoneNumberField(phoneCountry, { phoneCountry = it }, phone, { phone = it }, T.lang, words)
            Spacer(Modifier.height(10.dp))
        }
        OutlinedTextField(email, { email = it }, label = { Text(T.t("E-mail address", "Imel")) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
        Spacer(Modifier.height(10.dp))
        OutlinedTextField(password, { password = it }, label = { Text(T.t("Password", "Kalmar sirri")) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
            visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
        if (message.isNotEmpty()) { Spacer(Modifier.height(10.dp)); Text(message, color = MaterialTheme.colorScheme.error) }
        Spacer(Modifier.height(18.dp))
        Button(enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp), onClick = {
            val mail = email.trim()
            if (mail.isEmpty() || password.isEmpty()) { message = T.t("Write your e-mail address and password.", "Rubuta imel ɗinka da kalmar sirri."); return@Button }
            // the number checked by its country's own rules, then put in the form the server keeps
            val number = Api.mobileNumber(com.salog.store.Phones.full(phone, phoneCountry))
            if (creating) {
                if (name.trim().length < 2) { message = T.t("Write your full name.", "Rubuta cikakken sunanka."); return@Button }
                if (phone.isBlank()) { message = T.t("Write your phone number.", "Rubuta lambar wayarka."); return@Button }
                if (number.isEmpty()) { message = T.t("That is not a mobile number of the country in front of it. Check the number, or choose its country.", "Wannan ba lambar wayar hannu ta ƙasar da ke gabanta ba ce. Duba lambar, ko ka zaɓi ƙasarta."); return@Button }
                if (password.length < 8) { message = T.t("The password needs at least 8 characters.", "Kalmar sirri tana buƙatar haruffa 8 aƙalla."); return@Button }
            }
            busy = true; message = ""
            scope.launch {
                if (creating) {
                    // the account is made on the server, with the number; then signed in to like any other
                    val made = try { Api.signUp(name.trim(), mail, password, number, country); null } catch (e: ApiError) { e.message }
                    if (made != null) { message = made; busy = false; return@launch }
                }
                val failed = auth.signInWithEmailAndPassword(mail, password).failure()
                if (failed != null) message = why(failed)
                else if (creating) auth.currentUser?.sendEmailVerification()?.failure()   // the next screen says to open it, and can send it again
                busy = false
            }
        }) { Text(if (busy) T.t("One moment...", "Jira kaɗan...") else if (creating) T.t("Make account", "Buɗe asusu") else T.t("Sign in", "Shiga"), fontWeight = FontWeight.Bold) }
        Spacer(Modifier.height(6.dp))
        TextButton(onClick = { creating = !creating; message = "" }, modifier = Modifier.fillMaxWidth()) {
            Text(if (creating) T.t("I already have an account", "Ina da asusu tuni") else T.t("I have no account yet", "Ba ni da asusu tukuna"))
        }
        if (!creating) TextButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
            val mail = email.trim()
            if (mail.isEmpty()) { message = T.t("Write your e-mail address first, then press this again.", "Ka fara rubuta imel ɗinka, sannan ka sake danna nan."); return@TextButton }
            busy = true
            scope.launch {
                val failed = auth.sendPasswordResetEmail(mail).failure()
                // the same words whether or not there is such an account: this screen does not tell strangers who has one
                message = if (failed is FirebaseAuthInvalidCredentialsException) why(failed) else T.t("If there is an account with that address, a link to choose a new password is on its way to it.", "Idan akwai asusu mai wannan imel, an aika masa link na zaɓar sabuwar kalmar sirri.")
                busy = false
            }
        }) { Text(T.t("I forgot my password", "Na manta kalmar sirri")) }
      }
        Spacer(Modifier.windowInsetsBottomHeight(WindowInsets.navigationBars))
    }
}

/** Signed in, but the e-mail address is not verified: the server serves nobody until it is. */
@Composable
fun VerifyEmailScreen(onVerified: () -> Unit) {
    val scope = rememberCoroutineScope()
    val auth = remember { FirebaseAuth.getInstance() }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    // the same band and card as signing in: the next step of the same door
    val tones = LocalStoreTones.current
    val view = androidx.compose.ui.platform.LocalView.current
    androidx.compose.runtime.SideEffect {
        (view.context as? android.app.Activity)?.window?.let { w -> androidx.core.view.WindowCompat.getInsetsController(w, view).isAppearanceLightStatusBars = false }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Column(Modifier.fillMaxWidth().background(tones.band).windowInsetsPadding(WindowInsets.statusBars).padding(start = 24.dp, end = 24.dp, top = 36.dp, bottom = 72.dp)) {
            Box(Modifier.size(56.dp).clip(RoundedCornerShape(16.dp)).background(tones.onBand), contentAlignment = Alignment.Center) {
                Text("S", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Black, color = tones.band)
            }
            Spacer(Modifier.height(18.dp))
            Text("Salog Store", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold, color = tones.onBand)
        }
      Column(Modifier.offset(y = (-44).dp).padding(horizontal = 16.dp).fillMaxWidth().shadow(6.dp, RoundedCornerShape(20.dp)).clip(RoundedCornerShape(20.dp))
          .background(MaterialTheme.colorScheme.surface).padding(20.dp)) {
        Text(T.t("Verify your e-mail address", "Tabbatar da imel ɗinka"), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(10.dp))
        Text(T.t("We sent a link to ${auth.currentUser?.email ?: ""}. Open it, then come back and press the button below. Look in Spam too.",
            "Mun aika link zuwa ${auth.currentUser?.email ?: ""}. Buɗe shi, sannan ka dawo ka danna maɓallin ƙasa. Duba Spam ma."))
        if (message.isNotEmpty()) { Spacer(Modifier.height(10.dp)); Text(message, color = MaterialTheme.colorScheme.secondary) }
        Spacer(Modifier.height(18.dp))
        Button(enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp), onClick = {
            busy = true; message = ""
            scope.launch {
                val user = auth.currentUser
                user?.reload()?.failure()
                if (auth.currentUser?.isEmailVerified == true) {
                    auth.currentUser?.getIdToken(true)?.failure()   // a fresh token: the old one still says "not verified"
                    onVerified()
                } else message = T.t("Not verified yet. Open the link in the e-mail first.", "Ba a tabbatar ba tukuna. Ka fara buɗe link ɗin da ke cikin imel.")
                busy = false
            }
        }) { Text(T.t("I have opened the link", "Na buɗe link ɗin"), fontWeight = FontWeight.Bold) }
        TextButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
            busy = true
            scope.launch {
                val failed = auth.currentUser?.sendEmailVerification()?.failure()
                message = if (failed == null) T.t("Sent again.", "An sake aikawa.") else T.t("Could not send it now. Try again in a few minutes.", "Ba a iya aikawa ba yanzu. Sake gwadawa bayan mintuna kaɗan.")
                busy = false
            }
        }) { Text(T.t("Send the link again", "Sake aiko link ɗin")) }
        TextButton(onClick = { auth.signOut() }, modifier = Modifier.fillMaxWidth()) { Text(T.t("Use another account", "Yi amfani da wani asusu")) }
      }
        Spacer(Modifier.windowInsetsBottomHeight(WindowInsets.navigationBars))
    }
}

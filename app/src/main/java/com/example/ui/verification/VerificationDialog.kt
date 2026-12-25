package com.example.ui.verification

import com.example.util.tr
import com.example.ui.components.textHeight
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.data.repository.SalogRepository
import com.example.ui.components.rememberNavBarSafeBottom
import com.example.ui.theme.ColorTheme
import com.example.util.friendlyError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The blue tick: apply, wait for Salog to check you, pay for the month, renew.
 * [kind] is "USER" (the signed-in person; [subjectId] ignored) or "PAGE" (the page [subjectId], owner only).
 */
@Composable
fun VerificationDialog(repository: SalogRepository, kind: String, subjectId: String = "", subjectName: String = "", onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var info by remember { mutableStateOf<JSONObject?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    var details by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var waitingPayment by remember { mutableStateOf(false) }

    suspend fun fetch() {
        val r = repository.verificationStatus(kind, subjectId)
        if (r.isSuccess) { info = r.getOrNull(); loadError = null }
        else if (info == null) loadError = friendlyError(r.exceptionOrNull(), "Could not load. Check your internet and try again.")
    }
    LaunchedEffect(reload) { fetch() }
    // After the person left to pay, keep asking until the tick is active (up to 5 minutes).
    LaunchedEffect(waitingPayment) {
        if (!waitingPayment) return@LaunchedEffect
        repeat(75) {
            delay(4000)
            fetch()
            if (info?.optString("status") == "ACTIVE") { waitingPayment = false; return@LaunchedEffect }
        }
        waitingPayment = false
    }

    val status = info?.optString("status").orEmpty()
    val price = info?.optDouble("priceNgn", 0.0) ?: 0.0
    // The price of the tick is the admin's to set, and the server sends none (null) while it is not
    // set. That is not the same as free: the server takes no payment and gives no tick until there
    // is a price, so while it is not known nothing below names an amount or says the tick is free.
    val priceKnown = info?.let { !it.isNull("priceNgn") } ?: false
    val days = info?.optInt("days", 30) ?: 30
    val expiresAt = info?.optLong("expiresAt", 0L) ?: 0L
    val money = remember(price) { "₦" + NumberFormat.getNumberInstance(Locale.US).format(price.toLong()) }
    val dateText = remember(expiresAt) { if (expiresAt > 0) SimpleDateFormat("d MMM yyyy", com.example.util.appLocale()).format(Date(expiresAt)) else "" }
    val canRenew = status == "ACTIVE" && expiresAt > 0 && expiresAt - System.currentTimeMillis() < 7L * 24 * 3600 * 1000

    fun pay() {
        busy = true
        scope.launch {
            try {
                val r = repository.verificationPay(kind, subjectId)
                val j = r.getOrElse { throw it }
                if (j.optBoolean("activated")) { fetch() }
                else {
                    val url = j.optString("authorizationUrl")
                    if (url.startsWith("https://")) {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                        waitingPayment = true
                    } else Toast.makeText(context, tr("Payment could not start. Try again."), Toast.LENGTH_SHORT).show()
                }
            } catch (e: CancellationException) { throw e }
            catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendlyError(e, "Payment could not start. Try again.")), Toast.LENGTH_LONG).show() }
            finally { busy = false }
        }
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = true)) {
        val (safeModifier, navBottom) = rememberNavBarSafeBottom()
        Surface(color = ColorTheme.background, modifier = Modifier.fillMaxSize().then(safeModifier)) {
            Column(Modifier.fillMaxSize().padding(bottom = navBottom).imePadding()) {
                Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, contentDescription = tr("Close"), tint = ColorTheme.textPrimary) }
                    Text(tr("Blue tick"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                }
                HorizontalDivider(color = ColorTheme.border)
                Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    if (subjectName.isNotBlank()) Text(subjectName, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    when {
                        info == null && loadError != null -> {
                            Text(tr(loadError!!), color = ColorTheme.textSecondary)
                            OutlinedButton(onClick = { loadError = null; reload++ }) { Text(tr("Try again")) }
                        }
                        info == null -> CircularProgressIndicator(color = ColorTheme.primary)
                        else -> {
                            if (status == "ACTIVE") {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Icon(Icons.Default.CheckCircle, contentDescription = null, tint = ColorTheme.info, modifier = Modifier.size(26.dp))
                                    Text(tr("You are verified"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                                }
                                Text(if (expiresAt > 0) tr("Your blue tick is active until $dateText.") else tr("Your blue tick is active and has no end date."), color = ColorTheme.textSecondary)
                                if (canRenew && priceKnown) {
                                    Text(tr("It ends soon. Renew now to keep it without a break. $money adds $days more days."), color = ColorTheme.textSecondary)
                                    PayButton(busy, "Renew for $money", ::pay)
                                }
                            } else {
                                Text(tr("A blue tick shows people that Salog has checked your ${if (kind == "PAGE") "business" else "identity"}. It builds trust and helps you sell."), color = ColorTheme.textSecondary, lineHeight = 20.sp)
                                Surface(shape = RoundedCornerShape(12.dp), color = ColorTheme.surface, border = BorderStroke(1.dp, ColorTheme.border)) {
                                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(tr("How it works"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
                                        Text(tr("1. Tell us about yourself and send your request."), color = ColorTheme.textSecondary, fontSize = 13.sp)
                                        Text(tr("2. Salog checks it by hand."), color = ColorTheme.textSecondary, fontSize = 13.sp)
                                        Text(if (!priceKnown) tr("3. If approved, you pay for the tick. It lasts $days days.") else if (price > 0) tr("3. If approved, you pay $money. The tick lasts $days days.") else tr("3. If approved, you get your tick."), color = ColorTheme.textSecondary, fontSize = 13.sp)
                                        Text(tr("Paying does not skip the check. If we say no, you pay nothing."), color = ColorTheme.textMuted, fontSize = 12.sp)
                                    }
                                }
                                when (status) {
                                    "PENDING" -> Text(tr("Your request is with Salog. We will tell you when it is checked."), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold)
                                    "APPROVED" -> {
                                        Text(tr("Approved. You can pay now."), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold)
                                        PayButton(busy || waitingPayment || !priceKnown, if (waitingPayment) "Waiting for your payment…" else if (priceKnown) "Pay $money" else "The price is not available yet", ::pay)
                                    }
                                    "EXPIRED" -> {
                                        Text(tr("Your blue tick ended. Pay again to get it back."), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold)
                                        PayButton(busy || waitingPayment || !priceKnown, if (waitingPayment) "Waiting for your payment…" else if (priceKnown) "Pay $money" else "The price is not available yet", ::pay)
                                    }
                                    else -> {
                                        if (status == "REJECTED") {
                                            val why = info?.optString("reason").orEmpty()
                                            Text(tr("Your last request was not approved.") + if (why.isNotBlank()) tr(" Reason: $why") else "", color = ColorTheme.error, fontSize = 13.sp)
                                        }
                                        OutlinedTextField(
                                            value = details, onValueChange = { details = it.take(700) }, enabled = !busy,
                                            label = { Text(tr("About you or your business")) },
                                            supportingText = { Text(tr("What you do or sell, and a link to your page or website. ${details.length}/700")) },
                                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                                            shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().heightIn(min = 130.dp)
                                        )
                                        Button(
                                            enabled = !busy && details.trim().length >= 20,
                                            onClick = {
                                                busy = true
                                                scope.launch {
                                                    val r = repository.verificationApply(kind, subjectId, details.trim())
                                                    busy = false
                                                    if (r.isSuccess) { Toast.makeText(context, tr("Request sent to Salog."), Toast.LENGTH_SHORT).show(); reload++ }
                                                    else Toast.makeText(context, com.example.util.tr(friendlyError(r.exceptionOrNull(), "Could not send. Try again.")), Toast.LENGTH_LONG).show()
                                                }
                                            },
                                            modifier = Modifier.fillMaxWidth().textHeight(50.dp), shape = RoundedCornerShape(12.dp),
                                            colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary)
                                        ) {
                                            if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = ColorTheme.onPrimary)
                                            else Text(tr("Send request"), fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PayButton(busy: Boolean, label: String, onClick: () -> Unit) {
    Button(
        enabled = !busy, onClick = onClick,
        modifier = Modifier.fillMaxWidth().textHeight(50.dp), shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary)
    ) { Text(tr(label), fontWeight = FontWeight.Bold) }
}

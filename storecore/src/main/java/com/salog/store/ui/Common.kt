package com.salog.store.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.ColumnScope
import kotlinx.coroutines.delay
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.platform.LocalContext
import com.salog.store.ShopConfig
import com.salog.store.T

// The shop wears Salog's colours (app: ui/theme/Color.kt), so that the two apps - and the shop when
// it is opened inside Salog - are plainly one company's: white surfaces, near-black words, grey for
// what matters less, hairline borders, and Salog's royal purple for the one thing to press and for
// what is selected. Green, amber and red appear only where they mean something (paid, due, refused).
// The values are copied, not shared: this library must build without the Salog app.
private val Brand = Color(0xFF6D28D9)
private val Ink = Color(0xFF14171A)
private val Grey = Color(0xFF657786)
private val Wash = Color(0xFFF3F4F6)
private val Hairline = Color(0xFFE5E7EB)

private val LightColors = lightColorScheme(
    primary = Brand, onPrimary = Color.White, primaryContainer = Color(0xFFEDE9FE), onPrimaryContainer = Color(0xFF4C1D95),
    secondary = Grey, onSecondary = Color.White, secondaryContainer = Color(0xFFEDE9FE), onSecondaryContainer = Color(0xFF4C1D95),
    tertiary = Color(0xFF16A34A), onTertiary = Color.White, tertiaryContainer = Color(0xFFDCFCE7), onTertiaryContainer = Color(0xFF14532D),
    background = Color.White, onBackground = Ink, surface = Color.White, onSurface = Ink,
    surfaceVariant = Wash, onSurfaceVariant = Grey, outline = Color(0xFFD1D5DB), outlineVariant = Hairline,
    error = Color(0xFFDC2626), onError = Color.White, errorContainer = Color(0xFFFEE2E2), onErrorContainer = Color(0xFF991B1B),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color.White, surfaceContainer = Color(0xFFF9FAFB),
    surfaceContainerHigh = Color.White, surfaceContainerHighest = Wash,
)
private val DarkColors = darkColorScheme(
    primary = Color(0xFF8B5CF6), onPrimary = Color.White, primaryContainer = Color(0xFF2E1F5E), onPrimaryContainer = Color(0xFFEDE9FE),
    secondary = Color(0xFF9CA3AF), onSecondary = Color.Black, secondaryContainer = Color(0xFF2E1F5E), onSecondaryContainer = Color(0xFFEDE9FE),
    tertiary = Color(0xFF4ADE80), onTertiary = Color.Black, tertiaryContainer = Color(0xFF14532D), onTertiaryContainer = Color(0xFFDCFCE7),
    background = Color(0xFF0A0A0A), onBackground = Color(0xFFF8FAFC), surface = Color(0xFF0A0A0A), onSurface = Color(0xFFF8FAFC),
    surfaceVariant = Color(0xFF1F1F1F), onSurfaceVariant = Color(0xFFCBD5E1), outline = Color(0xFF3A3A3A), outlineVariant = Color(0xFF2A2A2A),
    error = Color(0xFFF87171), onError = Color.Black, errorContainer = Color(0xFF451A1A), onErrorContainer = Color(0xFFFECACA),
    surfaceContainerLowest = Color(0xFF0A0A0A), surfaceContainerLow = Color(0xFF0A0A0A), surfaceContainer = Color(0xFF141414),
    surfaceContainerHigh = Color(0xFF141414), surfaceContainerHighest = Color(0xFF1F1F1F),
)

@Composable
fun StoreTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) DarkColors else LightColors) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background, content = content)
    }
}

/** The top of a screen: its name, and the way back when it was opened on top of another. */
@Composable
fun Header(title: String, onBack: (() -> Unit)? = null, trailing: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(start = if (onBack == null) 16.dp else 4.dp, end = 8.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, T.t("Back", "Koma baya")) }
        Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f).padding(vertical = 10.dp), maxLines = 1)
        trailing()
    }
}

@Composable
fun Loading() {
    // The server sleeps when nobody has used it for a while, and the first call after that can take
    // most of a minute. A circle turning for that long with no word looks like a broken app
    // (11 December 2026: the first time the app was tried on a phone, that is what was reported).
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { delay(5000); slow = true }
    Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        CircularProgressIndicator()
        if (slow) {
            Spacer(Modifier.height(16.dp))
            Text(T.t("Opening the shop. The first time can take up to a minute.", "Ana buɗe shagon. Karo na farko yana iya ɗaukar har minti ɗaya."),
                textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** A part of a page with a heading of its own, set apart from the next by a hairline box. */
@Composable
fun Section(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = 12.dp).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp)).padding(horizontal = 14.dp, vertical = 14.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(4.dp))
        content()
    }
}

/** Something the person has to read before they can go on ([bad]), or a quiet word of explanation. */
@Composable
fun Notice(text: String, bad: Boolean = true) {
    Text(text, style = MaterialTheme.typography.bodyMedium,
        color = if (bad) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(top = 10.dp).clip(RoundedCornerShape(12.dp))
            .background(if (bad) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceVariant).padding(12.dp))
}

/** Whatever is inside can be pulled down to be fetched again, as lists are in other apps. */
@Composable
fun Refreshable(refreshing: Boolean, onRefresh: () -> Unit, content: @Composable () -> Unit) {
    androidx.compose.material3.pulltorefresh.PullToRefreshBox(isRefreshing = refreshing, onRefresh = onRefresh, modifier = Modifier.fillMaxSize()) { content() }
}

/**
 * This build of the app is older than the shop still serves (the company sets the oldest allowed, in
 * its settings). Nothing else is shown: an old app talking to a server that has moved on is how
 * orders go wrong.
 */
@Composable
fun UpdateScreen(onUpdate: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(T.t("Update Salog Store", "Sabunta Salog Store"), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        Spacer(Modifier.height(10.dp))
        Text(T.t("This version is too old to use. Get the new one to carry on. Your basket and your orders are kept.", "Wannan sigar ta tsufa. Ɗauko sabuwar don ci gaba. Kwandonka da odarka suna nan."),
            textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(20.dp))
        Button(onClick = onUpdate) { Text(T.t("Update", "Sabunta")) }
    }
}

/** Something could not be loaded: what went wrong, and a way to try again. */
@Composable
fun Failed(message: String, onRetry: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(message, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyLarge)
        Spacer(Modifier.height(16.dp))
        Button(onClick = onRetry) { Text(T.t("Try again", "Sake gwadawa")) }
    }
}

/** Nothing here yet: what this place is for, and what to do. */
@Composable
fun Empty(text: String, action: String? = null, onAction: () -> Unit = {}) {
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(text, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (action != null) { Spacer(Modifier.height(16.dp)); OutlinedButton(onClick = onAction) { Text(action) } }
    }
}

/** A product's picture, or a quiet square where there is none. */
@Composable
fun ProductImage(url: String, modifier: Modifier = Modifier, corner: Dp = 12.dp) {
    val shape = RoundedCornerShape(corner)
    if (url.isEmpty()) Box(modifier.clip(shape).background(MaterialTheme.colorScheme.surfaceVariant))
    else AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop, modifier = modifier.clip(shape).background(MaterialTheme.colorScheme.surfaceVariant))
}

/** Fewer / how many / more. Both buttons are 48dp: this is the control used most, often with one thumb. */
@Composable
fun QtyStepper(qty: Int, onChange: (Int) -> Unit, canLess: Boolean, canMore: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        FilledTonalIconButton(onClick = { onChange(qty - 1) }, enabled = canLess, modifier = Modifier.size(48.dp)) { Text("−", style = MaterialTheme.typography.titleLarge) }
        Text(qty.toString(), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center, modifier = Modifier.width(56.dp))
        FilledTonalIconButton(onClick = { onChange(qty + 1) }, enabled = canMore, modifier = Modifier.size(48.dp)) { Text("+", style = MaterialTheme.typography.titleLarge) }
    }
}

/** A small label: "Sold out", "On credit". */
@Composable
fun Tag(text: String, warn: Boolean = false) {
    val bg = if (warn) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer
    val fg = if (warn) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer
    Text(text, color = fg, style = MaterialTheme.typography.labelMedium, modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(bg).padding(horizontal = 8.dp, vertical = 3.dp))
}

/** Hands an address to whatever on the phone opens it (the dialler, WhatsApp, the browser). Answers whether something did. */
fun openLink(context: Context, link: String): Boolean = try {
    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true
} catch (e: Exception) { false }

/**
 * How to reach the shop: call, or WhatsApp. Shown wherever the app says "contact us", so that the
 * words are never a dead end. Shows nothing if the shop has given no number.
 */
@Composable
fun ContactShop(config: ShopConfig?, modifier: Modifier = Modifier) {
    if (config == null || (config.contactPhone.isEmpty() && config.contactWhatsapp.isEmpty())) return
    val context = LocalContext.current
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (config.contactPhone.isNotEmpty()) OutlinedButton(onClick = { openLink(context, "tel:" + config.contactPhone) }, modifier = Modifier.weight(1f)) { Text(T.t("Call the shop", "Kira shago")) }
        if (config.contactWhatsapp.isNotEmpty()) OutlinedButton(onClick = { openLink(context, "https://wa.me/" + config.contactWhatsapp) }, modifier = Modifier.weight(1f)) { Text("WhatsApp") }
    }
}

/** A line of a bill: what, and how much. */
@Composable
fun MoneyRow(label: String, amount: String, strong: Boolean = false) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Text(label, Modifier.weight(1f), style = if (strong) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyLarge, fontWeight = if (strong) FontWeight.Bold else FontWeight.Normal)
        Text(amount, style = if (strong) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyLarge, fontWeight = if (strong) FontWeight.Bold else FontWeight.Normal)
    }
}

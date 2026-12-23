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
import androidx.compose.foundation.clickable
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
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

// THE WORDS. Material's own type has its letters spread apart (half a point between each in body
// text), which on a phone reads as thin and loose - it is the first thing that made these screens
// look unfinished beside Salog's (seen in screenshots, 13 December 2026). Here the letters sit as
// the typeface was drawn, sizes step evenly, and weight - not size alone - says what matters.
private fun TextStyle.set(size: Int, line: Int, weight: FontWeight) = copy(fontSize = size.sp, lineHeight = line.sp, fontWeight = weight, letterSpacing = 0.sp)
private val StoreType = Typography().let { t ->
    t.copy(
        headlineSmall = t.headlineSmall.set(22, 28, FontWeight.Bold),
        titleLarge = t.titleLarge.set(19, 25, FontWeight.Bold), titleMedium = t.titleMedium.set(16, 22, FontWeight.SemiBold), titleSmall = t.titleSmall.set(14, 20, FontWeight.SemiBold),
        bodyLarge = t.bodyLarge.set(15, 22, FontWeight.Normal), bodyMedium = t.bodyMedium.set(14, 20, FontWeight.Normal), bodySmall = t.bodySmall.set(12, 17, FontWeight.Normal),
        labelLarge = t.labelLarge.set(14, 20, FontWeight.SemiBold), labelMedium = t.labelMedium.set(12, 16, FontWeight.Medium), labelSmall = t.labelSmall.set(11, 15, FontWeight.Medium),
    )
}

private val LightColors = lightColorScheme(
    primary = Brand, onPrimary = Color.White, primaryContainer = Color(0xFFEDE9FE), onPrimaryContainer = Color(0xFF4C1D95),
    secondary = Grey, onSecondary = Color.White, secondaryContainer = Color(0xFFEDE9FE), onSecondaryContainer = Color(0xFF4C1D95),
    tertiary = Color(0xFF16A34A), onTertiary = Color.White, tertiaryContainer = Color(0xFFDCFCE7), onTertiaryContainer = Color(0xFF14532D),
    // the page is a quiet grey and what sits on it is white: cards stand out without a line drawn round each
    background = Color(0xFFF4F5F7), onBackground = Ink, surface = Color.White, onSurface = Ink,
    surfaceVariant = Wash, onSurfaceVariant = Grey, outline = Color(0xFFD1D5DB), outlineVariant = Hairline,
    error = Color(0xFFDC2626), onError = Color.White, errorContainer = Color(0xFFFEE2E2), onErrorContainer = Color(0xFF991B1B),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color.White, surfaceContainer = Color(0xFFF9FAFB),
    surfaceContainerHigh = Color.White, surfaceContainerHighest = Wash,
)
private val DarkColors = darkColorScheme(
    primary = Color(0xFF8B5CF6), onPrimary = Color.White, primaryContainer = Color(0xFF2E1F5E), onPrimaryContainer = Color(0xFFEDE9FE),
    secondary = Color(0xFF9CA3AF), onSecondary = Color.Black, secondaryContainer = Color(0xFF2E1F5E), onSecondaryContainer = Color(0xFFEDE9FE),
    tertiary = Color(0xFF4ADE80), onTertiary = Color.Black, tertiaryContainer = Color(0xFF14532D), onTertiaryContainer = Color(0xFFDCFCE7),
    background = Color(0xFF0A0A0A), onBackground = Color(0xFFF8FAFC), surface = Color(0xFF161616), onSurface = Color(0xFFF8FAFC),
    surfaceVariant = Color(0xFF1F1F1F), onSurfaceVariant = Color(0xFFCBD5E1), outline = Color(0xFF3A3A3A), outlineVariant = Color(0xFF2A2A2A),
    error = Color(0xFFF87171), onError = Color.Black, errorContainer = Color(0xFF451A1A), onErrorContainer = Color(0xFFFECACA),
    surfaceContainerLowest = Color(0xFF0A0A0A), surfaceContainerLow = Color(0xFF0A0A0A), surfaceContainer = Color(0xFF141414),
    surfaceContainerHigh = Color(0xFF141414), surfaceContainerHighest = Color(0xFF1F1F1F),
)

/**
 * The shop's colours that Material's scheme has no name for (23 December 2026): the brand's band across the top of the
 * front page ([band]), what is written on it ([onBand]; [onBandQuiet] for what matters less) and the search box in it
 * ([field]); the soft band behind the goods whose price was cut ([deals], [onDeals]); and the green of a price that buying
 * more brings down ([bulk]); and [action], the brand's own purple behind white words that must be read at a glance (the
 * floating basket), night and day. At night the band is a deep purple, not the bright one: a lit slab of purple is glare.
 */
@androidx.compose.runtime.Immutable
data class StoreTones(val band: Color, val onBand: Color, val onBandQuiet: Color, val field: Color, val deals: Color, val onDeals: Color, val bulk: Color, val action: Color)
private val LightTones = StoreTones(band = Brand, onBand = Color.White, onBandQuiet = Color(0xFFE9DFFF), field = Color.White,
    deals = Color(0xFFFFF1F2), onDeals = Color(0xFFBE123C), bulk = Color(0xFF15803D), action = Brand)
private val DarkTones = StoreTones(band = Color(0xFF221641), onBand = Color(0xFFF5F3FF), onBandQuiet = Color(0xFFC4B5FD), field = Color(0xFF2E2452),
    deals = Color(0xFF2A1418), onDeals = Color(0xFFFDA4AF), bulk = Color(0xFF4ADE80), action = Brand)
val LocalStoreTones = androidx.compose.runtime.staticCompositionLocalOf { LightTones }

@Composable
fun StoreTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    androidx.compose.runtime.CompositionLocalProvider(LocalStoreTones provides if (dark) DarkTones else LightTones) {
        MaterialTheme(colorScheme = if (dark) DarkColors else LightColors, typography = StoreType) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background, content = content)
        }
    }
}

/** The top of a screen: its name, and the way back when it was opened on top of another. */
@Composable
fun Header(title: String, onBack: (() -> Unit)? = null, brand: Boolean = false, trailing: @Composable () -> Unit = {}) {
    // a white bar with a hairline under it, as the top of every big app's screen; [brand]: the shop's
    // own front page, which carries the mark (Salog's "S" in its square) before the name
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface)) {
        Row(Modifier.fillMaxWidth().padding(start = if (onBack == null) 16.dp else 4.dp, end = 8.dp).height(56.dp), verticalAlignment = Alignment.CenterVertically) {
            if (onBack != null) IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, T.t("Back", "Koma baya")) }
            if (brand && onBack == null) {
                Box(Modifier.size(32.dp).clip(RoundedCornerShape(9.dp)).background(MaterialTheme.colorScheme.primary), contentAlignment = Alignment.Center) {
                    Text("S", color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.width(10.dp))
            }
            Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            trailing()
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** A white card on the grey page: what every list row and every group of settings sits in. */
@Composable
fun Card(modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    Column(modifier.fillMaxWidth().clip(shape).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
        .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(14.dp), content = content)
}

/** Where an order stands, as a small coloured label: green for done, amber for waiting on the buyer, red for ended badly, purple for under way. */
@Composable
fun StatusChip(text: String, status: String) {
    val c = MaterialTheme.colorScheme
    val (bg, fg) = when (status) {
        "DELIVERED" -> c.tertiaryContainer to c.onTertiaryContainer
        "AWAITING_PAYMENT" -> Color(0xFFFEF3C7) to Color(0xFF92400E)
        "CANCELLED", "EXPIRED", "REFUND_PENDING", "REFUNDED" -> c.errorContainer to c.onErrorContainer
        else -> c.primaryContainer to c.onPrimaryContainer
    }
    Text(text, color = fg, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(bg).padding(horizontal = 10.dp, vertical = 4.dp))
}

/** One line of a menu: what it is, a word more about it, and a mark that it leads somewhere. */
@Composable
fun MenuRow(title: String, subtitle: String = "", danger: Boolean = false, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
            if (subtitle.isNotEmpty()) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text("›", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.outline)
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
    Column(Modifier.fillMaxWidth().padding(top = 12.dp).clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp)).padding(horizontal = 14.dp, vertical = 14.dp)) {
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
    // one neat pill - "−  12  +" - as shopping apps draw it; the two grey discs it replaces were the size of the main button
    val shape = RoundedCornerShape(50)
    Row(Modifier.clip(shape).border(1.dp, MaterialTheme.colorScheme.outline, shape).background(MaterialTheme.colorScheme.surface), verticalAlignment = Alignment.CenterVertically) {
        Step("−", canLess) { onChange(qty - 1) }
        Text(qty.toString(), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center, modifier = Modifier.width(44.dp))
        Step("+", canMore) { onChange(qty + 1) }
    }
}
@Composable
private fun Step(sign: String, enabled: Boolean, onClick: () -> Unit) {
    Box(Modifier.size(48.dp).clickable(enabled = enabled, onClick = onClick), contentAlignment = Alignment.Center) {   // (48dp, as said above: it was 40)
        Text(sign, style = MaterialTheme.typography.titleLarge, color = if (enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline)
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

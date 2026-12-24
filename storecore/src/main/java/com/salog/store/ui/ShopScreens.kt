package com.salog.store.ui

import androidx.compose.foundation.background
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.offset
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt
import androidx.compose.foundation.border
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.LocationOn
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.salog.store.Api
import com.salog.store.StoreAnalytics
import com.salog.store.ApiError
import com.salog.store.AppState
import com.salog.store.BasketLine
import com.salog.store.BasketStore
import com.salog.store.Pricing
import com.salog.store.Product
import com.salog.store.Screen
import com.salog.store.ShopConfig
import com.salog.store.StoreLinks
import com.salog.store.T
import com.salog.store.unitWord
import com.salog.store.fewLeft
import com.salog.store.stockWords
import kotlinx.coroutines.delay

// THE SHOP'S FRONT, A LIST OF GOODS, ONE PRODUCT AND THE BASKET - laid out as the large shopping apps lay
// theirs out (15 December 2026): a coloured top with the search box in it, categories to tap, shelves that
// move sideways, goods two to a row that can be put in the basket without leaving the list, a product's
// pictures to swipe through with the way back always on the screen, and a basket that says what it comes to.

/** "₦12,000 a carton" */
private fun pricePer(p: Product, priceKobo: Long = p.priceKobo): String = Pricing.naira(priceKobo) + T.t(" a ", " kowane ") + unitWord(p.unit, 1)

/** How much less than the shop's earlier price this is, in whole percent; 0 when the shop named no earlier price. */
private fun percentOff(p: Product): Int =
    if (p.compareAtKobo > p.priceKobo && p.compareAtKobo > 0) (((p.compareAtKobo - p.priceKobo) * 100) / p.compareAtKobo).toInt() else 0

/**
 * The shop's front (23 December 2026), drawn as the large shopping apps draw theirs and for what a trader comes to do -
 * restock. The brand's band at the top carries the shop, where the goods go and the bell (a line that folds away as the
 * goods go up, so that they have the screen) and the search box, which always stays. The band runs on into the page with
 * what the shop offers and, for a trader the company gives credit, a white card half on the band: what they can still
 * take, how much of their limit they owe, and the way to pay. Then what they buy again (restocking is why they came), the
 * categories four to a row, the goods whose price was cut on a band of their own, what is picked for them, and every
 * product. Once something is in the basket, what it comes to floats at the foot. Every word and figure is the shop's own
 * data - nothing invented.
 */
@Composable
fun HomeScreen(state: AppState) {
    val focus = LocalFocusManager.current
    // what was last seen is on the screen at once; the fresh answer replaces it when it comes (Api: "what was last seen")
    var config by remember { mutableStateOf(state.config ?: Api.configSeen()) }
    var typed by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }
    // goods for this buyer (what they buy again; what else they may want): theirs alone, so from the server - shown
    // from what was last answered, and asked again behind it
    var forYou by remember { mutableStateOf(Api.forYouSeen()) }
    LaunchedEffect(state.resumes) { try { forYou = Api.forYou() } catch (e: Exception) { /* the rows simply stay as they were */ } }
    LaunchedEffect(Unit) { try { config = state.shop() } catch (e: ApiError) { /* the goods say what is wrong, if anything is */ } }
    // the buyer: where their goods go (the top), and their credit (the card on the band) - only in the shop's own app
    var me by remember { mutableStateOf(if (state.options.ownPage) Api.meSeen() else null) }
    LaunchedEffect(state.resumes) { if (state.options.ownPage) try { me = Api.me() } catch (e: Exception) { /* as last seen */ } }
    // what the shop has told this buyer and they have not read yet: a number on the bell (asked again whenever the app comes back)
    var unread by remember { mutableStateOf(0) }
    LaunchedEffect(state.resumes) { if (state.options.ownPage) try { unread = Api.notices().second } catch (e: Exception) { /* the bell simply shows no number */ } }
    // searching as the words are typed: a moment after the last letter, not at every one
    LaunchedEffect(typed) { if (typed.trim() != query) { delay(400); query = typed.trim() } }
    // the shop's line at the top folds away as the goods go up (8dp of the band stays above the search box)
    val foldPx = with(LocalDensity.current) { (TOP_LINE - 8.dp).toPx() }
    val fold = remember(foldPx) { FoldingTop(foldPx) }
    val basketShown = state.basket.lines.isNotEmpty()

    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            HomeTop(state, config, me, unread, fold, typed, { typed = it }, { query = typed.trim(); focus.clearFocus() }) { unread = 0; state.open(Screen.NoticesPage) }
            val shop = config
            val searching = query.isNotEmpty()
            GoodsGrid(state, category = "", query = query,
                emptyWords = if (searching) T.t("Nothing matches \"$query\". Try another word.", "Ba a sami \"$query\" ba. Gwada wata kalma.") else T.t("Nothing is on sale yet. Come back soon.", "Babu kaya a yanzu. Ka dawo anjima."),
                scroll = fold, topRoom = 0.dp, bottomRoom = if (basketShown) BASKET_BAR_ROOM else 0.dp, onBackToTop = { fold.open() },
            ) { products ->
                if (searching) {
                    // a closed shop is said here too: it takes no orders (said here, not first at the checkout)
                    if (shop != null && !shop.open) item(span = { GridItemSpan(maxLineSpan) }, key = "top:closed") { Box(Modifier.padding(top = 12.dp)) { ClosedCard(shop) } }
                    item(span = { GridItemSpan(maxLineSpan) }, key = "top:found") { SectionTitle(T.t("Results for \"$query\"", "Sakamakon \"$query\"")) }
                    return@GoodsGrid
                }
                // the band, on from the top: what the shop offers; a closed shop said plainly; the trader's credit
                item(span = { GridItemSpan(maxLineSpan) }, key = "top:band") { FrontBand(state, shop, me) }
                // the shop's own word to everyone
                if (shop != null && shop.notice.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }, key = "top:notice") { ShopNotice(shop.notice) }
                // what they buy again first: restocking is what a trader comes to do
                val mine = forYou
                if (mine != null && mine.again.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }, key = "top:again") { Shelf(state, T.t("Buy again", "Sake saya"), mine.again) }
                val cats = (shop?.categories ?: emptyList()).distinct()
                if (cats.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }, key = "top:cats") {
                    // a category's picture is one of its own goods, from those already on the phone; else its first letter
                    val seen = products + (forYou?.again ?: emptyList()) + (forYou?.picked ?: emptyList())
                    val pictures = cats.associateWith { c -> seen.firstOrNull { it.category == c && it.listImage.isNotEmpty() }?.listImage ?: "" }
                    Column {
                        SectionTitle(T.t("Categories", "Rukunai"), T.t("See all", "Duba duka")) { state.tab(Screen.Categories) }
                        CategoryGrid(state, cats, pictures)
                    }
                }
                val cut = products.filter { percentOff(it) > 0 && it.stock >= it.minQty }.sortedByDescending { percentOff(it) }.take(12)
                if (cut.size >= 2) item(span = { GridItemSpan(maxLineSpan) }, key = "top:cut") {
                    Shelf(state, T.t("Prices cut", "An rage farashi"), cut, note = T.t("Up to ${percentOff(cut[0])}% off", "Ragi har zuwa ${percentOff(cut[0])}%"), deals = true)
                }
                if (mine != null && mine.picked.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }, key = "top:picked") {
                    Shelf(state, if (mine.popular) T.t("Popular in the shop", "Waɗanda suka fi tafiya") else T.t("Picked for you", "An zaɓa maka"), mine.picked)
                }
                item(span = { GridItemSpan(maxLineSpan) }, key = "top:all") { SectionTitle(T.t("All goods", "Duk kaya")) }
            }
        }
        BasketBar(state, Modifier.align(Alignment.BottomCenter))
    }
}

/** How tall the shop's line at the top is (the mark, the name, where the goods go, the bell). */
private val TOP_LINE = 60.dp
/** What the floating basket at the foot takes of the screen: the goods under it stop above it. */
private val BASKET_BAR_ROOM = 76.dp

/**
 * The top of the front page folding away as the goods go up and coming back as they come down (as the large shops'
 * fronts do), so the goods have the screen and the search box never leaves it. It takes the finger's movement before
 * the goods do; let go half way, it finishes to whichever end is nearer - never left half folded.
 */
private class FoldingTop(var most: Float) : NestedScrollConnection {   // (most: set again from the line's drawn height - taller with big letters)
    /** 0: open; -[most]: folded. */
    var offset by mutableFloatStateOf(0f)
    val folded: Float get() = if (most <= 0f) 0f else -offset / most
    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        val was = offset
        offset = (offset + available.y).coerceIn(-most, 0f)
        return Offset(0f, offset - was)
    }
    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
        if (offset != 0f && offset != -most) animate(offset, if (offset < -most / 2) -most else 0f, animationSpec = tween(180)) { v, _ -> offset = v }
        return Velocity.Zero
    }
    fun open() { offset = 0f }
}

/**
 * The brand's band at the top: the shop's mark (or, inside Salog, the way back to it), its name and where this buyer's
 * goods go - tapped, the way to change it - and the bell with what is unread; then the search box, which stays when
 * the line above it has folded away.
 */
@Composable
private fun HomeTop(state: AppState, config: ShopConfig?, me: com.salog.store.Me?, unread: Int, fold: FoldingTop,
                    typed: String, onType: (String) -> Unit, onSearch: () -> Unit, onBell: () -> Unit) {
    val tones = LocalStoreTones.current
    Column(Modifier.fillMaxWidth().background(tones.band).padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
        // the line that folds: laid out shorter by however far it has folded, and fading as it goes (read as the
        // screen is laid out and drawn - nothing is composed again while the finger moves)
        Box(Modifier.fillMaxWidth().clipToBounds()
            .layout { measurable, constraints ->
                val p = measurable.measure(constraints)
                fold.most = (p.height - 8.dp.toPx()).coerceAtLeast(0f)   // (8dp of the band stays above the search box, as before)
                val shift = fold.offset.roundToInt().coerceIn(-p.height, 0)
                layout(p.width, p.height + shift) { p.place(0, shift) }
            }
            .graphicsLayer { alpha = 1f - fold.folded }) {
            Row(Modifier.fillMaxWidth().heightIn(min = TOP_LINE), verticalAlignment = Alignment.CenterVertically) {
                val close = state.options.onClose
                // inside Salog the shop's front page has a way back to Salog's marketplace (48dp across, as a thumb needs)
                if (close != null) Box(Modifier.offset(x = (-12).dp).size(48.dp).clip(CircleShape).clickable(onClick = close), contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, T.t("Back", "Koma baya"), tint = tones.onBand)
                }
                else Box(Modifier.size(38.dp).clip(RoundedCornerShape(11.dp)).background(tones.onBand), contentAlignment = Alignment.Center) {
                    Text("S", color = tones.band, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Black)
                }
                Spacer(Modifier.width(if (close != null) 0.dp else 10.dp))
                Column(Modifier.weight(1f)) {
                    Text(config?.storeName ?: "Salog Store", color = tones.onBand, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    // where this buyer's goods go, from their own details; tapping it is the way to change them
                    val place = me?.profile?.state.orEmpty()
                    if (place.isNotEmpty()) Row(Modifier.clip(RoundedCornerShape(6.dp)).clickable { state.tab(Screen.Account) }.padding(vertical = 1.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.LocationOn, null, tint = tones.onBandQuiet, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(3.dp))
                        Text(T.t("Deliver to $place", "Kai wa $place"), color = tones.onBandQuiet, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false))
                        Icon(Icons.Filled.KeyboardArrowDown, null, tint = tones.onBandQuiet, modifier = Modifier.size(16.dp))
                    }
                }
                if (state.options.ownPage) Box(Modifier.offset(x = 6.dp).size(48.dp).clip(CircleShape).clickable(onClick = onBell), contentAlignment = Alignment.Center) {
                    Icon(Icons.Outlined.Notifications, if (unread > 0) T.t("Notifications, $unread new", "Sanarwa, $unread sababbi") else T.t("Notifications", "Sanarwa"), tint = tones.onBand)
                    if (unread > 0) Text(if (unread > 99) "99+" else unread.toString(), color = MaterialTheme.colorScheme.onError, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold,
                        modifier = Modifier.align(Alignment.TopEnd).padding(top = 7.dp, end = 5.dp).border(1.5.dp, tones.band, CircleShape).clip(CircleShape)
                            .background(MaterialTheme.colorScheme.error).padding(horizontal = 5.dp, vertical = 1.dp))
                }
            }
        }
        SearchBox(typed, onType, T.t("Search ${config?.storeName ?: "Salog Store"}", "Nemo kaya a ${config?.storeName ?: "Salog Store"}"), onSearch)
    }
}

/** The search box of the band: what to do written in it until something is typed, and a way to clear it. */
@Composable
private fun SearchBox(value: String, onChange: (String) -> Unit, hint: String, onSearch: () -> Unit) {
    val tones = LocalStoreTones.current
    Row(Modifier.fillMaxWidth().height(48.dp).clip(RoundedCornerShape(14.dp)).background(tones.field).padding(start = 14.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.Search, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(hint, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicTextField(value, onChange, singleLine = true, modifier = Modifier.fillMaxWidth(),
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface), cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { onSearch() }))
        }
        if (value.isNotEmpty()) Box(Modifier.size(44.dp).clip(CircleShape).clickable { onChange("") }, contentAlignment = Alignment.Center) {
            Icon(Icons.Filled.Close, T.t("Clear", "Goge"), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
        }
    }
}

/**
 * The band carried on from the top into the page: what the shop offers, in its own facts; and, half on the band, a
 * white card - the shop closed (it takes no orders: said here, not first at the checkout) and/or the trader's credit.
 */
@Composable
private fun FrontBand(state: AppState, shop: ShopConfig?, me: com.salog.store.Me?) {
    val tones = LocalStoreTones.current
    val closed = shop != null && !shop.open
    val m = me?.takeIf { it.credit.state == "APPROVED" || (it.credit.state == "SUSPENDED" && it.credit.owedKobo > 0) }
    if (shop == null && m == null) return
    Column(Modifier.fillMaxWidth().bleed(12.dp)) {
        val card = closed || m != null
        Column(Modifier.fillMaxWidth().background(tones.band).padding(start = 12.dp, end = 12.dp, top = 2.dp, bottom = if (card) 12.dp else 16.dp)) {
            if (shop != null) Offers(shop)
        }
        if (card) Box(Modifier.fillMaxWidth()) {
            // the band goes on behind the top of the card: the card sits half on it
            Box(Modifier.fillMaxWidth().height(40.dp).background(tones.band))
            Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (closed) ClosedCard(shop!!)
                if (m != null) CreditCard(state, m)
            }
        }
    }
}

/**
 * What this shop offers, as one quiet line on the band: only what its own settings say - how goods reach the buyer,
 * for how long they may be returned. (Not credit: that is shown only to a trader the company has allowed it to.)
 */
@Composable
private fun Offers(shop: ShopConfig) {
    val tones = LocalStoreTones.current
    val words = buildList {
        add(Icons.Filled.Star to T.t("Wholesale prices", "Farashin sari"))
        if ("COMPANY" in shop.methods || "GIGL" in shop.methods || "ABROAD" in shop.methods) add(Icons.Filled.Place to T.t("Delivery", "Ana kawowa"))
        else if ("PICKUP" in shop.methods) add(Icons.Filled.Place to T.t("Collect at the shop", "Ɗauka a shago"))
        if (shop.returnDays > 0) add(Icons.Filled.Refresh to T.t("${shop.returnDays}-day returns", "Mayarwa: kwana ${shop.returnDays}"))
    }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(18.dp), verticalAlignment = Alignment.CenterVertically) {
        words.forEach { (icon, word) ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, tint = tones.onBandQuiet, modifier = Modifier.size(15.dp))
                Spacer(Modifier.width(5.dp))
                Text(word, style = MaterialTheme.typography.labelMedium, color = tones.onBand, maxLines = 1)
            }
        }
    }
}

/** The shop is closed: said in a white card on the band, with the shop's own note. */
@Composable
private fun ClosedCard(shop: ShopConfig) {
    val c = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().shadow(4.dp, RoundedCornerShape(18.dp)).clip(RoundedCornerShape(18.dp)).background(c.surface).padding(16.dp), verticalAlignment = Alignment.Top) {
        Box(Modifier.size(36.dp).clip(CircleShape).background(c.errorContainer), contentAlignment = Alignment.Center) {
            Icon(Icons.Filled.Info, null, tint = c.onErrorContainer, modifier = Modifier.size(20.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(T.t("The shop is closed for now", "Shagon a rufe yake yanzu"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, color = c.error)
            Spacer(Modifier.height(2.dp))
            Text(shop.closedNote.ifBlank { T.t("You can look at the goods, but orders are taken again when it opens.", "Za ka iya duba kaya, amma sai an buɗe za a sake karɓar oda.") },
                style = MaterialTheme.typography.bodyMedium.ownWords(), color = c.onSurfaceVariant)
        }
    }
}

/**
 * A trader's credit, in a white card on the band: what they can still take (or, when a payment is late or the credit
 * is held, what they owe - in red), a line of how much of their limit they owe, and the way to pay. Tapped, the account.
 */
@Composable
private fun CreditCard(state: AppState, m: com.salog.store.Me) {
    val c = MaterialTheme.colorScheme
    val credit = m.credit
    val held = credit.state == "SUSPENDED"
    val late = m.overdue > 0
    val alarm = held || late
    val shape = RoundedCornerShape(18.dp)
    Column(Modifier.fillMaxWidth().shadow(4.dp, shape).clip(shape).background(c.surface).clickable { state.tab(Screen.Account) }.padding(start = 16.dp, end = 12.dp, top = 14.dp, bottom = 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(when {
                    held -> T.t("Credit on hold", "An dakatar da bashi")
                    late -> T.t("Payment overdue", "Lokacin biya ya wuce")
                    else -> T.t("Credit you can use", "Bashin da za ka iya ɗauka")
                }, style = MaterialTheme.typography.labelLarge, color = if (alarm) c.error else c.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.height(2.dp))
                Text(if (alarm) T.t("You owe ", "Ana binka ") + Pricing.naira(credit.owedKobo) else Pricing.naira(credit.availableKobo),
                    style = MaterialTheme.typography.headlineSmall.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.Bold, color = if (alarm) c.error else c.onSurface,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (credit.owedKobo > 0) Button(onClick = { state.open(Screen.OwedPage) }, modifier = Modifier.height(44.dp), shape = RoundedCornerShape(12.dp),
                colors = if (alarm) ButtonDefaults.buttonColors(containerColor = c.error, contentColor = c.onError) else ButtonDefaults.buttonColors(),
                contentPadding = PaddingValues(horizontal = 22.dp)) { Text(T.t("Pay", "Biya"), fontWeight = FontWeight.Bold) }
        }
        // how much of the limit is owed: a line that fills as it is used - in red when something is late
        if (!held && credit.limitKobo > 0) {
            Spacer(Modifier.height(12.dp))
            val used = (credit.owedKobo.toFloat() / credit.limitKobo.toFloat()).coerceIn(0f, 1f)
            Box(Modifier.fillMaxWidth().padding(end = 4.dp).height(6.dp).clip(RoundedCornerShape(50)).background(c.outlineVariant)) {
                Box(Modifier.fillMaxWidth(used).fillMaxHeight().clip(RoundedCornerShape(50)).background(if (late) c.error else c.primary))
            }
            Spacer(Modifier.height(8.dp))
            Text(if (credit.owedKobo > 0 && !late) T.t("You owe ${Pricing.naira(credit.owedKobo)} of your ${Pricing.naira(credit.limitKobo)} limit", "Ana binka ${Pricing.naira(credit.owedKobo)} cikin iyakar ${Pricing.naira(credit.limitKobo)}")
                else T.t("Your limit is ${Pricing.naira(credit.limitKobo)}", "Iyakar bashinka ${Pricing.naira(credit.limitKobo)} ce"),
                style = MaterialTheme.typography.bodySmall, color = c.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The shop's own word to everyone, in a soft card of the brand's colour. */
@Composable
private fun ShopNotice(text: String) {
    val c = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(top = 12.dp).clip(RoundedCornerShape(16.dp)).background(c.primaryContainer).padding(14.dp), verticalAlignment = Alignment.Top) {
        Icon(Icons.Outlined.Notifications, null, tint = c.onPrimaryContainer, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(10.dp))
        Text(text, style = MaterialTheme.typography.bodyMedium.ownWords(), color = c.onPrimaryContainer, modifier = Modifier.weight(1f))
    }
}

/** A heading over a part of the page - with a word under it where there is one - and, where there is more to see, the way to it. */
@Composable
private fun SectionTitle(title: String, more: String = "", note: String = "", onMore: () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleLarge.copy(fontSize = 18.sp, lineHeight = 24.sp), fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (note.isNotEmpty()) Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (more.isNotEmpty()) Row(Modifier.clip(RoundedCornerShape(50)).clickable(onClick = onMore).padding(start = 10.dp, end = 2.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(more, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp))
        }
    }
}

/**
 * The categories, four to a row so that they are seen at once rather than found by moving a row sideways: up to eight;
 * with more, seven and the way to all of them.
 */
@Composable
private fun CategoryGrid(state: AppState, cats: List<String>, pictures: Map<String, String>) {
    val cells: List<String?> = if (cats.size > 8) cats.take(7) + listOf(null) else cats   // null: the way to every category
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        cells.chunked(4).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                row.forEach { name ->
                    Box(Modifier.weight(1f)) {
                        if (name == null) CategoryTile(T.t("See all", "Duba duka"), "", all = true) { state.tab(Screen.Categories) }
                        else CategoryTile(name, pictures[name].orEmpty()) { state.open(Screen.Listing(name)) }
                    }
                }
                repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

/** A category to tap: a rounded square with a picture of one of its goods (or its first letter), and its name under it. */
@Composable
private fun CategoryTile(name: String, picture: String, all: Boolean = false, onClick: () -> Unit) {
    val c = MaterialTheme.colorScheme
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable(onClick = onClick).padding(bottom = 2.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(18.dp)).background(if (all) c.surface else c.primaryContainer), contentAlignment = Alignment.Center) {
            when {
                all -> Icon(Icons.Filled.Menu, null, tint = c.primary, modifier = Modifier.size(28.dp))
                picture.isNotEmpty() -> ProductImage(picture, Modifier.fillMaxSize(), corner = 18.dp)
                else -> Text(name.trim().take(1).uppercase(), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = c.onPrimaryContainer)
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(name, style = MaterialTheme.typography.labelMedium, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}

/**
 * Once something is in the basket: what the goods come to, floating at the foot of the front page above the places, and
 * the way to the basket - so a trader filling it sees the sum grow as they go.
 */
@Composable
private fun BasketBar(state: AppState, modifier: Modifier = Modifier) {
    val lines = state.basket.lines
    AnimatedVisibility(visible = lines.isNotEmpty(), modifier = modifier, enter = slideInVertically { it } + fadeIn(), exit = slideOutVertically { it } + fadeOut()) {
        val n = lines.size
        val shape = RoundedCornerShape(16.dp)
        Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp).fillMaxWidth().heightIn(min = 56.dp).shadow(8.dp, shape).clip(shape).background(LocalStoreTones.current.action)
            .clickable(onClickLabel = T.t("View basket", "Duba kwando")) { state.tab(Screen.Basket) }.padding(start = 8.dp, end = 10.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(Color.White.copy(alpha = 0.16f)), contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.ShoppingCart, null, tint = Color.White, modifier = Modifier.size(22.dp))
            }
            Spacer(Modifier.width(10.dp))
            // the sum first and always whole: at twice-size letters the words beside it took their room first and it read
            // "₦62,9" (24 Dec 2026); now the words have what is left, on up to two lines - or, where even their longest word
            // does not fit, the arrow alone (the whole bar is the way to the basket)
            Column {
                Text(if (n == 1) T.t("1 item", "Kaya ɗaya") else T.t("$n items", "Kaya $n"), style = MaterialTheme.typography.labelMedium, color = Color.White.copy(alpha = 0.85f), maxLines = 1)
                Text(Pricing.naira(Pricing.subtotal(lines)), style = MaterialTheme.typography.titleMedium.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.Bold, color = Color.White, maxLines = 1)
            }
            Text(T.t("View basket", "Duba kwando"), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = Color.White, maxLines = 2,
                overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End, modifier = Modifier.weight(1f).padding(start = 8.dp).ifWordsFit())
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Color.White, modifier = Modifier.size(20.dp))
        }
    }
}

/** Shown where its longest word fits the room it is given; else that room stays empty. */
private fun Modifier.ifWordsFit(): Modifier = layout { measurable, constraints ->
    if (measurable.minIntrinsicWidth(constraints.maxHeight) > constraints.maxWidth) layout(constraints.minWidth, 0) {}
    else measurable.measure(constraints).let { p -> layout(p.width, p.height) { p.place(0, 0) } }
}

/**
 * Every category of the shop, three to a row, each with a picture of one of its own goods (23 December 2026; before, a list
 * of first letters in circles): the second place at the foot of the screen.
 */
@Composable
fun CategoriesScreen(state: AppState) {
    var config by remember { mutableStateOf(state.config ?: Api.configSeen()) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) { error = ""; try { config = state.shop() } catch (e: ApiError) { if (config == null) error = e.message } }
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Categories", "Rukunai"), onBack = { state.back() }, trailing = { BasketButton(state) })
        val c = config
        when {
            c == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            c == null -> Loading()
            c.categories.isEmpty() -> Empty(T.t("The shop has not sorted its goods into categories yet.", "Shagon bai raba kayansa zuwa rukunai ba tukuna."), T.t("See all goods", "Duba duk kaya")) { state.tab(Screen.Home) }
            else -> {
                val names = c.categories.distinct()
                // a category's picture is one of its own goods, from those already on the phone; else its first letter
                val version = com.salog.store.Catalogue.version.intValue
                val pictures = remember(names, version) { names.associateWith { n -> Api.productsSeen(n, "")?.first?.firstOrNull { it.listImage.isNotEmpty() }?.listImage ?: "" } }
                LazyVerticalGrid(GridCells.Fixed(3), Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 14.dp, bottom = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    items(names, key = { it }) { name -> CategoryTile(name, pictures[name].orEmpty()) { state.open(Screen.Listing(name)) } }
                }
            }
        }
    }
}

/** The goods of one category. */
@Composable
fun ListingScreen(state: AppState, category: String) {
    Column(Modifier.fillMaxSize()) {
        Header(category, onBack = { state.back() }, trailing = { BasketButton(state) })
        GoodsGrid(state, category = category, query = "", emptyWords = T.t("Nothing is on sale here right now.", "Babu kaya a nan a yanzu."))
    }
}

/** The basket, as a mark at the top of a screen: how many different goods are in it, and the way to it. */
@Composable
fun BasketButton(state: AppState, onImage: Boolean = false) {
    Box(Modifier.padding(end = 4.dp).then(if (onImage) Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.surface.copy(alpha = 0.92f)) else Modifier.clip(CircleShape))
        .clickable { state.tab(Screen.Basket) }.padding(12.dp)) {
        Icon(Icons.Filled.ShoppingCart, T.t("Basket", "Kwando"), tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(24.dp))
        val n = state.basket.count
        if (n > 0) Text(if (n > 99) "99+" else n.toString(), color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold,
            modifier = Modifier.align(Alignment.TopEnd).clip(CircleShape).background(MaterialTheme.colorScheme.primary).padding(horizontal = 5.dp, vertical = 1.dp))
    }
}

/** Newest first, or by price: one row of choices above the goods, the one chosen filled with the brand's colour. */
@Composable
private fun SortChips(sort: String, onSort: (String) -> Unit) {
    val c = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("new" to T.t("Newest", "Sababbi"), "price_asc" to T.t("Lowest price", "Mafi arha"), "price_desc" to T.t("Highest price", "Mafi tsada")).forEach { (k, label) ->
            val on = sort == k
            FilterChip(selected = on, onClick = { onSort(k) }, label = { Text(label, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium) }, shape = RoundedCornerShape(50),
                colors = FilterChipDefaults.filterChipColors(containerColor = c.surface, labelColor = c.onSurface, selectedContainerColor = c.primary, selectedLabelColor = c.onPrimary),
                border = FilterChipDefaults.filterChipBorder(enabled = true, selected = on, borderColor = c.outlineVariant, selectedBorderColor = c.primary))
        }
    }
}

/**
 * Goods two to a row, with whatever [top] puts above them. More are fetched as the end of the list comes
 * into view - nothing to press. A list seen before is on the screen at once; one never seen shows the
 * shapes of what is coming, not a turning circle. [scroll]: told of the finger's movement before the goods
 * are (the front page's top folds with it); [topRoom], [bottomRoom]: space kept above the first line and
 * under the last (the floating basket); [onBackToTop]: the way back to the top was taken.
 */
@Composable
private fun GoodsGrid(state: AppState, category: String, query: String, emptyWords: String, scroll: NestedScrollConnection? = null, topRoom: Dp = 10.dp,
                      bottomRoom: Dp = 0.dp, onBackToTop: () -> Unit = {}, top: LazyGridScope.(List<Product>) -> Unit = {}) {
    // HOW THEY ARE ORDERED: newest first, or by price - chosen above the goods, and kept while the screen is open
    var sort by rememberSaveable { mutableStateOf("new") }
    val first = remember(category, query, sort) { if (sort == "new") Api.productsSeen(category, query) else null }
    var products by remember(category, query, sort) { mutableStateOf<List<Product>>(first?.first ?: emptyList()) }
    var page by remember(category, query, sort) { mutableIntStateOf(0) }
    var more by remember(category, query, sort) { mutableStateOf(first?.second ?: false) }
    var loading by remember(category, query, sort) { mutableStateOf(first == null) }
    var error by remember(category, query, sort) { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    var refreshing by remember { mutableStateOf(false) }
    var moreFailed by remember(category, query, sort) { mutableStateOf(false) }
    var moreTries by remember { mutableIntStateOf(0) }
    // (Catalogue.version: the goods on the phone changed - a price, the stock after a sale - so the list is read again, by itself)
    LaunchedEffect(query, category, sort, attempt, com.salog.store.Catalogue.version.intValue) {
        error = ""
        try {
            val (list, hasMore) = Api.products(category, query, 0, sort)
            products = list; more = hasMore; page = 0; moreFailed = false
        } catch (e: ApiError) { if (products.isEmpty()) error = e.message }   // with goods on the screen, a failed refresh leaves them there
        loading = false; refreshing = false
    }
    when {
        loading -> GridShapes()
        error.isNotEmpty() -> Failed(error) { loading = true; attempt++ }
        products.isEmpty() -> Empty(emptyWords)
        else -> Refreshable(refreshing, { refreshing = true; attempt++ }) { Box(Modifier.fillMaxSize()) {
            val grid = rememberLazyGridState()
            val scope = rememberCoroutineScope()
            LazyVerticalGrid(GridCells.Fixed(2), Modifier.fillMaxSize().testTag("goods").then(if (scroll != null) Modifier.nestedScroll(scroll) else Modifier), state = grid,
                contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = topRoom, bottom = 16.dp + bottomRoom),
                horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                top(products)
                if (products.size > 1 || sort != "new") item(span = { GridItemSpan(maxLineSpan) }, key = "sort") { SortChips(sort) { sort = it } }
                items(products, key = { it.id }) { p -> ProductTile(state, p) }
                if (more) item(span = { GridItemSpan(maxLineSpan) }, key = "end:more") {
                    // this line coming into view IS the asking for more
                    LaunchedEffect(page, moreTries) {
                        try {
                            val (list, hasMore) = Api.products(category, query, page + 1, sort)
                            products = products + list.filter { n -> products.none { it.id == n.id } }; more = hasMore; page += 1; moreFailed = false
                        } catch (e: ApiError) { moreFailed = true }
                    }
                    Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), contentAlignment = Alignment.Center) {
                        if (moreFailed) OutlinedButton(onClick = { moreFailed = false; moreTries++ }) { Text(T.t("Show more", "Nuna ƙari")) }
                        else CircularProgressIndicator(modifier = Modifier.size(26.dp), strokeWidth = 3.dp)
                    }
                }
            }
            // far down a long list: the way back to the top, as the large shops have it (above the floating basket)
            val far by remember { derivedStateOf { grid.firstVisibleItemIndex > 10 } }
            if (far) Box(Modifier.align(Alignment.BottomEnd).padding(end = 16.dp, bottom = 16.dp + bottomRoom).size(48.dp).shadow(4.dp, CircleShape).clip(CircleShape)
                .background(MaterialTheme.colorScheme.surface).clickable { onBackToTop(); scope.launch { grid.animateScrollToItem(0) } }, contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.KeyboardArrowUp, T.t("Back to the top", "Koma sama"), tint = MaterialTheme.colorScheme.onSurface)
            }
        } }
    }
}

/** The shapes of goods that are on their way, breathing gently: where a list never seen before will appear. */
@Composable
private fun GridShapes() {
    val c = MaterialTheme.colorScheme
    val pulse = rememberInfiniteTransition(label = "shapes").animateFloat(0.5f, 1f, infiniteRepeatable(tween(850), RepeatMode.Reverse), label = "pulse")
    Column(Modifier.fillMaxSize().padding(12.dp).graphicsLayer { alpha = pulse.value }, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        repeat(3) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                repeat(2) {
                    Column(Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).background(c.surface).padding(6.dp)) {
                        Box(Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(12.dp)).background(c.surfaceVariant))
                        Column(Modifier.padding(start = 4.dp, end = 4.dp, top = 10.dp, bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Box(Modifier.fillMaxWidth(0.45f).height(10.dp).clip(RoundedCornerShape(5.dp)).background(c.surfaceVariant))
                            Box(Modifier.fillMaxWidth(0.9f).height(12.dp).clip(RoundedCornerShape(6.dp)).background(c.surfaceVariant))
                            Box(Modifier.fillMaxWidth(0.55f).height(16.dp).clip(RoundedCornerShape(6.dp)).background(c.surfaceVariant))
                        }
                    }
                }
            }
        }
    }
}

/**
 * A row of goods under a heading, moved sideways with a finger: small tiles, so that two and a part of a third show
 * and the finger knows there is more; the row runs to the screen's edges. One product alone is not a row (a half-empty
 * screen): it is one wide line. [deals]: the goods whose price was cut, on a soft band of their own. [edge]: the padding
 * of the page the shelf is on, which the row runs past.
 */
@Composable
private fun Shelf(state: AppState, title: String, goods: List<Product>, note: String = "", deals: Boolean = false, edge: Dp = 12.dp) {
    val tones = LocalStoreTones.current
    Column(Modifier.fillMaxWidth().then(if (deals) Modifier.bleed(edge).background(tones.deals).padding(start = edge, end = edge, top = 4.dp, bottom = 16.dp) else Modifier)) {
        if (deals) Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { SectionTitle(title) }
            if (note.isNotEmpty()) Text(note, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = tones.onDeals, maxLines = 1,
                modifier = Modifier.clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surface).padding(horizontal = 10.dp, vertical = 5.dp))
        } else SectionTitle(title, note = note)
        if (goods.size == 1) WideTile(state, goods[0])
        else LazyRow(Modifier.bleed(edge), contentPadding = PaddingValues(horizontal = edge), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(goods.size, key = { i -> goods[i].id }) { i -> Box(Modifier.width(146.dp)) { ProductTile(state, goods[i], compact = true) } }
        }
    }
}

/** One product across the width: its picture on the left, then its name, price and what the price buys, and the basket on the right. */
@Composable
private fun WideTile(state: AppState, p: Product) {
    val c = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(16.dp)
    val out = p.stock < p.minQty
    val off = percentOff(p)
    val have = state.basket.qtyOf(p.id)
    val canBuy = state.config?.open != false
    Row(Modifier.fillMaxWidth().clip(shape).background(c.surface).clickable { state.open(Screen.ProductPage(p.id)) }.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
        ProductImage(p.listImage, Modifier.size(88.dp), corner = 12.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(whatItBuys(p), style = MaterialTheme.typography.labelSmall, color = c.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(p.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Spacer(Modifier.height(2.dp))
            Row {
                Text(Pricing.naira(p.priceKobo), style = PriceStyle(), maxLines = 1, modifier = Modifier.alignByBaseline())
                if (off > 0) Text(Pricing.naira(p.compareAtKobo), textDecoration = TextDecoration.LineThrough, style = MaterialTheme.typography.bodySmall, color = c.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 6.dp).alignByBaseline())
            }
            if (out) Text(T.t("Sold out", "Ya ƙare"), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = c.error)
        }
        Spacer(Modifier.width(8.dp))
        if (!out && canBuy && have == 0) AddButton(40.dp) { state.basket.put(p, p.minQty) }
        else if (!out && canBuy) SmallStepper(have, canMore = have < p.stock, height = 40.dp, onLess = { less(state, p, have) }, onMore = { state.basket.setQty(p.id, have + 1) }, modifier = Modifier.width(116.dp))
    }
}

/** What the price buys: "a carton of 24", and the least that can be ordered when it is more than one. */
private fun whatItBuys(p: Product): String =
    T.t("a ", "kowane ") + unitWord(p.unit, 1) + (if (p.unitSize > 1) T.t(" of ${p.unitSize}", " na ${p.unitSize}") else "") + (if (p.minQty > 1) T.t(" · from ${p.minQty}", " · daga ${p.minQty}") else "")

/** One less in the basket; below the least that can be ordered, it comes out. */
private fun less(state: AppState, p: Product, have: Int) { if (have - 1 < p.minQty) state.basket.remove(p.id) else state.basket.setQty(p.id, have - 1) }

/** A price as the lists show it: bold, its figures all one width so that prices under each other line up. */
@Composable
private fun PriceStyle(compact: Boolean = false) =
    (if (compact) MaterialTheme.typography.titleSmall.copy(fontSize = 15.sp) else MaterialTheme.typography.titleMedium.copy(fontSize = 17.sp)).copy(fontWeight = FontWeight.Bold, fontFeatureSettings = "tnum")

/**
 * The round "+" on a product's picture that puts the least that can be ordered into the basket, there in the list: drawn
 * [size] across in the brand's colour with a white ring (it is read on any picture), inside a 48dp place for the thumb.
 */
@Composable
private fun AddButton(size: Dp, modifier: Modifier = Modifier, onAdd: () -> Unit) {
    val c = MaterialTheme.colorScheme
    Box(modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onAdd), contentAlignment = Alignment.Center) {
        Box(Modifier.size(size).shadow(3.dp, CircleShape).clip(CircleShape).background(c.primary).border(2.dp, c.surface, CircleShape), contentAlignment = Alignment.Center) {
            Icon(Icons.Filled.Add, T.t("Add to basket", "Saka a kwando"), tint = c.onPrimary, modifier = Modifier.size(size * 0.58f))
        }
    }
}

/**
 * One product in a list, as the large shops draw theirs: a white card; its picture inset with rounded corners - the
 * price cut on its top corner, and on its foot the basket ("+", which turns into "− n +" once it is in); then what one
 * buys ("a carton of 24"), the name, the price - large, with the earlier one struck through beside it - and one line
 * kept for the one thing more worth knowing: that few are left, or what buying more brings the price to. Every card of
 * a row is the same height, whatever it holds: the line is kept even when there is nothing to say on it.
 */
@Composable
private fun ProductTile(state: AppState, p: Product, compact: Boolean = false) {
    val c = MaterialTheme.colorScheme
    val tones = LocalStoreTones.current
    val out = p.stock < p.minQty
    val off = percentOff(p)
    val have = state.basket.qtyOf(p.id)
    val canBuy = state.config?.open != false   // a closed shop takes nothing into the basket
    val shape = RoundedCornerShape(16.dp)
    Column(Modifier.clip(shape).background(c.surface).clickable { state.open(Screen.ProductPage(p.id)) }.padding(6.dp)) {
        Box {
            ProductImage(p.listImage, Modifier.fillMaxWidth().aspectRatio(1f), corner = 12.dp)
            if (out) {
                Box(Modifier.matchParentSize().clip(RoundedCornerShape(12.dp)).background(c.surface.copy(alpha = 0.5f)))
                Text(T.t("Sold out", "Ya ƙare"), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = Color.White,
                    modifier = Modifier.align(Alignment.Center).clip(RoundedCornerShape(50)).background(Color(0xCC14171A)).padding(horizontal = 12.dp, vertical = 6.dp))
            } else if (off > 0) Text("−$off%", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = c.onError,
                modifier = Modifier.align(Alignment.TopStart).padding(6.dp).clip(RoundedCornerShape(8.dp)).background(c.error).padding(horizontal = 7.dp, vertical = 2.dp))
            if (!out && canBuy) {
                if (have == 0) AddButton(if (compact) 32.dp else 36.dp, Modifier.align(Alignment.BottomEnd)) { state.basket.put(p, p.minQty) }
                // in the basket already: how many, changed here; below the least that can be ordered, it comes out
                else SmallStepper(have, canMore = have < p.stock, height = if (compact) 34.dp else 38.dp, onLess = { less(state, p, have) }, onMore = { state.basket.setQty(p.id, have + 1) },
                    modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(6.dp))
            }
        }
        Column(Modifier.padding(start = 4.dp, end = 4.dp, top = 8.dp, bottom = 4.dp)) {
            // what the price buys: "a carton of 24", and the least that can be ordered when it is more than one
            Text(whatItBuys(p), style = MaterialTheme.typography.labelSmall, color = c.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(2.dp))
            Text(p.title, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium,
                style = if (compact) MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp) else MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(4.dp))
            Row {
                Text(Pricing.naira(p.priceKobo), style = PriceStyle(compact), maxLines = 1, modifier = Modifier.alignByBaseline())
                if (off > 0) Text(Pricing.naira(p.compareAtKobo), textDecoration = TextDecoration.LineThrough, style = MaterialTheme.typography.bodySmall, color = c.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 6.dp).alignByBaseline())
            }
            // few left: said plainly, from the shop's own count - as the large shops do; else the price at the next
            // quantity that lowers it (the one thing a wholesale buyer looks for), from what they have or the least sold
            val few = !out && fewLeft(p.stock, p.minQty, state.config?.stockShow ?: "EXACT")
            val next = if (out || few) null else Pricing.nextTier(p.priceKobo, p.tiers, maxOf(have, p.minQty))?.takeIf { it.minQty <= p.stock }
            Text(when {
                    few -> T.t("Only ${p.stock} left", "Saura ${p.stock} kawai")
                    next != null -> T.t("From ${next.minQty}: ${Pricing.naira(next.priceKobo)}", "Daga ${next.minQty}: ${Pricing.naira(next.priceKobo)}")
                    else -> ""
                }, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = if (few) c.error else tones.bulk, minLines = 1, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** "− n +" in the brand's colour: this product is in the basket. Each end is 44dp wide - a thumb. */
@Composable
private fun SmallStepper(qty: Int, canMore: Boolean, height: Dp, onLess: () -> Unit, onMore: () -> Unit, modifier: Modifier = Modifier) {
    val c = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(50)
    val lessWord = T.t("One less", "Rage ɗaya")
    val moreWord = T.t("One more", "Ƙara ɗaya")
    Row(modifier.height(height).shadow(3.dp, shape).clip(shape).background(c.primary), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.fillMaxHeight().width(44.dp).clickable(role = Role.Button, onClick = onLess).semantics { contentDescription = lessWord }, contentAlignment = Alignment.Center) {
            Text("−", style = MaterialTheme.typography.titleLarge, color = c.onPrimary)
        }
        Text(qty.toString(), style = MaterialTheme.typography.titleSmall.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.Bold, color = c.onPrimary, textAlign = TextAlign.Center,
            modifier = Modifier.weight(1f), maxLines = 1)
        Box(Modifier.fillMaxHeight().width(44.dp).clickable(enabled = canMore, role = Role.Button, onClick = onMore).semantics { contentDescription = moreWord }, contentAlignment = Alignment.Center) {
            Text("+", style = MaterialTheme.typography.titleLarge, color = if (canMore) c.onPrimary else c.onPrimary.copy(alpha = 0.4f))
        }
    }
}

/** A boxed part of the product's page: white, rounded, on the grey page. */
@Composable
private fun Boxed(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(top = 10.dp).clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surface).padding(16.dp)) { content() }
}

/** One product: its pictures, what it costs at each quantity, and adding it to the basket. */
@Composable
fun ProductScreen(state: AppState, id: String) {
    var product by remember(id) { mutableStateOf(Api.productSeen(id)) }   // from the list it was tapped in: on the screen at once
    var error by remember(id) { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(id, attempt) {
        error = ""
        try { product = Api.product(id) } catch (e: ApiError) { if (product == null) error = e.message }
    }
    val p = product
    if (p != null) ProductBody(state, p)
    else Column(Modifier.fillMaxSize()) {
        Header("", onBack = { state.back() })
        if (error.isNotEmpty()) Failed(error) { attempt++ } else Loading()
    }
}

@Composable
private fun ProductBody(state: AppState, p: Product) {
    val inBasket = state.basket.qtyOf(p.id)
    var qty by remember(p.id) { mutableIntStateOf(if (inBasket > 0) inBasket else p.minQty) }
    var added by remember(p.id) { mutableStateOf(false) }
    val soldOut = p.stock < p.minQty
    val shopOpen = state.config?.open != false   // a closed shop takes nothing into the basket (it says so, on the button)
    val unitNow = Pricing.unitPrice(p.priceKobo, p.tiers, qty)
    val off = percentOff(p)
    // other goods of the same category, under the description: asked for behind the page, and simply absent if that fails
    var alike by remember(p.id) { mutableStateOf<List<Product>>(emptyList()) }
    // mine on this product: saved for later, and "tell me when it is back" - asked of the server (signed in only)
    var marks by remember(p.id) { mutableStateOf(Api.Marks(waiting = false, saved = false)) }
    var marking by remember(p.id) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val here = androidx.compose.ui.platform.LocalContext.current
    LaunchedEffect(p.id) { StoreAnalytics.viewItem(p); try { marks = Api.marks(p.id) } catch (e: Exception) { } }
    fun mark(change: suspend () -> Api.Marks) {
        if (marking) return
        marking = true
        scope.launch { try { marks = change() } catch (e: ApiError) { android.widget.Toast.makeText(here, e.message, android.widget.Toast.LENGTH_LONG).show() } catch (e: Exception) { }; marking = false }
    }
    LaunchedEffect(p.id, p.category) {
        if (p.category.isNotEmpty()) try { alike = Api.products(p.category, "", 0).first.filter { it.id != p.id }.take(10) } catch (e: Exception) { }
    }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f)) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                // the pictures, edge to edge, one at a time: swiped through, with which one this is marked on them
                val count = p.images.size.coerceAtLeast(1)
                val pager = rememberPagerState(pageCount = { count })
                // tapped: the pictures full screen, to zoom into and look at closely (ImageViewer.kt), from the one showing
                var looking by remember(p.id) { mutableStateOf(false) }
                if (looking) ImageViewer(p.images, pager.currentPage) { looking = false }
                Box {
                    HorizontalPager(state = pager) { i ->
                        ProductImage(p.images.getOrNull(i) ?: "", Modifier.fillMaxWidth().aspectRatio(1f)
                            .clickable(enabled = p.images.isNotEmpty(), onClickLabel = T.t("See the picture full screen", "Duba hoton a cikakken allo")) { looking = true }, corner = 0.dp)
                    }
                    if (count > 1) {
                        Row(Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            repeat(count) { i -> Box(Modifier.size(if (i == pager.currentPage) 8.dp else 6.dp).clip(CircleShape).background(if (i == pager.currentPage) MaterialTheme.colorScheme.primary else Color(0x66000000))) }
                        }
                        Text("${pager.currentPage + 1}/$count", color = Color.White, style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier.align(Alignment.BottomEnd).padding(10.dp).clip(RoundedCornerShape(50)).background(Color(0x99000000)).padding(horizontal = 8.dp, vertical = 3.dp))
                    }
                }
                Column(Modifier.padding(horizontal = 10.dp).padding(bottom = 12.dp)) {
                    // WHAT IT IS AND WHAT IT COSTS, in one card: the name first (what the buyer came for), then the price of one
                    // at the quantity chosen below, then whether it is there - and what the pack holds, under a line
                    Boxed {
                        Column {
                            Text(p.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                            Spacer(Modifier.height(6.dp))
                            Row(verticalAlignment = Alignment.Bottom) {
                                Text(Pricing.naira(unitNow), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                                Text(T.t(" a ", " kowane ") + unitWord(p.unit, 1), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 3.dp).weight(1f))
                                if (off > 0) Text("−$off%", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onError,
                                    modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.error).padding(horizontal = 8.dp, vertical = 3.dp))
                            }
                            if (off > 0) Text(Pricing.naira(p.compareAtKobo), textDecoration = TextDecoration.LineThrough, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            // the price above is the one for the quantity chosen: said, when buying more has lowered it
                            if (unitNow < p.priceKobo) Text(T.t("Price for $qty ${unitWord(p.unit, qty)} - one alone is ${Pricing.naira(p.priceKobo)}", "Farashi na ${unitWord(p.unit, qty)} $qty - ɗaya kaɗai ${Pricing.naira(p.priceKobo)} ne"),
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.tertiary)
                            Spacer(Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(stockWords(p.stock, p.minQty, p.unit, state.config?.stockShow ?: "EXACT"), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold,
                                    color = if (soldOut) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onTertiaryContainer,
                                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(if (soldOut) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.tertiaryContainer).padding(horizontal = 8.dp, vertical = 4.dp))
                                if (p.category.isNotEmpty()) Text(p.category, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.surfaceVariant).clickable { state.open(Screen.Listing(p.category)) }.padding(horizontal = 8.dp, vertical = 4.dp))
                            }
                            // what is in the pack: its sizes and its colours, as the shop wrote them; what one piece comes to; the least that is sold
                            val facts = listOfNotNull(
                                if (p.unitSize > 1) T.t("One ${unitWord(p.unit, 1)} holds ${p.unitSize} pieces - ${Pricing.naira(unitNow / p.unitSize)} a piece", "${unitWord(p.unit, 1)} ɗaya yana da guda ${p.unitSize} - ${Pricing.naira(unitNow / p.unitSize)} kowane guda") else null,
                                if (p.minQty > 1) T.t("Sold from ${p.minQty} ${unitWord(p.unit, p.minQty)} up", "Ana sayarwa daga ${unitWord(p.unit, p.minQty)} ${p.minQty} zuwa sama") else null,
                                if (p.sizes.isNotEmpty()) T.t("Sizes: ", "Girma: ") + p.sizes else null,
                                if (p.colours.isNotEmpty()) T.t("Colours: ", "Kaloli: ") + p.colours.joinToString(", ") else null,
                            )
                            if (facts.isNotEmpty()) {
                                HorizontalDivider(Modifier.padding(vertical = 12.dp), color = MaterialTheme.colorScheme.outlineVariant)
                                facts.forEach { line ->
                                    Row(Modifier.padding(vertical = 2.dp), verticalAlignment = Alignment.Top) {
                                        Box(Modifier.padding(top = 8.dp, end = 10.dp).size(5.dp).clip(CircleShape).background(MaterialTheme.colorScheme.onSurfaceVariant))
                                        Text(line, style = MaterialTheme.typography.bodyMedium)
                                    }
                                }
                            }
                        }
                    }
                    // HOW IT REACHES THE BUYER (23 December 2026), from the shop's own settings and as the checkout prices it: delivery
                    // to their state from the shop's fee, collecting at the shop, and for how long goods may be returned
                    val shop = state.config
                    if (shop != null) {
                        val toState = Api.meSeen()?.profile?.state.orEmpty()
                        val fee = if (toState.isEmpty()) null else shop.companyFees.firstOrNull { it.state.equals(toState, ignoreCase = true) }?.feeKobo ?: shop.companyOtherKobo
                        val ways = buildList {
                            if ("COMPANY" in shop.methods && toState.isNotEmpty() && fee != null) add(Icons.Filled.Place to (T.t("Deliver to $toState", "Kai wa $toState") + " · " + if (fee == 0L) T.t("Free", "Kyauta") else T.t("from ", "daga ") + Pricing.naira(fee)))
                            if ("PICKUP" in shop.methods) add(Icons.Filled.LocationOn to (T.t("Collect at the shop", "Ɗauka a shago") + " · " + T.t("Free", "Kyauta")))
                            if (shop.returnDays > 0) add(Icons.Filled.Refresh to T.t("${shop.returnDays}-day returns", "Mayarwa: kwana ${shop.returnDays}"))
                        }
                        if (ways.isNotEmpty()) Boxed {
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                ways.forEach { (icon, words) ->
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        IconChip(icon, size = 32.dp)
                                        Spacer(Modifier.width(12.dp))
                                        Text(words, style = MaterialTheme.typography.bodyMedium)
                                    }
                                }
                            }
                        }
                    }
                    // BUY MORE, PAY LESS: every quantity at which the price of one changes, as rows to tap - a tap chooses that
                    // quantity below - with the one that applies now marked, and what each saves on the price of one
                    if (p.tiers.isNotEmpty()) Boxed {
                        Column {
                            Text(T.t("Buy more, pay less", "Ka sayi da yawa, ka biya ƙasa"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                            Text(T.t("Tap a row to choose that quantity.", "Taɓa layi don zaɓar wannan adadi."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.height(8.dp))
                            val rows = listOf(p.minQty to p.priceKobo) + p.tiers.map { it.minQty to it.priceKobo }
                            rows.forEachIndexed { i, (from, price) ->
                                val to = if (i + 1 < rows.size) rows[i + 1].first - 1 else null
                                val mine = !soldOut && qty >= from && (to == null || qty <= to)
                                val reachable = !soldOut && from <= p.stock
                                val save = if (price < p.priceKobo && p.priceKobo > 0) ((p.priceKobo - price) * 100 / p.priceKobo).toInt() else 0
                                Row(Modifier.fillMaxWidth().padding(vertical = 2.dp).clip(RoundedCornerShape(10.dp))
                                    .background(if (mine) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
                                    .clickable(enabled = reachable) { qty = Pricing.clampQty(from, p.minQty, p.stock); added = false }
                                    .padding(horizontal = 10.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                                    // the quantity, with what it saves under it, and the price - each given its share of the row (24 Dec 2026:
                                    // with the phone's letters made big the price took the whole row, and "10 or more" stood a letter a line)
                                    Column(Modifier.weight(1f).padding(end = 8.dp)) {
                                        Text(if (to == null) T.t("$from or more", "$from ko fiye") else if (to == from) "$from" else "$from – $to",
                                            style = MaterialTheme.typography.bodyMedium, fontWeight = if (mine) FontWeight.Bold else FontWeight.Normal,
                                            color = if (mine) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface)
                                        if (save > 0) Text(T.t("save $save%", "ragi $save%"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.tertiary)
                                    }
                                    Text(pricePer(p, price), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, textAlign = TextAlign.End,
                                        color = if (mine) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1.3f, fill = false))
                                }
                            }
                            val next = Pricing.nextTier(p.priceKobo, p.tiers, qty)
                            if (!soldOut && next != null && next.minQty <= p.stock) Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(T.t("Add ${next.minQty - qty} more and each costs ${Pricing.naira(next.priceKobo)}.", "Ka ƙara ${next.minQty - qty}, kowanne zai zama ${Pricing.naira(next.priceKobo)}."),
                                    color = MaterialTheme.colorScheme.tertiary, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                                TextButton(onClick = { qty = Pricing.clampQty(next.minQty, p.minQty, p.stock); added = false }) { Text(T.t("Add ${next.minQty - qty}", "Ƙara ${next.minQty - qty}"), fontWeight = FontWeight.Bold) }
                            }
                        }
                    }
                    if (p.description.isNotEmpty()) Boxed {
                        Column {
                            Text(T.t("Description", "Bayani"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                            Spacer(Modifier.height(4.dp))
                            Text(p.description, style = MaterialTheme.typography.bodyMedium.ownWords(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    if (alike.isNotEmpty()) Shelf(state, T.t("More in ${p.category}", "Ƙari a ${p.category}"), alike, edge = 10.dp)
                }
            }
            // always on the screen, over the picture: the way back, and the basket
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.surface.copy(alpha = 0.92f)).clickable { state.back() }.padding(12.dp)) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, T.t("Back", "Koma baya"), tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(24.dp))
                }
                Spacer(Modifier.weight(1f))
                // sending it to someone: its page on the web, which anyone can open (and the app, on a phone that has it)
                val context = androidx.compose.ui.platform.LocalContext.current
                val link = StoreLinks.webPage(p.id, T.hausa)
                if (link.isNotEmpty()) Box(Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.surface.copy(alpha = 0.92f)).clickable {
                    val text = p.title + " - " + Pricing.naira(p.priceKobo) + T.t(" a ", " kowane ") + unitWord(p.unit, 1) + "\n" + link
                    try {
                        context.startActivity(android.content.Intent.createChooser(android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT, text), null)
                            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (e: Exception) { /* nothing on this phone can send it */ }
                }.padding(12.dp)) {
                    Icon(Icons.Filled.Share, T.t("Send to someone", "Tura wa wani"), tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(24.dp))
                }
                Spacer(Modifier.width(8.dp))
                // saved for later: kept aside without going into the basket (Account > Saved for later)
                Box(Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.surface.copy(alpha = 0.92f))
                    .clickable { mark { Api.Marks(marks.waiting, Api.save(p.id, !marks.saved)) } }.padding(12.dp)) {
                    Icon(if (marks.saved) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                        if (marks.saved) T.t("Saved - tap to remove", "An ajiye - taɓa don cirewa") else T.t("Save for later", "Ajiye don gaba"),
                        tint = if (marks.saved) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(24.dp))
                }
                Spacer(Modifier.width(8.dp))
                BasketButton(state, onImage = true)
            }
        }
        // it is in the basket: said where it was done, with the way on - the page is not closed under the buyer
        if (added) Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.tertiaryContainer).padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Filled.Check, null, tint = MaterialTheme.colorScheme.onTertiaryContainer, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(T.t("In your basket", "Yana cikin kwandonka"), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onTertiaryContainer, modifier = Modifier.weight(1f))
            Text(T.t("View basket", "Duba kwando"), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onTertiaryContainer,
                modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { state.tab(Screen.Basket) }.padding(horizontal = 10.dp, vertical = 12.dp))
        }
        // THE BAR AT THE FOOT: how many and what they come to, then the two ways on - into the basket (to buy other things
        // with it), or BUY NOW: this alone, straight to the checkout, the basket left as it is
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 12.dp, vertical = 10.dp)) {
            if (soldOut) {
                // SOLD OUT: not a dead end - the buyer asks to be told, and the shop sees how many are waiting for it
                if (marks.waiting) OutlinedButton(onClick = { mark { Api.Marks(Api.waitFor(p.id, false), marks.saved) } }, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp)) {
                    Icon(Icons.Filled.Check, null, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(8.dp))
                    Text(T.t("We'll tell you when it's back", "Za mu sanar da kai idan ya dawo"), fontWeight = FontWeight.Bold, maxLines = 1)
                } else Button(onClick = { mark { Api.Marks(Api.waitFor(p.id, true), marks.saved) } }, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp)) {
                    Icon(Icons.Filled.Notifications, null, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(8.dp))
                    Text(T.t("Tell me when it's back", "Sanar da ni idan ya dawo"), fontWeight = FontWeight.Bold, maxLines = 1)
                }
                Text(T.t("Sold out for now", "Ya ƙare a yanzu"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            } else if (!shopOpen) {
                Button(enabled = false, onClick = {}, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp)) {
                    Text(if (soldOut) T.t("Sold out", "Ya ƙare") else T.t("The shop is closed for now", "Shagon a rufe yake yanzu"), fontWeight = FontWeight.Bold, maxLines = 1)
                }
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    QtyStepper(qty, { qty = Pricing.clampQty(it, p.minQty, p.stock); added = false }, canLess = qty > p.minQty, canMore = qty < p.stock)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.End) {
                        Text(Pricing.naira(unitNow * qty), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 1)
                        val saved = (p.priceKobo - unitNow).coerceAtLeast(0) * qty
                        Text(if (saved > 0) T.t("You save ${Pricing.naira(saved)}", "Ka adana ${Pricing.naira(saved)}") else T.t("$qty ${unitWord(p.unit, qty)}", "${unitWord(p.unit, qty)} $qty"),
                            style = MaterialTheme.typography.labelMedium, color = if (saved > 0) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                    }
                }
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(onClick = { state.basket.put(p, qty); added = true; StoreAnalytics.addToCart(p, qty, unitNow) }, modifier = Modifier.weight(1f).height(52.dp), shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 8.dp)) {
                        Text(if (inBasket > 0) T.t("Update basket", "Sabunta kwando") else T.t("Add to basket", "Saka a kwando"), fontWeight = FontWeight.Bold, maxLines = 1)
                    }
                    Button(onClick = { state.open(Screen.BuyNow(BasketStore.lineOf(p, qty))) }, modifier = Modifier.weight(1f).height(52.dp), shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 8.dp)) {
                        Text(T.t("Buy now", "Saya yanzu"), fontWeight = FontWeight.Bold, maxLines = 1)
                    }
                }
            }
        }
    }
}

/** The basket: what was chosen, how many, and what it comes to before delivery. */
@Composable
fun BasketScreen(state: AppState) {
    val lines = state.basket.lines
    Column(Modifier.fillMaxSize()) {
        Header(if (lines.isEmpty()) T.t("Basket", "Kwando") else T.t("Basket (${lines.size})", "Kwando (${lines.size})"), onBack = { state.back() })
        if (lines.isEmpty()) Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.size(96.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer), contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.ShoppingCart, null, tint = MaterialTheme.colorScheme.onPrimaryContainer, modifier = Modifier.size(44.dp))
            }
            Spacer(Modifier.height(16.dp))
            Text(T.t("Your basket is empty", "Kwandonka babu komai"), style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
            Spacer(Modifier.height(6.dp))
            Text(T.t("Goods you add from the shop wait for you here.", "Kayan da ka saka daga shago za su jira ka a nan."), textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(20.dp))
            Button(onClick = { state.tab(Screen.Home) }, modifier = Modifier.height(50.dp), shape = RoundedCornerShape(12.dp)) { Text(T.t("Start shopping", "Fara sayayya"), fontWeight = FontWeight.Bold) }
        }
        else BasketBody(state, lines)
    }
}

@Composable
private fun BasketBody(state: AppState, lines: List<BasketLine>) {
    val goods = Pricing.subtotal(lines)
    // what buying in quantity took off: the price of one at the least quantity, less the price of one at this quantity
    val saved = lines.sumOf { l -> (l.priceKobo - Pricing.unitPrice(l.priceKobo, l.tiers, l.qty)).coerceAtLeast(0) * l.qty }
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            lines.forEach { l ->
                val unit = Pricing.unitPrice(l.priceKobo, l.tiers, l.qty)
                // ONE LINE OF THE BASKET (23 December 2026): the picture, the name, the price of one, what this many come to; the
                // way to take it out at its corner; and at its foot what buying more would bring the price to, beside how many
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surface).padding(start = 12.dp, end = 4.dp, top = 12.dp, bottom = 12.dp)) {
                    Row(verticalAlignment = Alignment.Top) {
                        ProductImage(l.image, Modifier.size(80.dp).clickable { state.open(Screen.ProductPage(l.productId)) }, corner = 12.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(l.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                            Text(Pricing.naira(unit) + T.t(" a ", " kowane ") + unitWord(l.unit, 1), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.height(6.dp))
                            Text(Pricing.naira(unit * l.qty), style = PriceStyle(), maxLines = 1)
                        }
                        Box(Modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button) { state.basket.remove(l.productId) }, contentAlignment = Alignment.Center) {
                            Icon(Icons.Filled.Delete, T.t("Remove", "Cire"), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(22.dp))
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    Row(Modifier.padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        val next = Pricing.nextTier(l.priceKobo, l.tiers, l.qty)
                        Box(Modifier.weight(1f)) {
                            if (next != null && next.minQty <= l.stock) Text(T.t("Add ${next.minQty - l.qty} more and each costs ${Pricing.naira(next.priceKobo)}", "Ka ƙara ${next.minQty - l.qty}, kowanne zai zama ${Pricing.naira(next.priceKobo)}"),
                                style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = LocalStoreTones.current.bulk, modifier = Modifier.padding(end = 10.dp))
                        }
                        QtyStepper(l.qty, { state.basket.setQty(l.productId, it) }, canLess = l.qty > l.minQty, canMore = l.qty < l.stock)
                    }
                }
            }
            // what it comes to, line by line - before the one figure at the foot
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surface).padding(16.dp)) {
                Text(T.t("Summary", "Taƙaitawa"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                MoneyRow(T.t("Goods (${lines.size})", "Kaya (${lines.size})"), Pricing.naira(goods))
                if (saved > 0) Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                    Text(T.t("Saved by buying in bulk", "Rangwamen sayen sari"), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.tertiary)
                    Text(Pricing.naira(saved), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.tertiary)
                }
                MoneyRow(T.t("Delivery", "Kawowa"), T.t("At the next step", "A mataki na gaba"))
            }
            Text(T.t("Continue shopping", "Ci gaba da sayayya"), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable { state.tab(Screen.Home) }.padding(vertical = 12.dp))
        }
        // the foot: what the goods come to, and the one way on
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(T.t("Total of goods", "Jimillar kaya"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(Pricing.naira(goods), style = MaterialTheme.typography.titleLarge.copy(fontFeatureSettings = "tnum"), maxLines = 1)
            }
            Button(onClick = { state.open(Screen.Checkout) }, modifier = Modifier.height(52.dp), shape = RoundedCornerShape(12.dp)) { Text(T.t("Checkout", "Kammala oda"), fontWeight = FontWeight.Bold) }
        }
    }
}

/** Saved for later: what the buyer kept aside with the heart on a product's page, newest first, as the goods are shown everywhere. */
@Composable
fun SavedScreen(state: AppState) {
    var list by remember { mutableStateOf<List<Product>?>(null) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt, state.resumes) {
        error = ""
        try { list = Api.saved() } catch (e: Exception) { if (list == null) error = e.message ?: "" }
    }
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Saved for later", "Kayan da na ajiye"), onBack = { state.back() }) { BasketButton(state) }
        val all = list
        when {
            all == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            all == null -> GridShapes()
            all.isEmpty() -> Empty(T.t("Nothing saved yet. Tap the heart on a product to keep it here.", "Babu abin da aka ajiye tukuna. Taɓa alamar zuciya a kan kaya don ajiye shi a nan."),
                T.t("Browse the shop", "Duba shago")) { state.tab(Screen.Home) }
            else -> LazyVerticalGrid(GridCells.Fixed(2), Modifier.fillMaxSize(), contentPadding = PaddingValues(8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(all, key = { it.id }) { p -> ProductTile(state, p) }
            }
        }
    }
}

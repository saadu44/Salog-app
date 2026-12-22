package com.salog.store.ui

import androidx.compose.foundation.background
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
 * The shop's front (18 December 2026), laid out as the large shopping apps lay theirs out: a compact coloured top -
 * the shop, where the buyer's goods go, the bell - with the search box always in reach; then, quiet and short, what
 * this buyer most needs before anything else (their credit: what they may still take, what they owe, the way to pay);
 * a thin line of what the shop promises; categories with a picture of their own goods; shelves to move sideways
 * (prices cut, buy again, picked for you); and every product. Every word is the shop's own data - nothing invented.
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
    // the buyer: where their goods go (the top), and their credit (the card under it) - only in the shop's own app
    var me by remember { mutableStateOf(if (state.options.ownPage) Api.meSeen() else null) }
    LaunchedEffect(state.resumes) { if (state.options.ownPage) try { me = Api.me() } catch (e: Exception) { /* as last seen */ } }
    // what the shop has told this buyer and they have not read yet: a number on the bell (asked again whenever the app comes back)
    var unread by remember { mutableStateOf(0) }
    LaunchedEffect(state.resumes) { if (state.options.ownPage) try { unread = Api.notices().second } catch (e: Exception) { /* the bell simply shows no number */ } }
    // searching as the words are typed: a moment after the last letter, not at every one
    LaunchedEffect(typed) { if (typed.trim() != query) { delay(400); query = typed.trim() } }

    Column(Modifier.fillMaxSize()) {
        // the coloured top: the shop's mark and name, where the goods go, the bell; and the search box
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.primary).padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 12.dp)) {
            Row(Modifier.fillMaxWidth().height(52.dp), verticalAlignment = Alignment.CenterVertically) {
                val close = state.options.onClose
                // inside Salog the shop's front page has a way back to Salog's marketplace (48dp across, as a thumb needs)
                if (close != null) Box(Modifier.size(48.dp).clip(CircleShape).clickable(onClick = close), contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, T.t("Back", "Koma baya"), tint = MaterialTheme.colorScheme.onPrimary)
                }
                else Box(Modifier.size(34.dp).clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.onPrimary), contentAlignment = Alignment.Center) {
                    Text("S", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Black)
                }
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(config?.storeName ?: "Salog Store", color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    // where this buyer's goods go, from their own details; tapping it is the way to change them
                    val place = me?.profile?.state.orEmpty()
                    if (place.isNotEmpty()) Row(Modifier.clip(RoundedCornerShape(6.dp)).clickable { state.tab(Screen.Account) }, verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.LocationOn, null, tint = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.85f), modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(3.dp))
                        Text(T.t("Deliver to $place", "Kai wa $place"), color = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.85f), style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (state.options.ownPage) Box(Modifier.size(48.dp).clip(CircleShape).clickable { unread = 0; state.open(Screen.NoticesPage) }, contentAlignment = Alignment.Center) {
                    Icon(Icons.Filled.Notifications, if (unread > 0) T.t("Notifications, $unread new", "Sanarwa, $unread sababbi") else T.t("Notifications", "Sanarwa"), tint = MaterialTheme.colorScheme.onPrimary)
                    if (unread > 0) Text(if (unread > 99) "99+" else unread.toString(), color = MaterialTheme.colorScheme.onError, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold,
                        modifier = Modifier.align(Alignment.TopEnd).padding(top = 6.dp, end = 4.dp).clip(CircleShape).background(MaterialTheme.colorScheme.error).padding(horizontal = 5.dp, vertical = 1.dp))
                }
            }
            Box(Modifier.padding(end = 8.dp)) { SearchBox(typed, { typed = it }) { query = typed.trim(); focus.clearFocus() } }
        }
        val shop = config
        if (shop != null && !shop.open) Text(shop.closedNote.ifEmpty { T.t("The shop is not taking orders right now.", "Shagon ba ya karɓar oda a yanzu.") },
            color = MaterialTheme.colorScheme.onErrorContainer, style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.errorContainer).padding(horizontal = 16.dp, vertical = 8.dp))
        val searching = query.isNotEmpty()
        GoodsGrid(state, category = "", query = query,
            emptyWords = if (searching) T.t("Nothing matches \"$query\". Try another word.", "Ba a sami \"$query\" ba. Gwada wata kalma.") else T.t("Nothing is on sale yet. Come back soon.", "Babu kaya a yanzu. Ka dawo anjima."),
        ) { products ->
            // the shop closed (it takes no orders: said here, not first at the checkout), and the shop's own notice
            if (shop != null && (!shop.open || shop.notice.isNotEmpty())) item(span = { GridItemSpan(maxLineSpan) }, key = "top:notice") { ShopNotice(shop) }
            if (searching) {
                item(span = { GridItemSpan(maxLineSpan) }, key = "top:found") { SectionTitle(T.t("Results for \"$query\"", "Sakamakon \"$query\"")) }
                return@GoodsGrid
            }
            // the buyer's credit first, when they have it: what they owe is what most needs doing
            val m = me
            if (m != null && (m.credit.state == "APPROVED" || (m.credit.state == "SUSPENDED" && m.credit.owedKobo > 0))) item(span = { GridItemSpan(maxLineSpan) }, key = "top:credit") { CreditStrip(state, m) }
            // what this shop offers, in its own facts - never a promise nobody made
            if (shop != null) item(span = { GridItemSpan(maxLineSpan) }, key = "top:offers") { Offers(shop) }
            val cats = (shop?.categories ?: emptyList()).distinct()
            if (cats.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }, key = "top:cats") {
                // a category's picture is one of its own goods, from those already on the phone; else its first letter
                val seen = products + (forYou?.again ?: emptyList()) + (forYou?.picked ?: emptyList())
                val pictures = cats.associateWith { c -> seen.firstOrNull { it.category == c && it.listImage.isNotEmpty() }?.listImage ?: "" }
                Column {
                    SectionTitle(T.t("Categories", "Rukunai"), T.t("See all", "Duba duka")) { state.tab(Screen.Categories) }
                    LazyRow(contentPadding = PaddingValues(horizontal = 2.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        items(cats.size, key = { i -> cats[i] }) { i -> CategoryTile(cats[i], pictures[cats[i]].orEmpty()) { state.open(Screen.Listing(cats[i])) } }
                    }
                }
            }
            val cut = products.filter { percentOff(it) > 0 && it.stock >= it.minQty }.sortedByDescending { percentOff(it) }.take(12)
            if (cut.size >= 2) item(span = { GridItemSpan(maxLineSpan) }, key = "top:cut") { Shelf(state, T.t("Prices cut", "An rage farashi"), cut) }
            val mine = forYou
            if (mine != null && mine.again.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }, key = "top:again") { Shelf(state, T.t("Buy again", "Sake saya"), mine.again) }
            if (mine != null && mine.picked.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }, key = "top:picked") {
                Shelf(state, if (mine.popular) T.t("Popular in the shop", "Waɗanda suka fi tafiya") else T.t("Picked for you", "An zaɓa maka"), mine.picked)
            }
            item(span = { GridItemSpan(maxLineSpan) }, key = "top:all") { SectionTitle(T.t("All goods", "Duk kaya")) }
        }
    }
}

/**
 * A trader's credit, in one short card under the top: what they may still take on credit, and - when they owe - how
 * much, with the way to pay it. Red when something is overdue; on hold, it says so. Tapping it opens the account.
 */
@Composable
private fun CreditStrip(state: AppState, m: com.salog.store.Me) {
    val c = m.credit
    val late = m.overdue > 0
    val tone = if (late) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer
    val ink = if (late) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer
    Row(Modifier.fillMaxWidth().padding(top = 10.dp).clip(RoundedCornerShape(14.dp)).background(tone).clickable { state.tab(Screen.Account) }
        .padding(start = 14.dp, end = 8.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(when {
                c.state == "SUSPENDED" -> T.t("Credit on hold", "An dakatar da bashi")
                late -> T.t("Payment overdue", "Lokacin biya ya wuce")
                else -> T.t("Credit you can use", "Bashin da za ka iya ɗauka")
            }, style = MaterialTheme.typography.labelMedium, color = ink.copy(alpha = 0.8f), maxLines = 1)
            Text(if (c.state == "SUSPENDED" || late) T.t("You owe ", "Ana binka ") + Pricing.naira(c.owedKobo) else Pricing.naira(c.availableKobo),
                style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = ink, maxLines = 1)
            if (c.state == "APPROVED" && !late && c.owedKobo > 0) Text(T.t("You owe ", "Ana binka ") + Pricing.naira(c.owedKobo), style = MaterialTheme.typography.bodySmall, color = ink.copy(alpha = 0.8f), maxLines = 1)
        }
        if (c.owedKobo > 0) Button(onClick = { state.open(Screen.OwedPage) }, modifier = Modifier.height(40.dp)) { Text(T.t("Pay", "Biya")) }
    }
}

/** The search box of the coloured top: white, with what to do written in it until something is typed, and a way to clear it. */
@Composable
private fun SearchBox(value: String, onChange: (String) -> Unit, onSearch: () -> Unit) {
    Row(Modifier.fillMaxWidth().height(48.dp).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surface).padding(start = 12.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.Search, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(8.dp))
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(T.t("Search the shop", "Nemo kaya a shago"), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge, maxLines = 1)
            BasicTextField(value, onChange, singleLine = true, modifier = Modifier.fillMaxWidth(),
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface), cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { onSearch() }))
        }
        if (value.isNotEmpty()) Box(Modifier.size(44.dp).clip(CircleShape).clickable { onChange("") }, contentAlignment = Alignment.Center) {
            Icon(Icons.Filled.Close, T.t("Clear", "Goge"), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
        }
    }
}

/** A heading over a part of the page, with - where there is more to see - the way to it on the right. */
@Composable
private fun SectionTitle(title: String, more: String = "", onMore: () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(start = 6.dp, end = 2.dp, top = 12.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (more.isNotEmpty()) Text(more, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onMore).padding(horizontal = 8.dp, vertical = 6.dp))
    }
}

/**
 * What this shop offers, as one quiet line under the top: only what its own settings say - how goods reach the buyer,
 * for how long they may be returned. (Not credit: that is shown only to a trader the company has allowed it to.)
 */
@Composable
private fun Offers(shop: ShopConfig) {
    val words = buildList {
        add(Icons.Filled.Star to T.t("Wholesale prices", "Farashin sari"))
        if ("COMPANY" in shop.methods || "GIGL" in shop.methods || "ABROAD" in shop.methods) add(Icons.Filled.Place to T.t("Delivery", "Ana kawowa"))
        else if ("PICKUP" in shop.methods) add(Icons.Filled.Place to T.t("Collect at the shop", "Ɗauka a shago"))
        if (shop.returnDays > 0) add(Icons.Filled.Refresh to T.t("${shop.returnDays}-day returns", "Mayarwa: kwana ${shop.returnDays}"))
    }
    Row(Modifier.fillMaxWidth().padding(top = 12.dp, start = 4.dp, end = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        words.forEach { (icon, word) ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(15.dp))
                Spacer(Modifier.width(4.dp))
                Text(word, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
        }
    }
}

/** A category to tap: a rounded square with a picture of one of its goods (or its first letter), and its name under it. */
@Composable
private fun CategoryTile(name: String, picture: String, onClick: () -> Unit) {
    Column(Modifier.width(76.dp).clip(RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        if (picture.isNotEmpty()) Box(Modifier.size(64.dp).clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surface)) {
            ProductImage(picture, Modifier.fillMaxSize(), corner = 16.dp)
        } else Box(Modifier.size(64.dp).clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.primaryContainer), contentAlignment = Alignment.Center) {
            Text(name.trim().take(1).uppercase(), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onPrimaryContainer)
        }
        Spacer(Modifier.height(6.dp))
        Text(name, style = MaterialTheme.typography.labelMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}

@Composable
private fun Letter(name: String, size: Int) {
    Box(Modifier.size(size.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer), contentAlignment = Alignment.Center) {
        Text(name.trim().take(1).uppercase(), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onPrimaryContainer)
    }
}

/** Every category of the shop, one to a line: the second place at the foot of the screen. */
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
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val names = c.categories.distinct()
                items(names.size, key = { i -> names[i] }) { i ->
                    val name = names[i]
                    Card(onClick = { state.open(Screen.Listing(name)) }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Letter(name, 44)
                            Spacer(Modifier.width(12.dp))
                            Text(name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Text("›", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.outline)
                        }
                    }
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

/** Newest first, or by price: one row of choices above the goods. */
@Composable
private fun SortChips(sort: String, onSort: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 2.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("new" to T.t("Newest", "Sababbi"), "price_asc" to T.t("Lowest price", "Mafi arha"), "price_desc" to T.t("Highest price", "Mafi tsada")).forEach { (k, label) ->
            FilterChip(selected = sort == k, onClick = { onSort(k) }, label = { Text(label) })
        }
    }
}

/**
 * Goods two to a row, with whatever [top] puts above them. More are fetched as the end of the list comes
 * into view - nothing to press. A list seen before is on the screen at once; one never seen shows the
 * shapes of what is coming, not a turning circle.
 */
@Composable
private fun GoodsGrid(state: AppState, category: String, query: String, emptyWords: String, top: LazyGridScope.(List<Product>) -> Unit = {}) {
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
            LazyVerticalGrid(GridCells.Fixed(2), Modifier.fillMaxSize(), state = grid, contentPadding = PaddingValues(start = 8.dp, end = 8.dp, top = 2.dp, bottom = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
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
            // far down a long list: the way back to the top, as the large shops have it
            val far by remember { derivedStateOf { grid.firstVisibleItemIndex > 10 } }
            if (far) Box(Modifier.align(Alignment.BottomEnd).padding(16.dp).size(48.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surface)
                .border(1.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape).clickable { scope.launch { grid.animateScrollToItem(0) } }, contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.KeyboardArrowUp, T.t("Back to the top", "Koma sama"), tint = MaterialTheme.colorScheme.onSurface)
            }
        } }
    }
}

/** The shapes of goods that are on their way: where a list never seen before will appear. */
@Composable
private fun GridShapes() {
    val grey = MaterialTheme.colorScheme.surfaceVariant
    Column(Modifier.fillMaxSize().padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        repeat(3) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                repeat(2) {
                    Column(Modifier.weight(1f).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surface)) {
                        Box(Modifier.fillMaxWidth().aspectRatio(1f).background(grey))
                        Column(Modifier.padding(10.dp)) {
                            Box(Modifier.fillMaxWidth(0.85f).height(12.dp).clip(RoundedCornerShape(6.dp)).background(grey))
                            Spacer(Modifier.height(8.dp))
                            Box(Modifier.fillMaxWidth(0.5f).height(14.dp).clip(RoundedCornerShape(6.dp)).background(grey))
                        }
                    }
                }
            }
        }
    }
}

/**
 * A row of goods under a heading, moved sideways with a finger: small tiles, so that two and a part of a third show
 * and the finger knows there is more. One product alone is not a row (a half-empty screen): it is one wide line.
 */
@Composable
private fun Shelf(state: AppState, title: String, goods: List<Product>) {
    Column(Modifier.fillMaxWidth()) {
        SectionTitle(title)
        if (goods.size == 1) WideTile(state, goods[0])
        else LazyRow(contentPadding = PaddingValues(horizontal = 2.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(goods.size, key = { i -> goods[i].id }) { i -> Box(Modifier.width(138.dp)) { ProductTile(state, goods[i], compact = true) } }
        }
    }
}

/** One product across the width: its picture on the left, then its name, price and what the price buys, and the basket on the right. */
@Composable
private fun WideTile(state: AppState, p: Product) {
    val shape = RoundedCornerShape(14.dp)
    val out = p.stock < p.minQty
    val off = percentOff(p)
    val have = state.basket.qtyOf(p.id)
    Row(Modifier.fillMaxWidth().clip(shape).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f), shape)
        .clickable { state.open(Screen.ProductPage(p.id)) }.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
        ProductImage(p.listImage, Modifier.size(84.dp), corner = 10.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(p.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(2.dp))
            Row(verticalAlignment = Alignment.Bottom) {
                Text(Pricing.naira(p.priceKobo), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1)
                if (off > 0) Text(" " + Pricing.naira(p.compareAtKobo), textDecoration = TextDecoration.LineThrough, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
            Text(whatItBuys(p), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (out) Text(T.t("Sold out", "Ya ƙare"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.error)
        }
        Spacer(Modifier.width(8.dp))
        if (!out && have == 0) AddButton(state, p, 40)
        else if (!out) Box(Modifier.width(112.dp)) { SmallStepper(have, canMore = have < p.stock, height = 36, onLess = { less(state, p, have) }, onMore = { state.basket.setQty(p.id, have + 1) }) }
    }
}

/** What the price buys: "a carton of 24", and the least that can be ordered when it is more than one. */
private fun whatItBuys(p: Product): String =
    T.t("a ", "kowane ") + unitWord(p.unit, 1) + (if (p.unitSize > 1) T.t(" of ${p.unitSize}", " na ${p.unitSize}") else "") + (if (p.minQty > 1) T.t(" · from ${p.minQty}", " · daga ${p.minQty}") else "")

/** One less in the basket; below the least that can be ordered, it comes out. */
private fun less(state: AppState, p: Product, have: Int) { if (have - 1 < p.minQty) state.basket.remove(p.id) else state.basket.setQty(p.id, have - 1) }

/** At the top of the front page: that the shop is closed (with its own note), and/or the shop's notice to everyone. */
@Composable
private fun ShopNotice(shop: com.salog.store.ShopConfig) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp).clip(RoundedCornerShape(12.dp))
        .background(if (!shop.open) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer).padding(14.dp)) {
        if (!shop.open) {
            Text(T.t("The shop is closed for now", "Shagon a rufe yake yanzu"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onErrorContainer)
            Text(shop.closedNote.ifBlank { T.t("You can look at the goods, but orders are taken again when it opens.", "Za ka iya duba kaya, amma sai an buɗe za a sake karɓar oda.") },
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onErrorContainer)
        }
        if (shop.notice.isNotEmpty()) Text(shop.notice, style = MaterialTheme.typography.bodyMedium,
            color = if (!shop.open) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer,
            modifier = if (!shop.open) Modifier.padding(top = 8.dp) else Modifier)
    }
}

/** The round "+" that puts the least that can be ordered into the basket, there in the list. Not while the shop is closed. */
@Composable
private fun AddButton(state: AppState, p: Product, size: Int) {
    if (state.config?.open == false) return
    Box(Modifier.size(size.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary).clickable { state.basket.put(p, p.minQty) }, contentAlignment = Alignment.Center) {
        Icon(Icons.Filled.Add, T.t("Add to basket", "Saka a kwando"), tint = MaterialTheme.colorScheme.onPrimary, modifier = Modifier.size((size * 0.55f).dp))
    }
}

/**
 * One product in a list: its picture (how much the price was cut, on its corner), its name, the price - large,
 * with the earlier one struck through beside it - what the price buys, and the basket: "+" puts the least that
 * can be ordered into it, there in the list, and turns into "− n +".
 */
@Composable
private fun ProductTile(state: AppState, p: Product, compact: Boolean = false) {
    val shape = RoundedCornerShape(14.dp)
    val out = p.stock < p.minQty
    val off = percentOff(p)
    val have = state.basket.qtyOf(p.id)
    val open = { state.open(Screen.ProductPage(p.id)) }
    Column(Modifier.clip(shape).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f), shape).clickable(onClick = open)) {
        Box {
            ProductImage(p.listImage, Modifier.fillMaxWidth().aspectRatio(1f), corner = 0.dp)
            if (out) Text(T.t("Sold out", "Ya ƙare"), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = Color.White,
                modifier = Modifier.align(Alignment.Center).clip(RoundedCornerShape(50)).background(Color(0xB3000000)).padding(horizontal = 12.dp, vertical = 6.dp))
            else if (off > 0) Text("−$off%", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onError,
                modifier = Modifier.align(Alignment.TopStart).padding(8.dp).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.error).padding(horizontal = 6.dp, vertical = 2.dp))
            // the one thing a wholesale buyer looks for: the price falls with the quantity
            else if (p.tiers.isNotEmpty()) Text(T.t("Less in bulk", "Rangwamen sari"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onTertiaryContainer,
                modifier = Modifier.align(Alignment.TopStart).padding(8.dp).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.tertiaryContainer).padding(horizontal = 6.dp, vertical = 2.dp))
        }
        Column(Modifier.padding(start = if (compact) 8.dp else 10.dp, end = 8.dp, top = 8.dp, bottom = 8.dp)) {
            Text(p.title, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis, style = if (compact) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(if (compact) 2.dp else 4.dp))
            Text(Pricing.naira(p.priceKobo), style = if (compact) MaterialTheme.typography.titleSmall else MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1)
            if (off > 0) Text(Pricing.naira(p.compareAtKobo), textDecoration = TextDecoration.LineThrough, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            // few left: said plainly, from the shop's own count - as the large shops do
            if (fewLeft(p.stock, p.minQty, state.config?.stockShow ?: "EXACT")) Text(T.t("Only ${p.stock} left", "Saura ${p.stock} kawai"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.error, maxLines = 1)
            Row(verticalAlignment = Alignment.CenterVertically) {
                // what the price buys: "a carton of 24", and the least that can be ordered when it is more than one
                Text(whatItBuys(p), maxLines = if (compact) 1 else 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f).padding(end = 4.dp))
                if (!out && have == 0) AddButton(state, p, if (compact) 34 else 40)
            }
            if (!out && have > 0) {
                Spacer(Modifier.height(6.dp))
                // in the basket already: how many, changed here; below the least that can be ordered, it comes out
                SmallStepper(have, canMore = have < p.stock, height = if (compact) 34 else 40, onLess = { less(state, p, have) }, onMore = { state.basket.setQty(p.id, have + 1) })
            }
        }
    }
}

/** "− n +" across a tile, in the brand's colour: this product is in the basket. */
@Composable
private fun SmallStepper(qty: Int, canMore: Boolean, height: Int = 40, onLess: () -> Unit, onMore: () -> Unit) {
    val shape = RoundedCornerShape(50)
    // (40dp high - 34 on a shelf's small tile - each end 44dp wide: a thumb)
    Row(Modifier.fillMaxWidth().height(height.dp).clip(shape).background(MaterialTheme.colorScheme.primaryContainer), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(width = 44.dp, height = height.dp).clip(CircleShape).clickable(onClick = onLess), contentAlignment = Alignment.Center) {
            Text("−", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onPrimaryContainer)
        }
        Text(qty.toString(), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onPrimaryContainer, textAlign = TextAlign.Center, modifier = Modifier.weight(1f), maxLines = 1)
        Box(Modifier.size(width = 44.dp, height = height.dp).clip(CircleShape).clickable(enabled = canMore, onClick = onMore), contentAlignment = Alignment.Center) {
            Text("+", style = MaterialTheme.typography.titleLarge, color = if (canMore) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.outline)
        }
    }
}

/** A boxed part of the product's page: white, rounded, on the grey page. */
@Composable
private fun Boxed(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(top = 8.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surface).padding(14.dp)) { content() }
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
                                    Text(if (to == null) T.t("$from or more", "$from ko fiye") else if (to == from) "$from" else "$from – $to",
                                        style = MaterialTheme.typography.bodyMedium, fontWeight = if (mine) FontWeight.Bold else FontWeight.Normal,
                                        color = if (mine) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
                                    if (save > 0) Text(T.t("save $save%", "ragi $save%"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.tertiary,
                                        modifier = Modifier.padding(end = 8.dp))
                                    Text(pricePer(p, price), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold,
                                        color = if (mine) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface)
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
                            Text(p.description, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    if (alike.isNotEmpty()) Shelf(state, T.t("More in ${p.category}", "Ƙari a ${p.category}"), alike)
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
            Box(Modifier.size(88.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer), contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.ShoppingCart, null, tint = MaterialTheme.colorScheme.onPrimaryContainer, modifier = Modifier.size(40.dp))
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
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surface).padding(12.dp)) {
                    Row(verticalAlignment = Alignment.Top) {
                        ProductImage(l.image, Modifier.size(84.dp).clickable { state.open(Screen.ProductPage(l.productId)) }, corner = 10.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(l.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                            Spacer(Modifier.height(4.dp))
                            Text(Pricing.naira(unit * l.qty), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                            Text(Pricing.naira(unit) + T.t(" a ", " kowane ") + unitWord(l.unit, 1), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    val next = Pricing.nextTier(l.priceKobo, l.tiers, l.qty)
                    if (next != null && next.minQty <= l.stock) Text(T.t("Add ${next.minQty - l.qty} more and each costs ${Pricing.naira(next.priceKobo)}", "Ka ƙara ${next.minQty - l.qty}, kowanne zai zama ${Pricing.naira(next.priceKobo)}"),
                        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onTertiaryContainer,
                        modifier = Modifier.padding(top = 10.dp).fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.tertiaryContainer).padding(horizontal = 10.dp, vertical = 6.dp))
                    Spacer(Modifier.height(8.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(T.t("Remove", "Cire"), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelLarge, modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { state.basket.remove(l.productId) }.padding(horizontal = 6.dp, vertical = 10.dp))
                        Spacer(Modifier.weight(1f))
                        QtyStepper(l.qty, { state.basket.setQty(l.productId, it) }, canLess = l.qty > l.minQty, canMore = l.qty < l.stock)
                    }
                }
            }
            // what it comes to, line by line - before the one figure at the foot
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surface).padding(14.dp)) {
                Text(T.t("Summary", "Taƙaitawa"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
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
                Text(Pricing.naira(goods), style = MaterialTheme.typography.titleLarge, maxLines = 1)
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

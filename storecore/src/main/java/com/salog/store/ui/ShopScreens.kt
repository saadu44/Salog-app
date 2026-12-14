package com.salog.store.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.salog.store.Api
import com.salog.store.ApiError
import com.salog.store.AppState
import com.salog.store.Pricing
import com.salog.store.Product
import com.salog.store.Screen
import com.salog.store.ShopConfig
import com.salog.store.T
import com.salog.store.unitWord
import kotlinx.coroutines.launch

/** "₦12,000 a carton" */
private fun pricePer(p: Product, priceKobo: Long = p.priceKobo): String = Pricing.naira(priceKobo) + T.t(" a ", " kowane ") + unitWord(p.unit, 1)

/** The shop's front: search, categories, and the goods two to a row. */
@Composable
fun HomeScreen(state: AppState) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    // what was last seen is on the screen at once; the fresh answer replaces it when it comes (Api: "what was last seen")
    var config by remember { mutableStateOf(state.config ?: Api.configSeen()) }
    val first = remember { Api.productsSeen("", "") }
    var typed by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("") }
    var products by remember { mutableStateOf<List<Product>>(first?.first ?: emptyList()) }
    var page by remember { mutableIntStateOf(0) }
    var more by remember { mutableStateOf(first?.second ?: false) }
    var loading by remember { mutableStateOf(first == null) }
    var loadingMore by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    // pulled down to fetch again: the goods stay on the screen while the new list is on its way
    var refreshing by remember { mutableStateOf(false) }

    // goods for this buyer (what they buy again; what else they may want): theirs alone, so from the server - shown
    // from what was last answered, and asked again behind it
    var forYou by remember { mutableStateOf(Api.forYouSeen()) }
    LaunchedEffect(attempt, state.resumes) { try { forYou = Api.forYou() } catch (e: Exception) { /* the rows simply stay as they were */ } }
    // the shop's settings and its goods are asked for side by side, not one after the other
    LaunchedEffect(Unit) { try { config = state.shop() } catch (e: ApiError) { /* the goods say what is wrong, if anything is */ } }
    // (Catalogue.version: the goods on the phone changed - a price, the stock after a sale - so the list is read again, by itself)
    LaunchedEffect(query, category, attempt, com.salog.store.Catalogue.version.intValue) {
        // a list seen before (this category, this search) is shown while the new one is fetched; only a list never seen waits on a circle
        val had = Api.productsSeen(category, query)
        if (had != null) { products = had.first; more = had.second; page = 0; loading = false } else if (!refreshing) loading = true
        error = ""
        try {
            val (list, hasMore) = Api.products(category, query, 0)
            products = list; more = hasMore; page = 0
        } catch (e: ApiError) { if (had == null) error = e.message }   // with goods on the screen, a failed refresh leaves them there
        loading = false; refreshing = false
    }

    Column(Modifier.fillMaxSize()) {
        // inside Salog the shop's front page has a way back to Salog's marketplace
        Header(config?.storeName ?: "Salog Store", onBack = state.options.onClose, brand = true)
        Spacer(Modifier.height(10.dp))
        // As in Salog's marketplace (13 December 2026, from a recording of it): a white search box with
        // a hairline round it and the brand's colour on its icon; categories as pills, the chosen one
        // filled; then the page's name and how many goods there are.
        OutlinedTextField(typed, { typed = it }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp), shape = RoundedCornerShape(14.dp),
            colors = OutlinedTextFieldDefaults.colors(unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant, focusedBorderColor = MaterialTheme.colorScheme.primary,
                unfocusedContainerColor = MaterialTheme.colorScheme.surface, focusedContainerColor = MaterialTheme.colorScheme.surface),
            placeholder = { Text(T.t("Search products", "Nemo kaya"), color = MaterialTheme.colorScheme.onSurfaceVariant) }, leadingIcon = { Icon(Icons.Filled.Search, null, tint = MaterialTheme.colorScheme.primary) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { query = typed.trim(); focus.clearFocus() }))
        val cats = config?.categories ?: emptyList()
        if (cats.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill(T.t("All", "Duka"), category.isEmpty()) { category = "" }
            cats.forEach { c -> Pill(c, category == c) { category = if (category == c) "" else c } }
        } else Spacer(Modifier.height(10.dp))
        Column(Modifier.padding(horizontal = 12.dp).padding(bottom = 6.dp)) {
            Text(if (category.isEmpty()) T.t("All goods", "Duk kaya") else category, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            if (!loading && error.isEmpty()) Text(T.t("${products.size}${if (more) "+" else ""} items", "Kaya ${products.size}${if (more) "+" else ""}"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val shop = config
        if (shop != null && !shop.open) Text(shop.closedNote.ifEmpty { T.t("The shop is not taking orders right now.", "Shagon ba ya karɓar oda a yanzu.") },
            color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
        when {
            loading -> Loading()
            error.isNotEmpty() -> Failed(error) { attempt++ }
            products.isEmpty() -> Empty(if (query.isEmpty() && category.isEmpty()) T.t("Nothing is on sale yet. Come back soon.", "Babu kaya a yanzu. Ka dawo anjima.")
                else T.t("Nothing matches. Try another word.", "Ba a sami komai ba. Gwada wata kalma."))
            else -> Refreshable(refreshing, { refreshing = true; attempt++ }) { LazyVerticalGrid(GridCells.Fixed(2), Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 8.dp, end = 8.dp, top = 4.dp, bottom = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                // on the shop's front (no search, no category): this buyer's own rows first, then all the goods
                val mine = forYou
                if (query.isEmpty() && category.isEmpty() && mine != null && (mine.again.isNotEmpty() || mine.picked.isNotEmpty())) {
                    if (mine.again.isNotEmpty()) item(span = { GridItemSpan(2) }, key = "row:again") { Shelf(T.t("Buy again", "Sake saya"), mine.again) { id -> state.open(Screen.ProductPage(id)) } }
                    if (mine.picked.isNotEmpty()) item(span = { GridItemSpan(2) }, key = "row:picked") {
                        Shelf(if (mine.popular) T.t("Popular in the shop", "Waɗanda suka fi tafiya") else T.t("Picked for you", "An zaɓa maka"), mine.picked) { id -> state.open(Screen.ProductPage(id)) }
                    }
                    item(span = { GridItemSpan(2) }, key = "row:all") { Text(T.t("All goods", "Duk kaya"), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(start = 8.dp, top = 4.dp)) }
                }
                items(products, key = { it.id }) { p -> ProductTile(p) { state.open(Screen.ProductPage(p.id)) } }
                if (more) item(span = { GridItemSpan(2) }) {
                    OutlinedButton(enabled = !loadingMore, modifier = Modifier.fillMaxWidth(), onClick = {
                        loadingMore = true
                        scope.launch {
                            try { val (list, hasMore) = Api.products(category, query, page + 1); products = products + list.filter { n -> products.none { it.id == n.id } }; more = hasMore; page += 1 } catch (e: ApiError) { error = e.message }
                            loadingMore = false
                        }
                    }) { Text(if (loadingMore) T.t("Loading...", "Ana ɗaukowa...") else T.t("Show more", "Nuna ƙari")) }
                }
            } }
        }
    }
}

/** A category, as Salog draws one: a pill, filled with the brand's colour when it is the one chosen. */
@Composable
private fun Pill(text: String, selected: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(50)
    Text(text, maxLines = 1, style = MaterialTheme.typography.labelLarge, fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
        color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.clip(shape).background(if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface)
            .border(1.dp, if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, shape)
            .clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 9.dp))
}

/**
 * One product in the grid, drawn as Salog's marketplace draws one: the picture to the card's edges
 * with the price in a white pill on its corner, the name, a line about it with "In stock" in green,
 * and one full-width button in the brand's colour.
 */
/** A row of goods under a heading, moved sideways with a finger: the buyer's own shelves on the shop's front. */
@Composable
private fun Shelf(title: String, goods: List<Product>, onOpen: (String) -> Unit) {
    Column(Modifier.fillMaxWidth().padding(bottom = 4.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(start = 8.dp, top = 4.dp, bottom = 8.dp))
        LazyRow(contentPadding = PaddingValues(horizontal = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(goods.size, key = { i -> goods[i].id }) { i -> Box(Modifier.width(156.dp)) { ProductTile(goods[i]) { onOpen(goods[i].id) } } }
        }
    }
}

@Composable
private fun ProductTile(p: Product, onOpen: () -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    val out = p.stock < p.minQty
    Column(Modifier.clip(shape).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape).clickable(onClick = onOpen)) {
        Box {
            ProductImage(p.listImage, Modifier.fillMaxWidth().aspectRatio(0.95f), corner = 0.dp)
            Text(Pricing.naira(p.priceKobo), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.align(Alignment.BottomEnd).padding(8.dp).clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surface).padding(horizontal = 10.dp, vertical = 4.dp))
            // the one thing a wholesale buyer looks for that Salog's cards have no place for
            if (p.tiers.isNotEmpty() && !out) Text(T.t("Less in bulk", "Rangwamen sari"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onTertiaryContainer,
                modifier = Modifier.align(Alignment.TopStart).padding(8.dp).clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.tertiaryContainer).padding(horizontal = 8.dp, vertical = 3.dp))
        }
        Column(Modifier.padding(start = 10.dp, end = 10.dp, top = 8.dp, bottom = 10.dp)) {
            Text(p.title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                // what the price buys: "a carton of 24", and the least that can be ordered when it is more than one
                Text((if (p.sizes.isNotEmpty()) p.sizes + " · " else "") + T.t("a ", "kowane ") + unitWord(p.unit, 1) + (if (p.unitSize > 1) T.t(" of ${p.unitSize}", " na ${p.unitSize}") else "") + (if (p.minQty > 1) T.t(" · from ${p.minQty}", " · daga ${p.minQty}") else ""),
                    maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                Text(if (out) T.t("Sold out", "Ya ƙare") else T.t("In stock", "Akwai"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold,
                    color = if (out) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.tertiary, modifier = Modifier.padding(start = 6.dp))
            }
            Spacer(Modifier.height(8.dp))
            Button(onClick = onOpen, enabled = !out, modifier = Modifier.fillMaxWidth().height(40.dp), shape = RoundedCornerShape(10.dp), contentPadding = PaddingValues(horizontal = 4.dp)) {
                Text(if (out) T.t("Sold out", "Ya ƙare") else T.t("Buy now", "Saya yanzu"), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, maxLines = 1)
            }
        }
    }
}

/** A boxed part of the product's page, as Salog's has them: a hairline round it, rounded corners. */
@Composable
private fun Boxed(content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Box(Modifier.fillMaxWidth().padding(top = 10.dp).clip(shape).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape).padding(14.dp)) { content() }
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
    Column(Modifier.fillMaxSize()) {
        Header(p?.title ?: "", onBack = { state.back() })
        when {
            p == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            p == null -> Loading()
            else -> ProductBody(state, p)
        }
    }
}

@Composable
private fun ProductBody(state: AppState, p: Product) {
    val inBasket = state.basket.qtyOf(p.id)
    var qty by remember(p.id) { mutableIntStateOf(if (inBasket > 0) inBasket else p.minQty) }
    val soldOut = p.stock < p.minQty
    val unitNow = Pricing.unitPrice(p.priceKobo, p.tiers, qty)
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            // As Salog's product page: the picture edge to edge (several: side by side, to swipe through),
            // then the name, then boxes - price and stock, the wholesale prices, quantity - then the description.
            if (p.images.size <= 1) ProductImage(p.images.firstOrNull() ?: "", Modifier.fillMaxWidth().aspectRatio(1.1f), corner = 0.dp)
            else Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                p.images.forEach { ProductImage(it, Modifier.size(330.dp), corner = 0.dp) }
            }
            Column(Modifier.padding(horizontal = 12.dp, vertical = 12.dp)) {
                if (p.category.isNotEmpty()) Text(p.category, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.surfaceVariant).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 4.dp))
                Spacer(Modifier.height(8.dp))
                Text(p.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Boxed {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(T.t("Price", "Farashi"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Row(verticalAlignment = Alignment.Bottom) {
                                Text(pricePer(p, unitNow), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                                if (p.compareAtKobo > p.priceKobo) { Spacer(Modifier.width(8.dp)); Text(Pricing.naira(p.compareAtKobo), textDecoration = TextDecoration.LineThrough, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                            }
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(T.t("Available stock", "Abin da ke akwai"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.height(4.dp))
                            Text(if (soldOut) T.t("Sold out", "Ya ƙare") else "${p.stock} ${unitWord(p.unit, p.stock)}", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold,
                                color = if (soldOut) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onTertiaryContainer,
                                modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(if (soldOut) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.tertiaryContainer).padding(horizontal = 8.dp, vertical = 4.dp))
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                // what is in the pack: its sizes and its colours, as the shop wrote them
                if (p.sizes.isNotEmpty()) Text(T.t("Sizes: ", "Girma: ") + p.sizes, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
                if (p.colours.isNotEmpty()) Text(T.t("Colours: ", "Kaloli: ") + p.colours.joinToString(", "), style = MaterialTheme.typography.bodyMedium)
                if (p.unitSize > 1) Text(T.t("One ${unitWord(p.unit, 1)} holds ${p.unitSize} pieces: ${Pricing.naira(p.priceKobo / p.unitSize)} a piece.",
                    "${unitWord(p.unit, 1)} ɗaya yana da guda ${p.unitSize}: ${Pricing.naira(p.priceKobo / p.unitSize)} kowane guda."), color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (p.minQty > 1) Text(T.t("Sold from ${p.minQty} ${unitWord(p.unit, p.minQty)} up.", "Ana sayarwa daga ${unitWord(p.unit, p.minQty)} ${p.minQty} zuwa sama."), color = MaterialTheme.colorScheme.onSurfaceVariant)

                if (p.tiers.isNotEmpty()) Boxed {
                    Column {
                        Text(T.t("Buy more, pay less", "Ka sayi da yawa, ka biya ƙasa"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(4.dp))
                        // the price list a trader reads first: every quantity at which the price of one changes
                        val rows = listOf(p.minQty to p.priceKobo) + p.tiers.map { it.minQty to it.priceKobo }
                        rows.forEachIndexed { i, (from, price) ->
                            val to = if (i + 1 < rows.size) rows[i + 1].first - 1 else null
                            val mine = unitNow == price
                            MoneyRow(if (to == null) T.t("$from and more", "$from zuwa sama") else if (to == from) "$from" else "$from – $to", pricePer(p, price), strong = mine)
                            if (i + 1 < rows.size) HorizontalDivider()
                        }
                    }
                }
                if (!soldOut) Boxed {
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(T.t("Select quantity:", "Zaɓi adadi:"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                            QtyStepper(qty, { qty = Pricing.clampQty(it, p.minQty, p.stock) }, canLess = qty > p.minQty, canMore = qty < p.stock)
                        }
                        val next = Pricing.nextTier(p.priceKobo, p.tiers, qty)
                        if (next != null && next.minQty <= p.stock) Text(T.t("Add ${next.minQty - qty} more and each costs ${Pricing.naira(next.priceKobo)}.", "Ka ƙara ${next.minQty - qty}, kowanne zai zama ${Pricing.naira(next.priceKobo)}."),
                            color = MaterialTheme.colorScheme.tertiary, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp))
                    }
                }
                if (p.description.isNotEmpty()) {
                    Spacer(Modifier.height(16.dp))
                    Text(T.t("Description", "Bayani"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(4.dp))
                    Text(p.description, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Spacer(Modifier.height(12.dp))
            }
        }
        // the bar at the foot, as Salog's: what it comes to on the left, the one button on the right
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Row(Modifier.background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(T.t("Price (${qty}x)", "Farashi (${qty}x)"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(Pricing.naira(unitNow * qty), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1)
            }
            Button(enabled = !soldOut, onClick = { state.basket.put(p, qty); state.back() }, modifier = Modifier.height(50.dp), shape = RoundedCornerShape(12.dp)) {
                Text(if (soldOut) T.t("Sold out", "Ya ƙare") else if (inBasket > 0) T.t("Update basket", "Sabunta kwando") else T.t("Add to basket", "Saka a kwando"), fontWeight = FontWeight.Bold, maxLines = 1)
            }
        }
    }
}

/** The basket: what was chosen, how many, and what it comes to before delivery. */
@Composable
fun BasketScreen(state: AppState) {
    val lines = state.basket.lines
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Basket", "Kwando"))
        if (lines.isEmpty()) Empty(T.t("Your basket is empty. Add goods from the shop.", "Kwandonka babu komai. Saka kaya daga shago."), T.t("Go to the shop", "Je shago")) { state.tab(Screen.Home) }
        else BasketBody(state, lines)
    }
}

@Composable
private fun BasketBody(state: AppState, lines: List<com.salog.store.BasketLine>) {
    Column(Modifier.fillMaxSize()) {
        // each thing chosen is a card of its own: picture, name and price a unit, what it comes to on
        // the right; under them the quantity and, small and quiet, the way to take it out
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            lines.forEach { l ->
                val unit = Pricing.unitPrice(l.priceKobo, l.tiers, l.qty)
                Card {
                    Row(verticalAlignment = Alignment.Top) {
                        ProductImage(l.image, Modifier.size(76.dp).clickable { state.open(Screen.ProductPage(l.productId)) }, corner = 12.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(l.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
                            Text(Pricing.naira(unit) + T.t(" a ", " kowane ") + unitWord(l.unit, 1), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.height(6.dp))
                            Text(Pricing.naira(unit * l.qty), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        }
                    }
                    val next = Pricing.nextTier(l.priceKobo, l.tiers, l.qty)
                    if (next != null && next.minQty <= l.stock) Text(T.t("Add ${next.minQty - l.qty} more and each costs ${Pricing.naira(next.priceKobo)}", "Ka ƙara ${next.minQty - l.qty}, kowanne zai zama ${Pricing.naira(next.priceKobo)}"),
                        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onTertiaryContainer,
                        modifier = Modifier.padding(top = 10.dp).fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.tertiaryContainer).padding(horizontal = 10.dp, vertical = 6.dp))
                    Spacer(Modifier.height(10.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(T.t("Remove", "Cire"), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelLarge, modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { state.basket.remove(l.productId) }.padding(horizontal = 4.dp, vertical = 8.dp))
                        Spacer(Modifier.weight(1f))
                        QtyStepper(l.qty, { state.basket.setQty(l.productId, it) }, canLess = l.qty > l.minQty, canMore = l.qty < l.stock)
                    }
                }
            }
        }
        // the foot: what the goods come to, and the one way on
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Column(Modifier.background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(T.t("Goods (${lines.size})", "Kaya (${lines.size})"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(Pricing.naira(Pricing.subtotal(lines)), style = MaterialTheme.typography.titleLarge)
                }
                Button(onClick = { state.open(Screen.Checkout) }, modifier = Modifier.height(50.dp), shape = RoundedCornerShape(12.dp)) { Text(T.t("Checkout", "Kammala oda"), fontWeight = FontWeight.Bold) }
            }
            Text(T.t("Delivery is added at the next step.", "Za a ƙara kuɗin kawowa a mataki na gaba."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
        }
    }
}

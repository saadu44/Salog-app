package com.salog.store.ui

import androidx.compose.foundation.clickable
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

    // the shop's settings and its goods are asked for side by side, not one after the other
    LaunchedEffect(Unit) { try { config = state.shop() } catch (e: ApiError) { /* the goods say what is wrong, if anything is */ } }
    LaunchedEffect(query, category, attempt) {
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
        Header(config?.storeName ?: "Salog Store", onBack = state.options.onClose)
        OutlinedTextField(typed, { typed = it }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            placeholder = { Text(T.t("Search the shop", "Nemo kaya a shago")) }, leadingIcon = { Icon(Icons.Filled.Search, null) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { query = typed.trim(); focus.clearFocus() }))
        val cats = config?.categories ?: emptyList()
        if (cats.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(selected = category.isEmpty(), onClick = { category = "" }, label = { Text(T.t("All", "Duka")) })
            cats.forEach { c -> FilterChip(selected = category == c, onClick = { category = if (category == c) "" else c }, label = { Text(c) }) }
        } else Spacer(Modifier.height(8.dp))
        val shop = config
        if (shop != null && !shop.open) Text(shop.closedNote.ifEmpty { T.t("The shop is not taking orders right now.", "Shagon ba ya karɓar oda a yanzu.") },
            color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
        when {
            loading -> Loading()
            error.isNotEmpty() -> Failed(error) { attempt++ }
            products.isEmpty() -> Empty(if (query.isEmpty() && category.isEmpty()) T.t("Nothing is on sale yet. Come back soon.", "Babu kaya a yanzu. Ka dawo anjima.")
                else T.t("Nothing matches. Try another word.", "Ba a sami komai ba. Gwada wata kalma."))
            else -> Refreshable(refreshing, { refreshing = true; attempt++ }) { LazyVerticalGrid(GridCells.Fixed(2), Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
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

@Composable
private fun ProductTile(p: Product, onOpen: () -> Unit) {
    Column(Modifier.clickable(onClick = onOpen)) {
        ProductImage(p.images.firstOrNull() ?: "", Modifier.fillMaxWidth().aspectRatio(1f))
        Spacer(Modifier.height(6.dp))
        Text(p.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
        Text(Pricing.naira(p.priceKobo), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)   // near-black, as prices are in Salog: purple is kept for what is pressed
        // what that price buys: "a carton of 24", and the least that can be ordered when it is more than one
        Text(T.t("a ", "kowane ") + unitWord(p.unit, 1) + (if (p.unitSize > 1) T.t(" of ${p.unitSize}", " na guda ${p.unitSize}") else "") +
            (if (p.minQty > 1) T.t(" · from ${p.minQty}", " · daga ${p.minQty}") else ""), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (p.stock <= 0) { Spacer(Modifier.height(4.dp)); Tag(T.t("Sold out", "Ya ƙare"), warn = true) }
        else if (p.tiers.isNotEmpty()) { Spacer(Modifier.height(4.dp)); Tag(T.t("Cheaper in quantity", "Rangwame bisa yawa")) }
    }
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
            if (p.images.size <= 1) ProductImage(p.images.firstOrNull() ?: "", Modifier.fillMaxWidth().aspectRatio(1.2f).padding(horizontal = 16.dp))
            else Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                p.images.forEach { ProductImage(it, Modifier.size(280.dp)) }
            }
            Column(Modifier.padding(16.dp)) {
                Text(p.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(pricePer(p), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                    if (p.compareAtKobo > p.priceKobo) { Spacer(Modifier.width(10.dp)); Text(Pricing.naira(p.compareAtKobo), textDecoration = TextDecoration.LineThrough, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
                if (p.unitSize > 1) Text(T.t("One ${unitWord(p.unit, 1)} holds ${p.unitSize} pieces: ${Pricing.naira(p.priceKobo / p.unitSize)} a piece.",
                    "${unitWord(p.unit, 1)} ɗaya yana da guda ${p.unitSize}: ${Pricing.naira(p.priceKobo / p.unitSize)} kowane guda."), color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (p.minQty > 1) Text(T.t("Sold from ${p.minQty} ${unitWord(p.unit, p.minQty)} up.", "Ana sayarwa daga ${unitWord(p.unit, p.minQty)} ${p.minQty} zuwa sama."), color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(6.dp))
                if (soldOut) Tag(T.t("Sold out", "Ya ƙare"), warn = true)
                else Text(T.t("${p.stock} ${unitWord(p.unit, p.stock)} in stock", "Akwai ${unitWord(p.unit, p.stock)} ${p.stock}"), style = MaterialTheme.typography.bodyMedium)

                if (p.tiers.isNotEmpty()) {
                    Spacer(Modifier.height(16.dp))
                    Text(T.t("Buy more, pay less", "Ka sayi da yawa, ka biya ƙasa"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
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
                if (p.description.isNotEmpty()) { Spacer(Modifier.height(16.dp)); Text(p.description, style = MaterialTheme.typography.bodyLarge) }
            }
        }
        if (!soldOut) {
            HorizontalDivider()
            Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
                val next = Pricing.nextTier(p.priceKobo, p.tiers, qty)
                if (next != null && next.minQty <= p.stock) Text(T.t("Add ${next.minQty - qty} more and each costs ${Pricing.naira(next.priceKobo)}.", "Ka ƙara ${next.minQty - qty}, kowanne zai zama ${Pricing.naira(next.priceKobo)}."),
                    color = MaterialTheme.colorScheme.secondary, style = MaterialTheme.typography.bodyMedium)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    QtyStepper(qty, { qty = Pricing.clampQty(it, p.minQty, p.stock) }, canLess = qty > p.minQty, canMore = qty < p.stock)
                    Spacer(Modifier.width(12.dp))
                    Button(onClick = { state.basket.put(p, qty); state.back() }, modifier = Modifier.weight(1f).height(52.dp)) {
                        Text((if (inBasket > 0) T.t("Update", "Sabunta") else T.t("Add", "Saka")) + " · " + Pricing.naira(unitNow * qty), maxLines = 1)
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
        Header(T.t("Basket", "Kwando"))
        if (lines.isEmpty()) Empty(T.t("Your basket is empty. Add goods from the shop.", "Kwandonka babu komai. Saka kaya daga shago."), T.t("Go to the shop", "Je shago")) { state.tab(Screen.Home) }
        else BasketBody(state, lines)
    }
}

@Composable
private fun BasketBody(state: AppState, lines: List<com.salog.store.BasketLine>) {
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            lines.forEach { l ->
                val unit = Pricing.unitPrice(l.priceKobo, l.tiers, l.qty)
                Row(Modifier.fillMaxWidth().padding(vertical = 10.dp)) {
                    ProductImage(l.image, Modifier.size(72.dp).clickable { state.open(Screen.ProductPage(l.productId)) })
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(l.title, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(Pricing.naira(unit) + T.t(" a ", " kowane ") + unitWord(l.unit, 1), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        val next = Pricing.nextTier(l.priceKobo, l.tiers, l.qty)
                        if (next != null && next.minQty <= l.stock) Text(T.t("Add ${next.minQty - l.qty} more: ${Pricing.naira(next.priceKobo)} each", "Ka ƙara ${next.minQty - l.qty}: ${Pricing.naira(next.priceKobo)} kowanne"),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.secondary)
                        Spacer(Modifier.height(6.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            QtyStepper(l.qty, { state.basket.setQty(l.productId, it) }, canLess = l.qty > l.minQty, canMore = l.qty < l.stock)
                            Spacer(Modifier.weight(1f))
                            Text(Pricing.naira(unit * l.qty), fontWeight = FontWeight.Bold)
                        }
                        Text(T.t("Remove", "Cire"), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelLarge, modifier = Modifier.clickable { state.basket.remove(l.productId) }.padding(vertical = 10.dp))
                    }
                }
                HorizontalDivider()
            }
        }
        HorizontalDivider()
        Column(Modifier.padding(16.dp)) {
            MoneyRow(T.t("Goods", "Kaya"), Pricing.naira(Pricing.subtotal(lines)), strong = true)
            Text(T.t("Delivery is added at the next step.", "Za a ƙara kuɗin kawowa a mataki na gaba."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(10.dp))
            Button(onClick = { state.open(Screen.Checkout) }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text(T.t("Continue", "Ci gaba")) }
        }
    }
}

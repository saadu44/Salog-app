package com.example.ui.marketplace

import com.example.ui.components.textHeight
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.example.data.model.Order
import com.example.data.model.Product
import com.example.data.model.hasVariants
import com.example.data.repository.SalogRepository
import com.example.util.CurrencyUtils
import kotlinx.coroutines.launch
// drawn across the whole screen, past the grid's side space (the band, a row that scrolls to the edges)
import com.salog.store.ui.bleed

// ── Design System Color Constants for Modern Light Marketplace ──────────────
// (25 Dec 2026) the app's own colours, so the Market follows light and dark like every screen - these were fixed light ones
private val LightMarketplaceBg: Color get() = com.example.ui.theme.ColorTheme.background   // the grey page
private val CardBg: Color get() = com.example.ui.theme.ColorTheme.surface                  // a white card on it
private val CardBorderColor: Color get() = com.example.ui.theme.ColorTheme.border          // a hairline
private val Slate900: Color get() = com.example.ui.theme.ColorTheme.textPrimary            // words
private val Slate600: Color get() = com.example.ui.theme.ColorTheme.textSecondary          // what matters less
private val Slate400: Color get() = com.example.ui.theme.ColorTheme.primaryLight           // hints, quiet icons
private val Slate100: Color get() = com.example.ui.theme.ColorTheme.surfaceVariant         // behind a photo still loading
private val SalogPurple: Color get() = com.example.ui.theme.ColorTheme.brand
private val SalogPurpleSoft: Color get() = com.example.ui.theme.ColorTheme.brandSoft
private val EmeraldGreen: Color get() = com.example.ui.theme.ColorTheme.success
private val EmeraldGreenBg: Color get() = com.example.ui.theme.ColorTheme.successBg
private val EmeraldGreenBorder: Color get() = com.example.ui.theme.ColorTheme.successBg

@Composable
fun MarketplaceScreen(
    repository: SalogRepository,
    onProductClick: (String) -> Unit,
    onOpenSellerDashboard: () -> Unit,
    onOpenWallet: () -> Unit = {},
    onOpenOrderCenter: () -> Unit,
    modifier: Modifier = Modifier
) {
    val coroutineScope = rememberCoroutineScope()
    val context = LocalContext.current
    // A first page of products (see SalogRepository.productsFeed); MarketplaceGridTab below asks
    // for more as the person scrolls near the bottom of the grid.
    val allProducts by repository.productsFeed.collectAsState(initial = emptyList())
    val canLoadMoreProducts by repository.canLoadMoreProducts.collectAsState()
    // Unlimited, just to name every category that exists as a filter pill — even one not yet
    // loaded into the paginated grid above.
    val everyProduct by repository.allProducts.collectAsState(initial = emptyList())

    var activeTab by remember { mutableIntStateOf(0) }
    var searchQuery by remember { mutableStateOf("") }
    var selectedCategory by remember { mutableStateOf("All") }
    var selectedShopFilter by remember { mutableStateOf("All Shops") }

    var checkoutProduct by remember { mutableStateOf<Product?>(null) }
    var confirmedOrder by remember { mutableStateOf<Order?>(null) }

    // Categories that have something to show, most listings first: the server's count over every
    // listing buyers may see; until it answers (or offline), what this phone holds.
    val serverCategories by produceState<List<String>?>(null) { value = repository.fetchMarketCategories() }
    val categories = remember(everyProduct, serverCategories) {
        listOf("All") + (serverCategories?.takeIf { it.isNotEmpty() } ?: everyProduct.map { it.category.trim() }.filter { it.isNotBlank() }
            .groupingBy { it.lowercase() }.eachCount().entries.sortedByDescending { it.value }
            .mapNotNull { e -> everyProduct.firstOrNull { it.category.trim().lowercase() == e.key }?.category?.trim() })
    }
    var myUid by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { myUid = try { repository.getCurrentUserId() } catch (_: Throwable) { "" } }
    val shopFilters = listOf("All Shops", "Personal Shops", "Page Brands")

    // Pages this person owns or is on the team of (owner/admin/editor) - a Page's product now
    // always carries the OWNER's uid as sellerId (see ProductUploadDialog/AddEditProductDialog),
    // so a bare "sellerId == myUid" check no longer recognizes a team member's own page listing
    // as "mine". Without this, an admin or editor could tap "Buy Now" on their own page's product
    // right here (the server still refuses the purchase - see /api/orders/initialize - but the
    // button should already be disabled instead of letting them fill in an address first).
    LaunchedEffect(Unit) { repository.ensurePagesSync() }
    val allPagesForMine by repository.allPages.collectAsState(initial = emptyList())
    val myTeamPageIdsForMine by produceState(emptyList<String>(), myUid) {
        value = if (myUid.isBlank()) emptyList() else com.example.data.pages.PageService.teamPageIds(myUid)
    }
    val myPageIds = remember(allPagesForMine, myUid, myTeamPageIdsForMine) {
        if (myUid.isBlank()) emptySet()
        else allPagesForMine.filter { it.ownerId == myUid || it.id in myTeamPageIdsForMine }.map { it.id }.toSet()
    }

    val blockedPeople by com.example.data.groups.BlockList.ids.collectAsState()
    LaunchedEffect(myUid) { if (myUid.isNotBlank()) com.example.data.groups.BlockList.load(myUid) }
    val serverScores by repository.serverProductScores.collectAsState()
    // Same local, on-device interest signal (by category) that already drives Home's "For You"
    // feed — now also nudged by SalogRepository.trackProductView whenever someone opens a product.
    val userInterests by repository.userInterestsFlow.collectAsState()
    LaunchedEffect(Unit) { repository.refreshServerProductFeed() }
    // The server's own list (com.example.util.MarketOrder): it leaves out sellers who may not sell.
    // Asked for each time the marketplace is opened; until it arrives - or if it cannot be had - the
    // screen works exactly as before.
    val marketOrder by repository.marketOrder.collectAsState()
    // What the grid asks the server for: the words (once typing pauses), the order, the filters.
    // The server searches, filters and orders EVERY listing, and sends the list a page at a time
    // (SalogRepository.loadMarket); the grid shows each page as it comes.
    var sortBy by remember { mutableStateOf("best") }
    var priceMin by remember { mutableStateOf<Long?>(null) }
    var priceMax by remember { mutableStateOf<Long?>(null) }
    var deliverState by remember { mutableStateOf("") }
    var showSaved by remember { mutableStateOf(false) }
    var searchWords by remember { mutableStateOf("") }
    LaunchedEffect(searchQuery) {
        if (searchQuery.isNotBlank()) kotlinx.coroutines.delay(450)
        searchWords = searchQuery.trim()
    }
    val marketQuery = com.example.util.MarketQuery(
        q = searchWords, sort = sortBy, category = if (selectedCategory == "All") "" else selectedCategory,
        shop = when (selectedShopFilter) { "Personal Shops" -> "personal"; "Page Brands" -> "pages"; else -> "" },
        priceMin = priceMin, priceMax = priceMax, state = deliverState
    )
    // Which list is being asked for right now - until it returns (its pages, or a failure).
    var loadingTag by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(marketQuery) {
        loadingTag = marketQuery.tag
        try { repository.loadMarket(marketQuery) } finally { if (loadingTag == marketQuery.tag) loadingTag = null }
    }
    val marketView by repository.marketView.collectAsState()
    val itemInfo by repository.marketItemInfo.collectAsState()
    val savedIds by repository.savedListings.collectAsState()
    val savedOrder by repository.savedOrder.collectAsState()
    val hiddenIds by repository.hiddenListings.collectAsState()
    LaunchedEffect(myUid) { if (myUid.isNotBlank()) repository.loadSavedListings() }
    // The server's list for what is asked now. For the marketplace's own list, a refresh still on
    // its way does not shrink the grid: the last whole list stays until the new one is whole.
    val serverList = marketView?.takeIf { it.tag == marketQuery.tag }?.let { v ->
        if (marketQuery.isDefault && !v.complete && marketOrder != null) marketOrder else v
    } ?: marketOrder?.takeIf { marketQuery.isDefault }
    // A search that found nothing as typed and was answered with close matches ("samsong" ->
    // Samsung): the grid says what the words were taken to mean - for the words that list answers.
    val closeMatchesNote = serverList?.takeIf { it.near && it.meant.isNotBlank() && marketQuery.q.isNotBlank() && !showSaved }
        ?.let { "Showing results for \"${it.meant}\". Nothing matched \"${marketQuery.q}\" exactly." }.orEmpty()
    // Still finding out: the words typed are not searched yet, or the server's first page for them is
    // on its way. "No results" is not said then - what the phone holds may simply not have it (or
    // have it spelled differently) while the server does. (27 November 2026: it was said for a moment
    // before every search the phone could not answer by itself.)
    val stillSearching = searchQuery.trim() != searchWords || (loadingTag == marketQuery.tag && serverList == null)

    val narrowedProducts = remember(allProducts, everyProduct, searchQuery, selectedCategory, selectedShopFilter, serverScores, userInterests, blockedPeople, marketOrder, serverList, showSaved, savedOrder, myUid, sortBy, priceMin, priceMax, deliverState, searchWords) {
        val mine = { p: Product -> myUid.isNotBlank() && p.sellerId == myUid }
        if (showSaved) {
            // what I keep, newest kept first - less whatever the server's list leaves out (a banned seller's)
            val byId = everyProduct.associateBy { it.id }
            val kept = savedOrder.mapNotNull { byId[it] }.filter { it.sellerId !in blockedPeople }
            return@remember com.example.util.MarketOrder.allowed(kept, marketOrder?.takeIf { it.complete }, { it.id }, { it.createdAt }, mine)
        }
        if (serverList != null) {
            // the server searched, filtered and ordered; my own listing made since is shown ahead on the plain list only
            return@remember com.example.util.MarketOrder.arrange(everyProduct, serverList, { it.id }, { it.createdAt }, { marketQuery.isDefault && mine(it) })
                .filter { it.sellerId !in blockedPeople }
        }
        // No list from the server for this (offline, or its first page still on the way): the phone
        // narrows what it holds itself.
        // Searching or filtering to one category is explicit intent to find something specific, so
        // it looks across everything synced to the phone, not just the paginated browse window —
        // otherwise picking a category pill for something not yet paginated in would show nothing.
        val narrowed = searchQuery.isNotBlank() || selectedCategory != "All" || priceMin != null || priceMax != null || deliverState.isNotBlank() || sortBy != "best"
        val source0 = if (narrowed || marketOrder != null) everyProduct else allProducts
        val source = com.example.util.MarketOrder.allowed(source0, marketOrder?.takeIf { it.complete }, { it.id }, { it.createdAt }, mine)
        // Every word typed, found somewhere in the listing - as the server's search asks: "samsung
        // phone" finds "Samsung Galaxy phone". (Until 27 November 2026 the phone looked for the whole
        // text as typed, in one piece, so it found nothing for most searches of two words.)
        val typedWords = searchQuery.trim().split(Regex("\\s+")).filter { it.isNotBlank() }
        val matching = source.filter { product ->
            if (product.sellerId in blockedPeople) return@filter false   // people I blocked do not show up
            // (the shop's name as buyers see it on the card: a Page's own name for a Page's listing)
            val shopName = if (product.isPageShop) product.pageName?.takeIf { it.isNotBlank() } ?: product.sellerName else product.sellerName
            val matchesSearch = typedWords.all { w ->
                product.title.contains(w, ignoreCase = true) || product.description.contains(w, ignoreCase = true) ||
                    shopName.contains(w, ignoreCase = true) || product.category.contains(w, ignoreCase = true)
            }

            val matchesCategory = selectedCategory == "All" ||
                    product.category.equals(selectedCategory, ignoreCase = true)

            val matchesShopFilter = when (selectedShopFilter) {
                "Personal Shops" -> !product.isPageShop
                "Page Brands" -> product.isPageShop
                else -> true
            }
            val matchesPrice = (priceMin == null || product.priceNgn >= priceMin!!) && (priceMax == null || product.priceNgn <= priceMax!!)
            // (GIG Logistics takes a listing to any state; its seller's own fees are not used then)
            val matchesState = deliverState.isBlank() || product.shipViaGigLogistics || com.example.util.DeliveryZones.feeFor(product, deliverState) != null

            matchesSearch && matchesCategory && matchesShopFilter && matchesPrice && matchesState
        }

        if (sortBy != "best") {
            when (sortBy) {
                "newest" -> matching.sortedByDescending { it.createdAt }
                "price_asc" -> matching.sortedBy { it.priceNgn }
                "price_desc" -> matching.sortedByDescending { it.priceNgn }
                else -> matching.sortedByDescending { it.rating }
            }
        } else if (searchQuery.isNotBlank()) {
            matching   // searching for something specific: stay relevance/recency-ordered, not reshuffled
        } else if (marketOrder != null) {
            // the server's order: by interests, quality and how new, one shop never filling the screen
            com.example.util.MarketOrder.arrange(matching, marketOrder, { it.id }, { it.createdAt })
        } else {
            // Products the server has already picked for this person keep leading, in its order
            // (the proven "picked for this person first" behaviour, unchanged). Everything else —
            // which otherwise sits in plain newest-first order, where one seller's bulk upload can
            // put many of the same category back-to-back — is spread so the same category never
            // shows twice in a row, leaning toward categories this person actually looks at.
            val (scored, unscored) = matching.partition { serverScores.containsKey(it.id) }
            val rankedScored = scored.sortedByDescending { serverScores[it.id] ?: 0.0 }
            rankedScored + interleaveByCategory(unscored, userInterests)
        }
    }
    // what I said "not interested" about leaves the grid at once (the server's next list leaves it out too)
    val filteredProducts = remember(narrowedProducts, hiddenIds) { if (hiddenIds.isEmpty()) narrowedProducts else narrowedProducts.filter { it.id !in hiddenIds } }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(LightMarketplaceBg)
    ) {
        run {
            MarketplaceGridTab(
                repository = repository,
                filteredProducts = filteredProducts,
                searchQuery = searchQuery,
                onSearchChange = { searchQuery = it },
                selectedCategory = selectedCategory,
                onCategoryChange = { selectedCategory = it },
                selectedShopFilter = selectedShopFilter,
                onShopFilterChange = { selectedShopFilter = it },
                categories = categories,
                shopFilters = shopFilters,
                onOpenOrderCenter = onOpenOrderCenter,
                onOpenSellerDashboard = onOpenSellerDashboard,
                onOpenWallet = onOpenWallet,
                onProductClick = onProductClick,
                // A product with Size/Color/etc options has no picker here - send that one to its
                // own page (which has the picker) instead of opening a bare 1-tap checkout for it.
                onBuyNow = { if (it.hasVariants) onProductClick(it.id) else checkoutProduct = it },
                myUid = myUid,
                myPageIds = myPageIds,
                activeTab = activeTab,
                onTabChange = { activeTab = it },
                // with the server's list, every listing it names is already read in; the next pages come by themselves
                canLoadMore = canLoadMoreProducts && serverList == null && !showSaved,
                onLoadMore = { coroutineScope.launch { repository.loadMoreProducts() } },
                moreOnTheWay = (serverList?.complete == false || stillSearching) && !showSaved,
                sortBy = sortBy,
                onSortChange = { sortBy = it },
                priceMin = priceMin,
                priceMax = priceMax,
                deliverState = deliverState,
                onFiltersChange = { lo, hi, st -> priceMin = lo; priceMax = hi; deliverState = st },
                showSaved = showSaved,
                onShowSavedChange = { showSaved = it },
                itemInfo = itemInfo,
                closeMatchesNote = closeMatchesNote,
                savedIds = savedIds,
                onToggleSaved = { p ->
                    coroutineScope.launch {
                        if (!repository.setListingSaved(p.id, p.id !in savedIds))
                            android.widget.Toast.makeText(context, repository.lastActionError.ifBlank { "Could not save this." }, android.widget.Toast.LENGTH_SHORT).show()
                    }
                },
                onNotInterested = { p ->
                    coroutineScope.launch {
                        val ok = repository.setNotInterested(p.id)
                        android.widget.Toast.makeText(context, if (ok) "Hidden. You will see fewer listings like this." else repository.lastActionError.ifBlank { "Could not do that." }, android.widget.Toast.LENGTH_SHORT).show()
                    }
                }
            )
        }

        // Checkout Sheet
        checkoutProduct?.let { prod ->
            CheckoutSheet(
                product = prod,
                quantity = 1,
                repository = repository,
                onDismiss = { checkoutProduct = null },
                onSuccess = { order ->
                    checkoutProduct = null
                    confirmedOrder = order
                }
            )
        }

        // Escrow Success Dialog
        confirmedOrder?.let { order ->
            EscrowSuccessDialog(
                order = order,
                onDismiss = { confirmedOrder = null },
                onTrackOrder = {
                    confirmedOrder = null
                    onOpenOrderCenter()
                }
            )
        }
    }
}

// ============================================================================
// MARKETPLACE GRID TAB
// ============================================================================

@Composable
private fun MarketplaceGridTab(
    repository: SalogRepository,
    filteredProducts: List<Product>,
    searchQuery: String,
    onSearchChange: (String) -> Unit,
    selectedCategory: String,
    onCategoryChange: (String) -> Unit,
    selectedShopFilter: String,
    onShopFilterChange: (String) -> Unit,
    categories: List<String>,
    shopFilters: List<String>,
    onOpenOrderCenter: () -> Unit,
    onOpenSellerDashboard: () -> Unit,
    onOpenWallet: () -> Unit,
    onProductClick: (String) -> Unit,
    onBuyNow: (Product) -> Unit,
    myUid: String = "",
    myPageIds: Set<String> = emptySet(),
    activeTab: Int,
    onTabChange: (Int) -> Unit,
    canLoadMore: Boolean = false,
    onLoadMore: () -> Unit = {},
    moreOnTheWay: Boolean = false,
    sortBy: String = "best",
    onSortChange: (String) -> Unit = {},
    priceMin: Long? = null,
    priceMax: Long? = null,
    deliverState: String = "",
    onFiltersChange: (Long?, Long?, String) -> Unit = { _, _, _ -> },
    showSaved: Boolean = false,
    onShowSavedChange: (Boolean) -> Unit = {},
    itemInfo: Map<String, SalogRepository.MarketItemInfo> = emptyMap(),
    closeMatchesNote: String = "",
    savedIds: Set<String> = emptySet(),
    onToggleSaved: (Product) -> Unit = {},
    onNotInterested: (Product) -> Unit = {}
) {
    var showSupport by remember { mutableStateOf(false) }
    if (showSupport) com.example.ui.support.SupportCenterDialog(repository = repository, onDismiss = { showSupport = false })

    val gridState = rememberLazyGridState()
    // Asks for the next page of products once the person has scrolled within a few rows of the
    // bottom of what's loaded — the same "near the end" trigger Home's feed uses.
    val shouldLoadMore by remember {
        derivedStateOf {
            val lastVisibleIndex = gridState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            val totalCount = gridState.layoutInfo.totalItemsCount
            canLoadMore && totalCount > 4 && lastVisibleIndex >= totalCount - 7
        }
    }
    LaunchedEffect(shouldLoadMore, filteredProducts.size) {
        if (shouldLoadMore) onLoadMore()
    }

    LazyVerticalGrid(
        state = gridState,
        columns = GridCells.Fixed(2),
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 10.dp, end = 10.dp, top = 0.dp, bottom = 100.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item(span = { GridItemSpan(2) }) {
            Column(modifier = Modifier.fillMaxWidth()) {
                // ── The brand's band, carried on from the top bar (as the Store's front page): the search box in it,
                //    the promise under it, and the three doors standing half on it ─────────────────────────────
                Column(
                    modifier = Modifier
                        .bleed(GridSide)
                        .background(com.example.ui.theme.ColorTheme.band)
                        .padding(start = 12.dp, end = 12.dp, top = 2.dp, bottom = 12.dp)
                ) {
                    MarketplaceSearchBar(
                        searchQuery = searchQuery,
                        onSearchChange = onSearchChange,
                        onSupportClick = { showSupport = true }
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    EscrowBanner()
                }
                val band = com.example.ui.theme.ColorTheme.band
                Box(
                    modifier = Modifier
                        .bleed(GridSide)
                        .drawBehind { drawRect(color = band, size = androidx.compose.ui.geometry.Size(size.width, size.height / 2f)) }
                        .padding(horizontal = 12.dp)
                ) {
                    QuickActionCards(
                        onOpenOrderCenter = onOpenOrderCenter,
                        onOpenWallet = onOpenWallet,
                        onOpenSellerDashboard = onOpenSellerDashboard
                    )
                }

                Spacer(modifier = Modifier.height(14.dp))

                // ── Salog Store: the company's own wholesale shop (another app) ──
                // A doorway only - see SalogStoreShelf.kt. It takes no room unless the company has
                // switched it on, and it stays out of the way of a search and of the saved list.
                if (searchQuery.isBlank() && !showSaved) {
                    SalogStoreShelf(modifier = Modifier.padding(start = HeaderSide, end = HeaderSide, bottom = 12.dp))
                }

                // ── Category Pills ────────────────────────────────────
                CategoryPills(
                    categories = categories,
                    selectedCategory = selectedCategory,
                    onCategoryChange = onCategoryChange
                )

                Spacer(modifier = Modifier.height(14.dp))

                // ── Section header: count + "Show: All shops" menu ────
                MarketplaceHeader(
                    modifier = Modifier.padding(horizontal = HeaderSide),
                    productCount = filteredProducts.size,
                    shopFilters = shopFilters,
                    selectedShopFilter = selectedShopFilter,
                    onShopFilterChange = onShopFilterChange
                )

                Spacer(modifier = Modifier.height(8.dp))

                // ── Order, filters, saved ─────────────────────────────
                MarketSortFilterRow(
                    sortBy = sortBy,
                    onSortChange = onSortChange,
                    priceMin = priceMin,
                    priceMax = priceMax,
                    deliverState = deliverState,
                    onFiltersChange = onFiltersChange,
                    showSaved = showSaved,
                    onShowSavedChange = onShowSavedChange,
                    savedCount = savedIds.size
                )

                Spacer(modifier = Modifier.height(4.dp))

                // ── Close matches: what the words were taken to mean ──
                if (closeMatchesNote.isNotBlank() && filteredProducts.isNotEmpty()) {
                    Text(
                        text = closeMatchesNote,
                        fontSize = 12.sp,
                        color = Slate600,
                        modifier = Modifier.padding(horizontal = HeaderSide, vertical = 4.dp)
                    )
                }
            }
        }

        // ── Product Grid ──────────────────────────────────────────
        if (filteredProducts.isEmpty() && moreOnTheWay) {
            item(span = { GridItemSpan(2) }) {
                Box(modifier = Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(modifier = Modifier.size(26.dp), strokeWidth = 2.dp, color = SalogPurple)
                }
            }
        } else if (filteredProducts.isEmpty()) {
            item(span = { GridItemSpan(2) }) {
                if (showSaved) EmptySavedState() else EmptyMarketplaceState(
                    searchQuery = searchQuery,
                    // a category, a kind of shop, a price or a state chosen: "nothing matches", not "no products yet"
                    narrowed = selectedCategory != "All" || selectedShopFilter != "All Shops" || priceMin != null || priceMax != null || deliverState.isNotBlank()
                )
            }
        } else {
            gridItems(filteredProducts.distinctBy { it.id }, key = { it.id }) { product ->
                val info = itemInfo[product.id]
                val isMine = myUid.isNotBlank() && (product.sellerId == myUid ||
                        (product.isPageShop && product.pageId != null && myPageIds.contains(product.pageId)))
                ModernProductCard(
                    product = product,
                    onClick = { onProductClick(product.id) },
                    onBuyNow = { onBuyNow(product) },
                    isMine = isMine,
                    smallPhotoUrl = info?.thumb?.takeIf { it.isNotBlank() },
                    sellerTrusted = info?.sellerTrusted == true,
                    saved = product.id in savedIds,
                    onToggleSaved = if (isMine) null else ({ onToggleSaved(product) }),
                    // not in my Saved list: what I keep, I keep
                    onNotInterested = if (isMine || showSaved) null else ({ onNotInterested(product) })
                )
            }
            if (canLoadMore || moreOnTheWay) {
                item(span = { GridItemSpan(2) }) {
                    Box(modifier = Modifier.fillMaxWidth().padding(vertical = 16.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = SalogPurple)
                    }
                }
            }
        }
    }
}

/**
 * Spreads a product list so the same category never shows twice in a row, leaning toward
 * categories this phone has noticed the person actually look at (userInterests — the same
 * on-device signal behind Home's "For You" feed, now also nudged by viewing a product; see
 * SalogRepository.trackProductView). Used for whichever part of the Marketplace grid the server
 * hasn't already picked a spot for — plain newest-first order there meant one seller's bulk
 * upload could put many items of the same category back-to-back, which read as repetitive.
 * Recency is still roughly respected: this only reaches a few items ahead to pick the better one,
 * it does not re-sort the whole list by interest.
 */
private fun interleaveByCategory(products: List<Product>, userInterests: Map<String, Double>): List<Product> {
    if (products.size <= 2) return products
    val remaining = ArrayDeque(products)
    val result = ArrayList<Product>(products.size)
    var lastCategory: String? = null
    while (remaining.isNotEmpty()) {
        val window = remaining.take(6)
        val pick = window.filter { it.category.trim().lowercase() != lastCategory }
            .maxByOrNull { userInterests[it.category.trim().lowercase()] ?: 1.0 }
            ?: window.first()
        remaining.remove(pick)
        result.add(pick)
        lastCategory = pick.category.trim().lowercase()
    }
    return result
}

// ============================================================================
// REUSABLE UI COMPONENTS (MODERN LIGHT THEME)
// ============================================================================



/** The grid's own space at each side, and what the header adds to it (everything above the products sits 12dp in). */
private val GridSide = 10.dp
private val HeaderSide = 2.dp

@Composable
private fun MarketplaceSearchBar(
    searchQuery: String,
    onSearchChange: (String) -> Unit,
    onSupportClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        // Search Field - 48dp tall at the normal text size and taller with bigger letters. (It was a 56dp text field
        // squeezed into a 48dp box, which cut the words in half once the phone's letters were set bigger.)
        Surface(
            modifier = Modifier
                .weight(1f)
                .heightIn(min = 48.dp),
            shape = RoundedCornerShape(12.dp),
            color = com.example.ui.theme.ColorTheme.bandField
        ) {
            BasicTextField(
                value = searchQuery,
                onValueChange = onSearchChange,
                singleLine = true,
                textStyle = TextStyle(color = Slate900, fontSize = 14.sp),
                cursorBrush = SolidColor(SalogPurple),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                // the list already follows every letter typed: the keyboard's search key just puts the keyboard away
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { keyboard?.hide() }),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("marketplace_search_input"),
                decorationBox = { field ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(start = 14.dp, end = 4.dp, top = 10.dp, bottom = 10.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Search,
                            contentDescription = null,
                            tint = SalogPurple,
                            modifier = Modifier.size(20.dp)
                        )
                        Spacer(modifier = Modifier.width(10.dp))
                        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                            if (searchQuery.isEmpty()) {
                                Text(
                                    "Search products or shops",
                                    color = Slate400,
                                    fontSize = 13.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            field()
                        }
                        if (searchQuery.isNotEmpty()) {
                            IconButton(onClick = { onSearchChange("") }, modifier = Modifier.size(40.dp)) {
                                Icon(
                                    imageVector = Icons.Default.Clear,
                                    contentDescription = "Clear",
                                    tint = Slate600,
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                        } else {
                            Spacer(modifier = Modifier.width(10.dp))
                        }
                    }
                }
            )
        }

        // Help and support (always visible)
        Surface(
            modifier = Modifier
                .size(48.dp)
                .clip(RoundedCornerShape(12.dp))
                .clickable(onClick = onSupportClick)
                .testTag("btn_open_support"),
            shape = RoundedCornerShape(12.dp),
            color = com.example.ui.theme.ColorTheme.onBand.copy(alpha = 0.16f)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = Icons.Outlined.SupportAgent,
                    contentDescription = "Help and support",
                    tint = com.example.ui.theme.ColorTheme.onBand,
                    modifier = Modifier.size(22.dp)
                )
            }
        }
    }
}

@Composable
private fun QuickActionCards(
    onOpenOrderCenter: () -> Unit,
    onOpenWallet: () -> Unit,
    onOpenSellerDashboard: () -> Unit,
    modifier: Modifier = Modifier
) {
    // One row, three clear doors: what I bought, my money, what I sell.
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        QuickActionCard(
            icon = Icons.Default.ReceiptLong,
            iconTint = com.example.ui.theme.ColorTheme.onBrandSoft,
            iconBg = SalogPurpleSoft,
            title = "My orders",
            subtitle = "What I bought",
            onClick = onOpenOrderCenter,
            testTag = "btn_order_center",
            modifier = Modifier.weight(1f)
        )
        QuickActionCard(
            icon = Icons.Default.AccountBalanceWallet,
            iconTint = com.example.ui.theme.ColorTheme.onBrandSoft,
            iconBg = SalogPurpleSoft,
            title = "Wallet",
            subtitle = "Money & payout",
            onClick = onOpenWallet,
            testTag = "btn_wallet",
            modifier = Modifier.weight(1f)
        )
        QuickActionCard(
            icon = Icons.Default.Storefront,
            iconTint = com.example.ui.theme.ColorTheme.onBrandSoft,
            iconBg = SalogPurpleSoft,
            title = "Sell",
            subtitle = "My shop",
            onClick = onOpenSellerDashboard,
            testTag = "btn_seller_dashboard",
            modifier = Modifier.weight(1f)
        )
    }
}

@Composable
private fun QuickActionCard(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    iconTint: Color,
    iconBg: Color,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
    testTag: String,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
            .testTag(testTag),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = CardBg)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Box(
                modifier = Modifier.size(36.dp).clip(RoundedCornerShape(11.dp)).background(iconBg),
                contentAlignment = Alignment.Center
            ) {
                Icon(imageVector = icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(20.dp))
            }
            Text(text = title, color = Slate900, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, maxLines = 1)
        }
    }
}

// ============================================================================
// ESCROW BANNER (SECURED BY PAYSTACK & SALOG NGN ESCROW)
// ============================================================================

@Composable
private fun EscrowBanner() {
    // on the band, in its quiet white (25 Dec 2026)
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(imageVector = Icons.Default.VerifiedUser, contentDescription = null, tint = com.example.ui.theme.ColorTheme.onBand, modifier = Modifier.size(16.dp))
        Text(
            text = "Your money is protected by Salog Buyer Protection until you confirm delivery.",
            color = com.example.ui.theme.ColorTheme.onBandQuiet,
            fontSize = 12.sp,
            lineHeight = 16.sp
        )
    }
}

// ============================================================================
// CATEGORY PILLS (CLEAN LIGHT THEME)
// ============================================================================

@Composable
private fun CategoryPills(
    categories: List<String>,
    selectedCategory: String,
    onCategoryChange: (String) -> Unit
) {
    LazyRow(
        modifier = Modifier.bleed(GridSide),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        contentPadding = PaddingValues(horizontal = 12.dp)
    ) {
        items(categories.distinct(), key = { it }) { cat ->
            val isSelected = selectedCategory == cat
            val bgColor by animateColorAsState(
                targetValue = if (isSelected) com.example.ui.theme.ColorTheme.primary else CardBg,
                animationSpec = tween(200),
                label = "cat_bg"
            )
            val contentColor by animateColorAsState(
                targetValue = if (isSelected) com.example.ui.theme.ColorTheme.onPrimary else Slate600,
                animationSpec = tween(200),
                label = "cat_content"
            )

            Surface(
                shape = RoundedCornerShape(22.dp),
                color = bgColor,
                border = BorderStroke(
                    1.dp,
                    if (isSelected) SalogPurple else CardBorderColor
                ),
                shadowElevation = 0.dp,
                modifier = Modifier
                    .clickable { onCategoryChange(cat) }
                    .testTag("filter_cat_$cat")
            ) {
                Text(
                    text = cat,
                    color = contentColor,
                    fontSize = 11.sp,
                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
                )
            }
        }
    }
}


// ============================================================================
// MARKETPLACE HEADER (WITH SYNC PILL & COUNT BADGE)
// ============================================================================

@Composable
private fun MarketplaceHeader(
    modifier: Modifier = Modifier,
    productCount: Int,
    shopFilters: List<String>,
    selectedShopFilter: String,
    onShopFilterChange: (String) -> Unit
) {
    var menuOpen by remember { mutableStateOf(false) }
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Column(modifier = Modifier.weight(1f, fill = false)) {
            Text(text = "Marketplace", color = Slate900, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
            Text(text = if (productCount == 1) "1 item" else "$productCount items", color = Slate600, fontSize = 11.5.sp)
        }
        if (shopFilters.size > 1) Box {
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = SalogPurpleSoft,
                border = BorderStroke(1.dp, SalogPurple.copy(alpha = 0.2f)),
                modifier = Modifier.clickable { menuOpen = true }.testTag("filter_shop_menu")
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                    modifier = Modifier.padding(start = 12.dp, end = 6.dp, top = 6.dp, bottom = 6.dp)
                ) {
                    Text(text = selectedShopFilter, color = SalogPurple, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    Icon(Icons.Default.ArrowDropDown, null, tint = SalogPurple, modifier = Modifier.size(18.dp))
                }
            }
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                shopFilters.forEach { f ->
                    DropdownMenuItem(
                        text = { Text(f, fontWeight = if (f == selectedShopFilter) FontWeight.Bold else FontWeight.Normal) },
                        onClick = { menuOpen = false; onShopFilterChange(f) }
                    )
                }
            }
        }
    }
}

// ============================================================================
// ORDER, FILTERS (PRICE, DELIVERED TO A STATE) AND SAVED LISTINGS
// ============================================================================

@Composable
private fun MarketSortFilterRow(
    sortBy: String,
    onSortChange: (String) -> Unit,
    priceMin: Long?,
    priceMax: Long?,
    deliverState: String,
    onFiltersChange: (Long?, Long?, String) -> Unit,
    showSaved: Boolean,
    onShowSavedChange: (Boolean) -> Unit,
    savedCount: Int
) {
    var sortOpen by remember { mutableStateOf(false) }
    var filtersOpen by remember { mutableStateOf(false) }
    val filtersOn = listOf(priceMin != null || priceMax != null, deliverState.isNotBlank()).count { it }
    Row(
        modifier = Modifier.bleed(GridSide).horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box {
            Pill(com.example.util.MarketQuery.SORTS.firstOrNull { it.first == sortBy }?.second ?: "Recommended", sortBy != "best",
                Icons.Default.SwapVert, "market_sort") { sortOpen = true }
            DropdownMenu(expanded = sortOpen, onDismissRequest = { sortOpen = false }) {
                com.example.util.MarketQuery.SORTS.forEach { (key, label) ->
                    DropdownMenuItem(
                        text = { Text(label, fontWeight = if (key == sortBy) FontWeight.Bold else FontWeight.Normal) },
                        onClick = { sortOpen = false; onSortChange(key) }
                    )
                }
            }
        }
        Pill(if (filtersOn == 0) "Filters" else "Filters ($filtersOn)", filtersOn > 0, Icons.Default.Tune, "market_filters") { filtersOpen = true }
        Pill(if (savedCount == 0) "Saved" else "Saved ($savedCount)", showSaved,
            if (showSaved) Icons.Filled.Favorite else Icons.Outlined.FavoriteBorder, "market_saved") { onShowSavedChange(!showSaved) }
    }
    if (filtersOpen) MarketFiltersDialog(priceMin, priceMax, deliverState, onDismiss = { filtersOpen = false },
        onApply = { lo, hi, st -> filtersOpen = false; onFiltersChange(lo, hi, st) })
}

@Composable
private fun Pill(text: String, on: Boolean, icon: androidx.compose.ui.graphics.vector.ImageVector, tag: String, onClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = if (on) SalogPurple else CardBg,
        border = BorderStroke(1.dp, if (on) SalogPurple else CardBorderColor),
        modifier = Modifier.clickable(onClick = onClick).testTag(tag)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
            Icon(icon, null, tint = if (on) Color.White else Slate600, modifier = Modifier.size(15.dp))
            Text(text, color = if (on) Color.White else Slate900, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
    }
}

@Composable
private fun MarketFiltersDialog(
    priceMin: Long?,
    priceMax: Long?,
    deliverState: String,
    onDismiss: () -> Unit,
    onApply: (Long?, Long?, String) -> Unit
) {
    var lo by remember { mutableStateOf(priceMin?.toString() ?: "") }
    var hi by remember { mutableStateOf(priceMax?.toString() ?: "") }
    var st by remember { mutableStateOf(deliverState) }
    var stateOpen by remember { mutableStateOf(false) }
    val loN = lo.filter(Char::isDigit).toLongOrNull()
    val hiN = hi.filter(Char::isDigit).toLongOrNull()
    val wrong = loN != null && hiN != null && loN > hiN
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Filters", fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Price (₦)", fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = Slate900)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = lo, onValueChange = { lo = it.filter(Char::isDigit).take(9) }, label = { Text("From") }, singleLine = true,
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Number),
                        modifier = Modifier.weight(1f).testTag("filter_price_min"))
                    OutlinedTextField(value = hi, onValueChange = { hi = it.filter(Char::isDigit).take(9) }, label = { Text("To") }, singleLine = true,
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Number),
                        modifier = Modifier.weight(1f).testTag("filter_price_max"))
                }
                if (wrong) Text("\"From\" must not be more than \"To\".", color = MaterialTheme.colorScheme.error, fontSize = 12.sp)
                Text("Delivered to", fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = Slate900)
                Box {
                    OutlinedButton(onClick = { stateOpen = true }, modifier = Modifier.fillMaxWidth().testTag("filter_state")) {
                        Text(st.ifBlank { "Any state" }, modifier = Modifier.weight(1f))
                        Icon(Icons.Default.ArrowDropDown, null)
                    }
                    DropdownMenu(expanded = stateOpen, onDismissRequest = { stateOpen = false }, modifier = Modifier.heightIn(max = 360.dp)) {
                        DropdownMenuItem(text = { Text("Any state") }, onClick = { st = ""; stateOpen = false })
                        com.example.util.DeliveryZones.STATES.forEach { s ->
                            DropdownMenuItem(text = { Text(s, fontWeight = if (s == st) FontWeight.Bold else FontWeight.Normal) }, onClick = { st = s; stateOpen = false })
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = { onApply(loN, hiN, st) }, enabled = !wrong, modifier = Modifier.testTag("filter_apply")) { Text("Show results") }
        },
        dismissButton = {
            TextButton(onClick = { onApply(null, null, "") }) { Text("Clear") }
        }
    )
}

@Composable
private fun EmptySavedState() {
    Column(
        modifier = Modifier.fillMaxWidth().padding(vertical = 60.dp, horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Icon(Icons.Outlined.FavoriteBorder, null, tint = SalogPurple, modifier = Modifier.size(40.dp))
        Text("Nothing saved yet", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = Slate900)
        Text("Tap the heart on a listing to keep it here. We will tell you when it gets cheaper or is back in stock.",
            fontSize = 13.sp, color = Slate600, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
}

// ============================================================================
// EMPTY STATE
// ============================================================================

@Composable
private fun EmptyMarketplaceState(searchQuery: String, narrowed: Boolean = false) {
    val looking = searchQuery.isNotBlank() || narrowed
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 60.dp, horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Surface(
            shape = CircleShape,
            color = SalogPurpleSoft,
            modifier = Modifier.size(72.dp)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = Icons.Outlined.SearchOff,
                    contentDescription = null,
                    tint = SalogPurple,
                    modifier = Modifier.size(34.dp)
                )
            }
        }
        Text(
            text = if (!looking) "No Products Yet" else "No Results Found",
            fontSize = 17.sp,
            fontWeight = FontWeight.Bold,
            color = Slate900
        )
        Text(
            text = if (!looking)
                "Products will appear here once sellers list them."
            else
                "Try adjusting your search query or filters.",
            fontSize = 13.sp,
            color = Slate600
        )
    }
}

// ============================================================================
// REFINED PRODUCT CARD UI (MODERN LIGHT THEME & NAIRA PRICING)
// ============================================================================

@Composable
fun ModernProductCard(
    product: Product,
    onClick: () -> Unit,
    onBuyNow: () -> Unit,
    isMine: Boolean = false,
    // from the server's marketplace list: a small copy of the first photo, and whether the seller is trusted
    smallPhotoUrl: String? = null,
    sellerTrusted: Boolean = false,
    saved: Boolean = false,
    onToggleSaved: (() -> Unit)? = null,
    onNotInterested: (() -> Unit)? = null
) {
    val context = LocalContext.current
    var menuOpen by remember { mutableStateOf(false) }

    val firstImageUrl = remember(product.imageUrlsJson, smallPhotoUrl) {
        smallPhotoUrl?.takeIf { it.isNotBlank() } ?: com.example.util.Base64ImageHelper.parseMediaUrls(product.imageUrlsJson).firstOrNull() ?: ""
    }

    val imageModel = remember(firstImageUrl) {
        if (firstImageUrl.isBlank()) {
            ""
        } else {
            com.example.util.Base64ImageHelper.resolveImageModel(firstImageUrl, 500)
        }
    }

    // Prominent price in Nigerian Naira
    val formattedNgnPrice = remember(product.priceNgn) {
        CurrencyUtils.formatNgn(product.priceNgn)
    }

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
            .testTag("product_card_${product.id}"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = CardBg)
    ) {
        Column {
            // Image Section
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(0.95f)
                    .background(Slate100)
            ) {
                if (imageModel == "") {
                    // No picture yet: a calm placeholder instead of an empty grey box
                    Icon(Icons.Outlined.Image, contentDescription = null, tint = Slate400, modifier = Modifier.align(Alignment.Center).size(36.dp))
                } else AsyncImage(
                    model = ImageRequest.Builder(context)
                        .data(imageModel)
                        .crossfade(true)
                        .build(),
                    contentDescription = product.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
                if (onToggleSaved != null && !isMine) Surface(
                    color = Color.White.copy(alpha = 0.9f), shape = CircleShape,
                    modifier = Modifier.align(Alignment.TopEnd).padding(6.dp).size(30.dp).clickable(onClick = onToggleSaved).testTag("save_${product.id}")
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            if (saved) Icons.Filled.Favorite else Icons.Outlined.FavoriteBorder,
                            contentDescription = if (saved) "Remove from saved" else "Save",
                            tint = if (saved) Color(0xFFE11D48) else Color(0xFF4B5563), modifier = Modifier.size(18.dp)
                        )
                    }
                }
                if (product.stock <= 0) Box(
                    modifier = Modifier.fillMaxSize().background(Color.White.copy(alpha = 0.6f)),
                    contentAlignment = Alignment.Center
                ) {
                    Surface(color = Color(0xFF14171A), shape = RoundedCornerShape(8.dp)) {
                        Text("Sold out", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp))
                    }
                }
                if (product.videoUrl.isNotBlank()) Surface(
                    color = Color.Black.copy(alpha = 0.6f),
                    shape = RoundedCornerShape(topEnd = 10.dp, bottomStart = 0.dp),
                    modifier = Modifier.align(Alignment.BottomStart)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp), modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)) {
                        Icon(Icons.Default.PlayArrow, null, tint = Color.White, modifier = Modifier.size(13.dp))
                        Text("Video", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    }
                }

                // Brand / Verified Store Badge
                if (product.isPageShop) {
                    Surface(
                        color = SalogPurple,
                        shape = RoundedCornerShape(topStart = 16.dp, bottomEnd = 12.dp),
                        modifier = Modifier.align(Alignment.TopStart)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Storefront,
                                contentDescription = null,
                                tint = Color.White,
                                modifier = Modifier.size(11.dp)
                            )
                            Text(
                                text = "PAGE SHOP",
                                color = Color.White,
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }

                // Naira Price Badge (Prominent overlay)
                Surface(
                    color = Color.White.copy(alpha = 0.94f),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.align(Alignment.BottomEnd).padding(8.dp)
                ) {
                    Text(
                        text = formattedNgnPrice,
                        color = Color(0xFF14171A),
                        fontWeight = FontWeight.ExtraBold,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp)
                    )
                }
            }

            // Info Section
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Row(verticalAlignment = Alignment.Top) {
                    Text(
                        text = product.title,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Slate900,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        lineHeight = 16.sp,
                        modifier = Modifier.weight(1f)
                    )
                    // "Not for me": this listing goes from my marketplace, and fewer like it come
                    if (onNotInterested != null && !isMine) Box {
                        Icon(
                            Icons.Default.MoreVert, contentDescription = "More",
                            tint = Slate400,
                            modifier = Modifier.size(20.dp).clip(CircleShape).clickable { menuOpen = true }.testTag("more_${product.id}")
                        )
                        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                            DropdownMenuItem(
                                text = { Text("Not interested") },
                                leadingIcon = { Icon(Icons.Outlined.VisibilityOff, null) },
                                onClick = { menuOpen = false; onNotInterested() },
                                modifier = Modifier.testTag("not_interested_${product.id}")
                            )
                        }
                    }
                }
                if (sellerTrusted) Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier.testTag("trusted_seller_${product.id}")
                ) {
                    Icon(Icons.Filled.Verified, null, tint = EmeraldGreen, modifier = Modifier.size(13.dp))
                    Text("Trusted seller", color = EmeraldGreen, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                }

                // Store & Stock Indicators
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    // A listing only stores the seller's name as it was the day it was posted
                    // (see AuthorAvatarCache's doc comment) - look up their current name instead,
                    // same live-refresh already used on the product detail screen and on posts.
                    val liveSellerName = if (product.isPageShop) com.example.ui.components.rememberAuthorName(product.pageId.orEmpty(), product.pageName ?: product.sellerName.orEmpty(), true)
                        else com.example.ui.components.rememberAuthorName(product.sellerId, product.sellerName.orEmpty())
                    if (liveSellerName.isNotBlank()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                            modifier = Modifier.weight(1f, fill = false)
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Storefront,
                                contentDescription = null,
                                tint = Slate600,
                                modifier = Modifier.size(14.dp)
                            )
                            Text(
                                text = liveSellerName,
                                fontSize = 12.5.sp,
                                color = Slate600,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }

                    // Stock indicator
                    if (product.stock in 1..5) {
                        Text(
                            text = "${product.stock} left",
                            fontSize = 10.sp,
                            color = Color(0xFFDC2626),
                            fontWeight = FontWeight.Bold
                        )
                    } else if (product.stock > 5) {
                        Text(
                            text = "In Stock",
                            fontSize = 10.sp,
                            color = EmeraldGreen,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }

                Spacer(modifier = Modifier.height(1.dp))

                // High-Visibility "Buy Now" Button
                Button(
                    onClick = onBuyNow,
                    enabled = product.stock > 0 && !isMine,
                    modifier = Modifier
                        .fillMaxWidth()
                        .textHeight(32.dp)
                        .testTag("btn_buy_now_${product.id}"),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = com.example.ui.theme.ColorTheme.primary,
                        contentColor = com.example.ui.theme.ColorTheme.onPrimary
                    ),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Bolt,
                        contentDescription = null,
                        tint = com.example.ui.theme.ColorTheme.onPrimary,
                        modifier = Modifier.size(14.dp)
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                        text = if (isMine) "Your product" else if (product.stock > 0) "Buy Now" else "Sold out",
                        color = if (product.stock > 0 && !isMine) com.example.ui.theme.ColorTheme.onPrimary else Slate600,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}

// ============================================================================
// ESCROW SUCCESS CONFIRMATION DIALOG (MODERN LIGHT & NGN ESCROW VAULT)
// ============================================================================

@Composable
private fun EscrowSuccessDialog(
    order: Order,
    onDismiss: () -> Unit,
    onTrackOrder: () -> Unit
) {
    val formattedNgnTotal = remember(order.totalNgn) {
        CurrencyUtils.formatNgn(order.totalNgn)
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = CardBg,
        titleContentColor = Slate900,
        shape = RoundedCornerShape(20.dp),
        icon = {
            Box(
                modifier = Modifier
                    .size(56.dp)
                    .clip(CircleShape)
                    .background(EmeraldGreenBg),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.VerifiedUser,
                    contentDescription = null,
                    tint = EmeraldGreen,
                    modifier = Modifier.size(32.dp)
                )
            }
        },
        title = {
            Text(
                text = "Payment Secured in Salog Buyer Protection",
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
                color = Slate900
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = "Your payment of $formattedNgnTotal is securely held in the Salog Buyer Protection. Funds are released only when you confirm safe delivery.",
                    fontSize = 13.sp,
                    color = Slate600,
                    lineHeight = 18.sp
                )

                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = Slate100,
                    border = BorderStroke(1.dp, CardBorderColor),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = "Order ID:",
                                fontSize = 11.5.sp,
                                color = Slate600
                            )
                            Text(
                                text = "#${order.id.takeLast(8).uppercase()}",
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.Bold,
                                color = SalogPurple
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = "Payment Status:",
                                fontSize = 11.5.sp,
                                color = Slate600
                            )
                            Text(
                                text = com.example.data.model.paymentStatusLabel(order.escrowStatus),
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.Bold,
                                color = EmeraldGreen
                            )
                        }

                        HorizontalDivider(
                            modifier = Modifier.padding(vertical = 4.dp),
                            color = CardBorderColor
                        )

                        Text(
                            text = "Merchant will be notified to dispatch your package. Funds remain locked until you confirm receipt.",
                            fontSize = 11.sp,
                            color = Slate600,
                            lineHeight = 15.sp
                        )
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = onTrackOrder,
                colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.testTag("btn_view_order_in_center")
            ) {
                Text("Track in Order Center", fontWeight = FontWeight.Bold, color = com.example.ui.theme.ColorTheme.onPrimary)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Continue Shopping", color = Slate600, fontWeight = FontWeight.Medium)
            }
        }
    )
}

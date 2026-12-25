package com.example.ui.orders

import com.example.util.tr
import com.example.ui.components.textHeight
import android.content.Context
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import coil.compose.AsyncImage
import com.example.data.identity.ActiveIdentityStore
import com.example.data.model.EscrowStatus
import com.example.data.model.GiglHomeAddress
import com.example.data.model.Order
import com.example.data.model.OrderStatus
import com.example.data.repository.SalogRepository
import com.example.services.OrderRealtimeManager
import com.example.ui.components.EscrowStatusBadge
import com.example.ui.components.OrderStatusBadge
import com.example.ui.theme.*
import com.example.util.sellerPayoutNgn
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrderCenterScreen(
    repository: SalogRepository,
    initialOrderToOpen: Order? = null,
    initialOrderId: String? = null,
    onBack: () -> Unit,
    onNavigateToChat: ((conversationId: String) -> Unit)? = null
) {
    BackHandler { onBack() }

    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    val buyerOrders by repository.buyerOrders.collectAsState(initial = emptyList())
    // Only needed for one thing so far: checking, before a GIGL ship dialog lets the seller
    // confirm, whether they've actually set a contact phone GIGL can reach them on (see
    // giglPhoneOk below) - the same check the server itself makes in POST /api/orders/:id/ship.
    val currentUser by repository.currentUser.collectAsState(initial = null)
    // sellerOrders is keyed to whoever is signed in - fine for the real owner (who sees their own
    // personal + every Page mixed together, as always), but an admin "acting as" a Page they
    // don't own has no personal orders of their own to speak of, so while a Page is active, this
    // must read that Page's own orders instead (see repository.pageOrders / syncOrdersFromFirestore's
    // pageId parameter), the same data whether the owner or an admin happens to be looking at it.
    val activePageId = ActiveIdentityStore.activePageId()
    val sellerOrders by remember(activePageId) {
        if (activePageId.isNullOrBlank()) repository.sellerOrders else repository.pageOrders(activePageId)
    }.collectAsState(initial = emptyList())

    var isSyncingFirestore by remember { mutableStateOf(false) }
    var syncFailed by remember { mutableStateOf(false) }   // true when the last refresh could not reach the server (weak or no network)
    val pullRefreshState = rememberPullToRefreshState()

    // Shared by the top-bar refresh icon AND the pull-down gesture below, so both trigger the exact
    // same sync + feedback instead of two slightly different copies of this logic drifting apart.
    // The round sign at the top of the list shows only for a pull: the check made by itself when the screen opens (and
    // the refresh icon) already spin the icon in the top bar, and the sign used to sit on top of "Paid to you" meanwhile.
    var pulledToRefresh by remember { mutableStateOf(false) }
    LaunchedEffect(isSyncingFirestore) { if (!isSyncingFirestore) pulledToRefresh = false }
    fun refreshOrders() {
        if (isSyncingFirestore) return
        coroutineScope.launch {
            isSyncingFirestore = true
            syncFailed = try { repository.syncOrdersFromFirestore().isFailure } catch (_: Throwable) { true }
            isSyncingFirestore = false
            Toast.makeText(context, if (syncFailed) tr("Could not reach the server. Check your internet.") else tr("Orders updated"), Toast.LENGTH_SHORT).show()
        }
    }

    var mainTab by remember { mutableStateOf("Seller") }
    var subStatusFilter by remember { mutableStateOf("All") }
    var searchQuery by remember { mutableStateOf("") }

    val statusFilters = listOf("All", "Pending", "Accepted", "Shipped", "Completed", "Disputed", "Cancelled")

    var selectedOrderForDetail by remember { mutableStateOf<Order?>(initialOrderToOpen) }
    var orderForHistoryTimeline by remember { mutableStateOf<Order?>(null) }
    var orderToShipQuick by remember { mutableStateOf<Order?>(null) }
    var orderForReview by remember { mutableStateOf<Order?>(null) }

    val currentList = if (mainTab == "Buyer") buyerOrders else sellerOrders
    val latestAlert by OrderRealtimeManager.latestAlert.collectAsState()

    // 1. Tabbatar da an sauke duk odoji daga Firestore da zaran an buɗe wannan allon
    LaunchedEffect(Unit) {
        isSyncingFirestore = true
        syncFailed = try { repository.syncOrdersFromFirestore(pageId = activePageId).isFailure } catch (_: Throwable) { true }
        if (syncFailed) {      // one more try shortly after (networks often wake up a moment later)
            kotlinx.coroutines.delay(4_000L)
            syncFailed = try { repository.syncOrdersFromFirestore(pageId = activePageId).isFailure } catch (_: Throwable) { true }
        }
        isSyncingFirestore = false
    }

    // 2. Sake duba Firestore a ɓoye idan an sauya tsakanin Buyer da Seller
    LaunchedEffect(mainTab) {
        coroutineScope.launch {
            try {
                repository.syncOrdersFromFirestore(pageId = activePageId)
            } catch (_: Throwable) {}
        }
    }

    // Auto open if initialOrderId passed - looked for among my purchases AND my shop's orders, and the screen moves to
    // the tab it belongs to (24 Dec 2026). It used to look only in the tab showing, which is the shop's on opening, so
    // a buyer tapping "Your order is on its way" landed on Store Orders with nothing opened. Opened once: closing it
    // is final (before, the next refresh of the lists opened it again).
    var initialOrderOpened by remember { mutableStateOf(false) }
    LaunchedEffect(initialOrderId, buyerOrders, sellerOrders) {
        if (initialOrderId != null && !initialOrderOpened && selectedOrderForDetail == null) {
            val asSeller = sellerOrders.find { it.id == initialOrderId || it.orderNumber == initialOrderId }
            val asBuyer = buyerOrders.find { it.id == initialOrderId || it.orderNumber == initialOrderId }
            val matched = asSeller ?: asBuyer
            if (matched != null) {
                mainTab = if (asSeller != null) "Seller" else "Buyer"
                selectedOrderForDetail = matched
                initialOrderOpened = true
            }
        }
    }

    // Filter & Search
    val filteredOrders = remember(currentList, subStatusFilter, searchQuery) {
        currentList.filter { order ->
            val matchesFilter = when (subStatusFilter) {
                "Pending" -> order.status == OrderStatus.PAID_PENDING_ACCEPTANCE || order.status == "PENDING" || order.status == "PAID"
                "Accepted" -> order.status == OrderStatus.ACCEPTED
                "Shipped" -> order.status == OrderStatus.SHIPPED
                "Completed" -> order.status == OrderStatus.COMPLETED
                "Disputed" -> order.status == OrderStatus.DISPUTED || order.escrowStatus == EscrowStatus.DISPUTED
                "Cancelled" -> order.status == OrderStatus.CANCELLED
                else -> true
            }
            val matchesSearch = if (searchQuery.isBlank()) true else {
                order.orderNumber.contains(searchQuery, ignoreCase = true) ||
                order.productTitle.contains(searchQuery, ignoreCase = true) ||
                order.sellerName.contains(searchQuery, ignoreCase = true) ||
                order.buyerName.contains(searchQuery, ignoreCase = true) ||
                order.paystackReference.contains(searchQuery, ignoreCase = true)
            }
            matchesFilter && matchesSearch
        }
    }

    // Metrics (Updated to NGN)
    // Same label, two different meanings - the raw totalNgn sum is only right for ONE of them:
    // - Buyer tab ("Held safely"): the buyer's own full payment sitting in escrow, untouched -
    //   correctly the gross totalNgn, since nothing has been split into the seller's share vs
    //   Salog's escrow fee yet.
    // - Seller tab ("Pending release"): how much the SELLER will actually receive once these
    //   orders release - exactly like completedNgn below (and SellerDashboardScreen.kt's own,
    //   identically-labelled "Pending Release" card, which already gets this right), that must
    //   exclude Salog's escrow fee or it overstates what is really about to be paid out, the same
    //   mismatch "Paid to you" had before being fixed.
    // What the seller receives is worked out in ONE place - Order.sellerPayoutNgn() (OrderMoney),
    // the app's copy of the server's own rule - so that an order shipped by GIG Logistics is counted
    // at the price of its goods only: the delivery fee of such an order pays GIG, not the seller.
    // "total - fee", which this screen used for every order, counted that delivery fee as the
    // seller's on both cards below.
    val activeInEscrowNgn = remember(currentList, mainTab) {
        currentList.filter { isHeld(it.escrowStatus) }
            .sumOf { if (mainTab == "Buyer") it.totalNgn else it.sellerPayoutNgn() }
    }
    // "Paid to you" / "Paid to sellers" must mean money that actually reached the seller's wallet -
    // not the buyer's full payment. totalNgn also includes Salog's own escrow fee (the server's
    // releaseOrder() in functions/index.js keeps that fee and only ever credits totalNgn -
    // escrowFeeNgn to vendor_wallets/{sellerId}.availableBalance/totalEarned - see the identical
    // "payout = totalNgn - escrowFeeNgn" line there and in resolve-dispute). Summing the raw
    // totalNgn here made this card overstate every seller's lifetime earnings by the sum of every
    // escrow fee they were ever charged, with no way to tell from the screen alone.
    // (The server's rule has since gained a second part - an order shipped by GIG Logistics is
    // credited the price of its goods only - so the amount now comes from Order.sellerPayoutNgn(),
    // as above, rather than from "total - fee" written out here.)
    val completedNgn = remember(currentList) {
        currentList.filter { it.escrowStatus == EscrowStatus.RELEASED }.sumOf { it.sellerPayoutNgn() }
    }
    val disputedCount = remember(currentList) {
        currentList.count { it.status == OrderStatus.DISPUTED || it.escrowStatus == EscrowStatus.DISPUTED }
    }

    Box(modifier = Modifier.fillMaxSize().background(SalogBackground)) {
        Column(modifier = Modifier.fillMaxSize()) {
            // 1. Top Bar with Firestore Live Sync Status
            Surface(
                color = SalogSurface,
                modifier = Modifier.fillMaxWidth().statusBarsPadding()
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        modifier = Modifier.weight(1f, fill = false),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        IconButton(onClick = onBack) {
                            Icon(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = SalogTextPrimary)
                        }
                        Column {
                            Text(text = tr("Orders"), color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                            Text(text = tr("Protected by Salog Buyer Protection"), color = SalogTextSecondary, fontSize = 11.sp)
                        }
                    }

                    // Refresh (spins while the orders are being updated). Also reachable by pulling
                    // the list down - this icon stays too, for anyone who doesn't know that gesture.
                    IconButton(onClick = { refreshOrders() }) {
                        if (isSyncingFirestore) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = com.example.ui.theme.ColorTheme.brand)
                        } else {
                            Icon(imageVector = Icons.Default.Refresh, contentDescription = tr("Refresh orders"), tint = SalogTextSecondary)
                        }
                    }
                }
            }

            if (syncFailed && !isSyncingFirestore) {
                Text(
                    text = tr("Could not load the latest orders. Check your internet, then tap the refresh icon. Orders shown may be out of date."),
                    color = Color(0xFF92400E),
                    fontSize = 12.sp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color(0xFFFEF3C7))
                        .padding(horizontal = 14.dp, vertical = 8.dp)
                )
            }

            // Real-Time In-App Alert Banner
            AnimatedVisibility(
                visible = latestAlert != null,
                enter = fadeIn() + expandVertically(),
                exit = fadeOut() + shrinkVertically()
            ) {
                latestAlert?.let { alert ->
                    val alertBorderColor = when (alert.status) {
                        OrderStatus.SHIPPED -> Color(0xFF3B82F6)
                        OrderStatus.COMPLETED -> Color(0xFF10B981)
                        OrderStatus.DISPUTED -> Color(0xFFEF4444)
                        OrderStatus.CANCELLED -> Color(0xFFEF4444)
                        else -> SalogPurplePrimary
                    }

                    Surface(
                        color = alertBorderColor.copy(alpha = 0.16f),
                        border = androidx.compose.foundation.BorderStroke(1.dp, alertBorderColor.copy(alpha = 0.6f)),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 4.dp)
                    ) {
                        Row(
                            modifier = Modifier.padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(imageVector = Icons.Default.NotificationsActive, contentDescription = null, tint = alertBorderColor, modifier = Modifier.size(20.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = com.example.util.ServerWords.title(alert.title), color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
                                Text(text = com.example.util.ServerWords.text(alert.title, alert.message), color = SalogTextSecondary, fontSize = 11.sp, maxLines = 1)
                            }
                            Button(
                                onClick = {
                                    val matched = currentList.find { it.id == alert.orderId || it.orderNumber == alert.orderNumber }
                                    if (matched != null) selectedOrderForDetail = matched
                                    OrderRealtimeManager.dismissAlert()
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = alertBorderColor),
                                shape = RoundedCornerShape(6.dp),
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                modifier = Modifier.textHeight(28.dp)
                            ) {
                                Text(tr("View"), fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.White)
                            }
                            IconButton(onClick = { OrderRealtimeManager.dismissAlert() }, modifier = Modifier.size(22.dp)) {
                                Icon(imageVector = Icons.Default.Close, contentDescription = tr("Dismiss"), tint = SalogTextSecondary, modifier = Modifier.size(15.dp))
                            }
                        }
                    }
                }
            }

            // 2. Buyer vs Seller Dual Mode Switcher
            // Each tab's little picture shows only when picture and words fit on one line in half the screen
            // (less a tab's own 16dp each side); otherwise the words alone, so "My Purchases (2)" never breaks over
            // three lines on a small phone or with big letters. Measured here, before the tabs, because a tab asks
            // its contents for their natural sizes - a BoxWithConstraints there crashes, a custom layout looped.
            val tabTextMeasurer = androidx.compose.ui.text.rememberTextMeasurer()
            val tabDensity = androidx.compose.ui.platform.LocalDensity.current
            val tabRoomDp = androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp / 2f - 32f
            fun tabFitsWithIcon(label: String): Boolean {
                val width = tabTextMeasurer.measure(label, androidx.compose.ui.text.TextStyle(fontSize = 13.5.sp, fontWeight = FontWeight.Bold)).size.width
                return with(tabDensity) { width.toDp().value } + 22f <= tabRoomDp
            }
            // both tabs alike: the pictures show only when both fit
            val tabIcons = tabFitsWithIcon(tr("My Purchases (${buyerOrders.size})")) && tabFitsWithIcon(tr("Store Orders (${sellerOrders.size})"))
            TabRow(
                selectedTabIndex = if (mainTab == "Buyer") 0 else 1,
                containerColor = SalogBackground,
                contentColor = com.example.ui.theme.ColorTheme.brand,
                indicator = { tabPositions ->
                    TabRowDefaults.SecondaryIndicator(
                        modifier = Modifier.tabIndicatorOffset(tabPositions[if (mainTab == "Buyer") 0 else 1]),
                        color = com.example.ui.theme.ColorTheme.brand
                    )
                }
            ) {
                Tab(
                    selected = mainTab == "Buyer",
                    onClick = { mainTab = "Buyer" },
                    text = {
                        val label = "My Purchases (${buyerOrders.size})"
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (tabIcons) Icon(imageVector = Icons.Default.ShoppingBag, contentDescription = null, modifier = Modifier.size(16.dp))
                            Text(
                                text = tr(label),
                                color = if (mainTab == "Buyer") com.example.ui.theme.ColorTheme.brand else SalogTextSecondary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 13.5.sp,
                                lineHeight = 17.sp,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center
                            )
                        }
                    }
                )
                Tab(
                    selected = mainTab == "Seller",
                    onClick = { mainTab = "Seller" },
                    text = {
                        val label = "Store Orders (${sellerOrders.size})"
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (tabIcons) Icon(imageVector = Icons.Default.Storefront, contentDescription = null, modifier = Modifier.size(16.dp))
                            Text(
                                text = tr(label),
                                color = if (mainTab == "Seller") com.example.ui.theme.ColorTheme.brand else SalogTextSecondary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 13.5.sp,
                                lineHeight = 17.sp,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center
                            )
                        }
                    }
                )
            }

            PullToRefreshBox(
                isRefreshing = isSyncingFirestore && pulledToRefresh,
                onRefresh = { pulledToRefresh = true; refreshOrders() },
                state = pullRefreshState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                indicator = {
                    PullToRefreshDefaults.Indicator(
                        state = pullRefreshState,
                        isRefreshing = isSyncingFirestore && pulledToRefresh,
                        modifier = Modifier.align(Alignment.TopCenter),
                        containerColor = SalogSurface,
                        color = com.example.ui.theme.ColorTheme.brand
                    )
                }
            ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                // 3. Summary (NGN)
                item {
                    Card(
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = SalogSurface),
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp)
                    ) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            Text(
                                text = if (mainTab == "Buyer") tr("Your payments") else tr("Your sales"),
                                color = SalogTextSecondary,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 12.sp
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
                                SummaryStat(
                                    label = if (mainTab == "Buyer") "Held safely" else "Pending release",
                                    value = formatNaira(activeInEscrowNgn),
                                    valueColor = SalogTextPrimary,
                                    modifier = Modifier.weight(1.25f)
                                )
                                SummaryStat(
                                    label = if (mainTab == "Buyer") "Paid to sellers" else "Paid to you",
                                    value = formatNaira(completedNgn),
                                    valueColor = SalogGreen,
                                    modifier = Modifier.weight(1.25f)
                                )
                                SummaryStat(
                                    label = "Disputes",
                                    value = "$disputedCount",
                                    valueColor = if (disputedCount > 0) Color(0xFFDC2626) else SalogTextPrimary,
                                    modifier = Modifier.weight(0.8f)
                                )
                            }
                        }
                    }
                }

                // 4. Search Bar
                item {
                    OutlinedTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp)
                            .testTag("order_search_input"),
                        placeholder = { Text(tr("Search by Order #, Product, Seller..."), fontSize = 12.5.sp, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) },
                        leadingIcon = {
                            Icon(imageVector = Icons.Default.Search, contentDescription = null, tint = SalogPurpleLight, modifier = Modifier.size(18.dp))
                        },
                        trailingIcon = {
                            if (searchQuery.isNotEmpty()) {
                                IconButton(onClick = { searchQuery = "" }, modifier = Modifier.size(24.dp)) {
                                    Icon(imageVector = Icons.Default.Clear, contentDescription = tr("Clear"), tint = SalogTextSecondary, modifier = Modifier.size(16.dp))
                                }
                            }
                        },
                        singleLine = true,
                        shape = RoundedCornerShape(12.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = com.example.ui.theme.ColorTheme.brand,
                            unfocusedBorderColor = SalogSurfaceBorder,
                            focusedContainerColor = SalogSurface,
                            unfocusedContainerColor = SalogSurface
                        )
                    )
                }

                // 5. Status Filter Pills
                item {
                    LazyRow(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        items(statusFilters) { filter ->
                            val isSelected = subStatusFilter == filter
                            val count = when (filter) {
                                "All" -> currentList.size
                                "Pending" -> currentList.count { it.status == OrderStatus.PAID_PENDING_ACCEPTANCE || it.status == "PENDING" || it.status == "PAID" }
                                "Accepted" -> currentList.count { it.status == OrderStatus.ACCEPTED }
                                "Shipped" -> currentList.count { it.status == OrderStatus.SHIPPED }
                                "Completed" -> currentList.count { it.status == OrderStatus.COMPLETED }
                                "Disputed" -> currentList.count { it.status == OrderStatus.DISPUTED || it.escrowStatus == EscrowStatus.DISPUTED }
                                "Cancelled" -> currentList.count { it.status == OrderStatus.CANCELLED }
                                else -> 0
                            }

                            FilterChip(
                                selected = isSelected,
                                onClick = { subStatusFilter = filter },
                                label = {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(text = tr(filter), fontSize = 12.sp, fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal)
                                        Surface(
                                            shape = CircleShape,
                                            color = if (isSelected) Color.White.copy(alpha = 0.25f) else SalogSurfaceBorder
                                        ) {
                                            Text(
                                                text = "$count",
                                                fontSize = 9.5.sp,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp)
                                            )
                                        }
                                    }
                                },
                                shape = RoundedCornerShape(10.dp),
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = com.example.ui.theme.ColorTheme.primary,
                                    selectedLabelColor = com.example.ui.theme.ColorTheme.onPrimary,
                                    containerColor = SalogSurface,
                                    labelColor = SalogTextSecondary
                                ),
                                border = FilterChipDefaults.filterChipBorder(
                                    borderColor = if (isSelected) com.example.ui.theme.ColorTheme.brand else SalogSurfaceBorder,
                                    enabled = true,
                                    selected = isSelected
                                )
                            )
                        }
                    }
                }

                // 6. Order List
                if (filteredOrders.isEmpty()) {
                    item {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 48.dp, horizontal = 24.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Box(
                                    modifier = Modifier
                                        .size(60.dp)
                                        .clip(CircleShape)
                                        .background(SalogSurfaceVariant),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.AutoMirrored.Filled.ReceiptLong,
                                        contentDescription = null,
                                        tint = SalogTextMuted,
                                        modifier = Modifier.size(32.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.height(14.dp))
                                Text(
                                    text = if (searchQuery.isNotEmpty()) tr("No matching orders found") else tr("No ${tr(subStatusFilter)} orders"),
                                    color = SalogTextPrimary,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp
                                )
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = if (searchQuery.isNotEmpty()) tr("Try changing your search terms") else tr("Your buyer protected orders will appear here"),
                                    color = SalogTextSecondary,
                                    fontSize = 12.sp
                                )
                            }
                        }
                    }
                } else {
                    items(filteredOrders.distinctBy { it.id }, key = { it.id }) { order ->
                        EnhancedOrderManagementCard(
                            order = order,
                            isSellerView = mainTab == "Seller",
                            onOpenDetail = { selectedOrderForDetail = order },
                            onConfirmDelivery = {
                                coroutineScope.launch {
                                    val actionOk = repository.buyerConfirmDelivery(order) { }
                                    Toast.makeText(context, if (actionOk) tr("Payment released to seller") else tr("Could not confirm delivery. Check your connection and try again."), Toast.LENGTH_SHORT).show()
                                }
                            },
                            onAcceptOrder = {
                                if (order.isMultiItem) {
                                    orderForReview = order
                                } else {
                                    coroutineScope.launch {
                                        val actionOk = repository.sellerAcceptOrder(order)
                                        Toast.makeText(context, if (actionOk) tr("Order accepted. You can ship it now.") else tr("Could not accept the order. ${repository.lastActionError}"), Toast.LENGTH_SHORT).show()
                                    }
                                }
                            },
                            onShipOrder = { orderToShipQuick = order },
                            onOpenHistory = { orderForHistoryTimeline = order }
                        )
                    }
                }
            }
            }
        }
    }

    // Modal: Review items before accepting a multi-item (cart) order, directly from the list
    orderForReview?.let { targetOrder ->
        ReviewOrderBeforeAcceptDialog(
            order = targetOrder,
            repository = repository,
            onDismiss = { orderForReview = null },
            onDone = { ok ->
                orderForReview = null
                Toast.makeText(context, if (ok) tr("Order updated") else tr("Could not update the order. ${repository.lastActionError}"), Toast.LENGTH_SHORT).show()
            }
        )
    }

    // Modal: Quick Ship Dialog directly from list
    orderToShipQuick?.let { targetOrder ->
        var quickCarrier by remember { mutableStateOf("") }
        // Must start EMPTY - see the identical fix and comment on OrderTransactionDetailModal.kt's
        // own trackingInput. A random SAL-NGN-###### here let "Confirm Ship" be tapped with zero
        // real tracking info typed in, and the buyer would see that fake code as if it were real.
        var quickTracking by remember { mutableStateOf("") }
        var isShipping by remember { mutableStateOf(false) }
        // A GIGL order has no manual tracking/carrier form at all - the server books a real GIG
        // Logistics shipment itself and picks the real waybill/carrier (see sellerShipOrder's own
        // doc comment in SalogRepository.kt).
        val isGigl = targetOrder.shipViaGigLogistics
        // The server refuses to book a real GIGL shipment without a sender phone number (see
        // POST /api/orders/:id/ship in index.js) - it reads giglContactPhone fresh off the
        // seller's own profile, falling back to the HOME pickup address's own saved phone only
        // when THIS order's pickup mode is HOME. Checked here too, proactively, so a seller who
        // never set one finds out from a clear in-dialog message instead of tapping Confirm,
        // waiting on a network round-trip, and landing on a toast with only room for half a
        // sentence - exactly the kind of silent dead-end this whole GIGL pass has been fixing.
        val giglPhoneOk = currentUser?.giglContactPhone.orEmpty().isNotBlank() ||
            (targetOrder.sellerGiglPickupMode == "HOME" &&
                GiglHomeAddress.parse(currentUser?.giglHomeAddressJson.orEmpty()).phone.isNotBlank())

        Dialog(onDismissRequest = { if (!isShipping) orderToShipQuick = null }) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = SalogSurface)) {
                Column(modifier = Modifier.verticalScroll(rememberScrollState()).padding(18.dp)) {
                    Text(text = tr("Dispatch & Ship Order"), color = com.example.ui.theme.ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    Text(text = "#${targetOrder.orderNumber} - ${targetOrder.productTitle}", color = Color(0xFF64748B), fontSize = 12.sp)
                    Spacer(modifier = Modifier.height(12.dp))
                    if (isGigl && !giglPhoneOk) {
                        Text(
                            text = tr("Add a courier contact phone number before you can ship with our logistics partner - it's how the courier's rider or branch staff reach you about this delivery. Go to Seller Dashboard -> Wallet -> Courier Contact Phone to set it, then come back and confirm."),
                            color = Color(0xFFB91C1C),
                            fontSize = 12.5.sp,
                            lineHeight = 17.sp
                        )
                    } else if (isGigl) {
                        // Mode-specific, not a one-size-fits-all line - see the matching comment in
                        // OrderTransactionDetailModal.kt's own copy of this dialog for the full reasoning.
                        val giglMessage = when {
                            targetOrder.sellerGiglPickupMode == "HOME" ->
                                "This order ships with our logistics partner. Confirming will book a real pickup now - a courier rider will come collect the package from your registered home address."
                            targetOrder.sellerGiglStationName.isNotBlank() -> {
                                val place = if (targetOrder.sellerGiglStateName.isNotBlank())
                                    "${targetOrder.sellerGiglStationName}, ${targetOrder.sellerGiglStateName}"
                                else targetOrder.sellerGiglStationName
                                "This order ships with our logistics partner from your $place branch. Confirming will book the real shipment now and generate a waybill - take the package there to complete the drop-off."
                            }
                            else ->
                                "This order ships with our logistics partner. Confirming will book a real pickup automatically - no tracking number needed."
                        }
                        Text(text = tr(giglMessage), color = Color(0xFF475569), fontSize = 12.5.sp, lineHeight = 17.sp)
                    } else {
                        OutlinedTextField(
                            value = quickCarrier,
                            onValueChange = { quickCarrier = it },
                            label = { Text(tr("Logistics Carrier")) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedTextField(
                            value = quickTracking,
                            onValueChange = { quickTracking = it },
                            label = { Text(tr("Tracking Number")) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    Spacer(modifier = Modifier.height(16.dp))
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(onClick = { orderToShipQuick = null }, enabled = !isShipping, modifier = Modifier.weight(1f)) {
                            Text(tr("Cancel"), color = Color(0xFF475569))
                        }
                        Button(
                            onClick = {
                                if (isShipping) return@Button
                                if (isGigl && !giglPhoneOk) return@Button
                                if (isGigl || (quickCarrier.isNotBlank() && quickTracking.isNotBlank())) {
                                    isShipping = true
                                    coroutineScope.launch {
                                        val actionOk = repository.sellerShipOrder(targetOrder, quickTracking.trim(), quickCarrier.trim())
                                        isShipping = false
                                        orderToShipQuick = null
                                        Toast.makeText(context, if (actionOk) tr("Order marked as Shipped! Buyer notified.") else tr("Could not mark as shipped. ${repository.lastActionError}"), Toast.LENGTH_SHORT).show()
                                    }
                                }
                            },
                            enabled = !isShipping && (!isGigl || giglPhoneOk),
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                        ) {
                            Text(if (isShipping) tr("Please wait...") else tr("Confirm Ship"), color = com.example.ui.theme.ColorTheme.onPrimary, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
    }

    // Modal: Full Order Transaction & Escrow Detail
    selectedOrderForDetail?.let { targetOrder ->
        OrderTransactionDetailModal(
            order = targetOrder,
            isSellerView = mainTab == "Seller",
            repository = repository,
            onDismiss = { selectedOrderForDetail = null },
            onNavigateToChat = onNavigateToChat
        )
    }

    // Modal: Firestore Order History & Audit Timeline
    orderForHistoryTimeline?.let { targetOrder ->
        OrderHistoryTimelineDialog(
            order = targetOrder,
            repository = repository,
            onDismiss = { orderForHistoryTimeline = null }
        )
    }

}

@Composable
fun EnhancedOrderManagementCard(
    order: Order,
    isSellerView: Boolean,
    onOpenDetail: () -> Unit,
    onConfirmDelivery: () -> Unit,
    onAcceptOrder: () -> Unit,
    onShipOrder: () -> Unit,
    onOpenHistory: () -> Unit
) {
    val displayAmount = order.totalNgn
    val isPending = order.status == OrderStatus.PAID_PENDING_ACCEPTANCE || order.status == "PENDING" || order.status == "PAID"
    val canConfirm = !isSellerView && order.status == OrderStatus.SHIPPED
    val canAccept = isSellerView && isPending
    val canShip = isSellerView && order.status == OrderStatus.ACCEPTED
    val hasPrimary = canConfirm || canAccept || canShip
    val finished = order.status == OrderStatus.COMPLETED || order.status == OrderStatus.CANCELLED

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp)
            .clickable { onOpenDetail() }
            .testTag("order_card_${order.id}"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = SalogSurface)) {
        Column(modifier = Modifier.padding(14.dp)) {
            // Order number (short) + one clear status
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = tr("Order #${order.orderNumber.takeLast(8)}"),
                    color = SalogTextMuted,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                    fontFamily = FontFamily.Monospace,
                    maxLines = 1
                )
                StatusPill(order.status)
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Product, who, and the amount
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(60.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(SalogSurfaceVariant)
                        .border(1.dp, SalogSurfaceBorder, RoundedCornerShape(12.dp)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(imageVector = Icons.Default.Image, contentDescription = null, tint = SalogTextMuted, modifier = Modifier.size(22.dp))
                    if (order.productImage.isNotBlank()) {
                        AsyncImage(
                            model = com.example.util.Base64ImageHelper.resolveImageModel(
                                com.example.util.Base64ImageHelper.parseMediaUrls(order.productImage).firstOrNull() ?: order.productImage, 200
                            ),
                            contentDescription = order.productTitle,
                            modifier = Modifier.fillMaxSize(),
                            contentScale = ContentScale.Crop
                        )
                    }
                }

                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = order.productTitle,
                        color = SalogTextPrimary,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 15.sp,
                        maxLines = 1,
                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = (if (isSellerView) tr("Buyer: ") else tr("Seller: ")) + (if (isSellerView) order.buyerName else order.sellerName),
                        color = SalogTextSecondary,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
                    )
                    // Seller looking at their own orders: which of their identities made this
                    // sale isn't visible anywhere else on this card (the line above shows the
                    // BUYER in seller view, never order.sellerName), so without this tag a sale
                    // made "as a Page" is indistinguishable from one made personally.
                    if (isSellerView && order.isPageShop) {
                        Spacer(modifier = Modifier.height(2.dp))
                        com.example.ui.components.PageAttributionTag(pageName = order.pageName.orEmpty())
                    }
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(text = tr("Qty ${order.quantity} · ${timeAgoShort(order.createdAt)}"), color = SalogTextMuted, fontSize = 11.5.sp)
                }

                Text(
                    text = formatNaira(displayAmount),
                    color = SalogTextPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                    maxLines = 1
                )
            }

            // Progress (hidden once the order is finished: the status says it all)
            if (!finished) {
                Spacer(modifier = Modifier.height(14.dp))
                CardMiniStepper(status = order.status, escrowStatus = order.escrowStatus)
            }

            Spacer(modifier = Modifier.height(12.dp))
            HorizontalDivider(color = SalogSurfaceBorder.copy(alpha = 0.6f))
            Spacer(modifier = Modifier.height(10.dp))

            // Plain-language payment state
            val (payText, payColor) = paymentLine(order.escrowStatus, isSellerView)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(imageVector = Icons.Default.Shield, contentDescription = null, tint = payColor, modifier = Modifier.size(15.dp))
                Text(text = tr(payText), color = payColor, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Actions: one clear main button, the rest quiet
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                // A quiet, icon-only button: the full audit trail is a rarely-needed diagnostic, not
                // something that deserves equal weight with "Details" and the main action next to it.
                OutlinedButton(
                    onClick = onOpenHistory,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = SalogTextSecondary),
                    border = androidx.compose.foundation.BorderStroke(1.dp, SalogSurfaceBorder),
                    contentPadding = PaddingValues(0.dp),
                    modifier = Modifier.size(38.dp)
                ) {
                    Icon(imageVector = Icons.Default.History, contentDescription = tr("Order history"), modifier = Modifier.size(16.dp))
                }
                OutlinedButton(
                    onClick = onOpenDetail,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = SalogTextPrimary),
                    border = androidx.compose.foundation.BorderStroke(1.dp, SalogSurfaceBorder),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    modifier = Modifier.textHeight(38.dp).weight(1f)
                ) {
                    Text(text = tr("Details"), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                }
                if (hasPrimary) {
                    val label = when {
                        canConfirm -> "Confirm delivery"
                        canAccept -> "Accept"
                        else -> "Ship"
                    }
                    Button(
                        onClick = when {
                            canConfirm -> onConfirmDelivery
                            canAccept -> onAcceptOrder
                            else -> onShipOrder
                        },
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (canConfirm) SalogGreen else com.example.ui.theme.ColorTheme.primary,
                            contentColor = if (canConfirm) Color.White else com.example.ui.theme.ColorTheme.onPrimary
                        ),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier.textHeight(38.dp).weight(1.5f)
                    ) {
                        Text(text = tr(label), fontSize = 12.5.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                    }
                }
            }
        }
    }
}

// ------------------------------------------------------------------ small pieces

private fun isHeld(escrowStatus: String) = escrowStatus == EscrowStatus.LOCKED || escrowStatus == EscrowStatus.HELD

private fun formatNaira(v: Double): String =
    if (v % 1.0 == 0.0) String.format(java.util.Locale.US, "₦%,.0f", v) else String.format(java.util.Locale.US, "₦%,.2f", v)

private fun timeAgoShort(ms: Long): String {
    val d = System.currentTimeMillis() - ms
    val m = d / 60_000
    return when {
        m < 1 -> tr("just now")
        m < 60 -> tr("${m}m ago")
        m < 60 * 24 -> tr("${m / 60}h ago")
        m < 60 * 24 * 7 -> tr("${m / (60 * 24)}d ago")
        else -> java.text.SimpleDateFormat("d MMM yyyy", java.util.Locale.getDefault()).format(java.util.Date(ms))
    }
}

/** Plain words for where the money is (never technical terms). */
private fun paymentLine(escrowStatus: String, isSellerView: Boolean): Pair<String, Color> = when {
    isHeld(escrowStatus) -> (if (isSellerView) "Buyer's payment is held safely" else "Your payment is held safely until delivery") to Color(0xFF475569)
    escrowStatus == EscrowStatus.RELEASED -> (if (isSellerView) "Paid to your wallet" else "Seller has been paid") to Color(0xFF15803D)
    escrowStatus == "REFUND_PENDING" -> "Refund in progress" to Color(0xFFB45309)
    escrowStatus == EscrowStatus.REFUNDED -> (if (isSellerView) "Refunded to the buyer" else "Refunded to you") to Color(0xFF475569)
    escrowStatus == EscrowStatus.DISPUTED -> "On hold while Salog reviews" to Color(0xFFB91C1C)
    else -> "Payment status updating" to Color(0xFF475569)
}

@Composable
private fun StatusPill(status: String) {
    val (label, fg) = when (status) {
        OrderStatus.PAID_PENDING_ACCEPTANCE, "PENDING", "PAID" -> "Awaiting seller" to Color(0xFFB45309)
        OrderStatus.ACCEPTED -> "Accepted" to Color(0xFF1D4ED8)
        OrderStatus.SHIPPED -> "Shipped" to Color(0xFF1D4ED8)
        OrderStatus.COMPLETED -> "Completed" to Color(0xFF15803D)
        OrderStatus.DISPUTED -> "In dispute" to Color(0xFFB91C1C)
        OrderStatus.CANCELLED -> "Cancelled" to Color(0xFF64748B)
        else -> status.lowercase().replaceFirstChar { it.uppercase() } to Color(0xFF64748B)
    }
    Surface(shape = RoundedCornerShape(50), color = fg.copy(alpha = 0.12f)) {
        Text(
            text = tr(label),
            color = fg,
            fontSize = 11.5.sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
        )
    }
}

@Composable
private fun SummaryStat(label: String, value: String, valueColor: Color, modifier: Modifier = Modifier) {
    Column(modifier = modifier) {
        // a big amount steps down in size instead of being cut; a label may take two lines (it lost its second word)
        com.example.ui.components.FitText(text = value, color = valueColor, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Spacer(modifier = Modifier.height(2.dp))
        Text(text = tr(label), color = SalogTextSecondary, fontSize = 11.5.sp, lineHeight = 14.sp, maxLines = 2)
    }
}

/** Four clear steps with room to breathe: Paid, Accepted, Shipped, Delivered. */
@Composable
fun CardMiniStepper(status: String, escrowStatus: String) {
    val stepIndex = when (status) {
        OrderStatus.PAID_PENDING_ACCEPTANCE, "PENDING", "PAID" -> 0
        OrderStatus.ACCEPTED -> 1
        OrderStatus.SHIPPED -> 2
        OrderStatus.COMPLETED -> 3
        OrderStatus.DISPUTED -> 2
        else -> 0
    }
    val labels = listOf("Paid", "Accepted", "Shipped", "Delivered")
    val disputed = status == OrderStatus.DISPUTED
    val line = SalogSurfaceBorder

    Row(modifier = Modifier.fillMaxWidth()) {
        labels.forEachIndexed { idx, label ->
            val done = idx <= stepIndex
            val dot = if (disputed && idx == stepIndex) Color(0xFFEF4444) else SalogGreen
            Column(modifier = Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Box(modifier = Modifier.weight(1f).height(2.dp).background(if (idx == 0) Color.Transparent else if (idx <= stepIndex) SalogGreen else line))
                    Box(
                        modifier = Modifier
                            .size(18.dp)
                            .clip(CircleShape)
                            .background(if (done) dot else Color.Transparent)
                            .border(if (done) 0.dp else 2.dp, line, CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        if (done) Icon(imageVector = Icons.Default.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(12.dp))
                    }
                    Box(modifier = Modifier.weight(1f).height(2.dp).background(if (idx == labels.lastIndex) Color.Transparent else if (idx < stepIndex) SalogGreen else line))
                }
                Spacer(modifier = Modifier.height(5.dp))
                Text(
                    text = tr(label),
                    color = if (done) SalogTextPrimary else SalogTextMuted,
                    fontSize = 11.sp,
                    fontWeight = if (idx == stepIndex) FontWeight.Bold else FontWeight.Normal,
                    maxLines = 1
                )
            }
        }
    }
}

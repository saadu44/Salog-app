package com.example.ui.marketplace

import com.example.util.tr
import com.example.util.trIn
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import coil.compose.AsyncImage
import com.example.data.identity.ActiveIdentityStore
import com.example.data.model.*
import com.example.data.pages.PageService
import com.example.data.repository.SalogRepository
import com.example.ui.components.OrderStatusBadge
import com.example.ui.components.PageAttributionTag
import com.example.ui.components.ReauthPasswordDialog
import com.example.ui.theme.*
import com.example.util.CurrencyUtils
import com.example.util.OwnershipUtils
import com.example.util.sellerPayoutNgn
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class NigerianBankInfo(
    val name: String,
    val code: String
)

val NIGERIAN_BANK_LIST = listOf(
    NigerianBankInfo("OPay (PayCom)", "999992"),
    NigerianBankInfo("PalmPay", "999991"),
    NigerianBankInfo("Kuda Microfinance Bank", "50211"),
    NigerianBankInfo("Moniepoint MFB", "50515"),
    NigerianBankInfo("Access Bank", "044"),
    NigerianBankInfo("Guaranty Trust Bank (GTBank)", "058"),
    NigerianBankInfo("Zenith Bank", "057"),
    NigerianBankInfo("First Bank of Nigeria", "011"),
    NigerianBankInfo("United Bank for Africa (UBA)", "033"),
    NigerianBankInfo("Fidelity Bank", "070"),
    NigerianBankInfo("Stanbic IBTC Bank", "221"),
    NigerianBankInfo("Union Bank of Nigeria", "032"),
    NigerianBankInfo("Sterling Bank", "232"),
    NigerianBankInfo("Wema Bank / ALAT", "035"),
    NigerianBankInfo("Jaiz Bank", "301"),
    NigerianBankInfo("TAJ Bank", "302"),
    NigerianBankInfo("Polaris Bank", "076"),
    NigerianBankInfo("FCMB", "214")
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SellerDashboardScreen(
    repository: SalogRepository,
    backendBaseUrl: String = com.example.data.network.BackendConfig.BASE_URL,
    onBack: () -> Unit,
    onOpenOrderDetails: (Order) -> Unit,
    /** true = the Wallet page (balance, bank account, withdrawals); false = the shop (items, orders, videos). */
    walletMode: Boolean = false
) {
    BackHandler { onBack() }

    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()
    val currentUser by repository.currentUser.collectAsState(initial = null)
    val authUid = remember(currentUser) {
        OwnershipUtils.resolveCurrentUid(currentUser)
    }

    // While "acting as" a Page, the Products and Orders tabs below must show that Page's own shop
    // (getProductsByPageShop/pageOrders), not the real person's personal shop - this matters for
    // an admin especially, since they likely have no personal shop of their own to fall back to.
    // Wallet itself (vendorWallet/payoutRequests/authUid just below) is deliberately left alone:
    // this screen's walletMode=true path is only ever reached by the real owner (see MainApp.kt's
    // actingAsOwnPage), and the one real wallet is never split per Page, so it must always show
    // the owner's full picture regardless of which identity they happen to be acting as right now.
    val activePageId = ActiveIdentityStore.activePageId()
    val sellerProducts by remember(activePageId, authUid) {
        if (activePageId.isNullOrBlank()) repository.getProductsByPersonalShop(authUid) else repository.getProductsByPageShop(activePageId)
    }.collectAsState(initial = emptyList())
    // Every listing of this shop, however old (the phone otherwise holds only the newest few hundred).
    LaunchedEffect(activePageId, authUid) {
        if (!activePageId.isNullOrBlank()) repository.refreshShopListings(null, activePageId)
        else if (authUid.isNotBlank()) repository.refreshShopListings(authUid, null)
    }
    // Which of this shop's listings wait for the admin, or were turned down (a new seller's first
    // listings are looked at before buyers see them). Asked again whenever the list changes - a save.
    val reviewStates by produceState(emptyMap<String, String>(), activePageId, authUid, sellerProducts) {
        value = repository.myListingReviewStates(activePageId) ?: value
    }
    val sellerOrders by repository.sellerOrders.collectAsState(initial = emptyList())
    // Only for the Orders TAB's own list/count (below) - kept separate from sellerOrders above so
    // the Wallet numbers (pendingBalance/activeOrdersCount, right after this) stay the owner's full,
    // un-scoped total no matter which identity is active, matching availableBalance (the server's
    // single real wallet, likewise never scoped to one Page).
    val shopOrders by remember(activePageId) {
        if (activePageId.isNullOrBlank()) repository.sellerOrders else repository.pageOrders(activePageId)
    }.collectAsState(initial = emptyList())
    LaunchedEffect(activePageId) {
        try { repository.syncOrdersFromFirestore(pageId = activePageId) } catch (_: Throwable) {}
    }
    val vendorWallet by repository.getVendorWallet(authUid).collectAsState(initial = null)
    val payoutRequests by repository.getPayoutRequestsForSeller(authUid).collectAsState(initial = emptyList())

    var selectedTab by rememberSaveable { mutableStateOf(if (walletMode) "Wallet & Payout" else "Products") }
    var showAddProductDialog by remember { mutableStateOf(false) }
    var productSubmitError by remember { mutableStateOf<String?>(null) }
    var productToEdit by remember { mutableStateOf<Product?>(null) }
    var showInstantPayoutDialog by remember { mutableStateOf(false) }
    // The fee kept from a withdrawal is the admin's, read from the server; the app has no number of
    // its own for it. The withdraw dialog below waits for it (FeeConfig.payoutFeesKnown).
    LaunchedEffect(Unit) { com.example.data.payment.FeeConfig.awaitPayoutFees() }
    var showEditBankDialog by remember { mutableStateOf(false) }
    var showEditGiglStationDialog by remember { mutableStateOf(false) }
    var showEditGiglHomeAddressDialog by remember { mutableStateOf(false) }
    var showEditGiglContactPhoneDialog by remember { mutableStateOf(false) }
    var productToDelete by remember { mutableStateOf<Product?>(null) }
    var isSavingProduct by remember { mutableStateOf(false) }
    var actionMessage by remember { mutableStateOf<String?>(null) }

    // The server never stores a "pending" total, so it is worked out from the orders that are still waiting for delivery.
    // Each order counts for what the server will credit when it is released (Order.sellerPayoutNgn(),
    // the app's copy of the server's rule): for an order shipped by GIG Logistics that is the price
    // of the goods only - "total - fee", used here before, also counted its delivery fee, which pays GIG.
    val pendingBalance = sellerOrders.filter { it.status in listOf(OrderStatus.PAID, OrderStatus.PAID_PENDING_ACCEPTANCE, OrderStatus.ACCEPTED, OrderStatus.SHIPPED) }.sumOf { it.sellerPayoutNgn() }
    // Never guess the withdrawable balance from orders (it ignores past withdrawals and fees): only the server wallet counts.
    val availableBalance = vendorWallet?.availableBalance ?: 0.0
    val activeOrdersCount = remember(sellerOrders) {
        sellerOrders.count { it.status in listOf(OrderStatus.PAID, OrderStatus.PAID_PENDING_ACCEPTANCE, OrderStatus.ACCEPTED, OrderStatus.SHIPPED) }
    }

    Box(modifier = Modifier.fillMaxSize().background(SalogBackground)) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Top Bar
            Surface(
                color = SalogSurface,
                modifier = Modifier.fillMaxWidth().statusBarsPadding().border(1.dp, SalogSurfaceBorder)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    IconButton(onClick = onBack) {
                        Icon(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = SalogTextPrimary)
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(text = if (walletMode) tr("Wallet") else tr("Vendor Hub"), color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp,
                            maxLines = 2, lineHeight = 22.sp)
                        Text(text = if (walletMode) tr("Your balance, bank account and withdrawals") else tr("Manage your items, orders and videos"), color = SalogTextSecondary, fontSize = 11.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    if (!walletMode) Button(
                        onClick = {
                            productToEdit = null
                            showAddProductDialog = true
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                        shape = RoundedCornerShape(10.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp),
                        modifier = Modifier.testTag("btn_add_product")
                    ) {
                        Icon(imageVector = Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(tr("Add Product"), fontSize = 12.sp, fontWeight = FontWeight.Bold, maxLines = 1, softWrap = false)
                    }
                }
            }

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(14.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                // Overview Cards (money: only on the Wallet page)
                if (walletMode) item {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Card(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = SalogSurface)) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Text(text = tr("Available Balance"), color = SalogTextSecondary, fontSize = 11.5.sp)
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = CurrencyUtils.formatNgn(availableBalance),
                                    color = SalogGreen,
                                    fontSize = 17.sp,
                                    fontWeight = FontWeight.ExtraBold
                                )
                                Text(text = tr("Cleared for withdrawal"), color = SalogTextMuted, fontSize = 10.sp)
                            }
                        }

                        Card(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = SalogSurface)) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Text(text = tr("Pending Release"), color = SalogTextSecondary, fontSize = 11.5.sp)
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = CurrencyUtils.formatNgn(pendingBalance),
                                    color = SalogTextPrimary,
                                    fontSize = 17.sp,
                                    fontWeight = FontWeight.ExtraBold
                                )
                                Text(text = tr("$activeOrdersCount active orders"), color = SalogTextMuted, fontSize = 10.sp)
                            }
                        }
                    }
                }

                // Sub Navigation Tabs (shop only; the wallet has its own page)
                if (!walletMode) item {
                    Row(
                        modifier = Modifier.fillMaxWidth().height(IntrinsicSize.Min),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        listOf("Products", "Orders", "Pickup", "Video results").forEach { tab ->
                            val isSelected = selectedTab == tab
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                // the shop's chosen tab in the brand's purple, the others white (as the Market's and the Store's chips)
                                color = if (isSelected) com.example.ui.theme.ColorTheme.brand else SalogSurface,
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxHeight()
                                    .clickable { selectedTab = tab }
                            ) {
                                Box(contentAlignment = Alignment.Center) { Text(
                                    text = tr(when (tab) {
                                        "Products" -> "Items (${sellerProducts.size})"
                                        "Orders" -> "Orders (${shopOrders.size})"
                                        "Pickup" -> "Pickup"
                                        "Video results" -> "Videos"
                                        else -> "Wallet"
                                    }),
                                    color = if (isSelected) Color.White else SalogTextSecondary,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 10.dp),
                                    textAlign = androidx.compose.ui.text.style.TextAlign.Center
                                ) }
                            }
                        }
                    }
                }

                actionMessage?.let { msg ->
                    item {
                        Card(
                            shape = RoundedCornerShape(8.dp),
                            colors = CardDefaults.cardColors(containerColor = SalogSurfaceVariant)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(text = tr(msg), color = SalogTextSecondary, fontSize = 12.sp)
                                IconButton(onClick = { actionMessage = null }, modifier = Modifier.size(20.dp)) {
                                    Icon(imageVector = Icons.Default.Close, contentDescription = null, tint = SalogTextSecondary)
                                }
                            }
                        }
                    }
                }

                // Each tab's content lives in its own function below, so it can be found
                // and changed without scrolling through this whole screen.
                if (selectedTab == "Products") {
                    sellerProductsTab(
                        sellerProducts = sellerProducts,
                        reviewStates = reviewStates,
                        onEdit = { product ->
                            productToEdit = product
                            showAddProductDialog = true
                        },
                        onDelete = { product -> productToDelete = product }
                    )
                }

                if (selectedTab == "Orders") {
                    sellerOrdersTab(sellerOrders = shopOrders, onOpenOrderDetails = onOpenOrderDetails)
                }

                if (selectedTab == "Pickup") {
                    sellerPickupTab(
                        currentUser = currentUser,
                        onEditGiglStation = { showEditGiglStationDialog = true },
                        onEditGiglHomeAddress = { showEditGiglHomeAddressDialog = true },
                        onEditGiglContactPhone = { showEditGiglContactPhoneDialog = true },
                        onSetGiglPickupMode = { mode ->
                            val current = currentUser ?: return@sellerPickupTab
                            coroutineScope.launch {
                                try {
                                    repository.updateCurrentUser(current.copy(giglPickupMode = mode))
                                } catch (e: Exception) {
                                    Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not save your pickup choice. Please try again.")), Toast.LENGTH_SHORT).show()
                                }
                            }
                        }
                    )
                }

                if (selectedTab == "Video results") {
                    sellerVideoResultsTab(repository = repository)
                }

                if (selectedTab == "Wallet & Payout") {
                    sellerWalletTab(
                        vendorWallet = vendorWallet,
                        currentUser = currentUser,
                        availableBalance = availableBalance,
                        payoutRequests = payoutRequests,
                        onEditBank = { showEditBankDialog = true },
                        onInstantPayout = { showInstantPayoutDialog = true }
                    )
                }
            }
        }
    }

    // New product: full-screen form with photo picker (gallery / camera).
    if (showAddProductDialog && productToEdit == null) {
        ProductUploadDialog(
            currentUser = currentUser,
            repository = repository,
            onDismissRequest = {
                productSubmitError = null
                showAddProductDialog = false
            },
            submitError = productSubmitError,
            onProductUploaded = { prod ->
                if (!isSavingProduct) {
                    isSavingProduct = true
                    productSubmitError = null
                    coroutineScope.launch {
                        try {
                            val ok = repository.addProduct(prod)
                            if (ok) {
                                actionMessage = if (repository.lastSaveReviewState == "pending") "Product '${prod.title}' saved. Salog will look at it before buyers can see it - usually within a day."
                                    else "Product '${prod.title}' listed on Kasuwa!"
                                showAddProductDialog = false
                            } else {
                                productSubmitError = "Could not publish the product. " + repository.lastActionError.ifBlank { "Please check your connection and try again." }
                            }
                        } catch (e: kotlinx.coroutines.CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            productSubmitError = "Could not save the product. " + com.example.util.friendlyError(e, "Please try again.")
                        } finally {
                            isSavingProduct = false
                        }
                    }
                }
            }
        )
    }

    // Edit existing product (keeps the original editor)
    if (showAddProductDialog && productToEdit != null) {
        AddEditProductDialog(
            product = productToEdit,
            repository = repository,
            currentSellerId = authUid,
            currentSellerName = currentUser?.displayName?.ifBlank { "Merchant" } ?: "Merchant",
            currentSellerAvatar = currentUser?.avatarUrl.orEmpty(),
            onDismiss = { showAddProductDialog = false },
            onSave = { prod ->
                if (!isSavingProduct) {
                    isSavingProduct = true
                    coroutineScope.launch {
                        try {
                            val ok = repository.updateProduct(prod)
                            actionMessage = if (ok && repository.lastSaveReviewState == "pending") "Product updated. Salog will look at it before buyers can see it."
                                else if (ok) "Product updated." else "Could not update the product. " + repository.lastActionError.ifBlank { "Please check your connection and try again." }
                            if (ok) showAddProductDialog = false
                        } catch (e: kotlinx.coroutines.CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            actionMessage = "Could not save the product. " + com.example.util.friendlyError(e, "Please try again.")
                        } finally {
                            isSavingProduct = false
                        }
                    }
                }
            }
        )
    }

    // Modal: Confirm product deletion
    productToDelete?.let { target ->
        AlertDialog(
            onDismissRequest = { productToDelete = null },
            title = { Text(tr("Delete product?")) },
            text = { Text(tr("This will remove ${target.title} from your store. This cannot be undone.")) },
            confirmButton = {
                Button(
                    onClick = {
                        productToDelete = null
                        coroutineScope.launch {
                            try {
                                val ok = repository.deleteProduct(target.id)
                                actionMessage = if (ok) "Product removed from store." else "Could not delete the product. It may have an active order, or the connection failed — please try again."
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                actionMessage = "Could not delete the product. " + com.example.util.friendlyError(e, "Please try again.")
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = SalogRed)
                ) {
                    Text(tr("Delete"), color = Color.White)
                }
            },
            dismissButton = {
                TextButton(onClick = { productToDelete = null }) {
                    Text(tr("Cancel"))
                }
            }
        )
    }

    // Modal: Automated Instant Payout Dialog
    if (showInstantPayoutDialog) {
        InstantPayoutDialog(
            vendorWallet = vendorWallet,
            currentUser = currentUser,
            availableBalance = availableBalance,
            authUid = authUid,
            repository = repository,
            coroutineScope = coroutineScope,
            context = context,
            onDismiss = { showInstantPayoutDialog = false }
        )
    }

    // Modal: Edit Bank Account Dialog with Real-Time Paystack Resolution
    if (showEditBankDialog) {
        EditBankAccountDialog(
            vendorWallet = vendorWallet,
            currentUser = currentUser,
            repository = repository,
            coroutineScope = coroutineScope,
            context = context,
            onDismiss = { showEditBankDialog = false }
        )
    }

    // Modal: GIG Logistics pickup station picker (state -> branch), set once for all this seller's
    // GIGL-enabled listings. The picker itself is shared with the buyer-side delivery-station choice
    // at checkout (see com.example.ui.components.GiglStationPickerDialog) - only what happens on
    // confirm differs: here it's saved to the seller's profile.
    if (showEditGiglStationDialog) {
        com.example.ui.components.GiglStationPickerDialog(
            repository = repository,
            title = "Courier Pickup Station",
            description = "This is the courier branch you will personally drop packages off at, or where their rider picks up from. It is used to price courier delivery exactly for your courier-enabled listings.",
            initialStationId = currentUser?.giglStationId.orEmpty(),
            initialStateName = currentUser?.giglStateName.orEmpty(),
            confirmLabel = "Save",
            onDismiss = { showEditGiglStationDialog = false },
            onConfirm = { station, stateName ->
                val current = currentUser ?: return@GiglStationPickerDialog
                try {
                    val updatedUser = current.copy(
                        giglStationId = station.id,
                        giglStationName = station.name,
                        giglStateName = stateName
                    )
                    repository.updateCurrentUser(updatedUser)
                    Toast.makeText(context, tr("Pickup station saved!"), Toast.LENGTH_SHORT).show()
                    showEditGiglStationDialog = false
                } catch (e: Exception) {
                    Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not save your pickup station. Please try again.")), Toast.LENGTH_SHORT).show()
                }
            }
        )
    }

    // Modal: home/shop pickup address, used only when the seller has chosen "GIGL collects from
    // my address" above instead of dropping off at a branch themselves (see the GIG Logistics
    // Pickup Method card in sellerPickupTab).
    if (showEditGiglHomeAddressDialog) {
        EditGiglHomeAddressDialog(
            currentUser = currentUser,
            repository = repository,
            coroutineScope = coroutineScope,
            context = context,
            onDismiss = { showEditGiglHomeAddressDialog = false }
        )
    }

    // Modal: the phone number GIG Logistics actually calls for this seller when booking a real
    // shipment (see the GIG Logistics Pickup Method card in sellerPickupTab). Separate from the
    // pickup address/station dialogs above because it applies to BOTH pickup modes.
    if (showEditGiglContactPhoneDialog) {
        EditGiglContactPhoneDialog(
            currentUser = currentUser,
            repository = repository,
            coroutineScope = coroutineScope,
            context = context,
            onDismiss = { showEditGiglContactPhoneDialog = false }
        )
    }
}

private fun LazyListScope.sellerProductsTab(
    sellerProducts: List<Product>,
    reviewStates: Map<String, String> = emptyMap(),
    onEdit: (Product) -> Unit,
    onDelete: (Product) -> Unit
) {
    if (sellerProducts.isEmpty()) {
        item {
            Box(modifier = Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(text = tr("No products in your catalog yet."), color = SalogTextSecondary, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(text = tr("Tap '+ Add Product' to list your first item."), color = SalogTextMuted, fontSize = 12.sp)
                }
            }
        }
    } else {
        items(sellerProducts.distinctBy { it.id }, key = { it.id }) { product ->
            SellerProductRow(
                product = product,
                isOwner = true,
                reviewState = reviewStates[product.id].orEmpty(),
                onEdit = { onEdit(product) },
                onDelete = { onDelete(product) }
            )
        }
    }
}

private fun LazyListScope.sellerOrdersTab(
    sellerOrders: List<Order>,
    onOpenOrderDetails: (Order) -> Unit
) {
    if (sellerOrders.isEmpty()) {
        item {
            Box(modifier = Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(text = tr("No orders received yet."), color = SalogTextSecondary, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(text = tr("Orders from buyers will arrive here with Salog Buyer Protection."), color = SalogTextMuted, fontSize = 12.sp)
                }
            }
        }
    } else {
        items(sellerOrders.distinctBy { it.id }, key = { it.id }) { order ->
            Card(
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SalogSurface),
                modifier = Modifier.fillMaxWidth().clickable { onOpenOrderDetails(order) }
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(text = "#${order.orderNumber}", color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
                        OrderStatusBadge(status = order.status)
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(text = order.productTitle, color = SalogTextSecondary, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(text = CurrencyUtils.formatNgn(order.totalNgn), color = SalogGreen, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(text = tr("Buyer: ${order.buyerName} • ${order.paymentMethod}"), color = SalogTextMuted, fontSize = 11.sp)
                }
            }
        }
    }
}

private fun LazyListScope.sellerVideoResultsTab(repository: SalogRepository) {
    item {
        var results by remember { mutableStateOf<List<SalogRepository.AdResult>>(emptyList()) }
        var loadFailed by remember { mutableStateOf(false) }
        var isLoading by remember { mutableStateOf(true) }
        var reload by remember { mutableStateOf(0) }

        LaunchedEffect(reload) {
            isLoading = true
            loadFailed = false
            repository.sellerAdResults()
                .onSuccess { results = it }
                .onFailure { loadFailed = true }
            isLoading = false
        }

        Column(modifier = Modifier.fillMaxWidth()) {
            when {
                loadFailed -> {
                    Card(
                        shape = RoundedCornerShape(12.dp),
                        colors = CardDefaults.cardColors(containerColor = SalogSurface),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(modifier = Modifier.padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(text = tr("Could not load video results. Check your connection."), color = SalogTextSecondary, fontSize = 12.5.sp)
                            Spacer(modifier = Modifier.height(8.dp))
                            TextButton(onClick = { reload++ }) { Text(tr("Retry")) }
                        }
                    }
                }
                isLoading -> {
                    Box(modifier = Modifier.fillMaxWidth().padding(vertical = 30.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = SalogPurplePrimary)
                    }
                }
                results.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(text = tr("No video results yet."), color = SalogTextSecondary, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(text = tr("Post a product video to see viewer stats here."), color = SalogTextMuted, fontSize = 12.sp)
                        }
                    }
                }
                else -> {
                    val totalViews = results.sumOf { it.views }
                    val totalFinishes = results.sumOf { it.finishes }
                    val totalBuyTaps = results.sumOf { it.buyTaps }

                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Card(modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = SalogSurface)) {
                            Column(modifier = Modifier.padding(10.dp)) {
                                Text(text = tr("Viewers"), color = SalogTextSecondary, fontSize = 10.5.sp)
                                Text(text = "$totalViews", color = SalogTextPrimary, fontSize = 15.sp, fontWeight = FontWeight.ExtraBold)
                            }
                        }
                        Card(modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = SalogSurface)) {
                            Column(modifier = Modifier.padding(10.dp)) {
                                Text(text = tr("Finished"), color = SalogTextSecondary, fontSize = 10.5.sp)
                                Text(text = "$totalFinishes", color = SalogTextPrimary, fontSize = 15.sp, fontWeight = FontWeight.ExtraBold)
                            }
                        }
                        Card(modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = SalogSurface)) {
                            Column(modifier = Modifier.padding(10.dp)) {
                                Text(text = tr("Buy taps"), color = SalogTextSecondary, fontSize = 10.5.sp)
                                Text(text = "$totalBuyTaps", color = SalogGreen, fontSize = 15.sp, fontWeight = FontWeight.ExtraBold)
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))

                    results.forEach { result ->
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = SalogSurface),
                            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Text(text = result.title, color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = tr("${result.views} views • ${result.finishes} finished • ${result.buyTaps} buy taps • ${result.sold} sold"),
                                    color = SalogTextMuted, fontSize = 11.sp
                                )
                            }
                        }
                    }

                    Text(
                        text = tr("Numbers update as viewers watch and interact with your product videos."),
                        color = SalogTextMuted, fontSize = 10.5.sp
                    )
                }
            }
        }
    }
}

private fun LazyListScope.sellerPickupTab(
    currentUser: User?,
    onEditGiglStation: () -> Unit,
    onEditGiglHomeAddress: () -> Unit,
    onEditGiglContactPhone: () -> Unit,
    onSetGiglPickupMode: (String) -> Unit
) {
    item {
        // "" (never explicitly set - every seller from before this mode existed) behaves exactly
        // like "BRANCH": drop off at their own chosen station, unchanged from before this feature.
        val pickupMode = currentUser?.giglPickupMode?.ifBlank { "BRANCH" } ?: "BRANCH"
        val homeAddress = remember(currentUser?.giglHomeAddressJson) { GiglHomeAddress.parse(currentUser?.giglHomeAddressJson.orEmpty()) }
        Card(
            shape = RoundedCornerShape(14.dp),
            colors = CardDefaults.cardColors(containerColor = SalogSurface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(14.dp)) {
                Text(text = tr("Courier Pickup Method"), color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                Spacer(modifier = Modifier.height(2.dp))
                Text(text = tr("How should the courier get packages from you for your courier-enabled listings?"), color = SalogTextMuted, fontSize = 11.5.sp, lineHeight = 15.sp)
                Spacer(modifier = Modifier.height(10.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PickupModeOption(
                        label = "I'll drop it off",
                        description = "at my own branch",
                        selected = pickupMode == "BRANCH",
                        modifier = Modifier.weight(1f),
                        onClick = { onSetGiglPickupMode("BRANCH") }
                    )
                    PickupModeOption(
                        label = "Courier collects",
                        description = "from my address",
                        selected = pickupMode == "HOME",
                        modifier = Modifier.weight(1f),
                        onClick = { onSetGiglPickupMode("HOME") }
                    )
                }
                Spacer(modifier = Modifier.height(12.dp))
                if (pickupMode == "HOME") {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(text = tr("Pickup Address"), color = SalogTextSecondary, fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp)
                        TextButton(onClick = onEditGiglHomeAddress) { Text(if (homeAddress.isComplete) tr("Change") else tr("Set")) }
                    }
                    if (homeAddress.isComplete) {
                        Text(text = "${homeAddress.contactName} • ${homeAddress.phone}", color = SalogTextSecondary, fontSize = 12.5.sp)
                        Text(text = "${homeAddress.street}, ${homeAddress.city}, ${homeAddress.state}", color = SalogTextMuted, fontSize = 11.5.sp)
                    } else {
                        Text(text = tr("Set your pickup address so the courier knows where to collect packages from. Buyers can't buy your courier-enabled listings until this is set."), color = SalogRed, fontSize = 11.5.sp, lineHeight = 15.sp)
                    }
                } else {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(text = tr("Pickup Station"), color = SalogTextSecondary, fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp)
                        TextButton(onClick = onEditGiglStation) { Text(if (currentUser?.giglStationId.isNullOrBlank()) tr("Set") else tr("Change")) }
                    }
                    if (currentUser?.giglStationId.isNullOrBlank()) {
                        Text(text = tr("Set this once so the courier can price and pick up packages for your courier-enabled listings."), color = SalogTextMuted, fontSize = 12.sp)
                    } else {
                        Text(text = currentUser?.giglStationName.orEmpty(), color = SalogTextSecondary, fontSize = 12.5.sp)
                        Text(text = currentUser?.giglStateName.orEmpty(), color = SalogTextMuted, fontSize = 11.5.sp)
                    }
                }
                Spacer(modifier = Modifier.height(12.dp))
                androidx.compose.material3.HorizontalDivider(color = SalogSurfaceBorder)
                Spacer(modifier = Modifier.height(12.dp))
                val contactPhone = currentUser?.giglContactPhone.orEmpty()
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(text = tr("Courier Contact Phone"), color = SalogTextSecondary, fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp)
                    TextButton(onClick = onEditGiglContactPhone) { Text(if (contactPhone.isBlank()) tr("Set") else tr("Change")) }
                }
                if (contactPhone.isNotBlank()) {
                    Text(text = contactPhone, color = SalogTextSecondary, fontSize = 12.5.sp)
                } else if (pickupMode == "HOME") {
                    // Not urgent in HOME mode: /api/orders/:id/ship falls back to the phone already
                    // saved inside the pickup address above when this is left blank.
                    Text(text = tr("Optional while the courier collects from your address above - your pickup address's own phone number is used by default."), color = SalogTextMuted, fontSize = 11.5.sp, lineHeight = 15.sp)
                } else {
                    Text(text = tr("The phone number the courier will call about pickups. Required before a courier-shipped order of yours can be shipped."), color = SalogRed, fontSize = 11.5.sp, lineHeight = 15.sp)
                }
            }
        }
    }
}

private fun LazyListScope.sellerWalletTab(
    vendorWallet: VendorWallet?,
    currentUser: User?,
    availableBalance: Double,
    payoutRequests: List<PayoutRequest>,
    onEditBank: () -> Unit,
    onInstantPayout: () -> Unit
) {
    item {
        Card(
            shape = RoundedCornerShape(14.dp),
            colors = CardDefaults.cardColors(containerColor = SalogSurface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(14.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(text = tr("Instant Bank Payouts"), color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    TextButton(onClick = onEditBank) { Text(tr("Edit Bank")) }
                }
                Spacer(modifier = Modifier.height(6.dp))

                val bank = vendorWallet?.bankName?.ifBlank { currentUser?.bankName } ?: ""
                val accNo = vendorWallet?.accountNumber?.ifBlank { currentUser?.accountNumber } ?: ""
                val accName = vendorWallet?.accountName?.ifBlank { currentUser?.accountName } ?: ""

                if (bank.isBlank() || accNo.isBlank()) {
                    Text(text = tr("Link your bank account to withdraw your earnings."), color = SalogTextMuted, fontSize = 12.sp)
                    Spacer(modifier = Modifier.height(8.dp))
                    TextButton(onClick = onEditBank) { Text(tr("Link your bank")) }
                } else {
                    Text(text = bank, color = SalogTextSecondary, fontSize = 12.5.sp)
                    Text(text = "$accNo • $accName", color = SalogTextMuted, fontSize = 11.5.sp)
                }

                Spacer(modifier = Modifier.height(10.dp))
                Button(
                    onClick = onInstantPayout,
                    enabled = availableBalance > 0 && bank.isNotBlank() && accNo.isNotBlank(),
                    colors = ButtonDefaults.buttonColors(containerColor = SalogGreen, contentColor = Color.White),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(tr("Withdraw Now"), color = Color.White, fontWeight = FontWeight.Bold)
                }
            }
        }
    }

    item {
        Text(
            text = tr("Withdrawal Requests History"),
            color = SalogTextPrimary,
            fontWeight = FontWeight.Bold,
            fontSize = 13.sp,
            modifier = Modifier.padding(top = 4.dp)
        )
    }

    if (payoutRequests.isEmpty()) {
        item {
            Box(modifier = Modifier.fillMaxWidth().padding(vertical = 30.dp), contentAlignment = Alignment.Center) {
                Text(text = tr("No withdrawal requests yet."), color = SalogTextMuted, fontSize = 12.sp)
            }
        }
    } else {
        items(payoutRequests.distinctBy { it.id }, key = { it.id }) { request ->
            Card(
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SalogSurface),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(modifier = Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column {
                        Text(text = CurrencyUtils.formatNgn(request.amountNgn), color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        Text(text = "${request.bankName} • ${request.accountNumber}", color = SalogTextMuted, fontSize = 11.sp)
                        Text(
                            text = SimpleDateFormat("dd MMM yyyy, HH:mm", com.example.util.appLocale()).format(Date(request.requestedAt)),
                            color = SalogTextMuted, fontSize = 10.5.sp
                        )
                    }
                    val statusColor = when (request.status) {
                        "PAID" -> SalogGreen
                        "REJECTED" -> SalogRed
                        "APPROVED" -> SalogPurplePrimary
                        else -> SalogTextSecondary
                    }
                    Surface(shape = RoundedCornerShape(8.dp), color = statusColor.copy(alpha = 0.15f)) {
                        Text(
                            text = request.status,
                            color = statusColor,
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun InstantPayoutDialog(
    vendorWallet: VendorWallet?,
    currentUser: User?,
    availableBalance: Double,
    authUid: String,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    context: android.content.Context,
    onDismiss: () -> Unit
) {
        val bank = vendorWallet?.bankName?.ifBlank { currentUser?.bankName } ?: ""
        val accNo = vendorWallet?.accountNumber?.ifBlank { currentUser?.accountNumber } ?: ""
        val accName = vendorWallet?.accountName?.ifBlank { currentUser?.accountName } ?: ""
        var amountText by remember { mutableStateOf(availableBalance.toInt().toString()) }
        var isSubmittingPayout by remember { mutableStateOf(false) }
        var payoutErrorMessage by remember { mutableStateOf<String?>(null) }
        // A stolen-but-still-valid session must never be able to move real money out on its own - see
        // the matching server-side auth_time check added to /api/payouts/instant-transfer. Holding the
        // validated amount here (rather than re-validating after reauth) means the password prompt only
        // ever appears once the amount/balance checks below already passed.
        var pendingPayoutAmount by remember { mutableStateOf<Double?>(null) }

        suspend fun submitPayout(amount: Double) {
            // Never guess the bank: a wrong bank code can send money to a stranger.
            val matchedBank = NIGERIAN_BANK_LIST.find { it.name.equals(bank, ignoreCase = true) }
            if (matchedBank == null || accNo.trim().length != 10) {
                payoutErrorMessage = "Please link your bank account again (Market > Wallet > Link Bank Account)."
                isSubmittingPayout = false
                return
            }

            val result = repository.requestVendorPayout(
                sellerId = authUid,
                sellerName = currentUser?.displayName.orEmpty(),
                amountNgn = amount,
                bankName = matchedBank.name,
                accountNumber = accNo.trim(),
                accountName = accName.trim(),
                bankCode = matchedBank.code
            )

            isSubmittingPayout = false
            if (result.isSuccess) {
                onDismiss()
                Toast.makeText(context, tr("Withdrawal started. We are sending the money to your bank."), Toast.LENGTH_LONG).show()
            } else {
                payoutErrorMessage = result.exceptionOrNull()?.message ?: "Transfer failed. Please try again."
            }
        }

        AlertDialog(
            onDismissRequest = { if (!isSubmittingPayout) onDismiss() },
            title = {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Default.FlashOn, contentDescription = null, tint = SalogGreen)
                    Text(tr("Instant Bank Withdrawal"))
                }
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = tr("Funds will be sent directly to your destination account via automated bank transfer."),
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )

                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = SalogSurfaceVariant,
                        border = androidx.compose.foundation.BorderStroke(1.dp, SalogSurfaceBorder),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(modifier = Modifier.padding(10.dp)) {
                            Text(text = tr("Destination Account:"), fontSize = 11.sp, color = SalogTextSecondary)
                            Text(text = "$bank • $accNo", fontWeight = FontWeight.Bold, color = SalogTextPrimary, fontSize = 13.sp)
                            Text(text = accName, fontSize = 12.sp, color = SalogGreen)
                        }
                    }

                    OutlinedTextField(
                        value = amountText,
                        onValueChange = { if (it.length <= 12 && it.all { c -> c.isDigit() }) amountText = it },
                        label = { Text(tr("Amount in Naira (₦)")) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth(),
                        trailingIcon = {
                            TextButton(onClick = { amountText = availableBalance.toInt().toString() }) {
                                Text(tr("Max"), color = SalogGreen, fontWeight = FontWeight.Bold)
                            }
                        },
                        singleLine = true
                    )

                    Text(
                        text = tr("Available Balance: ${CurrencyUtils.formatNgn(availableBalance)}"),
                        color = SalogGreen,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    val payoutFeesKnown = com.example.data.payment.FeeConfig.payoutFeesKnown
                    val shownAmount = amountText.toDoubleOrNull() ?: 0.0
                    val shownFee = if (payoutFeesKnown && shownAmount > 0.0) com.example.data.payment.FeeConfig.payoutFee(shownAmount) else 0.0
                    if (!payoutFeesKnown) {
                        // Not "no fee": the fee is not known yet, and Withdraw stays off until it is.
                        Text(text = com.example.data.payment.FeeConfig.payoutWaitText(), color = SalogTextSecondary, fontSize = 12.sp)
                    } else if (shownFee > 0.0) {
                        Text(
                            text = tr("Transfer fee: ${CurrencyUtils.formatNgn(shownFee)}  |  Your bank receives: ${CurrencyUtils.formatNgn((shownAmount - shownFee).coerceAtLeast(0.0))}"),
                            color = SalogTextSecondary,
                            fontSize = 12.sp
                        )
                    }

                    payoutErrorMessage?.let { err ->
                        Text(text = err, color = SalogRed, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val amount = amountText.toDoubleOrNull() ?: 0.0
                        if (amount < com.example.data.payment.FeeConfig.minPayoutNgn) {
                            payoutErrorMessage = "Minimum withdrawal is ${CurrencyUtils.formatNgn(com.example.data.payment.FeeConfig.minPayoutNgn)}"
                            return@Button
                        }
                        if (amount > availableBalance) {
                            payoutErrorMessage = "Amount exceeds available balance"
                            return@Button
                        }

                        if (isSubmittingPayout) return@Button
                        payoutErrorMessage = null
                        // Password re-entry happens next (ReauthPasswordDialog below), BEFORE
                        // isSubmittingPayout is set or anything is sent to the server.
                        pendingPayoutAmount = amount
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = SalogGreen),
                    enabled = !isSubmittingPayout && com.example.data.payment.FeeConfig.payoutFeesKnown
                ) {
                    if (isSubmittingPayout) {
                        CircularProgressIndicator(color = Color.White, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(tr("Sending Transfer..."))
                    } else {
                        Text(tr("Withdraw Now (Instant)"), color = Color.White, fontWeight = FontWeight.Bold)
                    }
                }
            },
            dismissButton = {
                TextButton(onClick = onDismiss, enabled = !isSubmittingPayout) {
                    Text(tr("Cancel"))
                }
            }
        )

        pendingPayoutAmount?.let { amt ->
            ReauthPasswordDialog(
                title = "Confirm withdrawal",
                message = "Enter your password to confirm this withdrawal - this stops a lost or unlocked phone from sending your money out.",
                repository = repository,
                coroutineScope = coroutineScope,
                onDismiss = { pendingPayoutAmount = null },
                onConfirmed = {
                    pendingPayoutAmount = null
                    isSubmittingPayout = true
                    coroutineScope.launch { submitPayout(amt) }
                }
            )
        }
}

@Composable
private fun EditBankAccountDialog(
    vendorWallet: VendorWallet?,
    currentUser: User?,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    context: android.content.Context,
    onDismiss: () -> Unit
) {
        var selectedBankObj by remember {
            val existing = vendorWallet?.bankName?.ifBlank { currentUser?.bankName }
            mutableStateOf(NIGERIAN_BANK_LIST.find { it.name.equals(existing, ignoreCase = true) } ?: NIGERIAN_BANK_LIST[0])
        }
        var accNo by remember { mutableStateOf(vendorWallet?.accountNumber?.ifBlank { currentUser?.accountNumber } ?: "") }
        var accName by remember { mutableStateOf(vendorWallet?.accountName?.ifBlank { currentUser?.accountName } ?: "") }
        var bankMenuExpanded by remember { mutableStateOf(false) }
        var isResolvingAccount by remember { mutableStateOf(false) }
        var isSavingBank by remember { mutableStateOf(false) }
        var resolveError by remember { mutableStateOf<String?>(null) }
        // Holds the new bank details while the password-confirm dialog below is up; null the rest
        // of the time. Only set when the details actually differ from what's already saved, so
        // re-opening this dialog without changing anything never asks for the password again.
        var pendingBankSave by remember { mutableStateOf<User?>(null) }

        suspend fun saveBankDetails(updatedUser: User) {
            isSavingBank = true
            try {
                repository.updateCurrentUser(updatedUser)
                Toast.makeText(context, tr("Bank details saved and linked!"), Toast.LENGTH_SHORT).show()
                onDismiss()
            } catch (e: Exception) {
                Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not save the bank details. Please try again.")), Toast.LENGTH_SHORT).show()
            } finally {
                isSavingBank = false
            }
        }

        // Auto resolve account number when 10 digits are entered
        LaunchedEffect(accNo, selectedBankObj) {
            if (accNo.length == 10) {
                isResolvingAccount = true
                resolveError = null
                accName = ""
                val resolved = repository.resolveBankAccount(accNo.trim(), selectedBankObj.code)
                resolved
                    .onSuccess { name -> accName = name }
                    .onFailure { resolveError = it.message ?: "Could not verify this account" }
                isResolvingAccount = false
            } else {
                accName = ""
            }
        }

        AlertDialog(
            onDismissRequest = { if (!isSavingBank) onDismiss() },
            title = { Text(tr("Link Destination Bank Account")) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(tr("Select your bank and enter your 10-digit account number. Account name is verified live with your bank."), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)

                    Box {
                        OutlinedTextField(
                            value = selectedBankObj.name,
                            onValueChange = {},
                            readOnly = true,
                            label = { Text(tr("Destination Bank")) },
                            trailingIcon = { Icon(Icons.Default.ArrowDropDown, contentDescription = null) },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        Box(
                            modifier = Modifier
                                .matchParentSize()
                                .clickable { bankMenuExpanded = true }
                        )
                        DropdownMenu(
                            expanded = bankMenuExpanded,
                            onDismissRequest = { bankMenuExpanded = false }
                        ) {
                            NIGERIAN_BANK_LIST.forEach { option ->
                                DropdownMenuItem(
                                    text = { Text(option.name) },
                                    onClick = {
                                        selectedBankObj = option
                                        bankMenuExpanded = false
                                    }
                                )
                            }
                        }
                    }

                    OutlinedTextField(
                        value = accNo,
                        onValueChange = { if (it.length <= 10 && it.all { c -> c.isDigit() }) accNo = it },
                        label = { Text(tr("10-Digit NUBAN Account Number")) },
                        placeholder = { Text("0123456789") },
                        trailingIcon = {
                            if (isResolvingAccount) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp), color = SalogGreen)
                            }
                        },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )

                    OutlinedTextField(
                        value = accName,
                        onValueChange = {},
                        readOnly = true,
                        label = { Text(tr("Verified Account Holder Name (from your bank)")) },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )

                    if (accName.isNotBlank() && !isResolvingAccount && resolveError == null) {
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = SalogGreen.copy(alpha = 0.15f),
                            border = androidx.compose.foundation.BorderStroke(1.dp, SalogGreen)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Icon(Icons.Default.CheckCircle, contentDescription = null, tint = SalogGreen, modifier = Modifier.size(16.dp))
                                Text(tr("Verified Name: $accName"), color = SalogTextPrimary, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }

                    resolveError?.let { err ->
                        Text(text = err, color = SalogRed, fontSize = 11.5.sp)
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (isSavingBank) return@Button
                        if (accNo.length != 10) {
                            Toast.makeText(context, tr("Please enter a valid 10-digit account number"), Toast.LENGTH_SHORT).show()
                            return@Button
                        }
                        if (accName.isBlank()) {
                            Toast.makeText(context, tr("Please enter the account holder name"), Toast.LENGTH_SHORT).show()
                            return@Button
                        }
                        val current = currentUser ?: return@Button
                        val updatedUser = current.copy(
                            bankName = selectedBankObj.name.trim(),
                            accountNumber = accNo.trim(),
                            accountName = accName.trim(),
                            isSeller = true
                        )
                        // A thief with the phone unlocked, but not the password, must not be able to
                        // redirect this seller's future payouts - only ask for it when the account is
                        // actually changing, not on an unrelated re-save of the same details. Found by
                        // an account-takeover audit.
                        val reallyChanged = updatedUser.bankName != current.bankName ||
                            updatedUser.accountNumber != current.accountNumber ||
                            updatedUser.accountName != current.accountName
                        if (reallyChanged) {
                            pendingBankSave = updatedUser
                        } else {
                            coroutineScope.launch { saveBankDetails(updatedUser) }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                    enabled = !isSavingBank && accNo.length == 10 && accName.isNotBlank()
                ) {
                    Text(tr("Save & Link Bank"), color = com.example.ui.theme.ColorTheme.onPrimary)
                }
            },
            dismissButton = {
                TextButton(onClick = onDismiss, enabled = !isSavingBank) {
                    Text(tr("Cancel"))
                }
            }
        )

    pendingBankSave?.let { toSave ->
        ReauthPasswordDialog(
            title = "Confirm bank account change",
            message = "Enter your password to confirm this bank account - this protects your payouts if your phone is ever lost or left unlocked.",
            repository = repository,
            coroutineScope = coroutineScope,
            onDismiss = { pendingBankSave = null },
            onConfirmed = {
                pendingBankSave = null
                coroutineScope.launch { saveBankDetails(toSave) }
            }
        )
    }
}

/** A small, tappable "which pickup method" choice - just two of these side by side (see the GIG
 *  Logistics Pickup Method card above). Not a shared component (only used here today), kept local
 *  to this file like EditBankAccountDialog/EditGiglHomeAddressDialog next to it. */
@Composable
// Not private: the buyer's own BRANCH/HOME choice (CheckoutSheet.kt, CartCheckout.kt - same package)
// reuses this exact same toggle for the matching concept, rather than duplicating it.
fun PickupModeOption(
    label: String,
    description: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (selected) com.example.ui.theme.ColorTheme.primaryTint else SalogSurfaceVariant,
        border = androidx.compose.foundation.BorderStroke(1.dp, if (selected) com.example.ui.theme.ColorTheme.brand else SalogSurfaceBorder),
        modifier = modifier.clickable(onClick = onClick)
    ) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
            Text(text = tr(label), color = if (selected) com.example.ui.theme.ColorTheme.brand else SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
            Text(text = tr(description), color = if (selected) com.example.ui.theme.ColorTheme.brand else SalogTextMuted, fontSize = 10.5.sp)
        }
    }
}

@Composable
private fun EditGiglHomeAddressDialog(
    currentUser: User?,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    context: android.content.Context,
    onDismiss: () -> Unit
) {
    val existing = remember(currentUser?.giglHomeAddressJson) { GiglHomeAddress.parse(currentUser?.giglHomeAddressJson.orEmpty()) }
    var contactName by remember { mutableStateOf(existing.contactName) }
    var phone by remember { mutableStateOf(existing.phone) }
    var street by remember { mutableStateOf(existing.street) }
    var city by remember { mutableStateOf(existing.city) }
    var state by remember { mutableStateOf(existing.state) }
    var postalCode by remember { mutableStateOf(existing.postalCode) }
    var isSaving by remember { mutableStateOf(false) }

    // the courier calls this number: a real Nigerian mobile, checked as at sign-up (25 Dec 2026; before, any 7 characters)
    val phoneOk = com.example.util.nigerianMobile(phone) != null
    val canSave = contactName.isNotBlank() && phoneOk && street.isNotBlank() && city.isNotBlank() && state.isNotBlank()

    AlertDialog(
        onDismissRequest = { if (!isSaving) onDismiss() },
        title = { Text(tr("Your Courier Pickup Address")) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(tr("Where the courier should collect packages from for your courier-enabled listings."), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedTextField(
                    value = contactName, onValueChange = { contactName = it },
                    label = { Text(tr("Contact Name")) }, modifier = Modifier.fillMaxWidth(), singleLine = true
                )
                OutlinedTextField(
                    value = phone, onValueChange = { raw -> if (raw.length <= 18 && raw.all { c -> c.isDigit() || c == '+' || c == ' ' }) phone = raw },
                    label = { Text(tr("Phone Number")) }, placeholder = { Text(com.salog.store.Phones.example("NG")) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                    isError = phone.isNotBlank() && com.example.util.nigerianMobile(phone) == null,
                    supportingText = if (phone.isNotBlank() && com.example.util.nigerianMobile(phone) == null) ({ Text(tr("Enter a valid Nigerian phone number (e.g. 08012345678).")) }) else null,
                    modifier = Modifier.fillMaxWidth(), singleLine = true
                )
                OutlinedTextField(
                    value = street, onValueChange = { street = it },
                    label = { Text(tr("Street Address")) }, placeholder = { Text(tr("House number, street, area")) },
                    modifier = Modifier.fillMaxWidth(), singleLine = true
                )
                OutlinedTextField(
                    value = city, onValueChange = { city = it },
                    label = { Text(tr("City / LGA")) }, modifier = Modifier.fillMaxWidth(), singleLine = true
                )
                OutlinedTextField(
                    value = state, onValueChange = { state = it },
                    label = { Text(tr("State")) }, modifier = Modifier.fillMaxWidth(), singleLine = true
                )
                OutlinedTextField(
                    value = postalCode, onValueChange = { postalCode = it },
                    label = { Text(tr("Postal Code (optional)")) }, modifier = Modifier.fillMaxWidth(), singleLine = true
                )
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    if (isSaving || !canSave) return@Button
                    val current = currentUser ?: return@Button
                    isSaving = true
                    coroutineScope.launch {
                        try {
                            val address = GiglHomeAddress(
                                contactName = contactName.trim(), phone = com.example.util.nigerianMobile(phone) ?: phone.trim(), street = street.trim(),
                                city = city.trim(), state = state.trim(), postalCode = postalCode.trim()
                            )
                            repository.updateCurrentUser(current.copy(giglHomeAddressJson = address.toJson(), giglPickupMode = "HOME"))
                            Toast.makeText(context, tr("Pickup address saved!"), Toast.LENGTH_SHORT).show()
                            onDismiss()
                        } catch (e: Exception) {
                            Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not save your pickup address. Please try again.")), Toast.LENGTH_SHORT).show()
                        } finally {
                            isSaving = false
                        }
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                enabled = !isSaving && canSave
            ) {
                Text(tr("Save Address"), color = com.example.ui.theme.ColorTheme.onPrimary)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isSaving) {
                Text(tr("Cancel"))
            }
        }
    )
}

/** The phone number GIG Logistics calls for this seller when booking a real shipment (see
 *  giglCaptureShipment in gigl.js / POST /api/orders/:id/ship in index.js) - separate from
 *  EditGiglHomeAddressDialog above because it applies to BOTH pickup modes, not just HOME. */
@Composable
private fun EditGiglContactPhoneDialog(
    currentUser: User?,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    context: android.content.Context,
    onDismiss: () -> Unit
) {
    var phone by remember { mutableStateOf(currentUser?.giglContactPhone.orEmpty()) }
    var isSaving by remember { mutableStateOf(false) }

    val canSave = com.example.util.nigerianMobile(phone) != null   // as at sign-up (25 Dec 2026)

    AlertDialog(
        onDismissRequest = { if (!isSaving) onDismiss() },
        title = { Text(tr("Courier Contact Phone")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(tr("The phone number the courier's rider or branch staff will call about picking up your courier-enabled orders."), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedTextField(
                    value = phone, onValueChange = { raw -> if (raw.length <= 18 && raw.all { c -> c.isDigit() || c == '+' || c == ' ' }) phone = raw },
                    label = { Text(tr("Phone Number")) }, placeholder = { Text(com.salog.store.Phones.example("NG")) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                    isError = phone.isNotBlank() && com.example.util.nigerianMobile(phone) == null,
                    supportingText = if (phone.isNotBlank() && com.example.util.nigerianMobile(phone) == null) ({ Text(tr("Enter a valid Nigerian phone number (e.g. 08012345678).")) }) else null,
                    modifier = Modifier.fillMaxWidth(), singleLine = true
                )
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    if (isSaving || !canSave) return@Button
                    val current = currentUser ?: return@Button
                    isSaving = true
                    coroutineScope.launch {
                        try {
                            repository.updateCurrentUser(current.copy(giglContactPhone = com.example.util.nigerianMobile(phone) ?: phone.trim()))
                            Toast.makeText(context, tr("Contact phone saved!"), Toast.LENGTH_SHORT).show()
                            onDismiss()
                        } catch (e: Exception) {
                            Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not save your contact phone. Please try again.")), Toast.LENGTH_SHORT).show()
                        } finally {
                            isSaving = false
                        }
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                enabled = !isSaving && canSave
            ) {
                Text(tr("Save"), color = com.example.ui.theme.ColorTheme.onPrimary)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isSaving) {
                Text(tr("Cancel"))
            }
        }
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SellerProductRow(
    product: Product,
    isOwner: Boolean,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    // "pending" (waiting for the admin), "rejected" (turned down), or ""/"approved"
    reviewState: String = ""
) {
    Card(
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = SalogSurface),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            val firstImg = sellerFirstImageUrl(product.imageUrlsJson)
            AsyncImage(
                model = firstImg,
                contentDescription = product.title,
                modifier = Modifier.size(60.dp).clip(RoundedCornerShape(8.dp)),
                contentScale = ContentScale.Crop
            )

            Column(modifier = Modifier.weight(1f)) {
                Text(text = product.title, color = SalogTextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (product.isPageShop) {
                    Spacer(modifier = Modifier.height(2.dp))
                    PageAttributionTag(pageName = product.pageName.orEmpty(), pageAvatar = product.sellerAvatar)
                }
                Spacer(modifier = Modifier.height(2.dp))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(text = CurrencyUtils.formatNgn(product.priceNgn), color = SalogTextSecondary, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
                    Text(text = tr("Stock: ${product.stock}"), color = if (product.stock > 0) SalogGreen else SalogRed, fontSize = 12.sp)
                    // This row keeps showing a paused listing (unlike the buyer-facing lists, which
                    // exclude it - see ProductDao.getAllProducts) so the seller can find and
                    // reactivate it; this is the only hint here that it is currently hidden from buyers.
                    if (!product.isActive) {
                        Text(text = tr("• Paused"), color = SalogTextMuted, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                    }
                }
                Text(text = tr("${product.soldCount} sold • ${trIn("category", product.category)}"), color = SalogTextMuted, fontSize = 11.sp)
                when (reviewState) {
                    "pending" -> Text(tr("Waiting for approval - buyers will see it once Salog has looked at it"), color = Color(0xFFB45309), fontWeight = FontWeight.SemiBold, fontSize = 11.sp, modifier = Modifier.testTag("review_pending_${product.id}"))
                    "rejected" -> Text(tr("Not approved - see your notifications, change it and save to send it again"), color = SalogRed, fontWeight = FontWeight.SemiBold, fontSize = 11.sp, modifier = Modifier.testTag("review_rejected_${product.id}"))
                }
            }

            if (isOwner) {
                Row {
                    IconButton(onClick = onEdit) {
                        Icon(imageVector = Icons.Default.Edit, contentDescription = tr("Edit"), tint = SalogTextSecondary, modifier = Modifier.size(18.dp))
                    }
                    IconButton(onClick = onDelete) {
                        Icon(imageVector = Icons.Default.DeleteOutline, contentDescription = tr("Delete"), tint = SalogRed, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }
}

private fun sellerFirstImageUrl(raw: String): String {
    val trimmed = raw.trim()
    if (trimmed.startsWith("[")) {
        try {
            val array = org.json.JSONArray(trimmed)
            if (array.length() > 0) return array.optString(0).trim()
        } catch (_: Exception) {}
    }
    return trimmed.split(",").firstOrNull()?.trim().orEmpty()
}

private fun formatMoneyInput(value: Double): String =
    if (value % 1.0 == 0.0) value.toLong().toString() else value.toString()

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AddEditProductDialog(
    product: Product?,
    repository: com.example.data.repository.SalogRepository,
    currentSellerId: String = "",
    currentSellerName: String = "Merchant",
    currentSellerAvatar: String = "",
    onDismiss: () -> Unit,
    onSave: (Product) -> Unit
) {
    // No manual "Sell as" choice (see ProductUploadDialog, Marketplace's own uploader, which
    // this mirrors). A NEW listing is automatically attributed to whichever identity this phone
    // is currently "acting as" (ActiveIdentityStore). An EXISTING listing's identity is permanently
    // fixed to whatever it was created as: repository.updateProduct already pins sellerId to the
    // original owner no matter what is sent, so letting a picker here change pageId/pageName used
    // to produce a listing whose displayed "Page" and real sellerId silently disagreed - it is now
    // simply not offered, closing that gap instead of just hiding it.
    val allPagesForShop by repository.allPages.collectAsState(initial = emptyList())
    // adminPageIds, not teamPageIds: a plain editor must never show up here. A listing's sellerId
    // below always becomes the Page's OWNER (never whoever is actually signing it in), so only
    // owner/admin may create one in the first place - same tier as Sell/Orders in the app
    // (MainApp.kt's canManagePageBusiness) and enforced again server-side by firestore.rules'
    // isPageOwnerOrAdmin, which would otherwise reject the write outright.
    val myAdminPageIds by produceState(emptyList<String>(), currentSellerId) {
        value = if (currentSellerId.isBlank()) emptyList() else PageService.adminPageIds(currentSellerId)
    }
    val myShopPages = remember(allPagesForShop, currentSellerId, myAdminPageIds) {
        allPagesForShop.filter { it.ownerId.isNotBlank() && (it.ownerId == currentSellerId || it.id in myAdminPageIds) }
    }
    val sellAsPageId = product?.let { if (it.isPageShop) it.pageId.orEmpty() else "" }
        ?: ActiveIdentityStore.activePageId().orEmpty()
    val sellingAsPage = remember(myShopPages, sellAsPageId) { myShopPages.firstOrNull { it.id == sellAsPageId } }
    var title by remember { mutableStateOf(product?.title ?: "") }
    var description by remember { mutableStateOf(product?.description ?: "") }
    var priceNgnText by remember { mutableStateOf(product?.priceNgn?.let { formatMoneyInput(it) } ?: "") }
    var stockText by remember { mutableStateOf(product?.stock?.toString() ?: "") }
    var errorText by remember { mutableStateOf<String?>(null) }
    // Photos are kept as a list and shown as thumbnails. (They used to be dumped into one text box: a listing with
    // big photos is hundreds of thousands of characters and froze the whole app.)
    val photos = remember { mutableStateListOf<String>().apply { addAll(com.example.util.Base64ImageHelper.parseMediaUrls(product?.imageUrlsJson ?: "")) } }
    // Previously-saved photos exactly as they stood when this dialog opened - compared against the
    // final `photos` list at save time so an OLD photo that gets replaced/removed during this edit
    // has its file deleted from storage too (sessionUploads below only tracks ones uploaded THIS
    // session, which is a separate, already-correct cleanup left untouched).
    val originalPhotos = remember { photos.toList() }
    var photoBusy by remember { mutableStateOf(false) }
    // Photos uploaded in THIS session: if they never reach a saved listing they are removed from storage.
    val sessionUploads = remember { mutableSetOf<String>() }
    var listingSaved by remember { mutableStateOf(false) }
    DisposableEffect(Unit) {
        onDispose { if (!listingSaved) sessionUploads.forEach { com.example.data.media.ImageUploader.deleteQuietly(repository, it) } }
    }
    val dialogContext = LocalContext.current
    val dialogScope = rememberCoroutineScope()
    // Optional product video: uploaded when chosen; shown in the Videos tab with a Buy card once the listing is saved.
    var videoUrl by remember { mutableStateOf(product?.videoUrl ?: "") }
    var videoBusy by remember { mutableStateOf(false) }
    var videoStatus by remember { mutableStateOf("") }
    var newVideoUrl by remember { mutableStateOf<String?>(null) }   // uploaded now; removed again if the listing is not saved
    DisposableEffect(Unit) {
        onDispose { if (!listingSaved) newVideoUrl?.let { u -> dialogScope.launch { try { com.example.data.media.VideoUploader.deleteRemote(repository, u) } catch (_: Throwable) {} } } }
    }
    val videoPicker = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()
    ) { uri: android.net.Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        videoBusy = true; videoStatus = "Preparing video..."; errorText = null
        dialogScope.launch {
            try {
                val url = com.example.data.media.VideoUploader.upload(dialogContext, repository, uri) { videoStatus = it }
                newVideoUrl?.let { old -> try { com.example.data.media.VideoUploader.deleteRemote(repository, old) } catch (_: Throwable) {} }
                newVideoUrl = url; videoUrl = url
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                errorText = e.message ?: "The video could not be added. Please try again."
            }
            videoBusy = false; videoStatus = ""
        }
    }
    val photoPicker = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()
    ) { uri: android.net.Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        if (photos.size >= 5) { errorText = "You can add up to 5 photos."; return@rememberLauncherForActivityResult }
        photoBusy = true
        dialogScope.launch {
            var failMsg: String? = null
            val data = try {
                com.example.data.media.ImageUploader.upload(dialogContext, repository, uri, smallCopy = true)
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { failMsg = com.example.util.friendlyError(e, "Could not upload the photo. Please try again."); null }
            photoBusy = false
            when {
                data.isNullOrBlank() -> errorText = failMsg?.takeIf { it.isNotBlank() } ?: "Could not upload this photo. Check your internet and try again."
                else -> { photos.add(data); sessionUploads.add(data); errorText = null }
            }
        }
    }
    var category by remember { mutableStateOf(product?.category ?: "") }
    val zoneRows = remember { zoneRowsFor(product) }
    var zoneError by remember { mutableStateOf<String?>(null) }
    // Size/Color (each with an optional real photo per colour) + any extra option, all in one
    // state holder - see VariantsEditorState. Pre-filled from the saved listing when editing.
    val variantsState = remember { VariantsEditorState(product) }
    var variantError by remember { mutableStateOf<String?>(null) }
    var deliveryDays by remember { mutableStateOf(product?.deliveryDays ?: "") }
    // GIG Logistics real-courier fulfilment - see the matching toggle in ProductUploadDialog for
    // what it means. Pre-filled from the saved listing when editing.
    var shipViaGigLogistics by remember { mutableStateOf(product?.shipViaGigLogistics ?: false) }
    var weightKgText by remember { mutableStateOf(product?.weightKg?.takeIf { it > 0.0 }?.toString() ?: "") }
    var weightError by remember { mutableStateOf<String?>(null) }
    var giglStationError by remember { mutableStateOf<String?>(null) }
    // Whether this seller's own GIG Logistics pickup is actually usable yet - same readiness check as
    // ProductUploadDialog's "new listing" dialog, mirrored here so an EDIT can't turn GIGL on with
    // nothing configured either (the buyer would otherwise only discover the dead-end at checkout).
    val currentUser by repository.currentUser.collectAsState(initial = null)
    // Optional alternative to plain weight: pick one of GIG Logistics' own standard box sizes
    // instead - see the matching feature/comment in ProductUploadDialog and
    // GiglPackageTypePickerDialog. Pre-filled from the saved listing when editing one that already
    // has a box chosen (giglBoxDescription non-blank); blank/0.0 for every other listing, same
    // "missing means off" convention as every other optional field pre-filled above.
    var useBoxSize by remember { mutableStateOf(!product?.giglBoxDescription.isNullOrBlank()) }
    var selectedBoxDescription by remember { mutableStateOf(product?.giglBoxDescription ?: "") }
    var selectedBoxLengthCm by remember { mutableStateOf(product?.giglBoxLengthCm ?: 0.0) }
    var selectedBoxHeightCm by remember { mutableStateOf(product?.giglBoxHeightCm ?: 0.0) }
    var selectedBoxWidthCm by remember { mutableStateOf(product?.giglBoxWidthCm ?: 0.0) }
    var selectedBoxWeightKg by remember { mutableStateOf(if (!product?.giglBoxDescription.isNullOrBlank()) (product?.weightKg ?: 0.0) else 0.0) }
    var showPackageTypeDialog by remember { mutableStateOf(false) }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = SalogTextPrimary,
        unfocusedTextColor = SalogTextPrimary,
        focusedBorderColor = com.example.ui.theme.ColorTheme.brand
    )

    Dialog(onDismissRequest = onDismiss) {
        Card(
            modifier = Modifier.fillMaxWidth().fillMaxHeight(0.85f),
            shape = RoundedCornerShape(20.dp),
            colors = CardDefaults.cardColors(containerColor = SalogSurface),
            border = androidx.compose.foundation.BorderStroke(1.dp, SalogPurplePrimary)
        ) {
            Column(modifier = Modifier.padding(16.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = if (product == null) tr("Add New Product") else tr("Edit Product"),
                        color = SalogTextPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 17.sp
                    )
                    IconButton(onClick = onDismiss) {
                        Icon(imageVector = Icons.Default.Close, contentDescription = tr("Close"), tint = SalogTextSecondary)
                    }
                }

                HorizontalDivider(color = SalogSurfaceBorder, modifier = Modifier.padding(vertical = 8.dp))

                LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    item {
                        OutlinedTextField(
                            value = title,
                            onValueChange = { title = it },
                            label = { Text(tr("Product Title *")) },
                            modifier = Modifier.fillMaxWidth(),
                            colors = fieldColors
                        )
                    }
                    item {
                        OutlinedTextField(
                            value = description,
                            onValueChange = { description = it },
                            label = { Text(tr("Description")) },
                            modifier = Modifier.fillMaxWidth().height(90.dp),
                            colors = fieldColors
                        )
                    }
                    item {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = priceNgnText,
                                onValueChange = {
                                    if (it.length <= 12 && it.count { c -> c == '.' } <= 1 && it.all { c -> c.isDigit() || c == '.' }) {
                                        priceNgnText = it
                                    }
                                },
                                label = { Text(tr("Price in Naira (₦) *")) },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                modifier = Modifier.weight(1f),
                                singleLine = true,
                                colors = fieldColors
                            )
                            OutlinedTextField(
                                value = stockText,
                                onValueChange = { if (it.length <= 9 && it.all { c -> c.isDigit() }) stockText = it },
                                label = { Text(tr("Stock Qty *")) },
                                enabled = !variantsState.hasAnyChoice(),
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                modifier = Modifier.weight(1f),
                                singleLine = true,
                                colors = fieldColors,
                                supportingText = if (!variantsState.hasAnyChoice()) null else { { Text(tr("set below, per option, instead")) } }
                            )
                        }
                    }
                    item { VariantsEditor(state = variantsState, availablePhotos = photos, error = variantError, colors = fieldColors) }
                    item {
                        // one of the list the server accepts; a listing saved before the list keeps its own until changed
                        val choices = remember(product?.category) {
                            val own = product?.category?.trim().orEmpty()
                            val list = com.example.util.MarketCategories.ALL
                            if (own.isNotBlank() && list.none { it.equals(own, ignoreCase = true) }) list + own else list
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(tr("Category *"), fontSize = 13.sp, fontWeight = FontWeight.Medium, color = SalogTextMuted)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                choices.forEach { cat ->
                                    FormChip(text = cat, selected = category.equals(cat, ignoreCase = true)) { category = cat }
                                }
                            }
                        }
                    }
                    if (myShopPages.isNotEmpty()) {
                        item {
                            Row(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                                    .border(1.dp, SalogSurfaceBorder, RoundedCornerShape(10.dp)).padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Icon(if (sellingAsPage != null) Icons.Default.Storefront else Icons.Default.Person, null, tint = com.example.ui.theme.ColorTheme.brand)
                                Column {
                                    Text(tr("Selling as ${sellingAsPage?.name ?: "yourself"}"), fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = SalogTextPrimary)
                                    Text(
                                        tr(if (sellingAsPage != null) "Buyers will see this product in the page's shop. Orders and money go to the page's owner, not to you."
                                        else if (product == null) "To list this as one of your pages instead, switch identity from your Profile first."
                                        else "This listing's identity is fixed from when it was created."),
                                        fontSize = 11.sp, color = SalogTextSecondary
                                    )
                                }
                            }
                        }
                    }
                    // Same reasoning as ProductUploadDialog's matching section: a GIGL shipment is priced
                    // live by GIGL itself at checkout and tracked live once shipped, so neither the
                    // seller's own zone-price table nor the free-text delivery-time field applies - both
                    // are hidden (and overridden at save time below, including the zone table no longer
                    // being allowed to block saving) whenever GIGL is on, same as the "new listing" dialog.
                    if (!shipViaGigLogistics) {
                        item { DeliveryZonesEditor(rows = zoneRows, error = zoneError, colors = fieldColors) }
                        item {
                            OutlinedTextField(
                                value = deliveryDays,
                                onValueChange = { deliveryDays = it },
                                label = { Text(tr("Delivery time (optional)")) },
                                placeholder = { Text(tr("e.g. 2-4 business days")) },
                                modifier = Modifier.fillMaxWidth(),
                                singleLine = true,
                                colors = fieldColors
                            )
                        }
                    } else {
                        item {
                            Text(
                                tr("Delivery price and time: both handled live by the courier - priced for the buyer at checkout, then shown as real tracking once this item ships. Nothing to set here."),
                                fontSize = 11.5.sp, lineHeight = 15.sp, color = SalogTextSecondary
                            )
                        }
                    }
                    item {
                        val brand = com.example.ui.theme.ColorTheme.brand
                        Column(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                                .border(1.dp, if (shipViaGigLogistics) brand else SalogSurfaceBorder, RoundedCornerShape(10.dp))
                                .padding(12.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Icon(Icons.Default.LocalShipping, null, tint = brand, modifier = Modifier.size(20.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(tr("Ship with a tracked courier"), fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = SalogTextPrimary)
                                    Text(
                                        tr("A real courier picks up and delivers this item, with live tracking. The buyer pays the courier's real cost instead of the fee above."),
                                        fontSize = 11.sp, color = SalogTextSecondary
                                    )
                                }
                                Switch(
                                    checked = shipViaGigLogistics,
                                    onCheckedChange = { shipViaGigLogistics = it; if (!it) { weightError = null; giglStationError = null } },
                                    colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = brand),
                                    modifier = Modifier.testTag("switch_gig_logistics")
                                )
                            }
                            if (shipViaGigLogistics) {
                                Spacer(modifier = Modifier.height(10.dp))
                                // Plain weight vs. picking one of GIGL's own standard box sizes -
                                // same optional alternative as ProductUploadDialog's matching toggle,
                                // see its own comment there for why only one is shown at a time.
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    FilterChip(
                                        selected = !useBoxSize,
                                        onClick = { useBoxSize = false; weightError = null },
                                        label = { Text(tr("Enter weight")) }
                                    )
                                    FilterChip(
                                        selected = useBoxSize,
                                        onClick = {
                                            useBoxSize = true; weightError = null
                                            if (selectedBoxDescription.isBlank()) showPackageTypeDialog = true
                                        },
                                        label = { Text(tr("Pick a box size")) }
                                    )
                                }
                                Spacer(modifier = Modifier.height(10.dp))
                                if (useBoxSize) {
                                    if (selectedBoxDescription.isNotBlank()) {
                                        Surface(
                                            shape = RoundedCornerShape(10.dp),
                                            color = Color.White,
                                            border = androidx.compose.foundation.BorderStroke(1.dp, SalogSurfaceBorder),
                                            modifier = Modifier.fillMaxWidth()
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(10.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                                            ) {
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(selectedBoxDescription, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = SalogTextPrimary)
                                                    Text(
                                                        tr("${selectedBoxLengthCm} × ${selectedBoxHeightCm} × ${selectedBoxWidthCm} cm, ${selectedBoxWeightKg} kg"),
                                                        fontSize = 11.sp, color = SalogTextSecondary
                                                    )
                                                }
                                                TextButton(onClick = { showPackageTypeDialog = true }, contentPadding = PaddingValues(0.dp)) {
                                                    Text(tr("Change"), color = brand, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                                }
                                            }
                                        }
                                    } else {
                                        OutlinedButton(onClick = { showPackageTypeDialog = true }, modifier = Modifier.fillMaxWidth()) {
                                            Text(tr("Choose a box size"))
                                        }
                                    }
                                    weightError?.let {
                                        Spacer(modifier = Modifier.height(4.dp))
                                        Text(it, color = SalogRed, fontSize = 12.sp)
                                    }
                                } else {
                                    OutlinedTextField(
                                        value = weightKgText,
                                        onValueChange = {
                                            if (it.length <= 8 && it.count { c -> c == '.' } <= 1 && it.all { c -> c.isDigit() || c == '.' }) {
                                                weightKgText = it
                                                val parsed = it.toDoubleOrNull()
                                                if (parsed != null && parsed > 0) weightError = null
                                            }
                                        },
                                        label = { Text(tr("Item weight (kg) *")) },
                                        placeholder = { Text(tr("e.g. 1.5")) },
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                        modifier = Modifier.fillMaxWidth().testTag("input_product_weight"),
                                        singleLine = true,
                                        isError = weightError != null,
                                        supportingText = weightError?.let { msg -> { Text(msg) } },
                                        colors = fieldColors
                                    )
                                }
                                giglStationError?.let {
                                    Spacer(modifier = Modifier.height(8.dp))
                                    Text(it, color = SalogRed, fontSize = 12.sp)
                                }
                            }
                        }
                    }
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(tr("Product video (optional)"), color = SalogTextSecondary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            Text(tr("Buyers will also see it while scrolling Videos, with a Buy button for this product."), color = SalogTextSecondary, fontSize = 11.sp)
                            Row(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                                    .border(1.dp, SalogSurfaceBorder, RoundedCornerShape(10.dp))
                                    .clickable(enabled = !videoBusy) {
                                        videoPicker.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.VideoOnly))
                                    }.padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                if (videoBusy) CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                                else Icon(Icons.Default.Videocam, null, tint = com.example.ui.theme.ColorTheme.brand, modifier = Modifier.size(22.dp))
                                Text(
                                    tr(when {
                                        videoBusy -> videoStatus.ifBlank { "Uploading video..." }
                                        videoUrl.isNotBlank() -> "Video added. Tap to change"
                                        else -> "Add a video"
                                    }),
                                    color = com.example.ui.theme.ColorTheme.brand, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.weight(1f)
                                )
                                if (videoUrl.isNotBlank() && !videoBusy) Text(
                                    tr("Remove"), color = SalogRed, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.clickable {
                                        newVideoUrl?.let { u -> dialogScope.launch { try { com.example.data.media.VideoUploader.deleteRemote(repository, u) } catch (_: Throwable) {} }; newVideoUrl = null }
                                        videoUrl = ""
                                    }
                                )
                            }
                        }
                    }
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(tr("Photos * (${photos.size}/5)"), color = SalogTextSecondary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            androidx.compose.foundation.lazy.LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(photos.size) { i ->
                                    Box(modifier = Modifier.size(78.dp)) {
                                        AsyncImage(
                                            model = com.example.util.Base64ImageHelper.resolveImageModel(photos[i], 300),
                                            contentDescription = tr("Photo ${i + 1}"),
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp))
                                        )
                                        Box(
                                            modifier = Modifier.align(Alignment.TopEnd).padding(3.dp).size(22.dp).clip(androidx.compose.foundation.shape.CircleShape)
                                                .background(Color.Black.copy(alpha = 0.65f)).clickable {
                                                    val gone = photos.removeAt(i)
                                                    if (sessionUploads.remove(gone)) com.example.data.media.ImageUploader.deleteQuietly(repository, gone)
                                                },
                                            contentAlignment = Alignment.Center
                                        ) { Icon(Icons.Default.Close, "Remove photo", tint = Color.White, modifier = Modifier.size(14.dp)) }
                                    }
                                }
                                if (photos.size < 5) item {
                                    Box(
                                        modifier = Modifier.size(78.dp).clip(RoundedCornerShape(10.dp))
                                            .border(1.dp, SalogSurfaceBorder, RoundedCornerShape(10.dp))
                                            .clickable(enabled = !photoBusy) {
                                                photoPicker.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly))
                                            },
                                        contentAlignment = Alignment.Center
                                    ) {
                                        if (photoBusy) CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
                                        else Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                            Icon(Icons.Default.AddPhotoAlternate, null, tint = com.example.ui.theme.ColorTheme.brand, modifier = Modifier.size(24.dp))
                                            Text(tr("Add"), color = com.example.ui.theme.ColorTheme.brand, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                errorText?.let { message ->
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(text = tr(message), color = SalogRed, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }

                Spacer(modifier = Modifier.height(10.dp))

                Button(
                    onClick = {
                        val price = priceNgnText.trim().toDoubleOrNull()
                        var stock = stockText.trim().toIntOrNull()
                        val (zonesRaw, zonesErrRaw) = validateZoneRows(zoneRows)
                        // A GIGL listing's delivery price is quoted live by GIGL itself at checkout (see
                        // the Delivery section's own comment above) - the seller's zone table is moot, so
                        // it must never block saving even left empty/incomplete. Falls back to an empty
                        // map (never null) rather than discarding whatever the seller may have entered
                        // before turning GIGL on - that data is simply unused while GIGL stays on.
                        val zones = if (shipViaGigLogistics) (zonesRaw ?: emptyMap()) else zonesRaw
                        val zonesErr = if (shipViaGigLogistics) null else zonesErrRaw
                        val (variants, variantsErr) = validateVariants(variantsState)

                        if (title.isBlank()) {
                            errorText = "Please enter the product title."
                            return@Button
                        }
                        if (price == null || price <= 0.0) {
                            errorText = "Enter a valid price greater than ₦0."
                            return@Button
                        }
                        variantError = variantsErr
                        if (variantsErr != null) {
                            errorText = variantsErr
                            return@Button
                        }
                        if (variants != null) stock = variants.totalStock // tracked per option instead; the plain field above is now disabled
                        if (stock == null || stock < 0) {
                            errorText = "Enter a valid stock quantity (0 or more)."
                            return@Button
                        }
                        zoneError = zonesErr
                        if (zones == null) {
                            errorText = zonesErr
                            return@Button
                        }
                        if (category.isBlank()) {
                            errorText = "Please choose a category."
                            return@Button
                        }
                        val weightKg = weightKgText.trim().toDoubleOrNull()
                        if (shipViaGigLogistics && useBoxSize && selectedBoxDescription.isBlank()) {
                            weightError = "Please choose a box size"
                            errorText = "Please choose a box size."
                            return@Button
                        }
                        if (shipViaGigLogistics && !useBoxSize && (weightKg == null || !weightKg.isFinite() || weightKg <= 0.0)) {
                            weightError = "Enter the item's real weight in kg"
                            errorText = "Enter the item's real weight in kg."
                            return@Button
                        }
                        if (shipViaGigLogistics) {
                            val homeMode = currentUser?.giglPickupMode == "HOME"
                            val giglReady = if (homeMode) {
                                com.example.data.model.GiglHomeAddress.parse(currentUser?.giglHomeAddressJson.orEmpty()).isComplete
                            } else {
                                !currentUser?.giglStationId.isNullOrBlank()
                            }
                            if (!giglReady) {
                                giglStationError = if (homeMode) {
                                    "Finish your courier home pickup address in Wallet before listing this item"
                                } else {
                                    "Set your courier pickup station before listing this item"
                                }
                                errorText = giglStationError
                                return@Button
                            }
                        }
                        if (videoBusy) {
                            errorText = "Please wait, the video is still uploading."
                            return@Button
                        }
                        if (photoBusy) {
                            errorText = "Please wait, the photo is still being prepared."
                            return@Button
                        }
                        if (photos.isEmpty()) {
                            errorText = "Add at least one photo."
                            return@Button
                        }
                        if (product == null && currentSellerId.isBlank()) {
                            errorText = "Your account is still loading. Please try again in a moment."
                            return@Button
                        }
                        errorText = null
                        listingSaved = true

                        val imageUrlsJson = com.example.util.Base64ImageHelper.formatMediaUrls(photos.toList())
                        val shopPage = sellingAsPage
                        val prod = product?.copy(
                            title = title.trim(),
                            description = description.trim(),
                            priceNgn = price,
                            stock = stock,
                            variantsJson = variants?.toJson() ?: "",
                            imageUrlsJson = imageUrlsJson,
                            category = category.trim(),
                            deliveryFeeNgn = com.example.util.DeliveryZones.minFee(zones),
                            deliveryZonesJson = com.example.util.DeliveryZones.toJson(zones),
                            // GIGL ignores whatever is in the (now-hidden, for GIGL) text field above and
                            // always gets the same honest, generic phrase - see ProductDetailScreen's
                            // matching display and the field's own comment above for why.
                            deliveryDays = if (shipViaGigLogistics) "Tracked live via courier" else deliveryDays.trim().ifBlank { "2-4 business days" },
                            shipViaGigLogistics = shipViaGigLogistics,
                            weightKg = if (shipViaGigLogistics) (if (useBoxSize) selectedBoxWeightKg else (weightKg ?: 1.0)) else 1.0,
                            giglBoxDescription = if (shipViaGigLogistics && useBoxSize) selectedBoxDescription else null,
                            giglBoxLengthCm = if (shipViaGigLogistics && useBoxSize) selectedBoxLengthCm else null,
                            giglBoxHeightCm = if (shipViaGigLogistics && useBoxSize) selectedBoxHeightCm else null,
                            giglBoxWidthCm = if (shipViaGigLogistics && useBoxSize) selectedBoxWidthCm else null,
                            videoUrl = videoUrl,
                            // Identity is locked at creation (sellAsPageId can no longer change on
                            // edit - see above), so isPageShop/pageId are left exactly as they were;
                            // only the page's current display name/avatar are refreshed when still
                            // reachable, falling back to what was already stored otherwise instead of
                            // silently "un-paging" the listing if this editor can no longer see it.
                            isPageShop = product.isPageShop,
                            pageId = product.pageId,
                            pageName = shopPage?.name ?: product.pageName,
                            sellerName = shopPage?.name ?: product.sellerName,
                            sellerAvatar = shopPage?.avatarUrl ?: product.sellerAvatar
                        ) ?: Product(
                            id = com.example.util.ListingRules.newId(),
                            title = title.trim(),
                            description = description.trim(),
                            priceNgn = price,
                            stock = stock,
                            variantsJson = variants?.toJson() ?: "",
                            imageUrlsJson = imageUrlsJson,
                            // The Page's own owner, never whoever is actually signing in and
                            // creating this listing (an admin, say) - see the Sell-as-a-Page
                            // note on firestore.rules' /products create rule for why.
                            sellerId = shopPage?.ownerId?.takeIf { it.isNotBlank() } ?: currentSellerId,
                            sellerName = shopPage?.name ?: currentSellerName,
                            sellerAvatar = shopPage?.avatarUrl ?: currentSellerAvatar,
                            isPageShop = shopPage != null,
                            pageId = shopPage?.id,
                            pageName = shopPage?.name,
                            category = category.trim(),
                            deliveryFeeNgn = com.example.util.DeliveryZones.minFee(zones),
                            deliveryZonesJson = com.example.util.DeliveryZones.toJson(zones),
                            // GIGL ignores whatever is in the (now-hidden, for GIGL) text field above and
                            // always gets the same honest, generic phrase - see ProductDetailScreen's
                            // matching display and the field's own comment above for why.
                            deliveryDays = if (shipViaGigLogistics) "Tracked live via courier" else deliveryDays.trim().ifBlank { "2-4 business days" },
                            shipViaGigLogistics = shipViaGigLogistics,
                            weightKg = if (shipViaGigLogistics) (if (useBoxSize) selectedBoxWeightKg else (weightKg ?: 1.0)) else 1.0,
                            giglBoxDescription = if (shipViaGigLogistics && useBoxSize) selectedBoxDescription else null,
                            giglBoxLengthCm = if (shipViaGigLogistics && useBoxSize) selectedBoxLengthCm else null,
                            giglBoxHeightCm = if (shipViaGigLogistics && useBoxSize) selectedBoxHeightCm else null,
                            giglBoxWidthCm = if (shipViaGigLogistics && useBoxSize) selectedBoxWidthCm else null,
                            videoUrl = videoUrl
                        )
                        // Any OLD (pre-existing when this dialog opened) photo or video that didn't make it
                        // into what's being saved now was replaced or removed during this edit - nothing else
                        // references it once this save lands, so delete it from storage instead of leaving it
                        // orphaned forever. Never touches a session upload (sessionUploads/newVideoUrl already
                        // have their own, separate cleanup above) or anything still present in the final list.
                        originalPhotos.filter { it !in photos }.forEach { stale ->
                            com.example.data.media.ImageUploader.deleteQuietly(repository, stale)
                        }
                        val oldVideoUrl = product?.videoUrl.orEmpty()
                        if (oldVideoUrl.isNotBlank() && oldVideoUrl != videoUrl) {
                            kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch {
                                try { com.example.data.media.VideoUploader.deleteRemote(repository, oldVideoUrl) } catch (_: Throwable) {}
                            }
                        }
                        onSave(prod)
                    },
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                ) {
                    Text(tr("Save Product"), color = com.example.ui.theme.ColorTheme.onPrimary, fontWeight = FontWeight.Bold)
                }
            }
        }
    }

    if (showPackageTypeDialog) {
        com.example.ui.components.GiglPackageTypePickerDialog(
            repository = repository,
            initialDescription = selectedBoxDescription,
            onDismiss = {
                showPackageTypeDialog = false
                // Same fallback as ProductUploadDialog's matching dialog: opened automatically with
                // nothing chosen yet (see the chip's onClick above), so dismissing without picking
                // anything quietly falls back to the weight chip instead of a dead-end button.
                if (selectedBoxDescription.isBlank()) useBoxSize = false
            },
            onConfirm = { type ->
                selectedBoxDescription = type.description
                selectedBoxLengthCm = type.lengthCm
                selectedBoxHeightCm = type.heightCm
                selectedBoxWidthCm = type.widthCm
                selectedBoxWeightKg = type.weightKg
                weightError = null
                showPackageTypeDialog = false
            }
        )
    }
}

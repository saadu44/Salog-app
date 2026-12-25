package com.example.ui.marketplace

import com.example.util.tr
import com.example.ui.components.textHeight
import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.model.DeliveryAddress
import com.example.data.model.GiglStation
import com.example.data.model.Order
import com.example.data.model.Product
import com.example.data.model.stockFor
import com.example.data.repository.SalogRepository
import com.example.ui.components.GiglStationPickerDialog
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.theme.ColorTheme
import com.example.util.CurrencyUtils
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import kotlin.math.abs

/** One line of a page-shop cart: a product, how many, and which Size/Color/etc combination ("" for
 * a plain product). [key] is what the cart map (in PagesUi.kt) is actually keyed by, since the SAME
 * product can appear twice with two different variants - a plain productId could not tell those apart. */
data class CartLine(val product: Product, val quantity: Int, val variant: String = "") {
    val key: String get() = "${product.id}|$variant"
}

/**
 * Several products from the same page's shop, picked for one checkout.
 * Shows each line, a delivery address, the combined total, then opens [CartCheckoutModal] to pay once.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PageCartSheet(
    items: List<CartLine>,
    repository: SalogRepository,
    onDismiss: () -> Unit,
    onQtyChange: (String, Int) -> Unit,
    onRemove: (String) -> Unit,
    onSuccess: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val addresses by repository.allAddresses.collectAsState(initial = emptyList())
    var selectedAddress by remember { mutableStateOf<DeliveryAddress?>(null) }
    var showAddAddress by remember { mutableStateOf(false) }
    var showPay by remember { mutableStateOf(false) }

    // Only asked when at least one cart line ships with a real GIG Logistics courier (see
    // Product.shipViaGigLogistics) - everything in this cart travels together in one shipment, so
    // one GIGL line pulls the whole order onto GIGL and needs the buyer's own nearest branch.
    var buyerGiglStation by remember { mutableStateOf<GiglStation?>(null) }
    var buyerGiglStateName by remember { mutableStateOf("") }
    var showGiglStationPicker by remember { mutableStateOf(false) }
    // "BRANCH" (default, unchanged behavior) = the buyer picks their own nearest GIGL branch above;
    // "HOME" = GIGL delivers straight to the delivery address already chosen above instead - no new
    // address UI, selectedAddress IS the home address.
    var buyerGiglPickupMode by remember { mutableStateOf("BRANCH") }
    // Live, non-binding price for the WHOLE cart (one combined GIGL shipment - see
    // SalogRepository.quoteGiglCartDelivery), fetched right after the buyer picks their branch.
    // null means "not known yet" (loading, or failed - giglQuoteError distinguishes the two); Pay
    // stays disabled the whole time this is null so the buyer never pays a stale/zero fee.
    var giglDeliveryFee by remember { mutableStateOf<Double?>(null) }
    var giglQuoteLoading by remember { mutableStateOf(false) }
    var giglQuoteError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(addresses) {
        if (selectedAddress == null && addresses.isNotEmpty()) selectedAddress = addresses.firstOrNull { it.isDefault } ?: addresses.first()
    }
    // Same as CheckoutSheet: the Buyer Protection fee is the admin's, read from the server. Until it
    // is known (feeKnown) no fee and no total are shown here, and Pay stays off.
    LaunchedEffect(Unit) { com.example.data.payment.FeeConfig.awaitEscrowFee() }
    val feeKnown = com.example.data.payment.FeeConfig.escrowFeeKnown
    val feeWaitText = com.example.data.payment.FeeConfig.escrowWaitText()   // shown in place of the fee / total until then

    val lines = items.filter { it.quantity > 0 }
    val needsGigl = lines.any { it.product.shipViaGigLogistics }
    val subtotal = lines.sumOf { it.product.priceNgn * it.quantity }
    val address = selectedAddress
    // A GIGL cart ignores every line's own flat/zone fee entirely - its delivery fee is the one
    // live quote above instead (see quoteGiglCartDelivery/giglDeliveryFee), same as CheckoutSheet.
    // Otherwise ONE delivery for the whole cart (one seller, one parcel, one address): the dearest of
    // the lines' fees, once - as /api/orders/cart-initialize prices it (until 27 November 2026 every
    // line paid its own).
    val deliveryFee = if (needsGigl) (giglDeliveryFee ?: 0.0)
        else lines.maxOfOrNull { (com.example.util.DeliveryZones.feeFor(it.product, address?.state) ?: it.product.deliveryFeeNgn) } ?: 0.0
    val notDelivered = !needsGigl && address != null && lines.any { com.example.util.DeliveryZones.feeFor(it.product, address.state) == null && com.example.util.DeliveryZones.parse(it.product.deliveryZonesJson).isNotEmpty() }
    val escrowFee = com.example.data.payment.FeeConfig.escrowFee(subtotal)
    val totalNgn = subtotal + deliveryFee + escrowFee
    val orderLimitMessage = com.example.data.payment.FeeConfig.orderLimitMessage(subtotal)

    val fetchGiglQuote: suspend () -> Unit = {
        val station = buyerGiglStation
        val addr = selectedAddress
        val ready = if (buyerGiglPickupMode == "HOME") addr != null else station != null
        if (ready && lines.isNotEmpty()) {
            giglQuoteLoading = true
            giglQuoteError = null
            repository.quoteGiglCartDelivery(
                lines.map { Triple(it.product.id, it.quantity, it.variant) },
                station?.id.orEmpty(), station?.name.orEmpty(), buyerGiglStateName,
                buyerGiglPickupMode = buyerGiglPickupMode,
                buyerHomeAddress = if (buyerGiglPickupMode == "HOME") addr?.toFormattedString().orEmpty() else ""
            ).onSuccess { giglDeliveryFee = it }
                .onFailure { giglQuoteError = com.example.util.friendlyError(it, "Could not get a delivery price. Please try again.") }
            giglQuoteLoading = false
        }
    }
    LaunchedEffect(buyerGiglStation?.id, buyerGiglPickupMode, selectedAddress?.id, lines.map { it.key to it.quantity }) {
        giglDeliveryFee = null
        giglQuoteError = null
        if (needsGigl) fetchGiglQuote()
    }

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp), containerColor = ColorTheme.background) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp).padding(bottom = 28.dp)) {
            Text(tr("Your cart"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Spacer(Modifier.height(10.dp))
            if (lines.isEmpty()) {
                Text(tr("Your cart is empty."), color = ColorTheme.textSecondary, fontSize = 13.5.sp, modifier = Modifier.padding(vertical = 20.dp))
            } else {
                Column(Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    lines.forEach { line ->
                        val p = line.product
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            AsyncImage(
                                model = optimizeDisplayUrl(p.imageUrlsJson.split(",").firstOrNull()?.trim().orEmpty(), 200),
                                contentDescription = null, contentScale = ContentScale.Crop,
                                modifier = Modifier.size(52.dp).clip(RoundedCornerShape(10.dp)).background(ColorTheme.surfaceVariant)
                            )
                            Spacer(Modifier.width(10.dp))
                            Column(Modifier.weight(1f)) {
                                Text(p.title, color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp, maxLines = 1)
                                if (line.variant.isNotBlank()) Text(line.variant, color = ColorTheme.primary, fontSize = 11.sp, maxLines = 1)
                                Text(CurrencyUtils.formatNgn(p.priceNgn), color = ColorTheme.textSecondary, fontSize = 12.sp)
                            }
                            IconButton(onClick = { if (line.quantity <= 1) onRemove(line.key) else onQtyChange(line.key, line.quantity - 1) }, modifier = Modifier.size(28.dp)) {
                                Icon(Icons.Default.Remove, contentDescription = tr("Less"), modifier = Modifier.size(16.dp))
                            }
                            Text("${line.quantity}", color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 4.dp))
                            IconButton(
                                // (100 at most in one order line: the server refuses more)
                                onClick = { val max = (p.stockFor(line.variant).takeIf { it > 0 } ?: 99).coerceAtMost(100); if (line.quantity < max) onQtyChange(line.key, line.quantity + 1) },
                                modifier = Modifier.size(28.dp)
                            ) { Icon(Icons.Default.Add, contentDescription = tr("More"), modifier = Modifier.size(16.dp)) }
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
                Text(tr("Delivery address"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp)
                Spacer(Modifier.height(6.dp))
                if (addresses.isEmpty()) {
                    OutlinedButton(onClick = { showAddAddress = true }, modifier = Modifier.fillMaxWidth()) { Text(tr("Add a delivery address")) }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        addresses.forEach { a ->
                            val picked = a.id == address?.id
                            Row(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                                    .background(if (picked) ColorTheme.primaryTint else ColorTheme.surface)
                                    .clickable { selectedAddress = a }
                                    .padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                RadioButton(selected = picked, onClick = { selectedAddress = a })
                                Column(Modifier.weight(1f)) {
                                    Text(a.recipientName, color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                                    Text("${a.street}, ${a.city}, ${a.state}", color = ColorTheme.textSecondary, fontSize = 11.5.sp, maxLines = 1)
                                }
                            }
                        }
                        TextButton(onClick = { showAddAddress = true }) { Text(tr("Add another address")) }
                    }
                }
                if (notDelivered) Text(tr("One of these sellers does not deliver to ${address?.state}. Pick another address."), color = ColorTheme.error, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))

                if (needsGigl) {
                    Spacer(Modifier.height(14.dp))
                    Text(tr("Courier delivery"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        tr("One or more items in this cart ship through our logistics partner, a real tracked courier."),
                        color = ColorTheme.textSecondary, fontSize = 11.5.sp, lineHeight = 15.sp
                    )
                    Spacer(Modifier.height(8.dp))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PickupModeOption(
                            label = "Collect at Branch", description = "Pick up at a courier branch",
                            selected = buyerGiglPickupMode != "HOME", modifier = Modifier.weight(1f),
                            onClick = { buyerGiglPickupMode = "BRANCH" }
                        )
                        PickupModeOption(
                            label = "Deliver to Me", description = "To the address above",
                            selected = buyerGiglPickupMode == "HOME", modifier = Modifier.weight(1f),
                            onClick = { buyerGiglPickupMode = "HOME" }
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    if (buyerGiglPickupMode == "HOME") {
                        if (address == null) {
                            Text(tr("Choose or add a delivery address above first."), color = ColorTheme.error, fontSize = 12.sp)
                        } else {
                            when {
                                giglQuoteLoading -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = ColorTheme.primary)
                                    Text(tr("Getting the real delivery price..."), color = ColorTheme.textSecondary, fontSize = 12.sp)
                                }
                                giglQuoteError != null -> Row(
                                    Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(tr(giglQuoteError ?: ""), color = ColorTheme.error, fontSize = 12.sp, modifier = Modifier.weight(1f))
                                    TextButton(onClick = { scope.launch { fetchGiglQuote() } }) {
                                        Text(tr("Retry"), color = ColorTheme.primary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                                giglDeliveryFee != null -> Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(tr("Delivery price:"), color = ColorTheme.textPrimary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    Text(CurrencyUtils.formatNgn(giglDeliveryFee ?: 0.0), color = ColorTheme.textPrimary, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    } else {
                        val station = buyerGiglStation
                        if (station != null) {
                            Row(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(ColorTheme.primaryTint)
                                    .clickable { showGiglStationPicker = true }.padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(station.name, color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                                    Text(tr("Tap to change branch"), color = ColorTheme.textSecondary, fontSize = 11.sp)
                                }
                            }
                            Spacer(Modifier.height(6.dp))
                            when {
                                giglQuoteLoading -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = ColorTheme.primary)
                                    Text(tr("Getting the real delivery price..."), color = ColorTheme.textSecondary, fontSize = 12.sp)
                                }
                                giglQuoteError != null -> Row(
                                    Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(tr(giglQuoteError ?: ""), color = ColorTheme.error, fontSize = 12.sp, modifier = Modifier.weight(1f))
                                    TextButton(onClick = { scope.launch { fetchGiglQuote() } }) {
                                        Text(tr("Retry"), color = ColorTheme.primary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                                giglDeliveryFee != null -> Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(tr("Delivery price:"), color = ColorTheme.textPrimary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    Text(CurrencyUtils.formatNgn(giglDeliveryFee ?: 0.0), color = ColorTheme.textPrimary, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        } else {
                            OutlinedButton(onClick = { showGiglStationPicker = true }, modifier = Modifier.fillMaxWidth()) {
                                Text(tr("Choose your courier branch"))
                            }
                        }
                    }
                }

                Spacer(Modifier.height(14.dp))
                HorizontalDivider(color = ColorTheme.border)
                Spacer(Modifier.height(10.dp))
                // null = not known yet (only the fee can be: see feeKnown above)
                listOf<Pair<String, Double?>>("Subtotal" to subtotal, "Delivery" to deliveryFee, "Salog Buyer Protection" to (if (feeKnown) escrowFee else null)).forEach { (l, v) ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(tr(l), color = ColorTheme.textSecondary, fontSize = 13.sp); Text(if (v != null) CurrencyUtils.formatNgn(v) else feeWaitText, color = ColorTheme.textPrimary, fontSize = 13.sp)
                    }
                    Spacer(Modifier.height(4.dp))
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(tr("Total"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    Text(if (feeKnown) CurrencyUtils.formatNgn(totalNgn) else feeWaitText, color = ColorTheme.primary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                }
                if (orderLimitMessage != null) Text(tr(orderLimitMessage), color = ColorTheme.error, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
                Spacer(Modifier.height(16.dp))
                Button(
                    enabled = feeKnown && address != null && !notDelivered && orderLimitMessage == null &&
                        (!needsGigl || (giglDeliveryFee != null && (buyerGiglPickupMode == "HOME" || buyerGiglStation != null))),
                    onClick = { showPay = true },
                    modifier = Modifier.fillMaxWidth().textHeight(50.dp), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary)
                ) { Text(if (feeKnown) tr("Pay ${CurrencyUtils.formatNgn(totalNgn)}") else feeWaitText, fontWeight = FontWeight.Bold) }
            }
        }
    }

    // A page-shop cart checkout never actually saved a newly-added address (unlike the single-product
    // CheckoutSheet, which does) - it only kept it as this screen's own selectedAddress for the one
    // purchase being made right now. So it never showed up in allAddresses afterward, and buying from
    // a Page's shop again meant typing the whole delivery address in again from scratch. Saving it
    // here, the same way CheckoutSheet does, fixes that without changing how this screen behaves today.
    if (showAddAddress) AddAddressDialog(
        onDismiss = { showAddAddress = false },
        onAddressAdded = { a ->
            selectedAddress = a
            showAddAddress = false
            scope.launch { try { repository.addAddress(a) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {} }
        },
        isFirstAddress = addresses.isEmpty()
    )

    if (showPay && address != null) {
        CartCheckoutModal(
            items = lines, deliveryAddress = address, repository = repository,
            subtotalNgn = subtotal, deliveryFeeNgn = deliveryFee, escrowFeeNgn = escrowFee, totalNgn = totalNgn,
            buyerGiglStation = buyerGiglStation, buyerGiglStateName = buyerGiglStateName, buyerGiglPickupMode = buyerGiglPickupMode,
            onDismiss = { showPay = false },
            onSuccess = { onSuccess() }
        )
    }

    // Choose your GIG Logistics delivery branch (only shown when needsGigl)
    if (showGiglStationPicker) {
        GiglStationPickerDialog(
            repository = repository,
            title = "Choose Your Delivery Branch",
            description = "One or more items in this cart ship through our logistics partner, a real tracked courier. Pick the branch nearest you - pricing is based on the exact route between the seller's branch and yours.",
            initialStationId = buyerGiglStation?.id.orEmpty(),
            initialStateName = buyerGiglStateName,
            confirmLabel = "Choose",
            onDismiss = { showGiglStationPicker = false },
            onConfirm = { station, stateName ->
                buyerGiglStation = station
                buyerGiglStateName = stateName
                showGiglStationPicker = false
            }
        )
    }
}

private fun isAllowedCartCheckoutUri(uri: Uri): Boolean {
    if (uri.scheme != "https") return false
    val host = uri.host?.lowercase() ?: return false
    return host == "paystack.co" || host.endsWith(".paystack.co") || host == "paystack.com" || host.endsWith(".paystack.com")
}

/** Pays for several products (from one seller's shop) in a single Paystack charge; they become ONE order the seller reviews and accepts together. */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun CartCheckoutModal(
    items: List<CartLine>,
    deliveryAddress: DeliveryAddress,
    subtotalNgn: Double,
    deliveryFeeNgn: Double,
    escrowFeeNgn: Double,
    totalNgn: Double,
    // Only set when needsGigl was true in PageCartSheet (at least one line ships via a real GIGL
    // courier): the buyer's own chosen GIG Logistics delivery branch. Sent to the server so it can be
    // stored on the order alongside deliveryAddress - never used to compute a price here.
    buyerGiglStation: GiglStation? = null,
    buyerGiglStateName: String = "",
    // "" (default) = today's only mode, a branch (buyerGiglStation above); "HOME" = deliver to
    // deliveryAddress instead - that field is already sent below regardless.
    buyerGiglPickupMode: String = "",
    repository: SalogRepository,
    onDismiss: () -> Unit,
    onSuccess: (Order) -> Unit
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    var isInitializing by remember { mutableStateOf(true) }
    var serverAccessCode by rememberSaveable { mutableStateOf<String?>(null) }
    var serverReference by rememberSaveable { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableIntStateOf(0) }
    var isVerifying by remember { mutableStateOf(false) }
    var stepText by remember { mutableStateOf("Securing order with Salog Buyer Protection...") }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var paidReference by rememberSaveable { mutableStateOf<String?>(null) }
    // True only when the server confirms the payment was REFUNDED instead of turned into an order (item
    // sold out, price already used, etc.) - that reference will NEVER get an order, so "Retry" must start
    // a fresh checkout instead of re-polling a dead one forever.
    var checkoutDead by remember { mutableStateOf(false) }

    val amountKobo = remember(totalNgn) { CurrencyUtils.toKobo(totalNgn) }
    // Mutable (not a plain val): refreshed from the server below, right before checkout becomes
    // interactive, so it is never left showing a key from an earlier app launch.
    var publicKey by remember { mutableStateOf(com.example.data.payment.PaystackConfig.publicKey) }

    val needsGigl = items.any { it.product.shipViaGigLogistics }
    val fatalError: String? = when {
        items.isEmpty() -> "Your cart is empty."
        amountKobo <= 0 -> "Invalid payment amount."
        com.example.data.payment.FeeConfig.orderLimitMessage(subtotalNgn) != null -> com.example.data.payment.FeeConfig.orderLimitMessage(subtotalNgn)
        needsGigl && buyerGiglPickupMode != "HOME" && buyerGiglStation == null -> "Please choose your courier delivery branch."
        else -> null
    }

    LaunchedEffect(items.map { Triple(it.product.id, it.quantity, it.variant) }, retryKey) {
        if (fatalError != null) { isInitializing = false; return@LaunchedEffect }
        if (paidReference != null || serverAccessCode != null) { isInitializing = false; return@LaunchedEffect }
        isInitializing = true; errorMessage = null
        stepText = "Securing order with Salog Buyer Protection..."
        // Refresh the Paystack public key in parallel with creating the order below, so checkout always
        // opens with whatever key the admin panel currently has set - never a stale one from an earlier
        // app launch or from before the admin's last change - without adding extra wait time on top of
        // the order-creation call.
        val keyRefreshJob = launch {
            repository.refreshPaystackPublicKeyQuick()
            publicKey = com.example.data.payment.PaystackConfig.publicKey
        }
        try {
            val idToken = withTimeoutOrNull(12_000L) { FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token }
            if (idToken.isNullOrBlank()) { errorMessage = "Authentication session expired. Please sign in again."; isInitializing = false; return@LaunchedEffect }
            val r = repository.initCartOrder(
                items.map { Triple(it.product.id, it.quantity, it.variant) },
                deliveryAddress.toFormattedString(), deliveryAddress.state, deliveryAddress.phone,
                buyerGiglStationId = buyerGiglStation?.id.orEmpty(),
                buyerGiglStationName = buyerGiglStation?.name.orEmpty(),
                buyerGiglStateName = buyerGiglStateName,
                buyerGiglPickupMode = buyerGiglPickupMode
            ).getOrElse { throw it }
            val totalKobo = r.optLong("totalKobo", -1L)
            if (totalKobo > 0 && abs(totalKobo - amountKobo.toLong()) > 100L) {
                errorMessage = "The price has changed to ${CurrencyUtils.formatNgn(totalKobo / 100.0)}. Please reopen the cart."
                isInitializing = false
                // Same as PaystackInlineCheckoutModal: Salog's fee may have been changed by the admin
                // while the cart was open - read it again so the total behind this dialog is current.
                com.example.data.payment.FeeConfig.refresh(force = true)
                return@LaunchedEffect
            }
            serverReference = r.getString("reference")
            serverAccessCode = r.getString("accessCode")
            keyRefreshJob.join()
            isInitializing = false
        } catch (e: Exception) {
            errorMessage = e.message ?: "Could not start checkout. Please check your internet connection and try again."
            isInitializing = false
        }
    }

    fun verifyAndComplete(reference: String) {
        if (isVerifying) return
        val effectiveRef = serverReference?.takeIf { it.isNotBlank() } ?: reference.trim()
        if (effectiveRef.isBlank()) { errorMessage = "Missing payment reference. Please contact support."; return }
        paidReference = effectiveRef
        isVerifying = true; errorMessage = null
        stepText = "Payment captured! Confirming your order with our server..."
        coroutineScope.launch {
            withContext(NonCancellable) {
                try {
                    // The order exists ONLY after the Render webhook verified the payment and wrote it
                    // with the Admin SDK (one doc at orders/{reference}, same as a single-item order).
                    // Up to ~65s: the Render server can be asleep (free/spin-down plans) and take 30-50s
                    // to wake up and run the Paystack webhook. Most of that time is spent waiting here,
                    // not failing - a short window would show the scary "still confirming" message for a
                    // perfectly normal cold start.
                    var matchedOrder: Order? = null
                    for (i in 0 until 60) {
                        if (i == 20) stepText = "Still confirming - our server may be waking up, this can take under a minute..."
                        val exists = try {
                            withTimeoutOrNull(4000L) {
                                FirebaseFirestore.getInstance().collection("orders").document(effectiveRef).get().await()
                            }?.exists() == true
                        } catch (_: FirebaseFirestoreException) { false }
                        if (exists) {
                            repository.syncOrdersFromFirestore()
                            matchedOrder = repository.getOrderById(effectiveRef).firstOrNull()
                            if (matchedOrder != null) break
                        }
                        delay(1000L)
                    }
                    if (matchedOrder == null) {
                        // Still nothing after ~65s - ask the server directly WHY instead of guessing. This
                        // call also makes the server check with Paystack itself and finish the job right now
                        // if the webhook just never arrived (e.g. it was lost while the server was asleep),
                        // so check for the order ONE more time afterwards before giving up on it.
                        val statusJson = repository.checkoutStatus(effectiveRef).getOrNull()
                        val st = statusJson?.optString("status", "").orEmpty()
                        if (st == "REFUND_GAVE_UP") {
                            errorMessage = "Payment received, but the order could not be placed, and the automatic refund needs a closer look from our team. We've been alerted - contact Salog support if you do not hear back soon. Reference: $effectiveRef."
                            checkoutDead = true
                            isVerifying = false; return@withContext
                        }
                        if (st == "REFUNDED" || st == "REFUND_FAILED" || st == "REFUND_NEEDED" || st == "EXPIRED") {
                            val why = when (statusJson?.optString("reason", "")) {
                                "out_of_stock" -> "the item sold out right before your payment was confirmed"
                                "product_unavailable" -> "the item is no longer available"
                                "offer_already_used" -> "that agreed price was already used for another order"
                                "checkout_too_old" -> "the checkout session took too long and expired"
                                else -> "it could not be completed"
                            }
                            errorMessage = "Payment received, but the order could not be placed - $why. Your money is being refunded and will return to your card/account within a few days. Reference: $effectiveRef."
                            checkoutDead = true
                            isVerifying = false; return@withContext
                        }
                        val caughtUp = try {
                            withTimeoutOrNull(4000L) {
                                FirebaseFirestore.getInstance().collection("orders").document(effectiveRef).get().await()
                            }?.exists() == true
                        } catch (_: FirebaseFirestoreException) { false }
                        if (caughtUp) {
                            repository.syncOrdersFromFirestore()
                            matchedOrder = repository.getOrderById(effectiveRef).firstOrNull()
                        }
                    }
                    val finalOrder = matchedOrder
                    if (finalOrder == null) {
                        errorMessage = "Payment received, but your order is still being confirmed. Do NOT pay again. Reference: $effectiveRef. Tap Retry in a moment."
                        isVerifying = false; return@withContext
                    }
                    Toast.makeText(context, tr("Payment verified! Your order is protected."), Toast.LENGTH_LONG).show()
                    onSuccess(finalOrder)
                } catch (e: Exception) {
                    errorMessage = "We could not confirm your payment yet. If money left your account, it is safe: check Order Center in a minute. ${com.example.util.friendlyError(e, "")}".trim()
                    isVerifying = false
                }
            }
        }
    }

    val latestVerify by rememberUpdatedState<(String) -> Unit> { ref -> verifyAndComplete(ref) }
    val latestOnDismiss by rememberUpdatedState(onDismiss)

    val quotedKey = remember(publicKey) { JSONObject.quote(publicKey) }
    val quotedAccessCode = remember(serverAccessCode) { JSONObject.quote(serverAccessCode ?: "") }
    val quotedRef = remember(serverReference) { JSONObject.quote(serverReference ?: "") }
    val inlineCheckoutHtml = remember(quotedKey, quotedAccessCode, quotedRef) {
        """
        <!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no">
        <title>Paystack Checkout</title><script src="https://js.paystack.co/v2/inline.js"></script>
        <style>
            body{margin:0;padding:0;background-color:#081424;display:flex;justify-content:center;align-items:center;height:100vh;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:white}
            .loader{border:4px solid rgba(255,255,255,0.1);border-radius:50%;border-top:4px solid #0AA564;width:42px;height:42px;animation:spin 1s linear infinite;margin:0 auto 16px auto}
            @keyframes spin{0%{transform:rotate(0deg)}100%{transform:rotate(360deg)}}
            .status-box{text-align:center;padding:20px}
        </style></head><body>
        <div class="status-box" id="loadingBox"><div class="loader"></div><div style="font-size:14px;color:#94A3B8;">Connecting to Paystack Secure Checkout...</div></div>
        <script>
            var paymentDone=false;
            function initPaystack(){
                try{
                    var popup=new PaystackPop();
                    popup.resumeTransaction($quotedAccessCode,{
                        onSuccess:function(transaction){
                            paymentDone=true;
                            document.getElementById('loadingBox').innerHTML='<div class="loader"></div><div style="font-size:14px;color:#0AA564;">Payment Received! Locking Funds in Escrow...</div>';
                            var finalRef=(transaction&&(transaction.reference||transaction.trxref))?(transaction.reference||transaction.trxref):$quotedRef;
                            if(window.AndroidPaystack){window.AndroidPaystack.onSuccess(finalRef);}
                        },
                        onCancel:function(){ if(paymentDone){return;} if(window.AndroidPaystack){window.AndroidPaystack.onClose();} },
                        onError:function(error){ if(window.AndroidPaystack){window.AndroidPaystack.onError(String((error&&error.message)||error));} }
                    });
                }catch(err){
                    var box=document.getElementById('loadingBox'); box.textContent='Failed to initialize Paystack: '+err.message; box.style.color='#EF4444';
                    if(window.AndroidPaystack){window.AndroidPaystack.onError(String(err.message));}
                }
            }
            window.onload=initPaystack;
        </script></body></html>
        """.trimIndent()
    }

    Dialog(onDismissRequest = { if (!isVerifying) onDismiss() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            modifier = Modifier.fillMaxWidth(0.96f).fillMaxHeight(0.95f),
            shape = RoundedCornerShape(20.dp), color = PaystackDarkBg,
            border = BorderStroke(1.2.dp, PaystackBrandGreen.copy(alpha = 0.6f))
        ) {
            Column(Modifier.fillMaxSize()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.size(32.dp).clip(RoundedCornerShape(8.dp)).background(PaystackBrandGreen), contentAlignment = Alignment.Center) {
                            Icon(Icons.Default.Lock, contentDescription = null, tint = androidx.compose.ui.graphics.Color.White, modifier = Modifier.size(18.dp))
                        }
                        Column {
                            Text(tr("Secure Checkout"), color = androidx.compose.ui.graphics.Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            Text(tr("Salog Buyer Protection • ${items.size} item${if (items.size == 1) "" else "s"} • ${CurrencyUtils.formatNgn(totalNgn)}"), color = androidx.compose.ui.graphics.Color(0xFF94A3B8), fontSize = 11.sp)
                        }
                    }
                    IconButton(onClick = { if (!isVerifying) onDismiss() }) { Icon(Icons.Default.Close, contentDescription = tr("Close"), tint = androidx.compose.ui.graphics.Color.White) }
                }
                HorizontalDivider(color = androidx.compose.ui.graphics.Color.White.copy(alpha = 0.1f), thickness = 1.dp)
                Box(Modifier.fillMaxWidth().weight(1f)) {
                    if (isInitializing || isVerifying) {
                        Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            CircularProgressIndicator(color = PaystackBrandGreen, modifier = Modifier.size(42.dp))
                            Spacer(Modifier.height(16.dp))
                            Text(tr(stepText), color = androidx.compose.ui.graphics.Color.White, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                        }
                    } else if (fatalError != null) {
                        Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            Text(tr(fatalError), color = com.example.ui.theme.SalogRed, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                            Spacer(Modifier.height(16.dp))
                            Button(onClick = onDismiss, colors = ButtonDefaults.buttonColors(containerColor = PaystackBrandGreen)) { Text(tr("Close"), color = androidx.compose.ui.graphics.Color.White) }
                        }
                    } else if (errorMessage != null) {
                        val alreadyPaid = paidReference
                        Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            Text(tr(errorMessage.orEmpty()), color = com.example.ui.theme.SalogRed, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                            if (alreadyPaid != null) { Spacer(Modifier.height(8.dp)); Text(tr("Payment reference: $alreadyPaid"), color = androidx.compose.ui.graphics.Color.White, fontSize = 12.sp) }
                            Spacer(Modifier.height(16.dp))
                            Button(
                                onClick = {
                                    if (checkoutDead) { errorMessage = null; paidReference = null; checkoutDead = false; serverAccessCode = null; serverReference = null; isInitializing = true; retryKey++ }
                                    else if (alreadyPaid != null) verifyAndComplete(alreadyPaid)
                                    else { errorMessage = null; serverAccessCode = null; serverReference = null; isInitializing = true; retryKey++ }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = PaystackBrandGreen)
                            ) {
                                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(if (checkoutDead) tr("Start a New Order") else if (alreadyPaid != null) tr("Retry Order Confirmation") else tr("Retry Checkout"), color = androidx.compose.ui.graphics.Color.White)
                            }
                        }
                    } else if (serverAccessCode != null) {
                        AndroidView(
                            factory = { ctx ->
                                WebView(ctx).apply {
                                    settings.javaScriptEnabled = true
                                    settings.domStorageEnabled = true
                                    settings.allowFileAccess = false
                                    settings.allowContentAccess = false
                                    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                                    settings.loadWithOverviewMode = true
                                    settings.useWideViewPort = true
                                    settings.setSupportZoom(false)
                                    webChromeClient = WebChromeClient()
                                    webViewClient = object : WebViewClient() {
                                        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                                            val uri = request?.url ?: return true
                                            if (uri.scheme == "tel") {
                                                try { ctx.startActivity(Intent(Intent.ACTION_DIAL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Throwable) {}
                                                return true
                                            }
                                            return !isAllowedCartCheckoutUri(uri)
                                        }
                                        override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                                            if (request?.isForMainFrame == true) errorMessage = "Network error loading checkout. Please check your connection."
                                        }
                                    }
                                    addJavascriptInterface(
                                        PaystackBridge(
                                            webView = this,
                                            onPaid = { ref -> latestVerify(ref) },
                                            onClosed = { if (!isVerifying && paidReference == null) latestOnDismiss() },
                                            onFailed = { msg -> errorMessage = if (msg.isBlank()) "Failed to start checkout." else "Failed to start checkout: $msg" }
                                        ),
                                        "AndroidPaystack"
                                    )
                                    loadDataWithBaseURL("https://salog.ng", inlineCheckoutHtml, "text/html", "UTF-8", null)
                                }
                            },
                            onRelease = { webView -> webView.stopLoading(); webView.removeJavascriptInterface("AndroidPaystack"); webView.destroy() },
                            modifier = Modifier.fillMaxSize()
                        )
                    }
                }
            }
        }
    }
}

package com.example.ui.marketplace

import com.example.util.tr
import com.example.ui.components.rememberNavBarSafeBottom
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import kotlinx.coroutines.tasks.await
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import coil.compose.AsyncImage
import com.example.data.model.DeliveryAddress
import com.example.data.model.GiglStation
import com.example.data.model.Order
import com.example.data.model.Product
import com.example.data.repository.SalogRepository
import com.example.ui.components.GiglStationPickerDialog
import com.example.ui.components.GlowingButton
import com.example.ui.components.optimizeDisplayUrl
import com.example.util.CurrencyUtils
import kotlinx.coroutines.launch

// ── The checkout's colours: the app's own, so they follow light and dark (25 Dec 2026; until then a white sheet with
// fixed dark words, whose fields typed in the dark theme's light colour - nearly invisible at night) ──────────────
private val LightModalBg: Color get() = com.example.ui.theme.ColorTheme.surface
private val Slate900: Color get() = com.example.ui.theme.ColorTheme.textPrimary
private val Slate700: Color get() = com.example.ui.theme.ColorTheme.textPrimary
private val Slate600: Color get() = com.example.ui.theme.ColorTheme.textSecondary
private val Slate200: Color get() = com.example.ui.theme.ColorTheme.border
private val Slate100: Color get() = com.example.ui.theme.ColorTheme.surfaceVariant
private val Slate50: Color get() = com.example.ui.theme.ColorTheme.background
private val SalogPurple: Color get() = com.example.ui.theme.ColorTheme.brand
private val SalogPurpleTint: Color get() = com.example.ui.theme.ColorTheme.surfaceVariant
private val EmeraldGreen: Color get() = com.example.ui.theme.ColorTheme.success
private val EmeraldGreenBg: Color get() = com.example.ui.theme.ColorTheme.successBg
private val EmeraldGreenBorder: Color get() = com.example.ui.theme.ColorTheme.success.copy(alpha = 0.4f)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CheckoutSheet(
    product: Product,
    quantity: Int,
    variant: String = "", // which Size/Color/etc combination, e.g. "Size: M, Color: Blue"; blank for a plain product
    repository: SalogRepository,
    onDismiss: () -> Unit,
    onSuccess: (Order) -> Unit
) {
    val coroutineScope = rememberCoroutineScope()
    val addresses by repository.allAddresses.collectAsState(initial = emptyList())

    var selectedAddress by remember { mutableStateOf<DeliveryAddress?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var showAddAddressDialog by remember { mutableStateOf(false) }
    var showPaystackModal by remember { mutableStateOf(false) }
    var showAddressPicker by remember { mutableStateOf(false) }

    // Only asked of the buyer when this specific listing ships with a real GIG Logistics courier
    // (see Product.shipViaGigLogistics) - most listings never show this at all.
    var buyerGiglStation by remember { mutableStateOf<GiglStation?>(null) }
    var buyerGiglStateName by remember { mutableStateOf("") }
    var showGiglStationPicker by remember { mutableStateOf(false) }
    // "BRANCH" (default, unchanged behavior) = the buyer picks their own nearest GIGL branch below;
    // "HOME" = GIGL delivers straight to selectedAddress instead - no new address UI, that address
    // (already required for every order, GIGL or not) IS the home address.
    var buyerGiglPickupMode by remember { mutableStateOf("BRANCH") }
    // Live, non-binding price fetched from the server right after the buyer picks their branch -
    // see SalogRepository.quoteGiglDelivery. null means "not known yet" (either still loading, or
    // the fetch failed - giglQuoteError distinguishes the two). The Pay button stays disabled the
    // whole time this is null, so the buyer never pays a stale/zero delivery fee.
    var giglDeliveryFee by remember { mutableStateOf<Double?>(null) }
    var giglQuoteLoading by remember { mutableStateOf(false) }
    var giglQuoteError by remember { mutableStateOf<String?>(null) }
    val fetchGiglQuote: suspend () -> Unit = {
        val station = buyerGiglStation
        val addr = selectedAddress
        val ready = if (buyerGiglPickupMode == "HOME") addr != null else station != null
        if (ready) {
            giglQuoteLoading = true
            giglQuoteError = null
            repository.quoteGiglDelivery(
                product.id, quantity, station?.id.orEmpty(), station?.name.orEmpty(), buyerGiglStateName,
                buyerGiglPickupMode = buyerGiglPickupMode,
                buyerHomeAddress = if (buyerGiglPickupMode == "HOME") addr?.toFormattedString().orEmpty() else ""
            )
                .onSuccess { giglDeliveryFee = it }
                .onFailure { giglQuoteError = com.example.util.friendlyError(it, "Could not get a delivery price. Please try again.") }
            giglQuoteLoading = false
        }
    }
    LaunchedEffect(buyerGiglStation?.id, buyerGiglPickupMode, selectedAddress?.id, quantity) {
        giglDeliveryFee = null
        giglQuoteError = null
        if (product.shipViaGigLogistics) fetchGiglQuote()
    }

    LaunchedEffect(addresses) {
        if (selectedAddress == null && addresses.isNotEmpty()) {
            selectedAddress = addresses.firstOrNull { it.isDefault } ?: addresses.first()
        }
    }

    // A price the seller agreed to in chat (the server decides; one item only). Falls back to the listed price.
    var agreedUnitPrice by remember(product.id) { mutableStateOf<Double?>(null) }
    var priceChecked by remember(product.id, quantity) { mutableStateOf(quantity != 1) }   // paying waits until the agreed price (if any) is known
    LaunchedEffect(product.id, quantity) {
        agreedUnitPrice = null
        if (quantity == 1) {
            try {
                val r = repository.callRenderBackend("/api/deals/agreed-price?productId=" + java.net.URLEncoder.encode(product.id, "UTF-8"), method = "GET").getOrNull()
                if (r != null && r.optBoolean("agreed", false)) agreedUnitPrice = r.optDouble("unitPriceNgn").takeIf { !it.isNaN() && it > 0.0 && it <= product.priceNgn }
            } finally { priceChecked = true }
        }
    }
    val unitPrice = agreedUnitPrice ?: product.priceNgn
    val subtotal = unitPrice * quantity
    // The seller prices delivery per state. The buyer's state comes from the chosen address.
    // A GIGL listing ignores all of this - its delivery fee is the live quote above instead (see
    // quoteGiglDelivery/giglDeliveryFee), never the seller's flat/zone fee.
    val zoneFee = com.example.util.DeliveryZones.feeFor(product, selectedAddress?.state)
    val notDelivered = !product.shipViaGigLogistics && selectedAddress != null && zoneFee == null
    val deliveryFee = if (product.shipViaGigLogistics) (giglDeliveryFee ?: 0.0) else (zoneFee ?: product.deliveryFeeNgn)
    // The Buyer Protection fee is whatever the admin set on the server - the app has no number of
    // its own for it. Until the server has said what it is (feeKnown), this sheet shows no fee and
    // no total, and Pay stays off: a total worked out without the fee would be a wrong total.
    LaunchedEffect(Unit) { com.example.data.payment.FeeConfig.awaitEscrowFee() }
    val feeKnown = com.example.data.payment.FeeConfig.escrowFeeKnown
    val feeWaitText = com.example.data.payment.FeeConfig.escrowWaitText()   // shown in place of the fee / total until then
    val escrowFee = com.example.data.payment.FeeConfig.escrowFee(subtotal) // set by the admin on the server
    val totalNgn = subtotal + deliveryFee + escrowFee
    val orderLimitMessage = com.example.data.payment.FeeConfig.orderLimitMessage(subtotal)

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    val (navMeasure, navExtra) = rememberNavBarSafeBottom(onlyWhenUnreported = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        containerColor = LightModalBg,
        dragHandle = {
            Box(
                modifier = Modifier
                    .padding(top = 10.dp, bottom = 6.dp)
                    .width(42.dp)
                    .height(4.dp)
                    .clip(CircleShape)
                    .background(Slate200)
            )
        }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .then(navMeasure)
                .padding(horizontal = 18.dp)
                .padding(bottom = 24.dp + navExtra)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(CircleShape)
                            .background(SalogPurpleTint),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.Lock,
                            contentDescription = null,
                            tint = SalogPurple,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Column {
                        Text(
                            text = tr("Secure Checkout"),
                            color = Slate900,
                            fontWeight = FontWeight.Bold,
                            fontSize = 18.sp
                        )
                        Text(
                            text = tr("Your payment is held safely until you confirm delivery"),
                            color = Slate600,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier.size(32.dp)
                ) {
                    Icon(imageVector = Icons.Default.Close, contentDescription = tr("Close"), tint = Slate600)
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            LazyColumn(
                modifier = Modifier.weight(1f, fill = false),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                // Product Summary Card
                item {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = Slate50),
                        border = BorderStroke(1.dp, Slate200)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            val firstImg = remember(product.imageUrlsJson) {
                                optimizeDisplayUrl(firstImageUrl(product.imageUrlsJson), 400)
                            }
                            AsyncImage(
                                model = firstImg,
                                contentDescription = product.title,
                                modifier = Modifier
                                    .size(68.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(Slate100),
                                contentScale = ContentScale.Crop
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = product.title,
                                    color = Slate900,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 14.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Spacer(modifier = Modifier.height(3.dp))
                                // Same stale-snapshot issue as the product detail/marketplace cards:
                                // product.sellerName is only a creation-time copy of the seller's name.
                                val merchantNameLive = if (product.isPageShop) (product.pageName ?: product.sellerName)
                                    else com.example.ui.components.rememberAuthorName(product.sellerId, product.sellerName)
                                Text(
                                    text = tr("Merchant: $merchantNameLive"),
                                    color = Slate600,
                                    fontSize = 11.5.sp
                                )
                                Spacer(modifier = Modifier.height(4.dp))
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Text(
                                        text = tr("Qty: $quantity ×"),
                                        color = Slate600,
                                        fontSize = 12.sp
                                    )
                                    Text(
                                        text = CurrencyUtils.formatNgn(unitPrice) + if (agreedUnitPrice != null) tr("  (agreed price)") else "",
                                        color = SalogPurple,
                                        fontSize = 12.5.sp,
                                        fontWeight = FontWeight.Bold
                                    )
                                }
                            }
                        }
                    }
                }

                // Delivery Address Section
                item {
                    val addr = selectedAddress
                    Column {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(text = tr("Delivery Address (Nigeria):"), color = Slate700, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            TextButton(
                                onClick = {
                                    if (addresses.isNotEmpty()) showAddressPicker = true else showAddAddressDialog = true
                                }
                            ) {
                                Text(if (addr != null) tr("Change Address") else tr("+ Add Address"), color = SalogPurple, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }

                        if (addr != null) {
                            Card(
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(12.dp),
                                colors = CardDefaults.cardColors(containerColor = Slate50),
                                border = BorderStroke(1.dp, SalogPurple.copy(alpha = 0.4f))
                            ) {
                                Column(modifier = Modifier.padding(12.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Icon(imageVector = Icons.Default.LocationOn, contentDescription = null, tint = SalogPurple, modifier = Modifier.size(16.dp))
                                        Text(text = addr.recipientName, color = Slate900, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                                        Text(text = "(${addr.phone})", color = Slate600, fontSize = 12.sp)
                                    }
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(
                                        text = addr.displayLine(),
                                        color = Slate600,
                                        fontSize = 12.sp,
                                        lineHeight = 16.sp
                                    )
                                }
                            }
                        } else {
                            Button(
                                onClick = { showAddAddressDialog = true },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = com.example.ui.theme.ColorTheme.primary,
                                    contentColor = com.example.ui.theme.ColorTheme.onPrimary
                                )
                            ) {
                                Text(tr("+ Add Nigerian Delivery Address"), fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }

                // GIG Logistics Delivery Branch - only shown for listings the seller ships with a real
                // tracked courier (see Product.shipViaGigLogistics, set per-listing in SellerDashboardScreen/
                // ProductUploadDialog). The seller already chose their own pickup branch there; this is the
                // matching choice for the buyer, using the same shared GiglStationPickerDialog.
                if (product.shipViaGigLogistics) {
                    item {
                        val station = buyerGiglStation
                        Column {
                            Text(text = tr("Courier Delivery:"), color = Slate700, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            Spacer(modifier = Modifier.height(6.dp))
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                com.example.ui.marketplace.PickupModeOption(
                                    label = "Collect at Branch", description = "Pick up at a courier branch",
                                    selected = buyerGiglPickupMode != "HOME", modifier = Modifier.weight(1f),
                                    onClick = { buyerGiglPickupMode = "BRANCH" }
                                )
                                com.example.ui.marketplace.PickupModeOption(
                                    label = "Deliver to Me", description = "To the address above",
                                    selected = buyerGiglPickupMode == "HOME", modifier = Modifier.weight(1f),
                                    onClick = { buyerGiglPickupMode = "HOME" }
                                )
                            }
                            Spacer(modifier = Modifier.height(8.dp))

                            if (buyerGiglPickupMode == "HOME") {
                                if (selectedAddress == null) {
                                    Text(tr("Choose or add a delivery address above first."), color = Color(0xFFDC2626), fontSize = 12.sp)
                                } else {
                                    Card(
                                        modifier = Modifier.fillMaxWidth(),
                                        shape = RoundedCornerShape(12.dp),
                                        colors = CardDefaults.cardColors(containerColor = Slate50),
                                        border = BorderStroke(1.dp, SalogPurple.copy(alpha = 0.4f))
                                    ) {
                                        Column(modifier = Modifier.padding(12.dp)) {
                                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                Icon(imageVector = Icons.Default.LocalShipping, contentDescription = null, tint = SalogPurple, modifier = Modifier.size(16.dp))
                                                Text(text = tr("This item ships via our logistics partner, a real tracked courier, direct to the address above."), color = Slate900, fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp, lineHeight = 16.sp)
                                            }
                                            Spacer(modifier = Modifier.height(8.dp))
                                            when {
                                                giglQuoteLoading -> Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                                ) {
                                                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = SalogPurple)
                                                    Text(text = tr("Getting the real delivery price..."), color = Slate600, fontSize = 12.sp)
                                                }
                                                giglQuoteError != null -> Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.SpaceBetween,
                                                    modifier = Modifier.fillMaxWidth()
                                                ) {
                                                    Text(text = tr(giglQuoteError ?: ""), color = Color(0xFFDC2626), fontSize = 12.sp, modifier = Modifier.weight(1f))
                                                    TextButton(onClick = { coroutineScope.launch { fetchGiglQuote() } }) {
                                                        Text(tr("Retry"), color = SalogPurple, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                                    }
                                                }
                                                giglDeliveryFee != null -> Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.SpaceBetween
                                                ) {
                                                    Text(text = tr("Delivery price:"), color = Slate700, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                                    Text(text = CurrencyUtils.formatNgn(giglDeliveryFee ?: 0.0), color = Slate900, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                                }
                                            }
                                        }
                                    }
                                }
                            } else {
                            if (station != null) {
                                Card(
                                    modifier = Modifier.fillMaxWidth().clickable { showGiglStationPicker = true },
                                    shape = RoundedCornerShape(12.dp),
                                    colors = CardDefaults.cardColors(containerColor = Slate50),
                                    border = BorderStroke(1.dp, SalogPurple.copy(alpha = 0.4f))
                                ) {
                                    Column(modifier = Modifier.padding(12.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Icon(imageVector = Icons.Default.LocalShipping, contentDescription = null, tint = SalogPurple, modifier = Modifier.size(16.dp))
                                            Text(text = station.name, color = Slate900, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                                        }
                                        Spacer(modifier = Modifier.height(2.dp))
                                        Text(text = tr("Tap to change branch"), color = Slate600, fontSize = 11.sp)
                                        Spacer(modifier = Modifier.height(4.dp))
                                        Text(
                                            text = tr("This item ships via our logistics partner, a real tracked courier, to the branch above."),
                                            color = Slate600,
                                            fontSize = 12.sp,
                                            lineHeight = 16.sp
                                        )
                                        Spacer(modifier = Modifier.height(8.dp))
                                        when {
                                            giglQuoteLoading -> Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                                            ) {
                                                CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = SalogPurple)
                                                Text(text = tr("Getting the real delivery price..."), color = Slate600, fontSize = 12.sp)
                                            }
                                            giglQuoteError != null -> Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                modifier = Modifier.fillMaxWidth()
                                            ) {
                                                Text(
                                                    text = tr(giglQuoteError ?: ""),
                                                    color = Color(0xFFDC2626),
                                                    fontSize = 12.sp,
                                                    modifier = Modifier.weight(1f)
                                                )
                                                TextButton(onClick = { coroutineScope.launch { fetchGiglQuote() } }) {
                                                    Text(tr("Retry"), color = SalogPurple, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                                }
                                            }
                                            giglDeliveryFee != null -> Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween
                                            ) {
                                                Text(text = tr("Delivery price:"), color = Slate700, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                                Text(text = CurrencyUtils.formatNgn(giglDeliveryFee ?: 0.0), color = Slate900, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                            }
                                        }
                                    }
                                }
                            } else {
                                Button(
                                    onClick = { showGiglStationPicker = true },
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(10.dp),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = com.example.ui.theme.ColorTheme.primary,
                                        contentColor = com.example.ui.theme.ColorTheme.onPrimary
                                    )
                                ) {
                                    Text(tr("+ Choose Your Courier Branch"), fontWeight = FontWeight.Bold)
                                }
                            }
                            }
                        }
                    }
                }

                // Breakdown Receipt (Bright, readable, accurate financial figures)
                item {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = Slate50),
                        border = BorderStroke(1.dp, Slate200)
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text(
                                text = tr("Order Receipt & Buyer Protection Breakdown"),
                                color = Slate900,
                                fontWeight = FontWeight.Bold,
                                fontSize = 13.sp
                            )
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(text = tr("Items Subtotal ($quantity ${if (quantity == 1) "item" else "items"}):"), color = Slate600, fontSize = 12.sp)
                                Text(text = CurrencyUtils.formatNgn(subtotal), color = Slate900, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(text = tr("Delivery / Shipping Fee:"), color = Slate600, fontSize = 12.sp)
                                Text(text = CurrencyUtils.formatNgn(deliveryFee), color = Slate900, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(text = if (feeKnown) tr("Salog Buyer Protection Fee (${com.example.data.payment.FeeConfig.label()}):") else tr("Salog Buyer Protection Fee:"), color = Slate600, fontSize = 12.sp)
                                    Icon(imageVector = Icons.Default.VerifiedUser, contentDescription = null, tint = EmeraldGreen, modifier = Modifier.size(13.dp))
                                }
                                Text(text = if (feeKnown) CurrencyUtils.formatNgn(escrowFee) else feeWaitText, color = Slate900, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                            }
                            HorizontalDivider(color = Slate200, modifier = Modifier.padding(vertical = 4.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(text = tr("Total Amount Due:"), color = Slate900, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                Text(
                                    text = if (feeKnown) CurrencyUtils.formatNgn(totalNgn) else feeWaitText,
                                    color = Slate900,
                                    fontWeight = FontWeight.ExtraBold,
                                    fontSize = if (feeKnown) 18.sp else 13.sp
                                )
                            }
                        }
                    }
                }

                // Escrow Safety Notice
                item {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(EmeraldGreenBg)
                            .border(1.dp, EmeraldGreenBorder, RoundedCornerShape(10.dp))
                            .padding(10.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(imageVector = Icons.Default.Shield, contentDescription = null, tint = EmeraldGreen, modifier = Modifier.size(18.dp))
                        Text(
                            text = tr("Buyer Protection: Payment is held securely by Salog Buyer Protection. Merchant is only credited after you receive and confirm the package."),
                            color = Slate700,
                            fontSize = 11.5.sp,
                            lineHeight = 16.sp
                        )
                    }
                }

                (orderLimitMessage ?: errorMessage)?.let { err ->
                    item {
                        Text(text = err, color = Color(0xFFDC2626), fontSize = 12.sp)
                    }
                }
            }

            if (notDelivered) {
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = tr("The seller does not deliver to ${selectedAddress?.state}. Choose another address or ask the seller."),
                    color = Color(0xFFDC2626),
                    fontSize = 12.sp
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Paystack Proceed Button
            GlowingButton(
                text = if (feeKnown) tr("Pay Securely (${CurrencyUtils.formatNgn(totalNgn)})") else feeWaitText,
                onClick = {
                    val addr = selectedAddress
                    if (addr == null) {
                        errorMessage = "Please enter or select a delivery address."
                        return@GlowingButton
                    }
                    if (product.shipViaGigLogistics && buyerGiglPickupMode != "HOME" && buyerGiglStation == null) {
                        errorMessage = "Please choose your courier delivery branch."
                        return@GlowingButton
                    }
                    if (product.shipViaGigLogistics && giglDeliveryFee == null) {
                        errorMessage = "Please wait for the delivery price to finish loading."
                        return@GlowingButton
                    }
                    errorMessage = null
                    showPaystackModal = true
                },
                enabled = feeKnown && priceChecked && selectedAddress != null && orderLimitMessage == null && !notDelivered &&
                    (!product.shipViaGigLogistics || (giglDeliveryFee != null && (buyerGiglPickupMode == "HOME" || buyerGiglStation != null))),
                icon = Icons.Default.Lock,
                modifier = Modifier.fillMaxWidth(),
                testTag = "btn_proceed_paystack"
            )
        }
    }

    // Paystack Inline Checkout Modal
    val payAddress = selectedAddress
    if (showPaystackModal && payAddress != null) {
        PaystackInlineCheckoutModal(
            product = product,
            quantity = quantity,
            variant = variant,
            deliveryAddress = payAddress,
            unitPriceNgn = unitPrice,
            subtotalNgn = subtotal,
            deliveryFeeNgn = deliveryFee,
            escrowFeeNgn = escrowFee,
            totalNgn = totalNgn,
            buyerGiglStation = buyerGiglStation,
            buyerGiglStateName = buyerGiglStateName,
            buyerGiglPickupMode = buyerGiglPickupMode,
            repository = repository,
            onDismiss = { showPaystackModal = false },
            onSuccess = { order ->
                showPaystackModal = false
                onSuccess(order)
            }
        )
    }

    // Choose your GIG Logistics delivery branch (only shown for GIGL-enabled listings)
    if (showGiglStationPicker) {
        GiglStationPickerDialog(
            repository = repository,
            title = "Choose Your Delivery Branch",
            description = "This item ships through our logistics partner, a real tracked courier. Pick the branch nearest you - pricing is based on the exact route between the seller's branch and yours.",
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

    // Pick one of the saved addresses
    if (showAddressPicker) {
        AddressPickerDialog(
            addresses = addresses,
            selectedId = selectedAddress?.id,
            onSelect = { picked ->
                selectedAddress = picked
                errorMessage = null
                showAddressPicker = false
            },
            onAddNew = {
                showAddressPicker = false
                showAddAddressDialog = true
            },
            onDismiss = { showAddressPicker = false }
        )
    }

    // Add Address Dialog
    if (showAddAddressDialog) {
        AddAddressDialog(
            isFirstAddress = addresses.isEmpty(),
            onDismiss = { showAddAddressDialog = false },
            onAddressAdded = { newAddress ->
                // Close at once and use the address right away, the same optimistic-first way the
                // rest of the app shows a result immediately. Before this fix the dialog stayed open,
                // doing nothing visible, for as long as addAddress's Firestore backup took (up to 8s) -
                // which both looked broken and invited a second "Save Address" tap while the first was
                // still in flight, saving the same address twice over.
                selectedAddress = newAddress
                errorMessage = null
                showAddAddressDialog = false
                coroutineScope.launch {
                    try {
                        repository.addAddress(newAddress)
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        errorMessage = com.example.util.friendlyError(e, "Could not save the address.")
                    }
                }
            }
        )
    }
}

/**
 * imageUrlsJson may be a JSON array (["url1","url2"]) or a comma-separated list.
 */
private fun firstImageUrl(raw: String): String {
    val trimmed = raw.trim()
    if (trimmed.startsWith("[")) {
        try {
            val array = org.json.JSONArray(trimmed)
            if (array.length() > 0) return array.optString(0).trim()
        } catch (e: Exception) {
            // fall through to comma-separated handling
        }
    }
    return trimmed.split(",").firstOrNull()?.trim().orEmpty()
}

private fun DeliveryAddress.displayLine(): String {
    val statePostal = listOf(state, postalCode).filter { !it.isNullOrBlank() }.joinToString(" ")
    return listOf(street, city, statePostal, country).filter { !it.isNullOrBlank() }.joinToString(", ")
}

private val NIGERIAN_STATES = com.example.util.DeliveryZones.STATES

/**
 * Accepts 080..., +23480..., 23480... and returns the local 11-digit format, or null if invalid.
 */
// checked as at sign-up (libphonenumber), kept as GIGL takes it: 0 and ten digits (25 Dec 2026; before, a pattern of its own)
private fun normalizeNigerianPhone(raw: String): String? = com.example.util.nigerianMobile(raw)

@Composable
private fun AddressPickerDialog(
    addresses: List<DeliveryAddress>,
    selectedId: String?,
    onSelect: (DeliveryAddress) -> Unit,
    onAddNew: () -> Unit,
    onDismiss: () -> Unit
) {
    Dialog(onDismissRequest = onDismiss) {
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            colors = CardDefaults.cardColors(containerColor = LightModalBg),
            border = BorderStroke(1.dp, Slate200)
        ) {
            Column(
                modifier = Modifier.padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = tr("Select Delivery Address"),
                    color = Slate900,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp
                )

                LazyColumn(
                    modifier = Modifier.heightIn(max = 360.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(addresses) { address ->
                        val isSelected = address.id == selectedId
                        val shape = RoundedCornerShape(12.dp)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(shape)
                                .background(if (isSelected) com.example.ui.theme.ColorTheme.primary else Slate50)
                                .border(
                                    1.dp,
                                    if (isSelected) SalogPurple else Slate200,
                                    shape
                                )
                                .clickable { onSelect(address) }
                                .padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "${address.recipientName} (${address.phone})",
                                    color = Slate900,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 13.sp
                                )
                                Spacer(modifier = Modifier.height(2.dp))
                                Text(
                                    text = address.displayLine(),
                                    color = Slate600,
                                    fontSize = 12.sp,
                                    lineHeight = 16.sp
                                )
                            }
                            if (isSelected) {
                                Icon(
                                    imageVector = Icons.Default.Check,
                                    contentDescription = tr("Selected"),
                                    tint = SalogPurple,
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    TextButton(onClick = onDismiss) {
                        Text(tr("Cancel"), color = Slate600)
                    }
                    TextButton(onClick = onAddNew) {
                        Text(tr("+ New Address"), color = SalogPurple, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

@Composable
fun AddAddressDialog(
    onDismiss: () -> Unit,
    onAddressAdded: (DeliveryAddress) -> Unit,
    isFirstAddress: Boolean = true
) {
    var recipientName by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    // the account's own number filled in, when it is a Nigerian one (deliveries are within Nigeria), as the big shops do
    LaunchedEffect(Unit) {
        val uid = com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid ?: return@LaunchedEffect
        val kept = try {
            kotlinx.coroutines.withTimeoutOrNull(8_000L) {
                com.google.firebase.firestore.FirebaseFirestore.getInstance().collection("users").document(uid)
                    .collection("private").document("profile").get().await()
            }?.getString("phone").orEmpty()
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { "" }
        val mine = com.example.util.nigerianMobile(kept)
        if (mine != null && phone.isBlank()) phone = com.salog.store.Phones.pretty(mine)
    }
    var street by remember { mutableStateOf("") }
    var city by remember { mutableStateOf("") }
    var state by remember { mutableStateOf("Lagos") }
    var postalCode by remember { mutableStateOf("") }
    var stateMenuExpanded by remember { mutableStateOf(false) }
    var formError by remember { mutableStateOf<String?>(null) }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = Slate900,
        unfocusedTextColor = Slate900,
        focusedBorderColor = com.example.ui.theme.ColorTheme.brand,
        unfocusedBorderColor = Slate200
    )

    Dialog(onDismissRequest = onDismiss) {
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            colors = CardDefaults.cardColors(containerColor = LightModalBg),
            border = BorderStroke(1.dp, Slate200)
        ) {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = tr("Add Delivery Address"),
                    color = Slate900,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp
                )

                OutlinedTextField(
                    value = recipientName,
                    onValueChange = { recipientName = it },
                    label = { Text(tr("Recipient Name *")) },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    colors = fieldColors
                )

                OutlinedTextField(
                    value = phone,
                    onValueChange = { phone = it },
                    label = { Text(tr("Phone Number *")) },
                    placeholder = { Text("08012345678") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    colors = fieldColors
                )

                OutlinedTextField(
                    value = street,
                    onValueChange = { street = it },
                    label = { Text(tr("Street Address *")) },
                    placeholder = { Text(tr("15 Admiralty Way, Lekki Phase 1")) },
                    modifier = Modifier.fillMaxWidth(),
                    colors = fieldColors
                )

                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = city,
                        onValueChange = { city = it },
                        label = { Text(tr("City *")) },
                        placeholder = { Text(tr("Ikeja")) },
                        modifier = Modifier.weight(1f),
                        singleLine = true,
                        colors = fieldColors
                    )

                    Box(modifier = Modifier.weight(1f)) {
                        OutlinedTextField(
                            value = state,
                            onValueChange = {},
                            readOnly = true,
                            label = { Text(tr("State *")) },
                            trailingIcon = {
                                Icon(
                                    imageVector = Icons.Default.ArrowDropDown,
                                    contentDescription = null,
                                    tint = Slate600
                                )
                            },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            colors = fieldColors
                        )
                        Box(
                            modifier = Modifier
                                .matchParentSize()
                                .clickable { stateMenuExpanded = true }
                        )
                        DropdownMenu(
                            expanded = stateMenuExpanded,
                            onDismissRequest = { stateMenuExpanded = false }
                        ) {
                            NIGERIAN_STATES.forEach { option ->
                                DropdownMenuItem(
                                    text = { Text(tr(option)) },
                                    onClick = {
                                        state = option
                                        stateMenuExpanded = false
                                    }
                                )
                            }
                        }
                    }
                }

                OutlinedTextField(
                    value = postalCode,
                    onValueChange = { if (it.length <= 6 && it.all { c -> c.isDigit() }) postalCode = it },
                    label = { Text(tr("Postal Code (optional)")) },
                    placeholder = { Text("100001") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    colors = fieldColors
                )

                formError?.let { message ->
                    Text(text = tr(message), color = Color(0xFFDC2626), fontSize = 12.sp)
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End
                ) {
                    TextButton(onClick = onDismiss) {
                        Text(tr("Cancel"), color = Slate600)
                    }
                    Spacer(modifier = Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val normalizedPhone = normalizeNigerianPhone(phone)
                            if (recipientName.isBlank()) {
                                formError = "Please enter the recipient name."
                                return@Button
                            }
                            if (normalizedPhone == null) {
                                formError = "Enter a valid Nigerian phone number (e.g. 08012345678)."
                                return@Button
                            }
                            if (street.isBlank()) {
                                formError = "Please enter the street address."
                                return@Button
                            }
                            if (city.isBlank()) {
                                formError = "Please enter the city."
                                return@Button
                            }
                            if (state.isBlank()) {
                                formError = "Please select a state."
                                return@Button
                            }
                            if (postalCode.isNotBlank() && postalCode.length != 6) {
                                formError = "Postal code must be 6 digits."
                                return@Button
                            }
                            formError = null
                            onAddressAdded(
                                DeliveryAddress(
                                    id = "addr_${System.currentTimeMillis()}",
                                    recipientName = recipientName.trim(),
                                    phone = normalizedPhone,
                                    street = street.trim(),
                                    city = city.trim(),
                                    state = state.trim(),
                                    postalCode = postalCode.trim(),
                                    country = "Nigeria",
                                    isDefault = isFirstAddress
                                )
                            )
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                        shape = RoundedCornerShape(8.dp)
                    ) {
                        Text(tr("Save Address"), color = com.example.ui.theme.ColorTheme.onPrimary)
                    }
                }
            }
        }
    }
}

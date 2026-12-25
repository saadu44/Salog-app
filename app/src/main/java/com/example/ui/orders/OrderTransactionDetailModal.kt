package com.example.ui.orders

import com.example.util.tr
import com.example.ui.components.textHeight
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.model.EscrowStatus
import com.example.data.model.GiglHomeAddress
import com.example.data.model.Order
import com.example.data.model.OrderStatus
import com.example.data.repository.SalogRepository
import com.example.ui.components.EscrowStatusBadge
import com.example.ui.theme.*
import com.example.util.sellerPayoutNgn
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.*

@Composable
fun OrderTransactionDetailModal(
    order: Order,
    isSellerView: Boolean,
    repository: SalogRepository,
    onDismiss: () -> Unit,
    onNavigateToChat: ((String) -> Unit)? = null
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    var isProcessingAction by remember { mutableStateOf(false) }
    var actionProgressText by remember { mutableStateOf("") }
    var showShipDialog by remember { mutableStateOf(false) }
    var showReviewDialog by remember { mutableStateOf(false) }
    var showConfirmDeliveryDialog by remember { mutableStateOf(false) }
    var showRaiseDisputeDialog by remember { mutableStateOf(false) }
    var showDisputeChatDialog by remember { mutableStateOf(false) }
    var showOrderSupport by remember { mutableStateOf(false) }
    var showOrderHistoryDialog by remember { mutableStateOf(false) }

    var carrierInput by remember { mutableStateOf("") }
    // Must start EMPTY, not a made-up value: this becomes the buyer's own "Tracking: ..." line
    // below (and is just as visible from their Order Detail), so a random SAL-NGN-###### here
    // looked exactly like a real courier code - a seller who just tapped Confirm without typing
    // their actual tracking number (the "Enter carrier and tracking number" check below exists
    // for exactly that, but a pre-filled, already non-blank field never let it fire) shipped an
    // order showing the buyer a tracking number that could never work on any carrier's site.
    var trackingInput by remember { mutableStateOf("") }

    // GIGL live tracking - on-demand only (no auto-load, no polling, nothing cached beyond this
    // composition). Keyed on order.id, not currentOrder.id, since the stable param is what this
    // modal instance was opened for and never changes underneath it.
    var giglTracking by remember(order.id) { mutableStateOf<com.example.data.model.GiglTrackingInfo?>(null) }
    var isTrackingLoading by remember(order.id) { mutableStateOf(false) }
    var trackingError by remember(order.id) { mutableStateOf<String?>(null) }

    val orderFlow = remember(order.id) { repository.getOrderById(order.id) }
    val liveOrderState by orderFlow.collectAsState(initial = order)
    val currentOrder = liveOrderState ?: order
    val homeConfig by repository.homeConfig.collectAsState()
    // Only needed for one thing so far: checking, before the GIGL ship dialog lets the seller
    // confirm, whether they've actually set a contact phone GIGL can reach them on (see
    // giglPhoneOk below) - the same check the server itself makes in POST /api/orders/:id/ship.
    val currentUser by repository.currentUser.collectAsState(initial = null)

    // Financial calculations - Guaranteed NGN
    val displayTotal = currentOrder.totalNgn
    // A multi-item (cart) order's top-level unitPriceNgn is only ever the FIRST line's own unit
    // price (and can even go stale after the seller removes that exact item - see
    // functions/index.js's order-accept-with-review handler), while quantity is the SUM of every
    // line's quantity. Multiplying those two together - fine for a real single-item order - produces
    // a meaningless number once there is more than one line, so a cart order's subtotal is instead
    // the sum of each line's own, already-correct subtotalNgn (parsed straight from itemsJson).
    val deliveryFee = currentOrder.deliveryFeeNgn.takeIf { it > 0 } ?: 0.0
    // The Buyer Protection fee shown for an order is the one recorded ON that order when it was
    // paid for - whatever the admin's fee was that day, including nothing at all. It used to be
    // replaced by a percentage of the total, written here, whenever the order's own fee was 0: an
    // order charged no fee was shown as charged one. The app has no fee number of its own.
    val escrowFee = currentOrder.escrowFeeNgn.takeIf { it > 0 } ?: 0.0
    // Same for an old order with no unit price recorded: the goods are the total less this order's
    // own delivery and fee (see OrderMoney), not an assumed share of the total.
    val unitPrice = currentOrder.unitPriceNgn.takeIf { it > 0 }
        ?: com.example.util.OrderMoney.unitPriceFromTotalNgn(displayTotal, escrowFee, deliveryFee, currentOrder.quantity)
    val subtotal = if (currentOrder.isMultiItem) currentOrder.items.sumOf { it.subtotalNgn } else unitPrice * currentOrder.quantity

    fun runAction(progress: String = "", block: suspend () -> Unit) {
        coroutineScope.launch {
            isProcessingAction = true
            actionProgressText = progress
            try {
                block()
            } catch (e: Exception) {
                Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e)), Toast.LENGTH_LONG).show()
            } finally {
                isProcessingAction = false
            }
        }
    }

    // Separate from runAction/isProcessingAction on purpose: a tracking refresh is a small,
    // local read inside one card, not a whole-modal action, so it gets its own tiny loading
    // flag instead of disabling every button in the sheet while it runs.
    fun refreshGiglTracking() {
        coroutineScope.launch {
            isTrackingLoading = true
            trackingError = null
            repository.getGiglTracking(currentOrder)
                .onSuccess { giglTracking = it }
                .onFailure { trackingError = com.example.util.friendlyError(it, "Could not load tracking right now.") }
            isTrackingLoading = false
        }
    }

    // Modal color styling
    // (follow light and dark, like the rest of the app - 25 Dec 2026: this window stayed white in dark mode, and the
    // texts drawn in the theme's colours were nearly invisible on it)
    val modalCardBg = com.example.ui.theme.ColorTheme.background
    val modalInnerCardBg = com.example.ui.theme.ColorTheme.surface
    val textPrimaryDark = com.example.ui.theme.ColorTheme.textPrimary
    val textSecondaryDark = com.example.ui.theme.ColorTheme.textSecondary
    val borderColor = com.example.ui.theme.ColorTheme.border

    Dialog(
        onDismissRequest = { if (!isProcessingAction) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Card(
            modifier = Modifier
                .fillMaxWidth(0.95f)
                .fillMaxHeight(0.94f)
                .testTag("order_transaction_detail_modal"),
            shape = RoundedCornerShape(24.dp),
            colors = CardDefaults.cardColors(containerColor = modalCardBg),
            border = androidx.compose.foundation.BorderStroke(1.5.dp, borderColor)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(16.dp)
            ) {
                // Header Row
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
                                .background(SalogPurplePrimary.copy(alpha = 0.12f)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Shield,
                                contentDescription = null,
                                tint = SalogPurplePrimary,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                        Column {
                            Text(
                                text = tr("Order & Payment Details"),
                                color = textPrimaryDark,
                                fontWeight = FontWeight.Bold,
                                fontSize = 16.sp
                            )
                            Text(
                                text = tr("Order #${currentOrder.orderNumber}"),
                                color = SalogPurplePrimary,
                                fontSize = 12.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }

                    IconButton(onClick = { if (!isProcessingAction) onDismiss() }) {
                        Icon(imageVector = Icons.Default.Close, contentDescription = tr("Close"), tint = textSecondaryDark)
                    }
                }

                HorizontalDivider(color = borderColor, modifier = Modifier.padding(vertical = 10.dp))

                LazyColumn(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    // 1. Salog NGN Escrow Vault Card
                    item {
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = modalInnerCardBg,
                            border = androidx.compose.foundation.BorderStroke(1.dp, borderColor)
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(14.dp)
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        Text(text = "₦", color = SalogGreen, fontSize = 18.sp, fontWeight = FontWeight.Black)
                                        Text(
                                            text = tr("Salog Buyer Protection"),
                                            color = textPrimaryDark,
                                            fontWeight = FontWeight.Bold,
                                            fontSize = 13.5.sp
                                        )
                                    }
                                    EscrowStatusBadge(escrowStatus = currentOrder.escrowStatus)
                                }

                                Spacer(modifier = Modifier.height(10.dp))

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = tr("Protection:"), color = textSecondaryDark, fontSize = 11.sp)
                                        Text(
                                            text = tr("Salog Buyer Protection"),
                                            color = SalogPurplePrimary,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.SemiBold
                                        )
                                    }
                                    Surface(
                                        shape = RoundedCornerShape(6.dp),
                                        color = SalogGreen.copy(alpha = 0.1f)
                                    ) {
                                        Text(
                                            text = tr("Secured"),
                                            color = SalogGreen,
                                            fontSize = 10.5.sp,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                        )
                                    }
                                }

                                val txReference = currentOrder.paystackReference
                                if (txReference.isNotBlank()) {
                                    Spacer(modifier = Modifier.height(8.dp))
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(text = tr("Payment Reference:"), color = textSecondaryDark, fontSize = 11.sp)
                                            Text(
                                                text = txReference,
                                                color = textPrimaryDark,
                                                fontSize = 11.5.sp,
                                                fontFamily = FontFamily.Monospace
                                            )
                                        }
                                        IconButton(
                                            onClick = {
                                                val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                                clipboard.setPrimaryClip(ClipData.newPlainText("TxRef", txReference))
                                                Toast.makeText(context, tr("Payment reference copied"), Toast.LENGTH_SHORT).show()
                                            },
                                            modifier = Modifier.size(28.dp)
                                        ) {
                                            Icon(imageVector = Icons.Default.ContentCopy, contentDescription = tr("Copy"), tint = SalogPurplePrimary, modifier = Modifier.size(15.dp))
                                        }
                                    }
                                }

                                Spacer(modifier = Modifier.height(8.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(text = tr("Buyer & Seller Protection"), color = SalogGreen, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                                }
                            }
                        }
                    }

                    // 2. Transaction Lifecycle Stepper
                    item {
                        Card(
                            colors = CardDefaults.cardColors(containerColor = modalInnerCardBg),
                            shape = RoundedCornerShape(14.dp),
                            border = androidx.compose.foundation.BorderStroke(1.dp, borderColor)
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        text = tr("Transaction Status Lifecycle"),
                                        color = textPrimaryDark,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 13.5.sp
                                    )
                                    Surface(
                                        shape = RoundedCornerShape(8.dp),
                                        color = SalogPurpleTint,
                                        border = androidx.compose.foundation.BorderStroke(0.8.dp, SalogPurplePrimary.copy(alpha = 0.5f)),
                                        modifier = Modifier.clickable { showOrderHistoryDialog = true }
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                                        ) {
                                            Icon(imageVector = Icons.Default.History, contentDescription = null, tint = SalogPurplePrimary, modifier = Modifier.size(13.dp))
                                            Text(text = tr("History →"), color = SalogPurplePrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                                Spacer(modifier = Modifier.height(10.dp))

                                TransactionStepperTimeline(order = currentOrder, displayAmount = displayTotal)
                            }
                        }
                    }

                    // 3. Dispute Notice Card (if in dispute)
                    if (currentOrder.status == OrderStatus.DISPUTED || currentOrder.escrowStatus == EscrowStatus.DISPUTED) {
                        item {
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = com.example.ui.theme.ColorTheme.errorBg,
                                border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFEF4444).copy(alpha = 0.5f))
                            ) {
                                Column(modifier = Modifier.padding(12.dp)) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        Icon(imageVector = Icons.Default.Warning, contentDescription = null, tint = Color(0xFFEF4444), modifier = Modifier.size(18.dp))
                                        Text(text = tr("Dispute Active"), color = com.example.ui.theme.ColorTheme.errorText, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                    }
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(
                                        text = tr("Reason: ${currentOrder.disputeReason ?: "Under resolution"}"),
                                        color = textPrimaryDark,
                                        fontSize = 12.sp
                                    )
                                    Spacer(modifier = Modifier.height(8.dp))
                                    run {
                                        Button(
                                            onClick = { showDisputeChatDialog = true },
                                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFDC2626)),
                                            shape = RoundedCornerShape(8.dp),
                                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                            modifier = Modifier.textHeight(32.dp)
                                        ) {
                                            Text(tr("Open chat"), fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // 4. Product Details + Payment Breakdown (merged into one card with an internal
                    // divider - these describe the same purchase, so reading them as two separate
                    // boxes back to back added a visual break where there was no real change of topic)
                    item {
                        Card(
                            colors = CardDefaults.cardColors(containerColor = modalInnerCardBg),
                            shape = RoundedCornerShape(12.dp),
                            border = androidx.compose.foundation.BorderStroke(1.dp, borderColor)
                        ) {
                            Column(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
                                if (currentOrder.isMultiItem) {
                                    // The top-level productImage/productTitle/variant fields only ever mirror the
                                    // FIRST line (see the subtotal comment above), so showing them here used to give
                                    // one photo and a bare "N items · Qty X total" with no way for either side to
                                    // tell WHICH products, or which size/color of each, were actually bought - not
                                    // during checkout (the cart review screen) and never again afterwards. Listing
                                    // every real line - each with its own photo, title and variant - fixes that.
                                    Text(
                                        text = if (isSellerView) tr("Buyer: ${currentOrder.buyerName}") else tr("Seller: ${currentOrder.sellerName}"),
                                        color = textSecondaryDark,
                                        fontSize = 12.sp
                                    )
                                    Spacer(modifier = Modifier.height(10.dp))
                                    Text(text = tr("Items (${currentOrder.items.size})"), color = textPrimaryDark, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                    Spacer(modifier = Modifier.height(8.dp))
                                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                        currentOrder.items.forEach { line ->
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                                verticalAlignment = Alignment.CenterVertically
                                            ) {
                                                AsyncImage(
                                                    model = line.productImage,
                                                    contentDescription = line.productTitle,
                                                    modifier = Modifier.size(44.dp).clip(RoundedCornerShape(8.dp)),
                                                    contentScale = ContentScale.Crop
                                                )
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(text = line.productTitle, color = textPrimaryDark, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, maxLines = 1)
                                                    if (line.variant.isNotBlank()) {
                                                        Text(text = line.variant, color = SalogPurplePrimary, fontSize = 11.5.sp, maxLines = 1)
                                                    }
                                                }
                                                Text(
                                                    text = "×${line.quantity}  ₦${String.format(java.util.Locale.US, "%,.2f", line.unitPriceNgn)}",
                                                    color = textSecondaryDark,
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.Medium
                                                )
                                            }
                                        }
                                    }
                                } else {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        AsyncImage(
                                            model = currentOrder.productImage,
                                            contentDescription = currentOrder.productTitle,
                                            modifier = Modifier.size(62.dp).clip(RoundedCornerShape(8.dp)),
                                            contentScale = ContentScale.Crop
                                        )
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(text = currentOrder.productTitle, color = textPrimaryDark, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                            if (currentOrder.variant.isNotBlank()) {
                                                Text(text = currentOrder.variant, color = SalogPurplePrimary, fontSize = 12.sp, maxLines = 1)
                                            }
                                            Spacer(modifier = Modifier.height(2.dp))
                                            Text(
                                                text = if (isSellerView) tr("Buyer: ${currentOrder.buyerName}") else tr("Seller: ${currentOrder.sellerName}"),
                                                color = textSecondaryDark,
                                                fontSize = 12.sp
                                            )
                                            Spacer(modifier = Modifier.height(2.dp))
                                            Text(
                                                text = tr("Qty: ${currentOrder.quantity} × ₦${String.format(java.util.Locale.US, "%,.2f", unitPrice)}"),
                                                color = SalogPurplePrimary,
                                                fontWeight = FontWeight.SemiBold,
                                                fontSize = 12.sp
                                            )
                                        }
                                    }
                                }
                                HorizontalDivider(color = borderColor, modifier = Modifier.padding(vertical = 10.dp))
                                Text(text = tr("Payment Breakdown"), color = textPrimaryDark, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                Spacer(modifier = Modifier.height(6.dp))
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(text = tr("Items Subtotal:"), color = textSecondaryDark, fontSize = 12.sp)
                                        Text(text = "₦${String.format(java.util.Locale.US, "%,.2f", subtotal)}", color = textPrimaryDark, fontWeight = FontWeight.Medium, fontSize = 12.sp)
                                    }
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(text = tr("Delivery Fee:"), color = textSecondaryDark, fontSize = 12.sp)
                                        Text(text = "₦${String.format(java.util.Locale.US, "%,.2f", deliveryFee)}", color = textPrimaryDark, fontWeight = FontWeight.Medium, fontSize = 12.sp)
                                    }
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(text = tr("Buyer Protection Fee:"), color = textSecondaryDark, fontSize = 12.sp)
                                        Text(text = "₦${String.format(java.util.Locale.US, "%,.2f", escrowFee)}", color = textPrimaryDark, fontWeight = FontWeight.Medium, fontSize = 12.sp)
                                    }
                                    HorizontalDivider(color = borderColor, modifier = Modifier.padding(vertical = 4.dp))
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(text = tr("Total Protected Amount:"), color = textPrimaryDark, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                                        Text(text = "₦${String.format(java.util.Locale.US, "%,.2f", displayTotal)}", color = SalogGreen, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                    }
                                }
                            }
                        }
                    }

                    // 5. Logistics & Shipment + Delivery Destination (merged into one card: the
                    // dispatch status and the address it's headed to are one step in the buyer's
                    // mind, and the destination is still useful context even before shipment starts,
                    // so it's always shown while the logistics block above it only appears once there
                    // is a dispatch to report).
                    item {
                        Card(
                            colors = CardDefaults.cardColors(containerColor = modalInnerCardBg),
                            shape = RoundedCornerShape(12.dp),
                            border = androidx.compose.foundation.BorderStroke(1.dp, borderColor)
                        ) {
                            Column(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
                                if (currentOrder.trackingNumber.isNotEmpty() || currentOrder.status == OrderStatus.SHIPPED || currentOrder.status == OrderStatus.COMPLETED) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween
                                    ) {
                                        Text(text = tr("Logistics Dispatch"), color = SalogPurplePrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                        Surface(shape = RoundedCornerShape(6.dp), color = SalogGreenBg) {
                                            Text(
                                                text = if (currentOrder.status == OrderStatus.COMPLETED) tr("Delivered") else tr("In Transit"),
                                                color = SalogGreen,
                                                fontSize = 10.sp,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                            )
                                        }
                                    }
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(text = tr("Carrier: ${currentOrder.carrier.ifBlank { "Courier" }}"), color = textPrimaryDark, fontSize = 12.sp)
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween
                                    ) {
                                        Text(
                                            text = tr("Tracking: ${currentOrder.trackingNumber.ifBlank { "Assigned upon pickup" }}"),
                                            color = SalogGreen,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.weight(1f)
                                        )
                                        if (currentOrder.trackingNumber.isNotBlank()) {
                                            IconButton(
                                                onClick = {
                                                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                                    clipboard.setPrimaryClip(ClipData.newPlainText("Tracking Number", currentOrder.trackingNumber))
                                                    Toast.makeText(context, tr("Tracking number copied"), Toast.LENGTH_SHORT).show()
                                                },
                                                modifier = Modifier.size(24.dp)
                                            ) {
                                                Icon(imageVector = Icons.Default.ContentCopy, contentDescription = tr("Copy"), tint = SalogPurplePrimary, modifier = Modifier.size(14.dp))
                                            }
                                        }
                                    }

                                    // GIGL orders can be checked live against the courier itself - manual-
                                    // carrier orders have no such API, so this section only exists for GIGL.
                                    if (currentOrder.shipViaGigLogistics && currentOrder.trackingNumber.isNotBlank()) {
                                        Spacer(modifier = Modifier.height(8.dp))
                                        val tracking = giglTracking
                                        when {
                                            isTrackingLoading -> {
                                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = SalogPurplePrimary)
                                                    Text(text = tr("Checking delivery status..."), color = textSecondaryDark, fontSize = 11.5.sp)
                                                }
                                            }
                                            tracking != null -> {
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.SpaceBetween
                                                ) {
                                                    Text(
                                                        text = tr("Status: ${tracking.currentStatus}"),
                                                        color = textPrimaryDark,
                                                        fontSize = 12.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                        modifier = Modifier.weight(1f)
                                                    )
                                                    IconButton(onClick = { refreshGiglTracking() }, modifier = Modifier.size(22.dp)) {
                                                        Icon(imageVector = Icons.Default.Refresh, contentDescription = tr("Refresh tracking"), tint = SalogPurplePrimary, modifier = Modifier.size(14.dp))
                                                    }
                                                }
                                                if (tracking.scans.isNotEmpty()) {
                                                    Spacer(modifier = Modifier.height(4.dp))
                                                    tracking.scans.forEach { scan ->
                                                        Row(
                                                            modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                                                            horizontalArrangement = Arrangement.SpaceBetween
                                                        ) {
                                                            Text(text = scan.label, color = textSecondaryDark, fontSize = 11.sp, modifier = Modifier.weight(1f))
                                                            if (scan.dateTimeMs != null) {
                                                                Text(
                                                                    text = SimpleDateFormat("MMM dd, HH:mm", com.example.util.appLocale()).format(Date(scan.dateTimeMs)),
                                                                    color = textSecondaryDark,
                                                                    fontSize = 10.sp
                                                                )
                                                            }
                                                        }
                                                    }
                                                }
                                                if (trackingError != null) {
                                                    Spacer(modifier = Modifier.height(4.dp))
                                                    Text(text = tr(trackingError.orEmpty()), color = Color(0xFFEF4444), fontSize = 10.5.sp)
                                                }
                                            }
                                            trackingError != null -> {
                                                Text(text = tr(trackingError.orEmpty()), color = Color(0xFFEF4444), fontSize = 11.5.sp)
                                                Text(
                                                    text = tr("Tap to try again"),
                                                    color = SalogPurplePrimary,
                                                    fontSize = 11.5.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    modifier = Modifier.clickable { refreshGiglTracking() }.padding(top = 2.dp)
                                                )
                                            }
                                            else -> {
                                                Text(
                                                    text = tr("Track Shipment →"),
                                                    color = SalogPurplePrimary,
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    modifier = Modifier.clickable { refreshGiglTracking() }
                                                )
                                            }
                                        }
                                    }
                                    HorizontalDivider(color = borderColor, modifier = Modifier.padding(vertical = 10.dp))
                                }
                                Text(text = tr("Delivery Destination"), color = SalogPurplePrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                Spacer(modifier = Modifier.height(3.dp))
                                Text(text = currentOrder.deliveryAddress.ifBlank { tr("Address on file") }, color = textPrimaryDark, fontSize = 12.5.sp, lineHeight = 16.sp)
                            }
                        }
                    }

                    // The standalone "Order history" button that used to sit here is gone - it opened
                    // the exact same OrderHistoryTimelineDialog as the "History →" chip already in the
                    // Transaction Lifecycle card above (section 2), so it was a second control for one action.

                    if (isProcessingAction) {
                        item {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(8.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                CircularProgressIndicator(color = SalogPurplePrimary, modifier = Modifier.size(28.dp))
                                Spacer(modifier = Modifier.height(6.dp))
                                Text(text = tr(actionProgressText), color = SalogPurplePrimary, fontSize = 12.sp)
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(10.dp))

                // Bottom Action Buttons
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (isSellerView) {
                        when (currentOrder.status) {
                            OrderStatus.PAID_PENDING_ACCEPTANCE -> {
                                Button(
                                    onClick = {
                                        if (currentOrder.isMultiItem) {
                                            showReviewDialog = true
                                        } else {
                                            runAction("Accepting order...") {
                                                val actionOk = repository.sellerAcceptOrder(currentOrder)
                                                Toast.makeText(context, if (actionOk) tr("Order accepted") else tr("Could not accept the order. ${repository.lastActionError}"), Toast.LENGTH_SHORT).show()
                                            }
                                        }
                                    },
                                    enabled = !isProcessingAction,
                                    modifier = Modifier.fillMaxWidth(),
                                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                                    shape = RoundedCornerShape(12.dp)
                                ) {
                                    Text(if (currentOrder.isMultiItem) tr("Review & Accept Order") else tr("Accept Order"), color = com.example.ui.theme.ColorTheme.onPrimary, fontWeight = FontWeight.Bold)
                                }

                                OutlinedButton(
                                    onClick = {
                                        runAction("Cancelling order...") {
                                            val actionOk = repository.cancelOrder(currentOrder, isInitiatedBySeller = true) { step -> actionProgressText = step }
                                            Toast.makeText(context, if (actionOk) tr("Order Cancelled & Payment Refunded") else tr("Could not cancel the order. It may already be accepted."), Toast.LENGTH_SHORT).show()
                                        }
                                    },
                                    enabled = !isProcessingAction,
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = SalogRed)
                                ) {
                                    Text(tr("Decline & Refund to Buyer"), color = SalogRed)
                                }
                            }

                            OrderStatus.ACCEPTED -> {
                                Button(
                                    onClick = { showShipDialog = true },
                                    modifier = Modifier.fillMaxWidth(),
                                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                                    shape = RoundedCornerShape(12.dp)
                                ) {
                                    Icon(imageVector = Icons.Default.LocalShipping, contentDescription = null)
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(tr("Mark as Shipped / Dispatch"), color = com.example.ui.theme.ColorTheme.onPrimary, fontWeight = FontWeight.Bold)
                                }
                            }

                            OrderStatus.DISPUTED -> {
                                Button(
                                    onClick = { showDisputeChatDialog = true },
                                    modifier = Modifier.fillMaxWidth(),
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFDC2626)),
                                    shape = RoundedCornerShape(12.dp)
                                ) {
                                    Text(tr("Chat with Salog support"), color = Color.White, fontWeight = FontWeight.Bold)
                                }
                            }

                            else -> Unit
                        }
                    } else {
                        when (currentOrder.status) {
                            OrderStatus.SHIPPED -> {
                                Button(
                                    onClick = { showConfirmDeliveryDialog = true },
                                    modifier = Modifier.fillMaxWidth(),
                                    colors = ButtonDefaults.buttonColors(containerColor = SalogGreen),
                                    shape = RoundedCornerShape(12.dp)
                                ) {
                                    Icon(imageVector = Icons.Default.CheckCircle, contentDescription = null, tint = Color.White)
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(tr("Confirm Delivery / Order Received"), color = Color.White, fontWeight = FontWeight.Bold)
                                }

                                OutlinedButton(
                                    onClick = { showRaiseDisputeDialog = true },
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFFEF4444)),
                                    border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFEF4444).copy(alpha = 0.6f))
                                ) {
                                    Text(tr("Raise Issue / Dispute"), color = Color(0xFFEF4444))
                                }
                            }

                            OrderStatus.COMPLETED -> com.example.ui.marketplace.RateOrderButton(currentOrder, repository)

                            OrderStatus.PAID_PENDING_ACCEPTANCE -> {
                                OutlinedButton(
                                    onClick = {
                                        runAction("Cancelling order...") {
                                            val actionOk = repository.cancelOrder(currentOrder, isInitiatedBySeller = false) { step -> actionProgressText = step }
                                            Toast.makeText(context, if (actionOk) tr("Order Cancelled & Payment Refunded") else tr("Could not cancel the order. It may already be accepted."), Toast.LENGTH_SHORT).show()
                                        }
                                    },
                                    enabled = !isProcessingAction,
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = SalogRed)
                                ) {
                                    Text(tr("Cancel Order (Full Refund)"), color = SalogRed)
                                }
                            }

                            OrderStatus.ACCEPTED -> {
                                Text(
                                    tr("The seller is preparing your order. If it is not shipped in time, you are refunded automatically."),
                                    color = SalogTextSecondary, fontSize = 12.sp, lineHeight = 16.sp
                                )
                            }

                            OrderStatus.DISPUTED -> {
                                Button(
                                    onClick = { showDisputeChatDialog = true },
                                    modifier = Modifier.fillMaxWidth(),
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFDC2626)),
                                    shape = RoundedCornerShape(12.dp)
                                ) {
                                    Text(tr("Chat with Salog support"), color = Color.White, fontWeight = FontWeight.Bold)
                                }
                            }

                            else -> Unit
                        }
                    }

                    // Direct Real-time Chat
                    if (homeConfig.nunaChat) {
                        OutlinedButton(
                            onClick = {
                                coroutineScope.launch {
                                    try {
                                        val conv = repository.startOrderInquiry(currentOrder)
                                        onNavigateToChat?.invoke(conv.id)
                                        onDismiss()
                                    } catch (e: Exception) {
                                        Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not open the chat.")), Toast.LENGTH_LONG).show()
                                    }
                                }
                            },
                            enabled = !isProcessingAction,
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            border = androidx.compose.foundation.BorderStroke(1.2.dp, SalogPurplePrimary),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = SalogPurplePrimary)
                        ) {
                            Icon(imageVector = Icons.Default.ChatBubbleOutline, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = if (isSellerView) tr("Message Buyer (Order Inquiry)") else tr("Message Seller (Order Inquiry)"),
                                fontWeight = FontWeight.Bold,
                                fontSize = 13.sp
                            )
                        }
                    }

                    // Help from Salog about this order
                    TextButton(
                        onClick = { showOrderSupport = true },
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Icon(imageVector = Icons.Default.SupportAgent, contentDescription = null, modifier = Modifier.size(16.dp), tint = SalogTextSecondary)
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(tr("Need help? Contact Salog support"), color = SalogTextSecondary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }

    if (showOrderSupport) {
        com.example.ui.support.SupportCenterDialog(
            repository = repository,
            onDismiss = { showOrderSupport = false },
            orderId = currentOrder.id,
            orderLabel = "#${currentOrder.orderNumber} (${currentOrder.productTitle})"
        )
    }

    // Modal 0: Review items before accepting a multi-item (cart) order
    if (showReviewDialog) {
        ReviewOrderBeforeAcceptDialog(
            order = currentOrder,
            repository = repository,
            onDismiss = { showReviewDialog = false },
            onDone = { ok ->
                showReviewDialog = false
                Toast.makeText(context, if (ok) tr("Order updated") else tr("Could not update the order. ${repository.lastActionError}"), Toast.LENGTH_SHORT).show()
            }
        )
    }

    // Modal 1: Ship Product Dialog
    if (showShipDialog) {
        // A GIGL order has no manual tracking/carrier form at all - the server books a real GIG
        // Logistics shipment itself and picks the real waybill/carrier (see sellerShipOrder's own
        // doc comment in SalogRepository.kt).
        val isGigl = currentOrder.shipViaGigLogistics
        // The server refuses to book a real GIGL shipment without a sender phone number (see
        // POST /api/orders/:id/ship in index.js) - it reads giglContactPhone fresh off the
        // seller's own profile, falling back to the HOME pickup address's own saved phone only
        // when THIS order's pickup mode is HOME. Checked here too, proactively, so a seller who
        // never set one finds out from a clear in-dialog message instead of tapping Confirm,
        // waiting on a network round-trip, and landing on a toast with only room for half a
        // sentence - exactly the kind of silent dead-end this whole GIGL pass has been fixing.
        val giglPhoneOk = currentUser?.giglContactPhone.orEmpty().isNotBlank() ||
            (currentOrder.sellerGiglPickupMode == "HOME" &&
                GiglHomeAddress.parse(currentUser?.giglHomeAddressJson.orEmpty()).phone.isNotBlank())
        Dialog(onDismissRequest = { showShipDialog = false }) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = modalInnerCardBg),
                border = androidx.compose.foundation.BorderStroke(1.dp, borderColor)
            ) {
                Column(modifier = Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                    Text(text = tr("Dispatch & Ship Product"), color = textPrimaryDark, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    Spacer(modifier = Modifier.height(10.dp))
                    if (isGigl && !giglPhoneOk) {
                        Text(
                            text = tr("Add a courier contact phone number before you can ship with our logistics partner - it's how the courier's rider or branch staff reach you about this delivery. Go to Seller Dashboard -> Wallet -> Courier Contact Phone to set it, then come back and confirm."),
                            color = Color(0xFFB91C1C),
                            fontSize = 12.5.sp,
                            lineHeight = 17.sp
                        )
                    } else if (isGigl) {
                        // Mode-specific, not a one-size-fits-all line: the seller is about to take a
                        // real physical action (drop off at a branch, or wait for a rider), and
                        // sellerGiglPickupMode/sellerGiglStationName/sellerGiglStateName are the exact
                        // values THIS order was booked with (snapshotted at checkout - see Order's own
                        // doc comment), not whatever the seller's profile says today, so this is always
                        // accurate even if they changed their default pickup setup since this order was
                        // placed.
                        val giglMessage = when {
                            currentOrder.sellerGiglPickupMode == "HOME" ->
                                "This order ships with our logistics partner. Confirming will book a real pickup now - a courier rider will come collect the package from your registered home address."
                            currentOrder.sellerGiglStationName.isNotBlank() -> {
                                val place = if (currentOrder.sellerGiglStateName.isNotBlank())
                                    "${currentOrder.sellerGiglStationName}, ${currentOrder.sellerGiglStateName}"
                                else currentOrder.sellerGiglStationName
                                "This order ships with our logistics partner from your $place branch. Confirming will book the real shipment now and generate a waybill - take the package there to complete the drop-off."
                            }
                            else ->
                                "This order ships with our logistics partner. Confirming will book a real pickup automatically - no tracking number needed."
                        }
                        Text(text = tr(giglMessage), color = textSecondaryDark, fontSize = 12.5.sp, lineHeight = 17.sp)
                    } else {
                        OutlinedTextField(
                            value = carrierInput,
                            onValueChange = { carrierInput = it },
                            label = { Text(tr("Logistics Carrier")) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedTextField(
                            value = trackingInput,
                            onValueChange = { trackingInput = it },
                            label = { Text(tr("Tracking Number")) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    Spacer(modifier = Modifier.height(14.dp))
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(onClick = { showShipDialog = false }, modifier = Modifier.weight(1f)) {
                            Text(tr("Cancel"), color = textSecondaryDark)
                        }
                        Button(
                            onClick = {
                                if (isGigl && !giglPhoneOk) {
                                    // Button is disabled below in this case too - this is just a second
                                    // guard, same defensive style as the Quick Ship dialog's own copy.
                                    return@Button
                                }
                                if (!isGigl && (carrierInput.isBlank() || trackingInput.isBlank())) {
                                    Toast.makeText(context, tr("Enter carrier and tracking number"), Toast.LENGTH_SHORT).show()
                                } else {
                                    showShipDialog = false
                                    runAction("Recording shipment...") {
                                        val actionOk = repository.sellerShipOrder(currentOrder, trackingInput.trim(), carrierInput.trim())
                                        Toast.makeText(context, if (actionOk) tr("Shipment recorded") else tr("Could not record the shipment. ${repository.lastActionError}"), Toast.LENGTH_SHORT).show()
                                    }
                                }
                            },
                            enabled = !isGigl || giglPhoneOk,
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                        ) {
                            Text(tr("Confirm Shipment"), color = com.example.ui.theme.ColorTheme.onPrimary, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
    }

    // Modal 2: Confirm Delivery Dialog
    if (showConfirmDeliveryDialog) {
        Dialog(onDismissRequest = { showConfirmDeliveryDialog = false }) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = modalInnerCardBg),
                border = androidx.compose.foundation.BorderStroke(1.dp, SalogGreen)
            ) {
                Column(modifier = Modifier.padding(18.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(imageVector = Icons.Default.CheckCircle, contentDescription = null, tint = SalogGreen, modifier = Modifier.size(24.dp))
                        Text(text = tr("Release Payment to Seller?"), color = textPrimaryDark, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    }
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        // The amount named here is what the server will really credit the seller's
                        // wallet (sellerPayoutNgn() in functions/index.js; the app's copy of that
                        // rule is OrderMoney): never Salog's own Buyer Protection fee, and - for an
                        // order shipped by GIG Logistics - not the delivery fee either, which pays
                        // GIG. This line used to say "total - fee" for every order, which for a GIG
                        // order named more than the seller receives.
                        text = tr("By confirming delivery, you certify that '${currentOrder.productTitle}' was received in good condition. Salog Buyer Protection will immediately release ₦${String.format(java.util.Locale.US, "%,.2f", currentOrder.sellerPayoutNgn())} to seller '${currentOrder.sellerName}' and credit their wallet balance."),
                        color = textSecondaryDark,
                        fontSize = 12.5.sp,
                        lineHeight = 17.sp
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(onClick = { showConfirmDeliveryDialog = false }, modifier = Modifier.weight(1f)) {
                            Text(tr("Cancel"), color = textSecondaryDark)
                        }
                        Button(
                            onClick = {
                                showConfirmDeliveryDialog = false
                                runAction("Releasing payment...") {
                                    val actionOk = repository.buyerConfirmDelivery(currentOrder) { step -> actionProgressText = step }
                                    Toast.makeText(context, if (actionOk) tr("Payment released to seller") else tr("Could not confirm delivery. Check your connection and try again."), Toast.LENGTH_LONG).show()
                                }
                            },
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = SalogGreen)
                        ) {
                            Text(tr("Confirm & Release"), color = Color.White, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
    }

    // Modal 3: Raise Dispute Dialog
    if (showRaiseDisputeDialog) {
        RaiseDisputeDialog(
            order = currentOrder,
            repository = repository,
            onDismiss = { showRaiseDisputeDialog = false },
            onSubmitDispute = { reason, photos ->
                showRaiseDisputeDialog = false
                runAction("Registering dispute...") {
                    val actionOk = repository.raiseEscrowDispute(currentOrder, reason, photos) { step -> actionProgressText = step }
                    Toast.makeText(context, if (actionOk) tr("Dispute registered. Payment is on hold.") else tr("Could not register the dispute. The order must be in Shipped status."), Toast.LENGTH_LONG).show()
                }
            }
        )
    }

    // Modal 4: dispute chat (buyer, seller, Salog support)
    if (showDisputeChatDialog) {
        DisputeChatDialog(
            order = currentOrder,
            repository = repository,
            isSellerView = isSellerView,
            onDismiss = { showDisputeChatDialog = false }
        )
    }

    // Modal 6: Order History Timeline Dialog
    if (showOrderHistoryDialog) {
        OrderHistoryTimelineDialog(
            order = currentOrder,
            repository = repository,
            onDismiss = { showOrderHistoryDialog = false }
        )
    }
}

@Composable
fun TransactionStepperTimeline(order: Order, displayAmount: Double) {
    val textPrimaryDark = com.example.ui.theme.ColorTheme.textPrimary
    val textSecondaryDark = com.example.ui.theme.ColorTheme.textSecondary

    val steps: List<Triple<String, String, Long?>> = listOf(
        Triple(
            "Payment Secured & Protected",
            "₦${String.format(java.util.Locale.US, "%,.2f", displayAmount)} held securely in Buyer Protection",
            order.createdAt
        ),
        Triple(
            "Seller Order Accepted",
            "Seller preparing package for dispatch",
            // order.acceptedAt is the real moment this happened; updatedAt is only a fallback for an
            // order placed before that field existed - using updatedAt here unconditionally used to
            // make this step (and the next two) all show the SAME timestamp once the order moved on,
            // since every later change bumps that one shared field.
            if (order.status != OrderStatus.PAID_PENDING_ACCEPTANCE) (order.acceptedAt ?: order.updatedAt) else null
        ),
        Triple(
            "Dispatched & In Transit",
            if (order.trackingNumber.isNotEmpty()) "${order.carrier.ifBlank { "Carrier" }} (${order.trackingNumber})" else "Awaiting carrier dispatch",
            if (order.status == OrderStatus.SHIPPED || order.status == OrderStatus.COMPLETED) (order.shippedAt ?: order.updatedAt) else null
        ),
        Triple(
            "Delivery Confirmed & Payment Released",
            "Funds released to seller available balance",
            if (order.status == OrderStatus.COMPLETED) order.updatedAt else null
        )
    )

    val currentStepIndex = when (order.status) {
        OrderStatus.PAID_PENDING_ACCEPTANCE -> 0
        OrderStatus.ACCEPTED -> 1
        OrderStatus.SHIPPED -> 2
        OrderStatus.COMPLETED -> 3
        OrderStatus.DISPUTED -> 2
        OrderStatus.CANCELLED -> 0
        else -> 0
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        steps.forEachIndexed { index, step ->
            val title = step.first
            val subtitle = step.second
            val timestamp = step.third

            val isCompleted = index <= currentStepIndex && order.status != OrderStatus.CANCELLED
            val isCurrent = index == currentStepIndex
            val nodeColor = when {
                order.status == OrderStatus.DISPUTED && index == currentStepIndex -> Color(0xFFEF4444)
                order.status == OrderStatus.CANCELLED -> Color(0xFF9CA3AF)
                isCompleted -> SalogGreen
                else -> Color(0xFF94A3B8)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .clip(CircleShape)
                            .background(nodeColor.copy(alpha = 0.15f))
                            .border(1.5.dp, nodeColor, CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        if (isCompleted && index < currentStepIndex) {
                            Icon(imageVector = Icons.Default.Check, contentDescription = null, tint = nodeColor, modifier = Modifier.size(13.dp))
                        } else {
                            Text(text = "${index + 1}", color = nodeColor, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                        }
                    }

                    if (index < steps.size - 1) {
                        Box(
                            modifier = Modifier
                                .width(2.dp)
                                .height(22.dp)
                                .background(if (index < currentStepIndex && order.status != OrderStatus.CANCELLED) SalogGreen else Color(0xFFCBD5E1))
                        )
                    }
                }

                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = tr(title),
                        color = if (isCompleted) textPrimaryDark else textSecondaryDark,
                        fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.SemiBold,
                        fontSize = 12.5.sp
                    )
                    Text(
                        text = tr(subtitle),
                        color = textSecondaryDark,
                        fontSize = 11.sp
                    )
                    if (timestamp != null && isCompleted) {
                        Text(
                            text = SimpleDateFormat("MMM dd, yyyy • HH:mm", com.example.util.appLocale()).format(Date(timestamp)),
                            color = SalogPurplePrimary,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }
        }
    }
}

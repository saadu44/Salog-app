package com.example.ui.orders

import com.example.util.tr
import com.example.ui.components.textHeight
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ImageNotSupported
import androidx.compose.material.icons.filled.ZoomIn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.model.Order
import com.example.data.model.OrderLineItem
import com.example.data.repository.SalogRepository
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.components.rememberNavBarSafeBottom
import com.example.ui.home.FullscreenImageViewerDialog
import com.example.ui.theme.ColorTheme
import com.example.util.CurrencyUtils
import kotlinx.coroutines.launch

/**
 * A full page (not a small popup) where the seller sees every item in a multi-item (shopping-cart)
 * order, with its photo, before accepting it — and can remove any item they can no longer provide
 * (e.g. out of stock). A removed item is refunded to the buyer at once and its stock restored; the
 * order is accepted with whatever remains. Removing every item cancels and fully refunds the order.
 */
@Composable
fun ReviewOrderBeforeAcceptDialog(
    order: Order,
    repository: SalogRepository,
    onDismiss: () -> Unit,
    onDone: (Boolean) -> Unit
) {
    val scope = rememberCoroutineScope()
    val lineItems = remember(order.itemsJson) { order.items }
    // Keyed "productId|variant", not just productId: two different Size/Color combinations of the
    // SAME product are two separate lines (see cart-initialize's dedup key) - a plain productId key
    // would collide for them, both in this map and in the LazyColumn's own `key` below.
    val removed = remember { mutableStateMapOf<String, Boolean>() }
    var isSubmitting by remember { mutableStateOf(false) }
    var zoomImageUrl by remember { mutableStateOf<String?>(null) }
    val keptCount = lineItems.count { removed[it.lineKey] != true }
    // (a cart that paid one delivery keeps the dearest fee of the lines left - see keptOrderTotalNgn)
    val keptTotal = com.example.data.model.keptOrderTotalNgn(lineItems, lineItems.filter { removed[it.lineKey] != true })

    // A Compose Dialog opens its own separate Android window, which - unlike MainActivity's window
    // (see Theme.kt) - does not reliably report the real navigation-bar inset to plain
    // navigationBarsPadding() inside it: on a 3-button-nav phone the Accept/Cancel button at the
    // bottom ends up drawn right under (or barely peeking out from behind) the phone's own
    // on-screen nav bar - visible but not reliably tappable, exactly as reported. GroupDetailScreen's
    // comments dialog hit the same thing and already solved it with rememberNavBarSafeBottom(),
    // which measures the real screen/nav-bar height itself instead of trusting the dialog window's
    // own (here, wrong) inset report - reusing that same fix here for consistency.
    val (navMeasure, navBottom) = rememberNavBarSafeBottom()
    Dialog(onDismissRequest = { if (!isSubmitting) onDismiss() }, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = true)) {
        Box(Modifier.fillMaxSize().then(navMeasure).background(ColorTheme.background)) {
            Column(Modifier.fillMaxSize()) {
                // Header
                Row(
                    Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(onClick = { if (!isSubmitting) onDismiss() }, enabled = !isSubmitting) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = ColorTheme.textPrimary)
                    }
                    Spacer(Modifier.width(4.dp))
                    Column {
                        Text(tr("Review order"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                        Text(tr("#${order.orderNumber.takeLast(8)} · ${lineItems.size} item${if (lineItems.size == 1) "" else "s"}"), color = ColorTheme.textSecondary, fontSize = 12.5.sp)
                    }
                }
                HorizontalDivider(color = ColorTheme.border)
                Text(
                    tr("Tap a photo to see it bigger. Remove anything you can no longer provide — it is refunded to the buyer right away, and the order continues with the rest."),
                    color = ColorTheme.textSecondary, fontSize = 12.5.sp, lineHeight = 17.sp,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)
                )

                LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    items(lineItems, key = { it.lineKey }) { item ->
                        ReviewOrderItemRow(
                            item = item,
                            isRemoved = removed[item.lineKey] == true,
                            enabled = !isSubmitting,
                            onToggleRemove = { removed[item.lineKey] = removed[item.lineKey] != true },
                            onOpenImage = { if (item.productImage.isNotBlank()) zoomImageUrl = item.productImage }
                        )
                    }
                    item { Spacer(Modifier.height(8.dp)) }
                }

                HorizontalDivider(color = ColorTheme.border)
                Column(Modifier.fillMaxWidth().padding(bottom = navBottom).padding(16.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(tr("Keeping $keptCount of ${lineItems.size} item${if (lineItems.size == 1) "" else "s"}"), color = ColorTheme.textSecondary, fontSize = 13.sp)
                        Text(CurrencyUtils.formatNgn(keptTotal), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    }
                    Spacer(Modifier.height(12.dp))
                    Button(
                        onClick = {
                            if (isSubmitting) return@Button
                            isSubmitting = true
                            val removeIds = lineItems.filter { removed[it.lineKey] == true }.map { it.lineKey }
                            scope.launch {
                                val ok = repository.acceptOrderWithReview(order, removeIds)
                                isSubmitting = false
                                onDone(ok)
                            }
                        },
                        modifier = Modifier.fillMaxWidth().textHeight(52.dp),
                        shape = RoundedCornerShape(14.dp),
                        enabled = !isSubmitting,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (keptCount == 0) ColorTheme.error else ColorTheme.primary,
                            contentColor = Color.White
                        )
                    ) {
                        if (isSubmitting) {
                            CircularProgressIndicator(color = Color.White, modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                        } else {
                            Text(
                                tr(if (keptCount == 0) "Cancel order (refund all)" else "Accept $keptCount item${if (keptCount == 1) "" else "s"}"),
                                fontWeight = FontWeight.Bold, fontSize = 15.sp
                            )
                        }
                    }
                }
            }
        }
    }

    zoomImageUrl?.let { url ->
        FullscreenImageViewerDialog(mediaUrl = url, onDismiss = { zoomImageUrl = null })
    }
}

@Composable
private fun ReviewOrderItemRow(
    item: OrderLineItem,
    isRemoved: Boolean,
    enabled: Boolean,
    onToggleRemove: () -> Unit,
    onOpenImage: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = if (isRemoved) ColorTheme.surfaceVariant else ColorTheme.surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border)
    ) {
        Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier.size(76.dp).clip(RoundedCornerShape(12.dp)).background(ColorTheme.surfaceVariant)
                    .clickable(enabled = item.productImage.isNotBlank()) { onOpenImage() }
            ) {
                if (item.productImage.isNotBlank()) {
                    AsyncImage(
                        model = optimizeDisplayUrl(item.productImage, 300),
                        contentDescription = item.productTitle,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                    Box(
                        Modifier.align(Alignment.BottomEnd).padding(4.dp).size(22.dp).clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.55f)),
                        contentAlignment = Alignment.Center
                    ) { Icon(Icons.Default.ZoomIn, contentDescription = tr("View photo"), tint = Color.White, modifier = Modifier.size(13.dp)) }
                    if (isRemoved) Box(Modifier.fillMaxSize().background(Color.White.copy(alpha = 0.55f)))
                } else {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Icon(Icons.Default.ImageNotSupported, contentDescription = null, tint = ColorTheme.textSecondary, modifier = Modifier.size(24.dp))
                    }
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    item.productTitle,
                    color = if (isRemoved) ColorTheme.textSecondary else ColorTheme.textPrimary,
                    fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 2,
                    textDecoration = if (isRemoved) TextDecoration.LineThrough else null
                )
                Spacer(Modifier.height(3.dp))
                if (item.variant.isNotBlank()) Text(item.variant, color = ColorTheme.primary, fontSize = 12.sp, maxLines = 1)
                Text(tr("Qty ${item.quantity} · ${CurrencyUtils.formatNgn(item.unitPriceNgn)} each"), color = ColorTheme.textSecondary, fontSize = 12.sp)
                Text(CurrencyUtils.formatNgn(item.totalNgn), color = if (isRemoved) ColorTheme.textSecondary else ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            }
            Spacer(Modifier.width(8.dp))
            OutlinedButton(onClick = onToggleRemove, enabled = enabled, modifier = Modifier.textHeight(36.dp), contentPadding = PaddingValues(horizontal = 12.dp)) {
                Text(if (isRemoved) tr("Undo") else tr("Remove"), color = if (isRemoved) ColorTheme.primary else ColorTheme.error, fontSize = 12.5.sp)
            }
        }
    }
}

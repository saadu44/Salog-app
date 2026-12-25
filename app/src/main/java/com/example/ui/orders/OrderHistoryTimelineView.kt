package com.example.ui.orders

import com.example.util.tr
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import coil.compose.AsyncImage
import com.example.data.model.*
import com.example.data.repository.SalogRepository
import com.example.ui.components.EscrowStatusBadge
import com.example.ui.components.OrderStatusBadge
import com.example.ui.theme.*
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.*

/**
 * OrderHistoryTimelineDialog:
 * Full-screen / Modal view displaying the chronological audit trail of order timestamps
 * and status transitions, verifiable and always up to date.
 */
@Composable
fun OrderHistoryTimelineDialog(
    order: Order,
    repository: SalogRepository,
    onDismiss: () -> Unit
) {
    Dialog(onDismissRequest = onDismiss) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.92f)
                .testTag("order_history_timeline_dialog"),
            shape = RoundedCornerShape(22.dp),
            colors = CardDefaults.cardColors(containerColor = SalogSurface),
            border = androidx.compose.foundation.BorderStroke(1.2.dp, SalogPurplePrimary)
        ) {
            OrderHistoryTimelineContent(
                order = order,
                repository = repository,
                onClose = onDismiss
            )
        }
    }
}

/**
 * Standalone Order History Timeline Component.
 * Can be embedded within any Order Detail or Management screen.
 */
@Composable
fun OrderHistoryTimelineContent(
    order: Order,
    repository: SalogRepository,
    onClose: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    var isLoading by remember { mutableStateOf(true) }
    var timelineResult by remember { mutableStateOf<FirestoreTimelineResult?>(null) }
    var sortDescending by remember { mutableStateOf(false) } // Default chronological: oldest first

    // Re-fetch helper
    fun fetchTimeline() {
        isLoading = true
        coroutineScope.launch {
            val result = repository.getOrderTimelineFromFirestore(order.id)
            timelineResult = result
            isLoading = false
        }
    }

    LaunchedEffect(order.id, order.status, order.updatedAt) {
        fetchTimeline()
    }

    val rotationTransition = rememberInfiniteTransition(label = "spin")
    val spinAngle by rotationTransition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(1000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "spin_angle"
    )

    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(16.dp)
            .animateContentSize()
    ) {
        // --- 1. Top Header ---
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Box(
                    modifier = Modifier
                        .size(38.dp)
                        .clip(CircleShape)
                        .background(SalogPurplePrimary.copy(alpha = 0.2f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.History,
                        contentDescription = tr("Order History"),
                        tint = SalogPurplePrimary,
                        modifier = Modifier.size(22.dp)
                    )
                }

                Column {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = tr("Order History & Audit"),
                            color = Color.White,
                            fontWeight = FontWeight.Bold,
                            fontSize = 16.sp
                        )
                    }
                    Text(
                        text = tr("Verifiable timestamps & status transitions"),
                        color = SalogTextSecondary,
                        fontSize = 11.5.sp
                    )
                }
            }

            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(
                    onClick = { fetchTimeline() },
                    modifier = Modifier.size(34.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Refresh,
                        contentDescription = tr("Refresh"),
                        tint = if (isLoading) SalogPurplePrimary else SalogPurpleLight,
                        modifier = if (isLoading) Modifier.rotate(spinAngle) else Modifier
                    )
                }

                if (onClose != null) {
                    IconButton(
                        onClick = onClose,
                        modifier = Modifier.size(34.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = tr("Close"),
                            tint = Color.White
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        val result = timelineResult

        // --- 3. Order Reference Snippet Card ---
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = SalogSurfaceVariant.copy(alpha = 0.6f),
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                AsyncImage(
                    model = order.productImage,
                    contentDescription = order.productTitle,
                    modifier = Modifier
                        .size(42.dp)
                        .clip(RoundedCornerShape(6.dp)),
                    contentScale = ContentScale.Crop
                )

                Column(modifier = Modifier.weight(1f)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = tr("Order #${order.orderNumber}"),
                            color = Color.White,
                            fontWeight = FontWeight.Bold,
                            fontSize = 12.5.sp
                        )
                        OrderStatusBadge(status = order.status)
                    }
                    Text(
                        text = tr("Total Protected: ₦${"%.2f".format(java.util.Locale.US, order.totalNgn)} • ${order.productTitle}"),
                        color = SalogPurpleLight,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }

                EscrowStatusBadge(escrowStatus = order.escrowStatus)
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        // --- 4. Controls: Sort Toggle & Copy Audit Trail ---
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = tr("${result?.entries?.size ?: 0} Lifecycle Milestones"),
                color = SalogTextSecondary,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold
            )

            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                // Sort Toggle
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = SalogSurfaceVariant,
                    border = androidx.compose.foundation.BorderStroke(0.8.dp, Color(0xFF374151)),
                    modifier = Modifier.clickable { sortDescending = !sortDescending }
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        Icon(
                            imageVector = if (sortDescending) Icons.Default.ArrowDownward else Icons.Default.ArrowUpward,
                            contentDescription = null,
                            tint = SalogPurpleLight,
                            modifier = Modifier.size(13.dp)
                        )
                        Text(
                            text = if (sortDescending) tr("Newest First") else tr("Oldest First"),
                            color = Color.White,
                            fontSize = 11.sp
                        )
                    }
                }

                // Copy Audit Trail
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = SalogSurfaceVariant,
                    border = androidx.compose.foundation.BorderStroke(0.8.dp, Color(0xFF374151)),
                    modifier = Modifier.clickable {
                        val events = result?.entries ?: emptyList()
                        val text = buildAuditTrailSummary(order, events)
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        clipboard.setPrimaryClip(ClipData.newPlainText("Order Audit Trail", text))
                        Toast.makeText(context, tr("Order history copied"), Toast.LENGTH_SHORT).show()
                    }
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.ContentCopy,
                            contentDescription = null,
                            tint = SalogPurpleLight,
                            modifier = Modifier.size(13.dp)
                        )
                        Text(text = tr("Copy Audit"), color = Color.White, fontSize = 11.sp)
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        // --- 5. Timeline Body (LazyColumn) ---
        if (isLoading && result == null) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = SalogPurplePrimary, modifier = Modifier.size(32.dp))
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = tr("Loading order history..."),
                        color = SalogPurpleLight,
                        fontSize = 12.sp
                    )
                }
            }
        } else {
            val rawEntries = result?.entries ?: emptyList()
            val displayedEntries = remember(rawEntries, sortDescending) {
                if (sortDescending) rawEntries.reversed() else rawEntries
            }

            if (displayedEntries.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = tr("No history recorded yet for this order."),
                        color = SalogTextSecondary,
                        fontSize = 13.sp
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    verticalArrangement = Arrangement.spacedBy(0.dp)
                ) {
                    itemsIndexed(displayedEntries) { index, entry ->
                        TimelineNodeItem(
                            entry = entry,
                            isFirst = index == 0,
                            isLast = index == displayedEntries.size - 1
                        )
                    }
                }
            }
        }
    }
}

/**
 * Individual timeline node row with interconnected vertical bar, badge, and metadata cards.
 */
@Composable
private fun TimelineNodeItem(
    entry: OrderTimelineEntry,
    isFirst: Boolean,
    isLast: Boolean
) {
    val context = LocalContext.current
    val nodeIcon: ImageVector = when (entry.status) {
        OrderStatus.PAID_PENDING_ACCEPTANCE -> Icons.Default.Lock
        OrderStatus.ACCEPTED -> Icons.Default.CheckCircle
        OrderStatus.SHIPPED -> Icons.Default.LocalShipping
        OrderStatus.COMPLETED -> Icons.Default.Verified
        OrderStatus.DISPUTED -> Icons.Default.Warning
        OrderStatus.CANCELLED -> Icons.AutoMirrored.Filled.Undo
        else -> Icons.Default.Info
    }

    val nodeColor: Color = when (entry.status) {
        OrderStatus.PAID_PENDING_ACCEPTANCE -> AccentGold
        OrderStatus.ACCEPTED -> SalogPurplePrimary
        OrderStatus.SHIPPED -> Color(0xFF3B82F6)
        OrderStatus.COMPLETED -> SalogGreen
        OrderStatus.DISPUTED -> Color(0xFFEF4444)
        OrderStatus.CANCELLED -> Color(0xFF9CA3AF)
        else -> SalogPurpleLight
    }

    val formattedTime = remember(entry.timestamp) {
        SimpleDateFormat("MMM dd, yyyy • HH:mm:ss 'UTC'", com.example.util.appLocale()).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }.format(Date(entry.timestamp))
    }

    val relativeTime = remember(entry.timestamp) {
        getRelativeTimeSpan(entry.timestamp)
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top
    ) {
        // Timeline Connector Axis
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.width(32.dp)
        ) {
            // Node circle
            Box(
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .background(nodeColor.copy(alpha = 0.18f))
                    .border(1.5.dp, nodeColor, CircleShape),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = nodeIcon,
                    contentDescription = null,
                    tint = nodeColor,
                    modifier = Modifier.size(15.dp)
                )
            }

            // Connecting line to next node
            if (!isLast) {
                Box(
                    modifier = Modifier
                        .width(2.dp)
                        .height(86.dp)
                        .background(Color(0xFF374151))
                )
            }
        }

        // Timeline Event Card
        Card(
            modifier = Modifier
                .weight(1f)
                .padding(bottom = 10.dp),
            colors = CardDefaults.cardColors(containerColor = SalogSurfaceVariant),
            shape = RoundedCornerShape(14.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, nodeColor.copy(alpha = 0.35f))
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp)
            ) {
                // Header: Title & Relative Time
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        // written in English by the server or this app: in the app's language where it is known
                        text = tr(entry.title),
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                        fontSize = 13.5.sp
                    )

                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = nodeColor.copy(alpha = 0.15f)
                    ) {
                        Text(
                            text = tr(relativeTime),
                            color = nodeColor,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }
                }

                // UTC Timestamp
                Text(
                    text = formattedTime,
                    color = SalogPurpleLight,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace
                )

                Spacer(modifier = Modifier.height(6.dp))

                // Description
                Text(
                    // Salog Support's own note on how a dispute ended stays as it was written
                    text = if (entry.title.startsWith("Dispute resolved")) entry.description else tr(entry.description),
                    color = Color.White.copy(alpha = 0.9f),
                    fontSize = 12.sp,
                    lineHeight = 16.sp
                )

                // Actor & Role attribution pill
                Spacer(modifier = Modifier.height(6.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Surface(
                        shape = RoundedCornerShape(4.dp),
                        color = Color(0xFF1F2937)
                    ) {
                        Text(
                            text = tr("Actor: ${tr(entry.actorName)} (${actorRoleShown(entry.actorRole)})"),
                            color = Color(0xFFD1D5DB),
                            fontSize = 10.5.sp,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }

                    if (entry.blockHeight != null) {
                        Surface(
                            shape = RoundedCornerShape(4.dp),
                            color = Color(0xFF1F2937)
                        ) {
                            Text(
                                text = tr("Block #${entry.blockHeight}"),
                                color = AccentGoldLight,
                                fontSize = 10.5.sp,
                                fontFamily = FontFamily.Monospace,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                            )
                        }
                    }
                }

                // Additional details: Tracking number or TxHash if present
                if (!entry.trackingNumber.isNullOrEmpty() || !entry.txHash.isNullOrEmpty()) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (!entry.trackingNumber.isNullOrEmpty()) {
                            Surface(
                                shape = RoundedCornerShape(6.dp),
                                color = Color(0xFF1E3A8A).copy(alpha = 0.5f),
                                border = androidx.compose.foundation.BorderStroke(0.6.dp, Color(0xFF3B82F6)),
                                modifier = Modifier.clickable {
                                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    clipboard.setPrimaryClip(ClipData.newPlainText("Tracking", entry.trackingNumber))
                                    Toast.makeText(context, tr("Tracking number copied"), Toast.LENGTH_SHORT).show()
                                }
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                                ) {
                                    Icon(imageVector = Icons.Default.LocalShipping, contentDescription = null, tint = Color(0xFF93C5FD), modifier = Modifier.size(11.dp))
                                    Text(
                                        text = "${entry.carrier ?: "Carrier"}: ${entry.trackingNumber}",
                                        color = Color(0xFFBFDBFE),
                                        fontSize = 10.5.sp,
                                        fontFamily = FontFamily.Monospace
                                    )
                                }
                            }
                        }

                        if (!entry.txHash.isNullOrEmpty()) {
                            Surface(
                                shape = RoundedCornerShape(6.dp),
                                color = Color(0xFF374151),
                                modifier = Modifier.clickable {
                                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    clipboard.setPrimaryClip(ClipData.newPlainText("TxHash", entry.txHash))
                                    Toast.makeText(context, tr("TxHash copied"), Toast.LENGTH_SHORT).show()
                                }
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                                ) {
                                    Icon(imageVector = Icons.Default.Tag, contentDescription = null, tint = SalogPurpleLight, modifier = Modifier.size(11.dp))
                                    Text(
                                        text = tr("Tx: ${entry.txHash.take(12)}..."),
                                        color = SalogPurpleLight,
                                        fontSize = 10.5.sp,
                                        fontFamily = FontFamily.Monospace
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Calculates human-readable relative time span.
 */
private fun getRelativeTimeSpan(timestamp: Long): String {
    val diff = System.currentTimeMillis() - timestamp
    val seconds = diff / 1000
    val minutes = seconds / 60
    val hours = minutes / 60
    val days = hours / 24

    return when {
        seconds < 30 -> "Just now"
        minutes < 60 -> "${minutes}m ago"
        hours < 24 -> "${hours}h ago"
        days < 30 -> "${days}d ago"
        else -> SimpleDateFormat("MMM dd", com.example.util.appLocale()).format(Date(timestamp))
    }
}

/**
 * Who did a step, as its role is shown beside the name: the code as it always was in English ("SELLER", "BUYER PROTECTION"),
 * a word of the language in the others (25 Dec 2026).
 */
private fun actorRoleShown(role: String): String {
    val english = role.replace("ESCROW_VAULT", "BUYER PROTECTION")
    if (com.salog.store.T.lang == "en") return english
    return when (role) {
        "BUYER" -> tr("Buyer")
        "SELLER" -> tr("Seller")
        "ESCROW_VAULT" -> tr("Buyer Protection")
        "PAYMENT_GATEWAY" -> tr("Payment")
        "CARRIER" -> tr("Courier")
        "MEDIATOR" -> tr("Salog Support")
        "ADMIN" -> tr("Admin")
        else -> english
    }
}

/**
 * Formats a plain text audit trail suitable for exporting and copying - in the app's language (25 Dec 2026). The order's
 * codes (SHIPPED, HELD), its number, names, amounts and dates stay as they are, so Salog Support reads them in any language.
 */
private fun buildAuditTrailSummary(order: Order, events: List<OrderTimelineEntry>): String {
    val sb = StringBuilder()
    sb.appendLine("==============================================")
    sb.appendLine(tr("SALOG ORDER AUDIT TRAIL"))
    sb.appendLine("==============================================")
    sb.appendLine(tr("Order Number: #${order.orderNumber}"))
    sb.appendLine(tr("Product: ${order.productTitle}"))
    sb.appendLine(tr("Total: ₦${order.totalNgn}"))
    sb.appendLine(tr("Buyer: ${order.buyerName} (${order.buyerEmail})"))
    sb.appendLine(tr("Seller: ${order.sellerName}"))
    sb.appendLine(tr("Current Status: ${order.status} | Payment: ${order.escrowStatus}"))
    sb.appendLine(tr("Generated: ${SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())}"))
    sb.appendLine("----------------------------------------------")
    sb.appendLine(tr("TIMELINE EVENTS (${events.size} verified transitions):"))
    events.forEachIndexed { idx, ev ->
        val utcDate = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }.format(Date(ev.timestamp))
        sb.appendLine("[${idx + 1}] $utcDate - ${tr(ev.title)}")
        sb.appendLine("    " + tr("Status: ${ev.status} (Payment: ${ev.escrowStatus})"))
        sb.appendLine("    " + tr("Actor: ${tr(ev.actorName)} (${actorRoleShown(ev.actorRole)})"))
        // Salog Support's own note on how a dispute ended stays as it was written
        sb.appendLine("    " + tr("Details: ${if (ev.title.startsWith("Dispute resolved")) ev.description else tr(ev.description)}"))
        if (!ev.txHash.isNullOrEmpty()) sb.appendLine("    TxHash: ${ev.txHash}")
        if (!ev.trackingNumber.isNullOrEmpty()) sb.appendLine("    " + tr("Carrier Tracking: ${ev.carrier} - ${ev.trackingNumber}"))
    }
    sb.appendLine("==============================================")
    return sb.toString()
}

package com.example.ui.components

import com.example.util.tr
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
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
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.example.data.model.EscrowStatus
import com.example.data.model.OrderStatus
import com.example.ui.theme.*

@Composable
fun SalogTopBar(
    title: String = "Salog",
    isDarkMode: Boolean = false,
    onToggleTheme: (() -> Unit)? = null,
    unreadNotifsCount: Int = 0,
    unreadChatCount: Int = 0,
    onSearchClick: (() -> Unit)? = null,
    onNotificationsClick: (() -> Unit)? = null,
    onMessagesClick: (() -> Unit)? = null,
    onLiveClick: (() -> Unit)? = null,
    onOrdersClick: (() -> Unit)? = null
) {
    // A clean white bar with a hairline under it, as the big social apps and the Store's own pages (25 Dec 2026: the
    // owner wants the social screens in one colour, not under a purple band): the mark - Salog's "S" in its purple
    // square, the only colour here - then the name and the two icons in near-black (near-white at night).
    Column(modifier = Modifier.fillMaxWidth()) {
    Surface(
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(start = 16.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.weight(1f)
            ) {
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(ColorTheme.brand),
                    contentAlignment = Alignment.Center
                ) {
                    Text(text = "S", color = Color.White, fontWeight = FontWeight.Black, fontSize = 18.sp)
                }
                Text(
                    text = title,
                    color = ColorTheme.textPrimary,
                    fontWeight = FontWeight.ExtraBold,
                    fontSize = 21.sp,
                    maxLines = 1
                )
            }

            // Search and notifications (48dp each, for the thumb)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                if (onSearchClick != null) {
                    IconButton(
                        onClick = onSearchClick,
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("topbar_search_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Search,
                            contentDescription = tr("Search"),
                            tint = ColorTheme.textPrimary,
                            modifier = Modifier.size(25.dp)
                        )
                    }
                }
                if (onNotificationsClick != null) {
                    IconButton(
                        onClick = onNotificationsClick,
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("topbar_notifications_button")
                    ) {
                        Box(
                            modifier = Modifier.size(30.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Notifications,
                                contentDescription = tr("Alerts and Notifications"),
                                tint = ColorTheme.textPrimary,
                                modifier = Modifier.size(25.dp)
                            )
                            if (unreadNotifsCount > 0) {
                                // red, ringed in the bar's colour so it stands clear of the bell
                                Surface(
                                    shape = CircleShape,
                                    color = Color(0xFFEF4444),
                                    border = androidx.compose.foundation.BorderStroke(1.5.dp, MaterialTheme.colorScheme.surface),
                                    modifier = Modifier
                                        .align(Alignment.TopEnd)
                                        .offset(x = 5.dp, y = (-3).dp)
                                ) {
                                    Text(
                                        text = if (unreadNotifsCount > 9) "9+" else "$unreadNotifsCount",
                                        color = Color.White,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}


@Composable
fun OrderStatusBadge(status: String) {
    // Kept in sync with OrderCenterScreen.kt's StatusPill (the main Order Center list uses that one) -
    // these two used to disagree on the label for the very same status (e.g. this badge said "Payment
    // Protected" / "Pending Payment" for exactly what StatusPill calls "Awaiting seller", and a plain
    // "PAID" fell through to the raw, un-worded status code), so the same order could read differently
    // depending on which screen showed it. OrderStatus.PENDING_PAYMENT is also just another name for
    // the same "PENDING" value as the literal below, so it needs no separate branch here.
    val (label, bg, fg) = when (status) {
        OrderStatus.PAID_PENDING_ACCEPTANCE, "PENDING", "PAID" -> Triple("Awaiting seller", Color(0xFFFFF8E1), Color(0xFFB45309)) // Soft amber
        OrderStatus.ACCEPTED -> Triple("Accepted", Color(0xFFE0F2FE), Color(0xFF0369A1)) // Soft cyan
        OrderStatus.SHIPPED -> Triple("Shipped", Color(0xFFE3F2FD), Color(0xFF0D47A1)) // Soft blue
        OrderStatus.COMPLETED -> Triple("Completed", Color(0xFFE8F5E9), Color(0xFF1B5E20)) // Soft green
        OrderStatus.CANCELLED -> Triple("Cancelled", Color(0xFFFFEBEE), Color(0xFFB71C1C)) // Soft red
        OrderStatus.DISPUTED -> Triple("In dispute", Color(0xFFFEF2F2), Color(0xFF991B1B)) // Soft rose/red
        else -> Triple(status.lowercase().replaceFirstChar { it.uppercase() }, Color(0xFFF3F4F6), Color(0xFF374151))
    }

    Surface(
        shape = RoundedCornerShape(8.dp),
        color = bg
    ) {
        Text(
            text = tr(label),
            color = fg,
            fontSize = 11.5.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
        )
    }
}

/**
 * "via [Page]" tag for a product or order attributed to a Page's shop rather than sold
 * personally - same look as the "via Page" tag already shown on a chat bubble sent as a Page
 * (see ChatScreen.kt's MessageBubble), so a seller gets one consistent signal for "this was the
 * Page, not me personally" everywhere it can show up: chat, Seller Dashboard, Order Center.
 */
@Composable
fun PageAttributionTag(pageName: String, pageAvatar: String = "") {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        if (pageAvatar.isNotBlank()) {
            AsyncImage(
                model = pageAvatar,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.size(14.dp).clip(CircleShape)
            )
        } else {
            Icon(Icons.Default.Storefront, contentDescription = null, tint = ColorTheme.textMuted, modifier = Modifier.size(12.dp))
        }
        Text(
            tr("via ${pageName.ifBlank { "Page" }}"),
            fontSize = 10.5.sp,
            fontWeight = FontWeight.Medium,
            color = ColorTheme.textMuted
        )
    }
}

@Composable
fun EscrowStatusBadge(escrowStatus: String) {
    val (label, bg, fg) = when (escrowStatus) {
        EscrowStatus.HELD, EscrowStatus.LOCKED -> Triple("Payment Protected", Color(0xFFE8F5E9), Color(0xFF1B5E20)) // Soft green
        EscrowStatus.RELEASED -> Triple("Payment Released", Color(0xFFE8F5E9), Color(0xFF1B5E20))
        EscrowStatus.REFUNDED -> Triple("Payment Refunded", Color(0xFFFFF8E1), Color(0xFFB45309)) // Soft amber
        EscrowStatus.DISPUTED -> Triple("Payment On Hold", Color(0xFFFEF2F2), Color(0xFF991B1B)) // Soft rose/red
        "REFUND_PENDING" -> Triple("Refund in progress", Color(0xFFFFF8E1), Color(0xFFB45309))
        else -> Triple("Payment: ${com.example.data.model.paymentStatusLabel(escrowStatus)}", Color(0xFFF3F4F6), Color(0xFF374151))
    }
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = bg
    ) {
        Text(
            text = tr(label),
            color = fg,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp)
        )
    }
}

@Composable
fun GlowingButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null,
    testTag: String = "glowing_button",
    containerColor: Color = ColorTheme.primary
) {
    val contentOnContainer = if (containerColor.luminance() > 0.5f) ColorTheme.onPrimary else Color.White
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier
            .testTag(testTag)
            .border(1.dp, ColorTheme.borderStrong.copy(alpha = if (enabled) 1f else 0.4f), RoundedCornerShape(12.dp)),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = containerColor,
            contentColor = contentOnContainer,
            disabledContainerColor = containerColor.copy(alpha = 0.4f),
            disabledContentColor = contentOnContainer.copy(alpha = 0.6f)
        ),
        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 11.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            if (icon != null) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    modifier = Modifier.size(17.dp)
                )
            }
            Text(
                text = text,
                fontWeight = FontWeight.Bold,
                fontSize = 14.sp
            )
        }
    }
}

@Composable
fun FullscreenImageViewer(
    imageUrl: String,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val highResUrl = remember(imageUrl) {
        if (imageUrl.contains("unsplash.com")) {
            imageUrl
                .replace(Regex("w=\\d+"), "w=1920")
                .replace(Regex("q=\\d+"), "q=95")
                .let { if (!it.contains("auto=format")) "$it&auto=format" else it }
        } else imageUrl
    }

    var isLoading by remember { mutableStateOf(true) }

    // The whole screen, the phone's bars hidden (storecore ui/ImageViewer.kt, WholeScreen). It was a dialog, whose
    // window fell short of the screen's edges on some phones: the app showing above the picture, the bottom of it
    // under the phone's buttons.
    com.salog.store.ui.WholeScreen(onClose = onDismiss) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black)
        ) {
            // High-Resolution Image Display (Preserves natural aspect ratio without distortion)
            AsyncImage(
                model = ImageRequest.Builder(context)
                    .data(highResUrl)
                    .crossfade(true)
                    .build(),
                contentDescription = tr("Fullscreen high resolution photo"),
                contentScale = ContentScale.Fit,
                onSuccess = { isLoading = false },
                onError = { isLoading = false },
                modifier = Modifier
                    .fillMaxSize()
                    .align(Alignment.Center)
                    .padding(8.dp)
            )

            // Loading spinner while full-res asset resolves
            if (isLoading) {
                CircularProgressIndicator(
                    color = SalogPurple,
                    modifier = Modifier.align(Alignment.Center)
                )
            }

            // Top action bar with 48dp touch target and HD badge (clear of the camera's notch: the bars are hidden)
            Row(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = CircleShape,
                    color = Color.Black.copy(alpha = 0.6f),
                    modifier = Modifier.size(48.dp)
                ) {
                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier.size(48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = tr("Close Fullscreen"),
                            tint = Color.White,
                            modifier = Modifier.size(24.dp)
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = Color.Black.copy(alpha = 0.65f),
                    border = androidx.compose.foundation.BorderStroke(1.dp, Color.White.copy(alpha = 0.2f))
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Hd,
                            contentDescription = null,
                            tint = ColorTheme.accentGold,
                            modifier = Modifier.size(16.dp)
                        )
                        Text(
                            text = tr("HD Original"),
                            color = Color.White,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            }
        }
    }
}


package com.example.ui.notifications

import com.example.util.tr
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.automirrored.filled.Reply
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.NotificationItem
import com.example.data.model.NotificationType
import com.example.data.repository.SalogRepository
import com.example.ui.theme.*
import kotlinx.coroutines.launch

@Composable
fun NotificationsScreen(
    repository: SalogRepository,
    onNavigateToOrder: (String) -> Unit,
    modifier: Modifier = Modifier,
    onOpenProduct: (String) -> Unit = {},
    /** A like, a comment, a reply, or a Page's new post: relatedId is the post. */
    onOpenPost: (String) -> Unit = {},
    /** "Started following you": relatedId is that person. */
    onOpenProfile: (String) -> Unit = {}
) {
    val coroutineScope = rememberCoroutineScope()
    val allNotifications by repository.allNotifications.collectAsState(initial = emptyList())

    // Backfills history kept on the server (see /api/notifications/sync) - without this, a reinstall or
    // a new phone showed an empty list even though the account had notifications before.
    LaunchedEffect(Unit) { repository.syncNotificationHistory() }

    var selectedFilter by remember { mutableStateOf("All") }
    val filters = listOf("All", "Orders & Buyer Protection", "Social")

    val filteredNotifications = remember(allNotifications, selectedFilter) {
        when (selectedFilter) {
            "Orders & Buyer Protection" -> allNotifications.filter {
                it.type in listOf(
                    NotificationType.ORDER_NEW,
                    NotificationType.ORDER_ACCEPTED,
                    NotificationType.ORDER_SHIPPED,
                    NotificationType.ORDER_COMPLETED,
                    NotificationType.ORDER_CANCELLED,
                    NotificationType.ORDER_DISPUTED,
                    NotificationType.ESCROW_RELEASED
                )
            }
            "Social" -> allNotifications.filter {
                it.type in listOf(NotificationType.LIKE, NotificationType.COMMENT, NotificationType.REPLY, NotificationType.FOLLOW, NotificationType.MESSAGE)
            }
            else -> allNotifications
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(SalogBackground)
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 90.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            // Header with Mark All as Read
            item {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = tr("Notifications (${allNotifications.count { !it.isRead }} new)"),
                        color = ColorTheme.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 17.sp
                    )

                    TextButton(
                        onClick = { coroutineScope.launch { repository.markAllNotificationsAsRead() } },
                        modifier = Modifier.testTag("btn_mark_all_read")
                    ) {
                        Text(tr("Mark all as read"), color = ColorTheme.primary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            // Filter Chips
            item {
                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.padding(bottom = 6.dp)
                ) {
                    items(filters) { filter ->
                        val isSelected = selectedFilter == filter
                        Surface(
                            shape = RoundedCornerShape(16.dp),
                            color = if (isSelected) ColorTheme.primary else ColorTheme.surface,
                            border = androidx.compose.foundation.BorderStroke(
                                1.dp,
                                if (isSelected) ColorTheme.primary else ColorTheme.border
                            ),
                            modifier = Modifier.clickable { selectedFilter = filter }
                        ) {
                            Text(
                                text = tr(filter),
                                color = if (isSelected) Color.White else ColorTheme.textSecondary,
                                fontSize = 12.sp,
                                fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                            )
                        }
                    }
                }
            }

            if (filteredNotifications.isEmpty()) {
                item {
                    Box(modifier = Modifier.fillMaxWidth().height(200.dp), contentAlignment = Alignment.Center) {
                        Text(text = tr("No notifications in this category."), color = SalogTextSecondary, fontSize = 14.sp)
                    }
                }
            } else {
                items(filteredNotifications.distinctBy { it.id }, key = { it.id }) { notif ->
                    NotificationCard(
                        notification = notif,
                        onClick = {
                            if (!notif.isRead) coroutineScope.launch { repository.markNotificationAsRead(notif.id) }
                            val rel = notif.relatedId
                            if (!rel.isNullOrBlank() && (notif.type.startsWith("ORDER") || notif.type == NotificationType.ESCROW_RELEASED)) {
                                onNavigateToOrder(rel)
                            } else if (!rel.isNullOrBlank() && (notif.type == NotificationType.WISHLIST || notif.type == NotificationType.LISTING_REVIEW)) {
                                onOpenProduct(rel)
                            } else if (!rel.isNullOrBlank() && notif.type == NotificationType.FOLLOW) {
                                onOpenProfile(rel)
                            } else if (!rel.isNullOrBlank() && notif.type in POST_NOTIFICATIONS) {
                                onOpenPost(rel)
                            }
                        }
                    )
                }
            }
        }
    }
}

/** The kinds whose relatedId is a post (INFO carries one only for "a Page you follow posted"; the rest of INFO has none). */
private val POST_NOTIFICATIONS = setOf(NotificationType.LIKE, NotificationType.COMMENT, NotificationType.REPLY, NotificationType.INFO)

@Composable
fun NotificationCard(
    notification: NotificationItem,
    onClick: () -> Unit
) {
    // Each kind its own sign and colour. (The purple ones had turned grey on grey since the old "purple" names were
    // changed to near-black; a chat message, a price offer and a note from Salog all showed the same plain bell.)
    val brand = ColorTheme.brand
    val (icon: ImageVector, iconBg: Color, iconTint: Color) = when (notification.type) {
        NotificationType.LIKE -> Triple(Icons.Default.Favorite, SalogPink.copy(alpha = 0.2f), SalogPink)
        NotificationType.COMMENT -> Triple(Icons.Default.ChatBubble, brand.copy(alpha = 0.12f), brand)
        NotificationType.REPLY -> Triple(Icons.AutoMirrored.Filled.Reply, brand.copy(alpha = 0.12f), brand)
        NotificationType.MESSAGE -> Triple(Icons.AutoMirrored.Filled.Chat, brand.copy(alpha = 0.12f), brand)
        NotificationType.PRICE_OFFER -> Triple(Icons.Default.LocalOffer, brand.copy(alpha = 0.12f), brand)
        NotificationType.FOLLOW -> Triple(Icons.Default.PersonAdd, SalogCyan.copy(alpha = 0.2f), SalogCyan)
        NotificationType.ORDER_NEW, NotificationType.ORDER_ACCEPTED -> Triple(Icons.AutoMirrored.Filled.ReceiptLong, brand.copy(alpha = 0.12f), brand)
        NotificationType.ORDER_SHIPPED -> Triple(Icons.Default.LocalShipping, SalogCyan.copy(alpha = 0.2f), SalogCyan)
        NotificationType.ORDER_COMPLETED, NotificationType.ESCROW_RELEASED -> Triple(Icons.Default.CheckCircle, SalogGreen.copy(alpha = 0.2f), SalogGreen)
        NotificationType.ORDER_CANCELLED -> Triple(Icons.Default.Cancel, SalogRed.copy(alpha = 0.2f), SalogRed)
        NotificationType.ORDER_DISPUTED -> Triple(Icons.Default.Warning, SalogRed.copy(alpha = 0.2f), SalogRed)
        NotificationType.WISHLIST -> Triple(Icons.Default.Favorite, SalogPink.copy(alpha = 0.2f), SalogPink)
        NotificationType.LISTING_REVIEW -> Triple(Icons.Default.Storefront, brand.copy(alpha = 0.12f), brand)
        NotificationType.INFO -> Triple(Icons.Default.Info, SalogCyan.copy(alpha = 0.2f), SalogCyan)
        else -> Triple(Icons.Default.Notifications, SalogSurfaceVariant, SalogTextSecondary)
    }

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onClick() }
            .testTag("notification_item_${notification.id}"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (!notification.isRead) ColorTheme.primaryUltraLight else ColorTheme.surface
        ),
        border = androidx.compose.foundation.BorderStroke(
            1.dp,
            if (!notification.isRead) ColorTheme.primary.copy(alpha = 0.35f) else ColorTheme.border
        )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .clip(CircleShape)
                    .background(iconBg),
                contentAlignment = Alignment.Center
            ) {
                Icon(imageVector = icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(20.dp))
            }

            Column(modifier = Modifier.weight(1f)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    // the title takes the room that is left, so the "new" dot keeps its place even when the title wraps
                    Text(
                        text = com.example.util.ServerWords.title(notification.title, notification.type, notification.relatedId),
                        color = ColorTheme.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (!notification.isRead) {
                        Spacer(modifier = Modifier.width(8.dp))
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(ColorTheme.primary)
                        )
                    }
                }
                Spacer(modifier = Modifier.height(3.dp))
                Text(
                    text = com.example.util.ServerWords.text(notification.title, notification.message, notification.type, notification.relatedId),
                    color = ColorTheme.textSecondary,
                    fontSize = 12.5.sp,
                    lineHeight = 17.sp
                )
                val whenText = com.example.ui.groupspages.timeAgo(notification.timestamp)
                if (whenText.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(3.dp))
                    Text(text = whenText, color = ColorTheme.textSecondary, fontSize = 11.sp)
                }
            }
        }
    }
}

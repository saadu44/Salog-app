package com.example.services

import android.util.Log
import com.example.data.model.EscrowStatus
import com.example.data.model.OrderStatus
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * SalogFirebaseMessagingService receives real-time Firebase Cloud Messaging push notifications
 * for order status changes and Pi Escrow updates in Salog Marketplace.
 */
class SalogFirebaseMessagingService : FirebaseMessagingService() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    companion object {
        private const val TAG = "SalogFCMService"
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.i(TAG, "FCM onNewToken received")
        OrderRealtimeManager.updateToken(applicationContext, token)
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        Log.i(TAG, "FCM message received from: ${remoteMessage.from}")

        val data = remoteMessage.data
        val notification = remoteMessage.notification
        // The app's language, for the words shown on the phone below (25 Dec 2026): this may be the first thing the app
        // does since the phone started it - nothing else has read the choice yet - or it was changed in the phone's Settings.
        com.example.util.SalogLanguage.sync(applicationContext)

        // A notice of Salog Store, the company's shop, used inside Salog ("your order is on its way", "money given back"):
        // drawn by the shop's own code, and a tap opens the shop inside Salog. Stop here - it is no marketplace order.
        if (data["type"] == "store") {
            val title = data["title"].orEmpty()
            if (title.isNotEmpty()) com.salog.store.Push.show(applicationContext, title.take(120), data["body"].orEmpty().take(300), data["order_id"].orEmpty(), data["ref"].orEmpty(), data["kind"].orEmpty(), inSalog = true)
            return
        }
        // A chat message: show it (unless that very chat is open on screen) and stop here
        if (data["type"] == "chat") {
            val convId = data["conversation_id"].orEmpty()
            // not shown when I muted this chat, or when it is with someone I blocked (their id is part of the chat's id)
            val blocked = com.example.data.groups.BlockList.ids.value.any { it.isNotBlank() && convId.contains(it) }
            if (convId.isNotBlank() && com.example.ui.chat.ChatReadStore.openConvId != convId &&
                !com.example.ui.chat.ChatPrefsStore.isMuted(convId) && !blocked) {
                ChatNotifier.show(applicationContext, convId, data["title"].orEmpty(), data["body"].orEmpty())
            }
            return
        }

        // Someone liked/replied to/commented on/followed you: keep it in the app's notification list and show it
        if (data["type"] == "social") {
            val title = data["title"].orEmpty()
            val body = data["body"].orEmpty()
            // a listing's notifications (WISHLIST, LISTING_REVIEW) name the listing instead of a post
            val postId = data["post_id"].orEmpty().ifBlank { data["productId"].orEmpty() }
            val notifId = data["notif_id"].orEmpty()
            // These three used to all collapse to COMMENT no matter what the server actually sent (a real
            // bug, not a simplification) - a reply, a like and a follow were indistinguishable here.
            val kind = when (data["kind"]) {
                "REPLY" -> com.example.data.model.NotificationType.REPLY
                "LIKE" -> com.example.data.model.NotificationType.LIKE
                "FOLLOW" -> com.example.data.model.NotificationType.FOLLOW
                "WISHLIST" -> com.example.data.model.NotificationType.WISHLIST
                "LISTING_REVIEW" -> com.example.data.model.NotificationType.LISTING_REVIEW
                // a plain message from Salog: kept as what it is, the same as the copy the server hands back on a new phone
                "INFO" -> com.example.data.model.NotificationType.INFO
                else -> com.example.data.model.NotificationType.COMMENT
            }
            // Where a tap on the phone's notification goes: the post, the listing, or (a follow, a plain message) the list.
            val link = when {
                postId.isBlank() || !Regex("^[A-Za-z0-9_\\-:.]{1,128}$").matches(postId) -> null
                kind == com.example.data.model.NotificationType.FOLLOW -> null
                kind == com.example.data.model.NotificationType.WISHLIST || kind == com.example.data.model.NotificationType.LISTING_REVIEW -> "salog://product/$postId"
                else -> "salog://post/$postId"
            }
            serviceScope.launch {
                try {
                    com.example.data.local.AppDatabase.getDatabase(applicationContext).notificationDao().insertNotification(
                        com.example.data.model.NotificationItem(
                            id = notifId.ifBlank { "social_${System.currentTimeMillis()}_${postId.hashCode().coerceAtLeast(0)}" },
                            title = title.ifBlank { "New activity" }, message = body, type = kind,
                            relatedId = postId.ifBlank { null }, timestamp = System.currentTimeMillis(), isRead = false
                        )
                    )
                } catch (_: Throwable) {}
            }
            // kept in English in the list above (the list shows it in whatever language the app has then); on the phone,
            // in the app's language now
            SocialNotifier.show(
                applicationContext, "social_$postId",
                com.example.util.ServerWords.title(title, kind, postId.ifBlank { null }),
                com.example.util.ServerWords.text(title, body, kind, postId.ifBlank { null }), link
            )
            return
        }

        // Extract order details from FCM data payload or fallback to notification payload
        val orderId = data["order_id"] ?: data["orderId"] ?: ""
        val orderNumber = data["order_number"] ?: data["orderNumber"] ?: orderId
        val productTitle = data["product_title"] ?: data["productTitle"] ?: "Order Item"
        val status = data["status"] ?: data["order_status"] ?: data["new_status"] ?: OrderStatus.ACCEPTED
        val escrowStatus = data["escrow_status"] ?: data["escrowStatus"] ?: EscrowStatus.LOCKED
        val trackingNumber = data["tracking_number"] ?: data["trackingNumber"] ?: ""
        val carrier = data["carrier"] ?: "Salog Logistics"

        val title = notification?.title ?: data["title"] ?: ""
        val body = notification?.body ?: data["body"] ?: data["message"] ?: ""

        val event = OrderNotificationEvent(
            orderId = orderId,
            orderNumber = orderNumber,
            productTitle = productTitle,
            status = status,
            escrowStatus = escrowStatus,
            trackingNumber = trackingNumber,
            carrier = carrier,
            title = title,
            message = body,
            notifId = data["notif_id"].orEmpty(),
            timestamp = System.currentTimeMillis()
        )

        serviceScope.launch {
            OrderRealtimeManager.processOrderStatusChange(
                context = applicationContext,
                event = event,
                showSystemNotification = true
            )
        }
    }
}

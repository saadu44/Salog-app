package com.example.services

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import com.example.data.local.AppDatabase
import com.example.data.model.EscrowStatus
import com.example.data.model.NotificationItem
import com.example.data.model.NotificationType
import com.example.data.model.Order
import com.example.data.model.OrderStatus
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

data class OrderNotificationEvent(
    val orderId: String,
    val orderNumber: String,
    val productTitle: String,
    val status: String,
    val escrowStatus: String = EscrowStatus.LOCKED,
    val trackingNumber: String = "",
    val carrier: String = "Salog Logistics",
    val title: String = "",
    val message: String = "",
    val notifId: String = "",
    val timestamp: Long = System.currentTimeMillis()
)

object OrderRealtimeManager {
    private const val TAG = "OrderRealtimeManager"
    private const val PREFS_NAME = "salog_fcm_prefs"
    private const val KEY_FCM_TOKEN = "fcm_device_token"

    private val _fcmToken = MutableStateFlow<String?>(null)
    val fcmToken: StateFlow<String?> = _fcmToken.asStateFlow()

    private val _isFcmListening = MutableStateFlow(false)
    val isFcmListening: StateFlow<Boolean> = _isFcmListening.asStateFlow()

    private val _orderEvents = MutableSharedFlow<OrderNotificationEvent>(extraBufferCapacity = 10)
    val orderEvents: SharedFlow<OrderNotificationEvent> = _orderEvents.asSharedFlow()

    private val _latestAlert = MutableStateFlow<OrderNotificationEvent?>(null)
    val latestAlert: StateFlow<OrderNotificationEvent?> = _latestAlert.asStateFlow()

    /**
     * Initializes FCM token retrieval and starts listener tracking.
     */
    fun initialize(context: Context, scope: CoroutineScope) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val cachedToken = prefs.getString(KEY_FCM_TOKEN, null)
        if (!cachedToken.isNullOrBlank()) {
            _fcmToken.value = cachedToken
            _isFcmListening.value = true
        }

        OrderNotificationHelper.createNotificationChannel(context)

        scope.launch(Dispatchers.IO) {
            val isPlayServicesAvailable = try {
                val availability = GoogleApiAvailability.getInstance()
                availability.isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
            } catch (e: Throwable) {
                false
            }

            if (!isPlayServicesAvailable || FirebaseApp.getApps(context).isEmpty()) {
                Log.d(TAG, "Google Play Services not connected or unprovisioned for FCM registration; active with local real-time event bus.")
                if (_fcmToken.value == null) {
                    val fallbackToken = "fcm_salog_${System.currentTimeMillis().toString().takeLast(8)}"
                    updateToken(context, fallbackToken)
                }
                return@launch
            }

            try {
                // The manifest switches FCM auto-start off (so emulators do not crash); turn it on here, only where Google Play services exist.
                try { FirebaseMessaging.getInstance().isAutoInitEnabled = true } catch (_: Throwable) {}
                val token = withTimeoutOrNull(8000L) {
                    FirebaseMessaging.getInstance().token.await()
                }
                if (!token.isNullOrBlank()) {
                    updateToken(context, token)
                } else if (_fcmToken.value == null) {
                    val fallbackToken = "fcm_salog_${System.currentTimeMillis().toString().takeLast(8)}"
                    updateToken(context, fallbackToken)
                }
            } catch (e: Throwable) {
                Log.w(TAG, "FCM token not available via direct fetch (fallback enabled): ${e.message}")
                if (_fcmToken.value == null) {
                    val fallbackToken = "fcm_salog_${System.currentTimeMillis().toString().takeLast(8)}"
                    updateToken(context, fallbackToken)
                }
            }
        }
    }

    /**
     * Saves new FCM token from onNewToken or fetch.
     */
    fun updateToken(context: Context, token: String) {
        _fcmToken.value = token
        _isFcmListening.value = true
        try {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putString(KEY_FCM_TOKEN, token).apply()
            Log.i(TAG, "Updated FCM device registration token")
            PushRegistrar.sync(context)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to persist FCM token", e)
        }
    }

    /**
     * Processes an incoming order status change received via FCM.
     * Updates Room database, inserts Notification, triggers system notification, and emits event to UI.
     */
    suspend fun processOrderStatusChange(
        context: Context,
        event: OrderNotificationEvent,
        showSystemNotification: Boolean = true
    ) = withContext(Dispatchers.IO) {
        try {
            val db = AppDatabase.getDatabase(context)
            val orderDao = db.orderDao()
            val notificationDao = db.notificationDao()

            // 1. Update Order in Room Database if present
            val existingOrder = orderDao.getOrderSnapshot(event.orderId)
            if (existingOrder != null) {
                val updatedOrder = existingOrder.copy(
                    status = event.status,
                    escrowStatus = if (event.escrowStatus.isNotBlank()) event.escrowStatus else existingOrder.escrowStatus,
                    trackingNumber = if (event.trackingNumber.isNotBlank()) event.trackingNumber else existingOrder.trackingNumber,
                    carrier = if (event.carrier.isNotBlank()) event.carrier else existingOrder.carrier,
                    updatedAt = System.currentTimeMillis()
                )
                orderDao.updateOrder(updatedOrder)
                Log.d(TAG, "Room Order ${event.orderId} updated to status=${event.status}")
            }

            // 2. Map notification type
            val notifType = when (event.status) {
                OrderStatus.PAID_PENDING_ACCEPTANCE -> NotificationType.ORDER_NEW
                OrderStatus.ACCEPTED -> NotificationType.ORDER_ACCEPTED
                OrderStatus.SHIPPED -> NotificationType.ORDER_SHIPPED
                OrderStatus.COMPLETED -> NotificationType.ORDER_COMPLETED
                OrderStatus.CANCELLED -> NotificationType.ORDER_CANCELLED
                OrderStatus.DISPUTED -> NotificationType.ORDER_DISPUTED
                else -> NotificationType.ORDER_NEW
            }

            // 3. Insert into Room Notifications
            val notifItem = NotificationItem(
                id = event.notifId.ifBlank { "fcm_notif_${System.currentTimeMillis()}_${event.orderId.hashCode().coerceAtLeast(0)}" },
                title = event.title.ifBlank { "Order #${event.orderNumber.takeLast(8)}: ${event.status.replace("_", " ")}" },
                message = event.message.ifBlank { "Status for '${event.productTitle}' updated to ${event.status}" },
                type = notifType,
                relatedId = event.orderId,
                timestamp = System.currentTimeMillis(),
                isRead = false
            )
            notificationDao.insertNotification(notifItem)

            // 4. Trigger OS System Notification
            if (showSystemNotification) {
                OrderNotificationHelper.showOrderStatusNotification(
                    context = context,
                    orderId = event.orderId,
                    orderNumber = event.orderNumber,
                    productTitle = event.productTitle,
                    newStatus = event.status,
                    escrowStatus = event.escrowStatus,
                    trackingNumber = event.trackingNumber,
                    carrier = event.carrier,
                    customTitle = if (event.title.isNotBlank()) event.title else null,
                    customMessage = if (event.message.isNotBlank()) event.message else null
                )
            }

            // 5. Publish to live UI stream
            _orderEvents.emit(event)
            _latestAlert.value = event

        } catch (e: Exception) {
            Log.e(TAG, "Error processing incoming FCM order notification", e)
        }
    }

    /**
     * Clear active alert banner from UI.
     */
    fun dismissAlert() {
        _latestAlert.value = null
    }

    /**
     * Clears per-user, in-memory order state left behind by whoever was signed in before.
     * This is an app-wide singleton, so without this an order-status banner meant for the
     * previous person (e.g. "Order #1234 Shipped") stays in _latestAlert and is shown to the
     * next person who signs in on this device, until they happen to tap it away themselves.
     * Call this from the sign-out flow, alongside the other per-user state resets.
     * The FCM token itself is a device identifier, not this user's data, and is already
     * re-associated separately by PushRegistrar, so it is intentionally left untouched here.
     */
    fun clearUserSession() {
        _latestAlert.value = null
    }

    /**
     * Check if POST_NOTIFICATIONS is granted (Android 13+).
     */
    fun hasNotificationPermission(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                android.Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }
}

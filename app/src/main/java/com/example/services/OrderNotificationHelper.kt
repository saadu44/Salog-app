package com.example.services

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.example.MainActivity
import com.example.R
import com.example.data.model.EscrowStatus
import com.example.data.model.OrderStatus

/**
 * OrderNotificationHelper manages notification channels and creates system notifications
 * for order status updates and Pi Escrow lifecycle events.
 */
object OrderNotificationHelper {
    private const val TAG = "OrderNotificationHelper"

    const val CHANNEL_ID_ORDERS = "salog_orders_channel"
    const val CHANNEL_NAME_ORDERS = "Order & Buyer Protection Updates"
    const val CHANNEL_DESC_ORDERS = "Real-time alerts for Salog Buyer Protection payments, shipping status, and order completion"

    const val EXTRA_DESTINATION = "destination"
    const val EXTRA_ORDER_ID = "order_id"
    const val EXTRA_STATUS = "order_status"
    const val DESTINATION_ORDER_CENTER = "ORDER_CENTER"

    /**
     * Initializes the Notification Channel on Android 8.0 (API 26) and above.
     */
    fun createNotificationChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return

            val channel = NotificationChannel(
                CHANNEL_ID_ORDERS,
                com.example.util.tr(CHANNEL_NAME_ORDERS),
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = com.example.util.tr(CHANNEL_DESC_ORDERS)
                enableLights(true)
                lightColor = Color.parseColor("#7C3AED") // Salog Purple
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 250, 150, 250)
                setShowBadge(true)
            }

            notificationManager.createNotificationChannel(channel)
            Log.d(TAG, "Notification channel '$CHANNEL_ID_ORDERS' created or verified.")
        }
    }

    /**
     * Builds and posts an Android notification alerting the user to an order status change.
     */
    fun showOrderStatusNotification(
        context: Context,
        orderId: String,
        orderNumber: String,
        productTitle: String,
        newStatus: String,
        escrowStatus: String? = null,
        trackingNumber: String? = null,
        carrier: String? = null,
        customTitle: String? = null,
        customMessage: String? = null
    ) {
        createNotificationChannel(context)

        // Permission check for Android 13+ (TIRAMISU)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val hasPermission = ContextCompat.checkSelfPermission(
                context,
                android.Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED

            if (!hasPermission) {
                Log.w(TAG, "Cannot show notification: POST_NOTIFICATIONS permission not granted.")
                return
            }
        }

        // the server's words come in English: on the phone, in the app's language where they are known (25 Dec 2026)
        val title = com.example.util.ServerWords.title(customTitle ?: formatNotificationTitle(newStatus, orderNumber))
        val body = com.example.util.ServerWords.text(customTitle.orEmpty(), customMessage ?: formatNotificationBody(
            newStatus = newStatus,
            productTitle = productTitle,
            escrowStatus = escrowStatus,
            trackingNumber = trackingNumber,
            carrier = carrier
        ))

        // Create PendingIntent to launch MainActivity and open the specific order in OrderCenter
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_DESTINATION, DESTINATION_ORDER_CENTER)
            putExtra(EXTRA_ORDER_ID, orderId)
            putExtra(EXTRA_STATUS, newStatus)
        }

        val pendingIntentFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }

        val contentPendingIntent = PendingIntent.getActivity(
            context,
            orderId.hashCode(),
            intent,
            pendingIntentFlags
        )

        val notificationBuilder = NotificationCompat.Builder(context, CHANNEL_ID_ORDERS)
            .setSmallIcon(R.drawable.ic_stat_salog)
            .setColor(0xFF7C3AED.toInt()) // Brand Salog Purple
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentPendingIntent)
            .addAction(
                0,
                com.example.util.tr("View in Order Center"),
                contentPendingIntent
            )

        try {
            val notificationManager = NotificationManagerCompat.from(context)
            val notificationId = (System.currentTimeMillis() % 100000).toInt() + orderId.hashCode().coerceAtLeast(0) % 10000
            notificationManager.notify(notificationId, notificationBuilder.build())
            Log.i(TAG, "Posted order notification for order $orderId: $title")
        } catch (e: SecurityException) {
            Log.e(TAG, "SecurityException while posting notification", e)
        } catch (e: Exception) {
            Log.e(TAG, "Error posting notification", e)
        }
    }

    private fun formatNotificationTitle(status: String, orderNumber: String): String {
        val shortNum = if (orderNumber.length > 8) orderNumber.takeLast(8) else orderNumber
        return when (status) {
            OrderStatus.PAID_PENDING_ACCEPTANCE -> "Order #$shortNum: Payment Protected \uD83D\uDD12"
            OrderStatus.ACCEPTED -> "Order #$shortNum: Accepted by Seller"
            OrderStatus.SHIPPED -> "Order #$shortNum: Shipped! \uD83D\uDCE6"
            OrderStatus.COMPLETED -> "Order #$shortNum: Delivered & Payment Released \uD83C\uDF89"
            OrderStatus.CANCELLED -> "Order #$shortNum: Cancelled & Refunded"
            OrderStatus.DISPUTED -> "Order #$shortNum: Dispute Opened"
            else -> "Order #$shortNum: Status Updated"
        }
    }

    private fun formatNotificationBody(
        newStatus: String,
        productTitle: String,
        escrowStatus: String?,
        trackingNumber: String?,
        carrier: String?
    ): String {
        return when (newStatus) {
            OrderStatus.PAID_PENDING_ACCEPTANCE ->
                "Payment secured in Salog Buyer Protection for '$productTitle'. Waiting for seller confirmation."
            OrderStatus.ACCEPTED ->
                "The seller has accepted '$productTitle' and is preparing your package."
            OrderStatus.SHIPPED ->
                if (!trackingNumber.isNullOrBlank()) "Your package for '$productTitle' is on the way via ${carrier?.takeIf { it.isNotBlank() } ?: "GIG Logistics"} ($trackingNumber)!"
                else "Your package for '$productTitle' is on the way!"
            OrderStatus.COMPLETED ->
                "Delivery confirmed for '$productTitle'. Salog Buyer Protection funds have been successfully released."
            OrderStatus.CANCELLED ->
                if (escrowStatus == EscrowStatus.REFUNDED) "Order for '$productTitle' was cancelled. Your money has been refunded."
                else "Order for '$productTitle' was cancelled."
            OrderStatus.DISPUTED ->
                "A dispute was opened for '$productTitle'. Your payment stays protected while Salog reviews it."
            else -> "Your order for '$productTitle' is now $newStatus."
        }
    }
}

package com.example.services

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.example.MainActivity
import com.example.R

/** The phone notification for a new chat message. Tapping it opens that chat. */
object ChatNotifier {
    private const val CHANNEL_ID = "salog_chat_messages"
    const val DESTINATION_CHAT = "CHAT"
    const val EXTRA_CONVERSATION_ID = "conversation_id"

    fun show(context: Context, conversationId: String, title: String, body: String) {
        if (conversationId.isBlank()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, com.example.util.tr("Chat messages"), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = com.example.util.tr("New messages from people and sellers")
                    setShowBadge(true)
                }
            )
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(OrderNotificationHelper.EXTRA_DESTINATION, DESTINATION_CHAT)
            putExtra(EXTRA_CONVERSATION_ID, conversationId)
        }
        val pending = PendingIntent.getActivity(
            context, conversationId.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val n = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_salog)
            .setColor(0xFF7C3AED.toInt())
            .setContentTitle(title.ifBlank { com.example.util.tr("New message") })
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        try { nm.notify(conversationId.hashCode(), n) } catch (_: SecurityException) {}
    }
}

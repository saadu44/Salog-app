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

/** The phone notification for people's activity: someone replied to you or commented on your post. Tapping it opens the app. */
object SocialNotifier {
    private const val CHANNEL_ID = "salog_social"

    const val DESTINATION_NOTIFICATIONS = "NOTIFICATIONS"

    /** link: salog://post/<id> or salog://product/<id> to open on a tap; none opens the app's notification list. */
    fun show(context: Context, key: String, title: String, body: String, link: String? = null) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, com.example.util.tr("Replies and comments"), NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = com.example.util.tr("When someone replies to you or comments on your post")
                }
            )
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            if (link != null) { action = Intent.ACTION_VIEW; data = android.net.Uri.parse(link) }
            else putExtra(OrderNotificationHelper.EXTRA_DESTINATION, DESTINATION_NOTIFICATIONS)
        }
        val pending = PendingIntent.getActivity(context, key.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_salog)
            .setColor(0xFF7C3AED.toInt())
            .setContentTitle(title.ifBlank { "Salog" })
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_SOCIAL)
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        try { nm.notify(key.hashCode(), n) } catch (_: SecurityException) {}
    }
}

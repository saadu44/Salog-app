package com.salog.store

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Notices from the shop: "your order is on its way", "your payment is due in three days".
 *
 * Only the Salog Store app uses this. The shop inside Salog does not: Salog has notices of its own,
 * and the phone's messaging address there belongs to Salog's service, not to this one. That is why
 * [StoreMessagingService] is declared in the Salog Store app's manifest alone.
 *
 * A notice is a courtesy. Nothing here may stop the app working: no Google Play services, no
 * permission, no connection - each just means no notice.
 */
object Push {
    private const val CHANNEL = "salog_store_orders"
    private const val CHANNEL_IN_SALOG = "salog_store_in_salog"
    private val MONEY_BACK = setOf("REFUNDED", "RETURN_REFUNDED", "REFUND_FAILED", "REFUND_SLOW")
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** This phone's messaging address, or "" if it has none (no Google Play services, or it cannot be had right now). */
    private suspend fun token(): String = suspendCancellableCoroutine { cont ->
        try {
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                val t = try { if (task.isSuccessful) task.result ?: "" else "" } catch (e: Exception) { "" }
                if (cont.isActive) cont.resume(t)
            }
        } catch (e: Exception) { if (cont.isActive) cont.resume("") }
    }

    /** Tells the server this phone is the signed-in person's, and the language to write to it in. Called when the shop opens and when the language changes. */
    fun register() {
        scope.launch {
            try {
                if (FirebaseAuth.getInstance().currentUser == null) return@launch
                val t = token()
                if (t.isNotEmpty()) Api.registerDevice(t)
            } catch (e: Exception) { /* no notices this time; the shop asks again when it next opens */ }
        }
    }

    /** Before signing out: the server forgets this phone, so that the next person to use it is not sent this one's notices. */
    suspend fun forget() {
        try { val t = token(); if (t.isNotEmpty()) Api.forgetDevice(t) } catch (e: Exception) { /* signing out goes ahead all the same */ }
    }

    /** Draws a notice. Tapping it opens the order it is about, or the shop if it is about none. */
    fun show(context: Context, title: String, body: String, orderId: String, ref: String = "", kind: String = "", inSalog: Boolean = false) {
        try {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            // inside Salog, a channel of the shop's own beside Salog's, named so that the person can tell them apart
            val channel = if (inSalog) CHANNEL_IN_SALOG else CHANNEL
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                // (its name, in the phone's settings, in the shop's language: the app may not be open, so that is read first)
                val name = if (inSalog) "Salog Store" else try { T.load(context); T.t("Orders and payments", "Oda da biya") } catch (e: Exception) { "Orders and payments" }
                manager.createNotificationChannel(NotificationChannel(channel, name, NotificationManager.IMPORTANCE_DEFAULT))
            }
            val open = Intent(context, StoreActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            // inside Salog, the shop opens as it does from Salog's own row (no credit, Salog's language)
            if (inSalog) open.putExtra(StoreActivity.EXTRA_IN_SALOG, true)
            // WHERE A TAP LEADS: a notice about a complaint, to that conversation; about money given back, to the
            // list of it; otherwise to the order it is about. Only names shaped as the server makes them are
            // passed on - and whatever is opened is asked of the server as the signed-in person: someone
            // else's order or complaint is, to them, not there.
            if (kind == "BACK_IN_STOCK" && StoreLinks.productId("salogstore", "product", ref) != null) open.putExtra(StoreActivity.EXTRA_PRODUCT, ref)   // (what was asked about is back: its page)
            else if (StoreLinks.isTicketId(ref)) open.putExtra(StoreActivity.EXTRA_TICKET, ref)
            else if (kind in MONEY_BACK) open.putExtra(StoreActivity.EXTRA_PLACE, "refunds")
            else if (StoreLinks.isOrderId(orderId)) open.putExtra(StoreActivity.EXTRA_ORDER, orderId)
            // one notice per order (a newer one about the same order replaces the older); the request
            // code differs per order too, or every notice would open the order of the latest
            val key = if (StoreLinks.isTicketId(ref)) ref.hashCode() else if (orderId.isEmpty()) (title + body).hashCode() else (orderId + (if (kind in MONEY_BACK) "|money" else "")).hashCode()
            val tap = PendingIntent.getActivity(context, key, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val notice = NotificationCompat.Builder(context, channel)
                .setSmallIcon(com.salog.store.core.R.drawable.ic_store_notice)
                .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true).setContentIntent(tap).build()
            if (NotificationManagerCompat.from(context).areNotificationsEnabled()) manager.notify(key, notice)
        } catch (e: Exception) { /* the person has turned notices off, or the phone refused: nothing to do */ }
    }
}

/** Receives the shop's notices. The server sends words already written in this phone's language. */
class StoreMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) { Push.register() }

    override fun onMessageReceived(message: RemoteMessage) {
        val d = message.data
        if (d["type"] != "store") return
        val title = d["title"] ?: return
        Push.show(applicationContext, title.take(120), (d["body"] ?: "").take(300), d["order_id"] ?: "", d["ref"] ?: "", d["kind"] ?: "")
    }
}

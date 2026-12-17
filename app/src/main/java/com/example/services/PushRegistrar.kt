package com.example.services

import android.content.Context
import android.util.Log
import com.example.data.network.BackendConfig
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Tells the Salog server which phone belongs to which account, so order alerts (new paid order, shipped,
 * money released, dispute...) can be pushed even when the app is closed. Best effort: it never throws.
 */
object PushRegistrar {
    private const val TAG = "PushRegistrar"
    private const val PREFS = "salog_fcm_prefs"
    private const val KEY_REGISTERED = "registered_pair"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private fun realToken(context: Context): String? {
        val t = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("fcm_device_token", null)
        return t?.takeIf { it.length >= 80 && !it.startsWith("fcm_salog_") }   // "fcm_salog_..." is only a local placeholder
    }

    /** Register this phone for the signed-in (and e-mail verified) account. Safe to call many times. */
    fun sync(context: Context) {
        val app = context.applicationContext
        scope.launch {
            try {
                val token = realToken(app) ?: return@launch
                val user = FirebaseAuth.getInstance().currentUser ?: return@launch
                if (!user.isEmailVerified) return@launch
                // "|store": registered as a phone that also shows Salog Store's notices (the shop inside Salog) - a phone
                // registered before this app could show them is registered again, once, so that it is sent them
                val pair = user.uid + "|" + token + "|store"
                val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                if (prefs.getString(KEY_REGISTERED, null) == pair) return@launch
                val idToken = user.getIdToken(false).await().token ?: return@launch
                if (post("/api/push/register", idToken, token, storeNotices = true)) {
                    prefs.edit().putString(KEY_REGISTERED, pair).apply()
                    Log.i(TAG, "Phone registered for push alerts")
                }
            } catch (e: Throwable) {
                Log.w(TAG, "register notice: ${e.message}")
            }
        }
    }

    /** Call BEFORE signing out: asks the server to stop sending this account's alerts to this phone. */
    fun unregisterBeforeSignOut(context: Context) {
        val app = context.applicationContext
        try {
            val token = realToken(app) ?: return
            val idTokenTask = FirebaseAuth.getInstance().currentUser?.getIdToken(false) ?: return
            app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY_REGISTERED).apply()
            idTokenTask.addOnSuccessListener { r ->
                val idToken = r.token ?: return@addOnSuccessListener
                scope.launch { post("/api/push/unregister", idToken, token) }
            }
        } catch (e: Throwable) {
            Log.w(TAG, "unregister notice: ${e.message}")
        }
    }

    private fun post(path: String, idToken: String, fcmToken: String, storeNotices: Boolean = false): Boolean {
        val conn = (URL(BackendConfig.BASE_URL + path).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 30_000          // the free server may be asleep
            readTimeout = 30_000
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Authorization", "Bearer $idToken")
        }
        return try {
            val body = JSONObject().put("token", fcmToken)
            if (storeNotices) body.put("store", true)   // this app shows the shop's notices too (SalogFirebaseMessagingService)
            conn.outputStream.use { it.write(body.toString().toByteArray()) }
            conn.responseCode in 200..299
        } finally {
            conn.disconnect()
        }
    }
}

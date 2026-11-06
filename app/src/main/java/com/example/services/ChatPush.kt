package com.example.services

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

/** After a chat message is sent, asks the Salog server to alert the other person's phone. Best effort only. */
object ChatPush {
    private const val TAG = "ChatPush"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun notify(conversationId: String) = post("/api/chat/notify", "conversationId", conversationId)

    /** After a group message is sent: the server alerts the other members. */
    fun notifyGroup(groupId: String) = post("/api/group/notify", "groupId", groupId)

    /** After a Page DM message is sent: the server alerts whichever side didn't just send it -
     *  the visitor if the page's team wrote, or the whole team if the visitor wrote. */
    fun notifyPage(pgConvId: String) = post("/api/pageconversation/notify", "pgConvId", pgConvId)

    private fun post(path: String, key: String, value: String) {
        if (value.isBlank()) return
        scope.launch {
            try {
                val user = FirebaseAuth.getInstance().currentUser ?: return@launch
                val idToken = user.getIdToken(false).await().token ?: return@launch
                val conn = (URL(BackendConfig.BASE_URL + path).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 30_000
                    readTimeout = 30_000
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer $idToken")
                }
                try {
                    conn.outputStream.use { it.write(JSONObject().put(key, value).toString().toByteArray()) }
                    val code = conn.responseCode
                    if (code !in 200..299) Log.d(TAG, "notify returned $code")
                } finally {
                    conn.disconnect()
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Throwable) {
                Log.d(TAG, "notify: ${e.message}")
            }
        }
    }
}

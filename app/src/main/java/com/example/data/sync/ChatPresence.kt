package com.example.data.sync

import android.util.Log
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

/**
 * Small live signals around a chat: "typing…" and "online / last seen".
 *  - typing: field `typing.<uid>` (milliseconds) on the conversation document
 *  - last seen: field `lastSeen` (milliseconds) on users/<uid>, refreshed while the app is open
 */
object ChatPresence {
    private const val TAG = "ChatPresence"
    private fun db() = FirebaseFirestore.getInstance()

    /** When the other person last typed in this chat (0 = never / stopped). */
    fun typingFlow(conversationId: String, peerId: String): Flow<Long> = callbackFlow {
        if (conversationId.isBlank() || peerId.isBlank()) { trySend(0L); awaitClose { }; return@callbackFlow }
        val reg = db().collection("conversations").document(conversationId.trim()).addSnapshotListener { snap, err ->
            if (err != null || snap == null) return@addSnapshotListener
            val map = snap.get("typing") as? Map<*, *>
            trySend((map?.get(peerId) as? Number)?.toLong() ?: 0L)
        }
        awaitClose { reg.remove() }
    }

    suspend fun setTyping(conversationId: String, myUid: String, typing: Boolean) {
        if (conversationId.isBlank() || myUid.isBlank()) return
        try {
            db().collection("conversations").document(conversationId.trim())
                .update("typing.$myUid", if (typing) System.currentTimeMillis() else 0L).await()
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) { Log.d(TAG, "typing: ${e.message}") }
    }

    /** The other person's last-seen time (0 = unknown). */
    fun lastSeenFlow(uid: String): Flow<Long> = callbackFlow {
        if (uid.isBlank()) { trySend(0L); awaitClose { }; return@callbackFlow }
        val reg = db().collection("users").document(uid).addSnapshotListener { snap, err ->
            if (err != null || snap == null) return@addSnapshotListener
            trySend(snap.getLong("lastSeen") ?: 0L)
        }
        awaitClose { reg.remove() }
    }

    suspend fun heartbeat(myUid: String) {
        if (myUid.isBlank()) return
        try {
            db().collection("users").document(myUid).update("lastSeen", System.currentTimeMillis()).await()
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) { Log.d(TAG, "heartbeat: ${e.message}") }
    }
}

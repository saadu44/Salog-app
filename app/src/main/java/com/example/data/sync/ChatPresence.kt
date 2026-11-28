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

    /**
     * A time the OTHER phone wrote ("I typed at", "I was here at"), as a time on THIS phone's clock.
     *
     * The screen asks "was that within the last few seconds / two minutes?" against this phone's clock,
     * and the two clocks need not agree: with the other phone five minutes ahead its owner showed as
     * "online" for five minutes after leaving, and with it two minutes behind they never showed as
     * online at all (28 November 2026). So: what is found when the listening starts is taken as written
     * (there is nothing better to go by), and every CHANGE seen after that happened just now - by this
     * phone's own clock.
     */
    private class Arrival {
        private var live = false
        private var last = 0L
        /** null: nothing new to say. */
        fun at(value: Long, fromCache: Boolean): Long? {
            val changed = value != last
            last = value
            if (!live) { if (!fromCache) live = true; return value }
            return if (!changed) null else if (value <= 0L) 0L else System.currentTimeMillis()
        }
    }

    /** When the other person last typed in this chat (0 = never / stopped). */
    fun typingFlow(conversationId: String, peerId: String): Flow<Long> = callbackFlow {
        if (conversationId.isBlank() || peerId.isBlank()) { trySend(0L); awaitClose { }; return@callbackFlow }
        val arrival = Arrival()
        val reg = db().collection("conversations").document(conversationId.trim()).addSnapshotListener { snap, err ->
            if (err != null || snap == null) return@addSnapshotListener
            val map = snap.get("typing") as? Map<*, *>
            arrival.at((map?.get(peerId) as? Number)?.toLong() ?: 0L, snap.metadata.isFromCache)?.let { trySend(it) }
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
        val arrival = Arrival()
        val reg = db().collection("users").document(uid).addSnapshotListener { snap, err ->
            if (err != null || snap == null) return@addSnapshotListener
            // (as a number whatever it was stored as: getLong throws on anything else, inside a listener)
            arrival.at((snap.get("lastSeen") as? Number)?.toLong() ?: 0L, snap.metadata.isFromCache)?.let { trySend(it) }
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

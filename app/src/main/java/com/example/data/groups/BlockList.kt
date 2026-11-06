package com.example.data.groups

import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.tasks.await

/**
 * People this person has blocked. Kept privately in users/{me}/private/blocks (only the owner can read or write it),
 * so it follows them to a new phone. Blocked people disappear from the group chat, posts, comments and member lists.
 */
object BlockList {
    private val _ids = MutableStateFlow<Set<String>>(emptySet())
    val ids: StateFlow<Set<String>> = _ids.asStateFlow()
    private var loadedFor = ""

    private fun doc(me: String) = FirebaseFirestore.getInstance().collection("users").document(me).collection("private").document("blocks")

    suspend fun load(me: String) {
        if (me.isBlank() || loadedFor == me) return
        try {
            val d = doc(me).get().await()
            _ids.value = (d.get("ids") as? List<*>)?.mapNotNull { it as? String }?.toSet().orEmpty()
            loadedFor = me
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { /* offline: try again next time */ }
    }

    suspend fun block(me: String, target: String) {
        if (me.isBlank() || target.isBlank() || me == target) return
        doc(me).set(hashMapOf("ids" to FieldValue.arrayUnion(target)), SetOptions.merge()).await()
        _ids.value = _ids.value + target
    }

    suspend fun unblock(me: String, target: String) {
        if (me.isBlank() || target.isBlank()) return
        doc(me).set(hashMapOf("ids" to FieldValue.arrayRemove(target)), SetOptions.merge()).await()
        _ids.value = _ids.value - target
    }

    /** Called when this person signs out, so the next person on this phone starts with nobody
     *  blocked - without it, this process-wide list stayed loaded with the SIGNED-OUT person's own
     *  private blocks (used to filter group chat/posts/comments/members, and read directly, by uid,
     *  by SalogFirebaseMessagingService to decide whether to even show a push notification), and
     *  could wrongly hide content from - or silently drop a notification for - whoever signs in next. */
    fun clear() {
        _ids.value = emptySet()
        loadedFor = ""
    }
}

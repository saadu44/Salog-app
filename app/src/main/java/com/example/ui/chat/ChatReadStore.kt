package com.example.ui.chat

import android.content.Context
import androidx.compose.runtime.mutableIntStateOf
import com.example.data.model.Conversation

/**
 * Remembers (on this phone) when each chat was last opened, so the list can show which chats have something new.
 * Chats older than the first launch of this feature count as already read.
 */
object ChatReadStore {
    private const val PREFS = "salog_chat_read"
    private var prefs: android.content.SharedPreferences? = null
    private var baseline = 0L
    /** The chat that is on screen right now (so its notification is not shown on top of it). */
    @Volatile var openConvId: String = ""
    /** Read inside a composable so the list redraws when a chat is opened. */
    val version = mutableIntStateOf(0)

    fun init(context: Context) {
        if (prefs != null) return
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        baseline = p.getLong("_baseline", 0L).takeIf { it > 0L } ?: System.currentTimeMillis().also { p.edit().putLong("_baseline", it).apply() }
        version.intValue++
    }

    /** Sign-out: the next person on this phone starts clean. */
    fun clearAll() {
        val p = prefs ?: return
        baseline = System.currentTimeMillis()
        p.edit().clear().putLong("_baseline", baseline).apply()
        version.intValue++
    }

    fun markOpened(convId: String) {
        val p = prefs ?: return
        p.edit().putLong(convId.trim(), System.currentTimeMillis()).apply()
        version.intValue++
    }

    fun isUnread(conv: Conversation, myUid: String): Boolean {
        @Suppress("UNUSED_VARIABLE") val v = version.intValue
        val p = prefs ?: return false
        if (conv.lastSenderId.isBlank() || conv.lastSenderId == myUid) return false
        return conv.lastMessageTimestamp > p.getLong(conv.id.trim(), baseline)
    }

    /** For things that are not a Conversation (group chats): key such as "grp_<id>". */
    fun isUnreadAt(key: String, lastSenderId: String, ts: Long, myUid: String): Boolean {
        @Suppress("UNUSED_VARIABLE") val v = version.intValue
        val p = prefs ?: return false
        if (lastSenderId.isBlank() || lastSenderId == myUid) return false
        return ts > p.getLong(key, baseline)
    }
}

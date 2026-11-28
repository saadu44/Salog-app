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

    /**
     * [lastTs]: the time on the chat's last message as it was when opened (0 when not known - group chats).
     *
     * That time is written by the SENDER's phone, and this phone's own clock says when the chat was
     * opened. Comparing the two (as this did alone until 28 November 2026) went wrong whenever the two
     * clocks disagreed: a message from a phone running behind arrived looking older than the moment
     * the chat was last opened, so it never showed as new; one from a phone running ahead kept the chat
     * "unread" however often it was opened. With [lastTs] kept, the question becomes "is the last
     * message still the one I saw?", which needs no clock at all.
     */
    fun markOpened(convId: String, lastTs: Long = 0L) {
        val p = prefs ?: return
        val key = convId.trim()
        val e = p.edit().putLong(key, maxOf(System.currentTimeMillis(), lastTs))
        if (lastTs > 0L) e.putLong(SEEN + key, lastTs)
        e.apply()
        version.intValue++
    }
    private const val SEEN = "seen_"

    fun isUnread(conv: Conversation, myUid: String): Boolean {
        @Suppress("UNUSED_VARIABLE") val v = version.intValue
        val p = prefs ?: return false
        if (conv.lastSenderId.isBlank() || conv.lastSenderId == myUid) return false
        val key = conv.id.trim()
        val seen = p.getLong(SEEN + key, 0L)
        if (seen > 0L) return conv.lastMessageTimestamp != seen
        // (a chat not opened since this was added: by the clocks, as before)
        return conv.lastMessageTimestamp > p.getLong(key, baseline)
    }

    /** For things that are not a Conversation (group chats): key such as "grp_<id>". */
    fun isUnreadAt(key: String, lastSenderId: String, ts: Long, myUid: String): Boolean {
        @Suppress("UNUSED_VARIABLE") val v = version.intValue
        val p = prefs ?: return false
        if (lastSenderId.isBlank() || lastSenderId == myUid) return false
        return ts > p.getLong(key, baseline)
    }
}

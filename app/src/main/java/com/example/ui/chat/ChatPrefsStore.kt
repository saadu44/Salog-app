package com.example.ui.chat

import android.content.Context
import androidx.compose.runtime.mutableIntStateOf

/**
 * What this person chose for THEIR OWN chat list, kept on this phone:
 *  - deleted chats: gone from my list (the other person keeps theirs); a chat comes back by itself when a NEW message arrives after it was deleted,
 *  - muted chats: no notification sound or banner for them.
 */
object ChatPrefsStore {
    private const val PREFS = "salog_chat_prefs"
    private var prefs: android.content.SharedPreferences? = null
    /** Read inside a composable so lists redraw when something changes. */
    val version = mutableIntStateOf(0)

    fun init(context: Context) {
        if (prefs != null) return
        prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        version.intValue++
    }

    /** Sign-out: the next person on this phone starts clean. */
    fun clearAll() {
        prefs?.edit()?.clear()?.apply()
        version.intValue++
    }

    /**
     * Has this chat's whole history been read once since 28 November 2026? Until then a message could
     * be wrongly removed from the phone (see ChatDao.deleteSemanticDuplicates); one full read puts those
     * back, and after it a chat that is opened reads only its newest messages.
     */
    fun wasFullyRead(convId: String): Boolean = prefs?.getBoolean("full1_${convId.trim()}", false) ?: false
    fun markFullyRead(convId: String) { prefs?.edit()?.putBoolean("full1_${convId.trim()}", true)?.apply() }

    /**
     * Has the whole list of this person's chats been read once on this phone? The live listener
     * follows only the most recently active ones (FirestoreChatManager.LIVE_CONVERSATIONS); the rest
     * are read once and kept. Sign-out clears this with everything else here, as it clears the chats.
     */
    fun wasListRead(uid: String): Boolean = prefs?.getBoolean("list1_${uid.trim()}", false) ?: false
    fun markListRead(uid: String) { prefs?.edit()?.putBoolean("list1_${uid.trim()}", true)?.apply() }

    /** [lastTs]: the time on the chat's last message when it was deleted (see isDeleted). */
    fun deleteChat(convId: String, lastTs: Long = 0L) {
        val key = convId.trim()
        val e = prefs?.edit()?.putLong("del_$key", maxOf(System.currentTimeMillis(), lastTs))
        if (lastTs > 0L) e?.putLong("delseen_$key", lastTs) else e?.remove("delseen_$key")
        e?.apply()
        version.intValue++
    }

    /**
     * True when the chat was deleted by me and nothing new has arrived since.
     *
     * "Nothing new" is: the last message is still the one that was there when I deleted the chat. Until
     * 28 November 2026 it was "the last message's time is not after the moment I deleted" - the sender's
     * clock against mine - so a message from a phone running behind arrived looking older than the
     * deletion, the chat stayed hidden, and the message was never seen.
     */
    fun isDeleted(convId: String, lastMessageTimestamp: Long): Boolean {
        @Suppress("UNUSED_VARIABLE") val v = version.intValue
        val key = convId.trim()
        val at = prefs?.getLong("del_$key", 0L) ?: 0L
        if (at <= 0L) return false
        val seen = prefs?.getLong("delseen_$key", 0L) ?: 0L
        return if (seen > 0L) lastMessageTimestamp == seen else lastMessageTimestamp <= at
    }

    fun setMuted(convId: String, muted: Boolean) {
        prefs?.edit()?.apply { if (muted) putBoolean("mute_${convId.trim()}", true) else remove("mute_${convId.trim()}") }?.apply()
        version.intValue++
    }

    fun isMuted(convId: String): Boolean {
        @Suppress("UNUSED_VARIABLE") val v = version.intValue
        return prefs?.getBoolean("mute_${convId.trim()}", false) == true
    }
}

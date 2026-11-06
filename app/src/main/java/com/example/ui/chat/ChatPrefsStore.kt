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

    fun deleteChat(convId: String) {
        prefs?.edit()?.putLong("del_${convId.trim()}", System.currentTimeMillis())?.apply()
        version.intValue++
    }

    /** True when the chat was deleted by me and nothing newer has arrived since. */
    fun isDeleted(convId: String, lastMessageTimestamp: Long): Boolean {
        @Suppress("UNUSED_VARIABLE") val v = version.intValue
        val at = prefs?.getLong("del_${convId.trim()}", 0L) ?: 0L
        return at > 0L && lastMessageTimestamp <= at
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

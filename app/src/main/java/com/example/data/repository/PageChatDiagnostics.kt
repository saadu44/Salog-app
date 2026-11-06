package com.example.data.repository

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Surfaces the last error from a Page-chat Firestore listener (SalogRepository.observePageInbox /
 * observePageConversation / observePageConversationMessages / observeMyPageConversations), so a
 * screen can tell a genuine "no messages yet" apart from a silent permission-denied or query error
 * that would otherwise look EXACTLY the same - an empty list - to whoever is looking at it. Before
 * this, these listeners only logged such an error (Log.w("SalogListener", ...)), which nobody
 * testing on a real phone can see; this makes the same information visible on screen instead.
 *
 * In memory only (not persisted, not synced) - it only ever needs to answer "is something wrong
 * right now" for whichever Page-chat screen happens to be open.
 */
object PageChatDiagnostics {
    var lastError: String? by mutableStateOf(null)
        private set

    fun report(where: String, message: String?) {
        lastError = "$where: ${message?.takeIf { it.isNotBlank() } ?: "unknown error"}"
    }

    /** Call this whenever a listener gets a good snapshot, so a since-recovered error does not sit
     *  on screen forever. */
    fun clear() {
        lastError = null
    }
}

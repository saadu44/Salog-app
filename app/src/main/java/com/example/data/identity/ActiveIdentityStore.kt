package com.example.data.identity

import android.content.Context
import androidx.compose.runtime.mutableIntStateOf

/**
 * Which identity this phone is currently "acting as": Personal (the signed-in person themselves),
 * or one of their Pages. Facebook/Instagram call this an account switch - here it is one stored
 * value (a Page id, or none for Personal) that a few different screens read:
 *  - Profile shows a switcher and lets the person change it.
 *  - MainApp shows a persistent "Acting as <Page>" banner while it is set.
 *  - CreatePostScreen defaults new posts to post as that Page.
 *  - SalogRepository.sendChatMessage attaches it to outgoing chat messages (see ChatMessage.senderPageId).
 *
 * This ONLY changes how things are labelled/attributed. The real signed-in uid is still what
 * every permission check (Firestore rules, the server) keys off - a Page attribution is checked
 * server-side against that page's ownerId/editorIds/adminIds, never trusted on its own.
 *
 * Kept on this phone only (not synced), and cleared at sign-out so the next person on this phone
 * never inherits "acting as" someone else's Page. Mirrors the existing ChatPrefsStore pattern:
 * a plain SharedPreferences value plus a Compose-observable version counter, no coroutines needed.
 */
object ActiveIdentityStore {
    private const val PREFS = "salog_identity_prefs"
    private const val KEY_ACTIVE_PAGE_ID = "active_page_id"
    private var prefs: android.content.SharedPreferences? = null

    /** Read inside a composable (or bump-watched elsewhere) so things redraw when the identity changes. */
    val version = mutableIntStateOf(0)

    fun init(context: Context) {
        if (prefs != null) return
        prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        version.intValue++
    }

    /** null (or blank) switches back to Personal. */
    fun setActivePageId(pageId: String?) {
        val clean = pageId?.trim().orEmpty()
        prefs?.edit()?.apply {
            if (clean.isBlank()) remove(KEY_ACTIVE_PAGE_ID) else putString(KEY_ACTIVE_PAGE_ID, clean)
        }?.apply()
        version.intValue++
    }

    /** The active Page id, or null when acting as Personal. */
    fun activePageId(): String? {
        @Suppress("UNUSED_VARIABLE") val v = version.intValue
        return prefs?.getString(KEY_ACTIVE_PAGE_ID, null)?.trim()?.takeIf { it.isNotBlank() }
    }

    /** Sign-out: the next person on this phone starts on their own Personal identity. */
    fun clearAll() {
        prefs?.edit()?.remove(KEY_ACTIVE_PAGE_ID)?.apply()
        version.intValue++
    }
}

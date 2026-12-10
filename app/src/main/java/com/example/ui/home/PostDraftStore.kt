package com.example.ui.home

import android.content.Context

/**
 * The words of a post that is being written, kept on the phone until it is published.
 *
 * They were held in the screen's memory only (3 December 2026), so they were gone whenever the
 * screen was: on pressing Back by mistake - there is no "discard?" question - and whenever Android
 * closed the app behind the camera or the photo picker to free memory, which phones with little
 * memory do routinely. The person came back to an empty box.
 *
 * Only the words are kept. Photos and a video are picked again: what the picker hands over is a
 * permission to read a file for a while, not something that can be stored and used later.
 * One draft for each person on the phone (so that someone else signing in does not find it), and
 * sign-out clears it with the rest of what the phone holds (clearAll).
 */
object PostDraftStore {
    private const val FILE = "salog_post_draft"
    /** As long as a post may be (CreatePostScreen cuts the text at this length). */
    private const val MAX = 1000

    private fun key(uid: String) = "text_" + uid.trim()

    fun load(context: Context, uid: String): String =
        if (uid.isBlank()) "" else try { context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getString(key(uid), "").orEmpty().take(MAX) } catch (_: Throwable) { "" }

    /** Blank text is no draft: it removes the one kept. */
    fun save(context: Context, uid: String, text: String) {
        if (uid.isBlank()) return
        try {
            val prefs = context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit()
            if (text.isBlank()) prefs.remove(key(uid)) else prefs.putString(key(uid), text.take(MAX))
            prefs.apply()
        } catch (_: Throwable) {}
    }

    fun clear(context: Context, uid: String) = save(context, uid, "")

    /** Sign-out: nothing of anyone's stays on the phone. */
    fun clearAll(context: Context) {
        try { context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().clear().apply() } catch (_: Throwable) {}
    }
}

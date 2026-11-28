package com.example.ui.videos

import android.content.Context

/** Remembers which videos this person already watched (on this phone), so the next batch from the server is new ones. */
object VideoSeenStore {
    private const val PREF = "video_seen"
    private const val KEY = "ids"
    private const val MAX = 300
    private val mem = LinkedHashSet<String>()
    private var loaded = false

    @Synchronized
    private fun load(ctx: Context) {
        if (loaded) return
        loaded = true
        try {
            ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString(KEY, "")?.split(",")?.filter { it.isNotBlank() }?.forEach { mem.add(it) }
        } catch (_: Throwable) {}
    }

    /** On signing out: the next person on this phone has watched none of them, and VideoSession's place and sound choice are not theirs. */
    @Synchronized
    fun clearAll(ctx: Context) {
        mem.clear(); loaded = true
        try { ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().remove(KEY).apply() } catch (_: Throwable) {}
        VideoSession.currentId = null; VideoSession.leftAt = 0L; VideoSession.muted = false
    }

    @Synchronized
    fun snapshot(ctx: Context): Set<String> { load(ctx); return HashSet(mem) }

    @Synchronized
    fun add(ctx: Context, id: String) {
        load(ctx)
        if (id.isBlank() || !mem.add(id)) return
        while (mem.size > MAX) mem.remove(mem.first())
        try { ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putString(KEY, mem.joinToString(",")).apply() } catch (_: Throwable) {}
    }
}

package com.example.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateMapOf
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap

/**
 * A post stores the author's picture only as it was on the day it was written. To make a new profile
 * photo show everywhere (old posts, comments, videos) we always show the author's CURRENT photo,
 * read once per author from users/{uid} and kept for the session. The stored copy is only a fallback.
 */
object AuthorAvatarCache {
    val urls = mutableStateMapOf<String, String>()
    /** Real "verified" flag from users/{uid}.isVerified (only an admin can set it). */
    val verified = mutableStateMapOf<String, Boolean>()
    /** Real tick of a business page, from pages/{id}.isVerified (only an admin can set it). */
    val pageVerified = mutableStateMapOf<String, Boolean>()
    // Live name/photo for a Page, same idea as names/urls just below but keyed by pageId - added
    // alongside pageVerified (which already did this for the tick) so a page's rename or new photo
    // shows up everywhere it has ever posted, commented, liked or sold something, instead of
    // freezing forever at whatever the page was called the day each one was made.
    val pageNames = mutableStateMapOf<String, String>()
    val pageUrls = mutableStateMapOf<String, String>()
    private val pagesLoaded = ConcurrentHashMap.newKeySet<String>()

    suspend fun loadPage(pageId: String) {
        if (pageId.isBlank() || pageId in pagesLoaded) return
        try {
            val doc = withTimeoutOrNull(8000L) { FirebaseFirestore.getInstance().collection("pages").document(pageId).get().await() }
            if (doc != null) {
                pageVerified[pageId] = doc.getBoolean("isVerified") == true
                doc.getString("name")?.takeIf { it.isNotBlank() }?.let { pageNames[pageId] = it }
                doc.getString("avatarUrl")?.let { pageUrls[pageId] = it }
                pagesLoaded.add(pageId)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {}
    }
    /** Real display name from users/{uid}: group messages show this, not the name typed into the message (which could be faked). */
    val names = mutableStateMapOf<String, String>()
    private var prefs: android.content.SharedPreferences? = null

    /** Called once when the app starts: brings back the names and photos seen before, so they show at once (no blink, no waiting). */
    fun init(context: android.content.Context) {
        if (prefs != null) return
        val p = context.applicationContext.getSharedPreferences("salog_author_cache", android.content.Context.MODE_PRIVATE)
        prefs = p
        try {
            for ((k, v) in p.all) {
                when {
                    k.startsWith("a_") && v is String && v.isNotBlank() -> urls.putIfAbsent(k.removePrefix("a_"), v)
                    k.startsWith("n_") && v is String && v.isNotBlank() -> names.putIfAbsent(k.removePrefix("n_"), v)
                    k.startsWith("v_") && v is Boolean -> verified.putIfAbsent(k.removePrefix("v_"), v)
                }
            }
        } catch (_: Throwable) {}
    }
    private val loading = ConcurrentHashMap.newKeySet<String>()
    private val loaded = ConcurrentHashMap.newKeySet<String>()

    /** Call when a photo changes (a blank url removes it so the fallback shows). */
    fun put(uid: String, url: String) {
        if (uid.isBlank()) return
        if (url.isBlank()) urls.remove(uid) else urls[uid] = url
    }

    suspend fun load(uid: String) {
        if (uid.isBlank() || uid in loaded || !loading.add(uid)) return
        try {
            val doc = withTimeoutOrNull(8000L) {
                FirebaseFirestore.getInstance().collection("users").document(uid).get().await()
            }
            val url = doc?.getString("avatarUrl")?.takeIf { it.isNotBlank() }
                ?: doc?.getString("profilePicUrl")?.takeIf { it.isNotBlank() }
            if (url != null) urls[uid] = url
            val realName = (doc?.getString("displayName") ?: doc?.getString("fullName") ?: doc?.getString("username"))?.takeIf { it.isNotBlank() }
            if (realName != null) names[uid] = realName
            if (doc != null) { verified[uid] = doc.getBoolean("isVerified") == true; loaded.add(uid) }
            if (doc != null) {
                try {
                    prefs?.edit()?.apply {
                        urls[uid]?.let { putString("a_$uid", it) } ?: remove("a_$uid")
                        names[uid]?.let { putString("n_$uid", it) }
                        verified[uid]?.let { putBoolean("v_$uid", it) }
                    }?.apply()
                } catch (_: Throwable) {}
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            // offline: the picture saved with the post is shown
        } finally {
            loading.remove(uid)
        }
    }
}

/** The author's current photo (or [fallback] while loading). For [isPage], this is now a live
 *  lookup of the Page's own current avatarUrl too - it used to just return [fallback] straight
 *  away, freezing a page's photo at whatever it was when each post/comment/like/listing was made,
 *  while the identical rememberAuthorVerified() just below already looked the Page up live for
 *  its tick. */
@Composable
fun rememberAuthorAvatar(authorId: String, fallback: String, isPage: Boolean = false): String {
    if (authorId.isBlank()) return fallback
    if (isPage) {
        LaunchedEffect(authorId) { AuthorAvatarCache.loadPage(authorId) }
        return AuthorAvatarCache.pageUrls[authorId] ?: fallback
    }
    LaunchedEffect(authorId) { AuthorAvatarCache.load(authorId) }
    return AuthorAvatarCache.urls[authorId] ?: fallback
}

/** True only when an admin really verified the author (a person, or for page posts/shops the page itself). */
@Composable
fun rememberAuthorVerified(authorId: String, isPage: Boolean = false): Boolean {
    if (authorId.isBlank()) return false
    if (isPage) {
        LaunchedEffect(authorId) { AuthorAvatarCache.loadPage(authorId) }
        return AuthorAvatarCache.pageVerified[authorId] == true
    }
    LaunchedEffect(authorId) { AuthorAvatarCache.load(authorId) }
    return AuthorAvatarCache.verified[authorId] == true
}

/** The author's real current name (or [fallback] while loading). Pass [isPage] = true when
 *  [authorId] is actually a Page's id (a page post/comment/like) - same live-lookup-instead-of-
 *  frozen-snapshot fix as rememberAuthorAvatar just above, using the Page's current name. */
@Composable
fun rememberAuthorName(authorId: String, fallback: String, isPage: Boolean = false): String {
    if (authorId.isBlank()) return fallback
    if (isPage) {
        LaunchedEffect(authorId) { AuthorAvatarCache.loadPage(authorId) }
        return AuthorAvatarCache.pageNames[authorId] ?: fallback
    }
    LaunchedEffect(authorId) { AuthorAvatarCache.load(authorId) }
    return AuthorAvatarCache.names[authorId] ?: fallback
}

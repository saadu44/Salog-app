package com.example.data.media

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.CacheWriter
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.File
import java.util.Collections

/**
 * One shared video cache for the whole app (like Facebook / X):
 *  - a video that was watched once is kept on the phone (up to 300 MB, oldest removed first) and opens instantly the next time,
 *  - the beginning of the NEXT video is downloaded before the person swipes to it ([preload]),
 *  - playback starts after only half a second of data, so on a weak network it opens at once.
 */
@OptIn(UnstableApi::class)
object VideoCache {
    private const val MAX_BYTES = 300L * 1024 * 1024
    private const val PRELOAD_BYTES = 2_000_000L

    private var cache: SimpleCache? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val preloaded = Collections.synchronizedSet(HashSet<String>())

    @Synchronized
    private fun cache(context: Context): SimpleCache {
        cache?.let { return it }
        val app = context.applicationContext
        val c = SimpleCache(File(app.cacheDir, "video_cache"), LeastRecentlyUsedCacheEvictor(MAX_BYTES), StandaloneDatabaseProvider(app))
        cache = c
        return c
    }

    private fun factory(context: Context): CacheDataSource.Factory =
        CacheDataSource.Factory()
            .setCache(cache(context))
            .setUpstreamDataSourceFactory(
                DefaultHttpDataSource.Factory()
                    .setConnectTimeoutMs(15_000)
                    .setReadTimeoutMs(15_000)
                    .setAllowCrossProtocolRedirects(true)
            )
            // The "?r=" shape tag is not part of the file: ignore it so the same video always finds the same cache entry.
            .setCacheKeyFactory { spec -> spec.uri.buildUpon().clearQuery().build().toString() }
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    /** A player that reads through the cache and starts playing after 1 s of data. */
    fun newPlayer(context: Context): ExoPlayer {
        val load = DefaultLoadControl.Builder()
            .setBufferDurationsMs(8_000, 30_000, 1_000, 3_000)   // keep 8-30 s ahead; after a stall wait for 3 s of video so it does not stop again at once
            .build()
        return ExoPlayer.Builder(context.applicationContext)
            .setMediaSourceFactory(DefaultMediaSourceFactory(factory(context)))
            .setLoadControl(load)
            .build()
    }

    private val queueLock = Any()
    private var pending: List<String> = emptyList()
    private var worker = false

    /**
     * Quietly fetches the beginning of the videos that come next, ONE at a time (the nearest first), so they never
     * fight with the video being watched. A newer call replaces the waiting list (videos the person already passed are dropped).
     */
    fun preloadNext(context: Context, urls: List<String>) {
        val app = context.applicationContext
        // Data Saver switched on, on a network that is paid for by the megabyte: only the very next
        // video is fetched ahead, not the next four (each is up to 2 MB the person may never watch).
        val saving = try {
            val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
            cm.isActiveNetworkMetered && cm.restrictBackgroundStatus == android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
        } catch (_: Throwable) { false }
        synchronized(queueLock) {
            pending = (if (saving) urls.take(1) else urls).filter { it.startsWith("http", ignoreCase = true) && it.substringBefore('?') !in preloaded }
            if (worker || pending.isEmpty()) return
            worker = true
        }
        scope.launch {
            while (true) {
                val url = synchronized(queueLock) {
                    val u = pending.firstOrNull()
                    if (u == null) { worker = false; return@synchronized null }
                    pending = pending.drop(1)
                    u
                } ?: break
                val key = url.substringBefore('?')
                try {
                    val source = factory(app).createDataSource()
                    CacheWriter(source, DataSpec.Builder().setUri(android.net.Uri.parse(url)).setPosition(0).setLength(PRELOAD_BYTES).build(), null, null).cache()
                    preloaded.add(key)
                } catch (_: Throwable) { /* try again next time */ }
            }
        }
    }

    /** Quietly fetches the first part of a video so it starts at once later. Never throws. */
    fun preload(context: Context, url: String) {
        if (!url.startsWith("http", ignoreCase = true)) return
        val key = url.substringBefore('?')
        if (!preloaded.add(key)) return
        val app = context.applicationContext
        scope.launch {
            try {
                val source = factory(app).createDataSource()
                CacheWriter(source, DataSpec.Builder().setUri(android.net.Uri.parse(url)).setPosition(0).setLength(PRELOAD_BYTES).build(), null, null).cache()
            } catch (_: Throwable) {
                preloaded.remove(key)       // try again next time
            }
        }
    }
}

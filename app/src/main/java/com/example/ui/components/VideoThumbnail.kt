package com.example.ui.components

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// Sized by memory (about 24 MB), not by count: 24 full-screen frames would be ~190 MB and crash low-memory phones.
private val thumbCache = object : LruCache<String, Bitmap>(24 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
}
// At most two first-frame reads at once: many in parallel (a long feed of videos) exhausts memory and network.
private val thumbGate = kotlinx.coroutines.sync.Semaphore(2)

/** The first frame of a video: from memory, else from the phone's disk, else read from the web (and kept). Null if it cannot be read. */
suspend fun loadVideoThumbnail(context: android.content.Context, url: String, maxWidth: Int = 720): Bitmap? {
    if (url.isBlank()) return null
    thumbCache.get(url)?.let { return it }
        // Saved on the phone from the first time: the same video's first frame is never downloaded twice (saves mobile data).
        val diskFile = java.io.File(java.io.File(context.cacheDir, "video_thumbs").apply { mkdirs() },
            Integer.toHexString(url.substringBefore('?').hashCode()) + ".jpg")
        val fromDisk = withContext(Dispatchers.IO) {
            try {
                if (diskFile.exists() && diskFile.length() > 0) android.graphics.BitmapFactory.decodeFile(diskFile.path) else null
            } catch (_: Throwable) { null }
        }
        if (fromDisk != null) { thumbCache.put(url, fromDisk); return fromDisk }
        // A video posted since 28 November 2026 names its poster - one small picture, put up by the phone
        // that posted it (com.example.util.VideoPoster): that is fetched (a few tens of KB) instead of
        // reading the video itself for a frame (256 KB and more, and slow on a weak network). A poster
        // that cannot be had falls back to reading the video, as before.
        com.example.util.VideoPoster.urlOf(url)?.let { posterUrl ->
            val pic = withContext(Dispatchers.IO) {
                try {
                    val c = java.net.URL(posterUrl).openConnection() as java.net.HttpURLConnection
                    try {
                        c.connectTimeout = 6000; c.readTimeout = 8000
                        if (c.responseCode != 200 || c.contentLengthLong > 2L * 1024 * 1024) null
                        else c.inputStream.use { android.graphics.BitmapFactory.decodeStream(it) }?.also { b ->
                            try { diskFile.outputStream().use { o -> b.compress(Bitmap.CompressFormat.JPEG, 85, o) } } catch (_: Throwable) {}
                        }
                    } finally { c.disconnect() }
                } catch (_: Throwable) { null }
            }
            if (pic != null) { thumbCache.put(url, pic); return pic }
        }
        val loaded = withContext(Dispatchers.IO) {
            thumbGate.acquire()
            val r = MediaMetadataRetriever()
            try {
                // Web videos are read through our own timed range reader: the system's own network reader can hang for a very long
                // time on a weak connection, and that hang is what froze the app ("MediaMetadataRetriever.finalize() timed out").
                if (url.startsWith("http", ignoreCase = true)) r.setDataSource(TimedHttpDataSource(url))
                else r.setDataSource(context, android.net.Uri.parse(url))
                val frame = r.getFrameAtTime(300_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                    ?: r.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                frame?.let {
                    val scaled = if (it.width > maxWidth) {
                        Bitmap.createScaledBitmap(it, maxWidth, (it.height * maxWidth.toFloat() / it.width).toInt().coerceAtLeast(1), true)
                    } else it
                    thumbCache.put(url, scaled)
                    try { diskFile.outputStream().use { o -> scaled.compress(Bitmap.CompressFormat.JPEG, 80, o) } } catch (_: Throwable) {}
                    scaled
                }
            } catch (_: Throwable) {
                null
            } finally {
                try { r.release() } catch (_: Throwable) {}
                thumbGate.release()
            }
        }
    return loaded
}

/** Warms the first-frame picture of a video that is about to appear in the feed (never throws). */
suspend fun prefetchVideoThumbnail(context: android.content.Context, url: String, maxWidth: Int = 720) {
    try { loadVideoThumbnail(context.applicationContext, url, maxWidth) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) {}
}

/**
 * First frame of a video as a picture, read from the web address with small range requests
 * (the whole video is NOT downloaded). Returns null while loading or when it cannot be read.
 */
@Composable
fun rememberVideoThumbnail(url: String, maxWidth: Int = 720): Bitmap? {
    val context = LocalContext.current.applicationContext
    // The picture is tied to ITS address. (Before, a page that got a different video kept the previous video's picture
    // behind the real one, so two videos showed at once.)
    val state = produceState<Pair<String, Bitmap?>>(initialValue = url to thumbCache.get(url), url) {
        value = url to thumbCache.get(url)
        if (value.second != null || url.isBlank()) return@produceState
        value = url to loadVideoThumbnail(context, url, maxWidth)
    }
    return state.value.takeIf { it.first == url }?.second
}

/** Reads a web video in small pieces with short time limits, so a slow network fails fast instead of hanging. */
private class TimedHttpDataSource(private val url: String) : android.media.MediaDataSource() {
    private var total = -1L
    private var blockStart = -1L
    private var block = ByteArray(0)
    private val blockSize = 256 * 1024

    private fun fetch(start: Long) {
        val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
        try {
            c.connectTimeout = 6000
            c.readTimeout = 8000
            c.setRequestProperty("Range", "bytes=$start-${start + blockSize - 1}")
            val code = c.responseCode
            if (code == 206) {
                val cr = c.getHeaderField("Content-Range")   // bytes a-b/total
                total = cr?.substringAfter('/')?.toLongOrNull() ?: total
            } else if (code == 200) {
                total = c.contentLengthLong
            } else throw java.io.IOException("HTTP $code")
            val out = java.io.ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            c.inputStream.use { i ->
                while (out.size() < blockSize) {
                    val n = i.read(buf, 0, minOf(buf.size, blockSize - out.size()))
                    if (n < 0) break
                    out.write(buf, 0, n)
                }
            }
            block = out.toByteArray()
            blockStart = if (code == 200 && start > 0) throw java.io.IOException("no range support") else start
        } finally { c.disconnect() }
    }

    @Synchronized
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (size == 0) return 0
        if (total in 0..position) return -1
        if (blockStart < 0 || position < blockStart || position >= blockStart + block.size) fetch(position)
        val rel = (position - blockStart).toInt()
        if (rel < 0 || rel >= block.size) return -1
        val n = minOf(size, block.size - rel)
        System.arraycopy(block, rel, buffer, offset, n)
        return n
    }

    @Synchronized
    override fun getSize(): Long {
        if (total < 0) fetch(0)
        return total
    }

    override fun close() {}
}

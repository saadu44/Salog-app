package com.example.data.media

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import com.example.data.network.BackendConfig
import com.example.data.payment.FeeConfig
import com.example.data.repository.SalogRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.coroutines.resume
import kotlin.math.roundToInt

/** A problem the user can understand (shown as a message). */
class VideoUploadException(message: String) : Exception(message)

/**
 * Puts a video on Cloudflare R2 and returns its public address.
 *  1. checks the clip length against the admin's limit,
 *  2. shrinks it to 540p H.264 at ~1.8 Mbps by default (admin can change both; a 1-minute video is then ~14 MB),
 *  3. asks OUR server for a one-time upload address (the R2 keys never reach the phone),
 *  4. uploads the file straight to R2.
 */
object VideoUploader {
    private const val TAG = "VideoUploader"
    private const val SMALL_ENOUGH_BYTES = 6L * 1024 * 1024
    private val ALLOWED_TYPES = setOf("video/mp4", "video/quicktime", "video/webm", "video/3gpp")

    suspend fun upload(
        context: Context,
        repository: SalogRepository,
        source: Uri,
        // A post's video: one small picture of it is put up too and named in the address (see
        // com.example.util.VideoPoster), so nobody has to download part of the video to show what it
        // looks like. Only where the rules for the address allow the tag - a post of the public feed.
        withPoster: Boolean = false,
        onStatus: (String) -> Unit
    ): String {
        val app = context.applicationContext
        FeeConfig.refresh(force = true)
        if (!FeeConfig.videoEnabled) throw VideoUploadException("Video upload is not available right now. Please try again later.")
        val maxBytes = FeeConfig.videoMaxMb * 1024L * 1024L

        // 1. Length / size / shape of the clip the user picked
        onStatus("Checking video…")
        val info = readInfo(app, source)
        if (info.durationMs > FeeConfig.videoMaxSeconds * 1000L + 700L) {
            throw VideoUploadException("This video is longer than ${FeeConfig.videoMaxSeconds} seconds. Please choose a shorter clip.")
        }
        val sourceType = (app.contentResolver.getType(source) ?: "video/mp4").lowercase().substringBefore(';')
        val sourceSize = sizeOf(app, source)

        // 2. Shrink it (skip when it is already small and in a supported format)
        var file: File? = null
        var contentType = "video/mp4"
        try {
            if (sourceType == "video/mp4" && sourceSize in 1..SMALL_ENOUGH_BYTES) {
                file = copyToCache(app, source)
                contentType = "video/mp4"
            } else {
                onStatus("Compressing video…")
                val out = File(app.cacheDir, "upload_${System.currentTimeMillis()}.mp4")
                val ok = try { compress(app, source, out, info, onStatus) } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                    Log.w(TAG, "compress failed: ${e.message}"); false
                }
                if (ok && out.exists() && out.length() > 0) {
                    file = out
                    contentType = "video/mp4"
                } else {
                    out.delete()
                    // The phone could not compress it: only fall back to the original when it is allowed and small enough
                    if (sourceType in ALLOWED_TYPES && sourceSize in 1..maxBytes) {
                        file = copyToCache(app, source)
                        contentType = sourceType
                    } else {
                        throw VideoUploadException("Could not prepare this video on your phone. Try a different video.")
                    }
                }
            }
            var ready: File = file ?: throw VideoUploadException("This video could not be read.")
            // Put the video's index at the front so other phones can start playing it at once (weak networks especially)
            if (contentType == "video/mp4" || contentType == "video/quicktime") {
                val fast = withContext(Dispatchers.IO) { Mp4FastStart.optimize(ready, app.cacheDir) }
                if (fast !== ready) { try { ready.delete() } catch (_: Throwable) {}; ready = fast; file = fast }
            }
            val size = ready.length()
            if (size <= 0) throw VideoUploadException("This video could not be read.")
            if (size > maxBytes) throw VideoUploadException("This video is too big (maximum ${FeeConfig.videoMaxMb} MB). Please choose a shorter clip.")

            // 3. Ask our server where to upload
            onStatus("Uploading… 0%")
            val (uploadUrl, publicUrl) = requestUploadUrl(repository, contentType, size)

            // 4. Upload to R2
            try {
                putFile(uploadUrl, ready, contentType) { pct -> onStatus("Uploading… $pct%") }
            } catch (e: VideoUploadException) {
                // A weak signal often drops an upload partway. Putting the same file to the same address again is
                // safe, so it is tried once more by itself (as a photo's is) before the person is asked to.
                if (e.message?.contains("interrupted") != true) throw e
                onStatus("Connection dropped. Trying again…")
                putFile(uploadUrl, ready, contentType) { pct -> onStatus("Uploading… $pct%") }
            }
            // 5. Make the server check the real bytes match (catches a disguised/mislabeled file)
            confirmUpload(repository, publicUrl)
            // The video's real shape travels with the address (?r=width/height) so the feed can size the card BEFORE anything loads.
            if (info.width <= 0 || info.height <= 0) return publicUrl
            val shaped = publicUrl + "?r=" + String.format(java.util.Locale.US, "%.4f", info.width.toFloat() / info.height)
            if (!withPoster) return shaped
            // 6. Its poster. Best effort: a video without one is shown as videos always were.
            val tag = try { uploadPoster(app, repository, source) } catch (e: CancellationException) {
                ImageUploader.deleteQuietly(repository, publicUrl)   // the post is not going to be made: do not leave the video behind
                throw e
            } catch (e: Throwable) { Log.w(TAG, "no poster: ${e.message}"); null }
            return shaped + (tag ?: "")
        } finally {
            try { file?.delete() } catch (_: Throwable) {}
        }
    }

    /** One frame of the video (0.3 s in, at most 720 px wide) put up as the uploader's own photo; returns its tag for the video's address. */
    private suspend fun uploadPoster(context: Context, repository: SalogRepository, source: Uri): String? {
        val file = withContext(Dispatchers.IO) {
            val r = MediaMetadataRetriever()
            try {
                r.setDataSource(context, source)
                val frame = r.getFrameAtTime(300_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                    ?: r.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC) ?: return@withContext null
                val scaled = if (frame.width > 720)
                    android.graphics.Bitmap.createScaledBitmap(frame, 720, (frame.height * 720f / frame.width).toInt().coerceAtLeast(1), true) else frame
                val out = File(context.cacheDir, "poster_${System.currentTimeMillis()}.jpg")
                out.outputStream().use { scaled.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, it) }
                if (scaled !== frame) scaled.recycle()
                frame.recycle()
                out.takeIf { it.length() > 0 }
            } finally { try { r.release() } catch (_: Throwable) {} }
        } ?: return null
        try {
            val (uploadUrl, publicUrl) = requestUploadUrl(repository, "image/jpeg", file.length(), "/api/image/upload-url")
            putFile(uploadUrl, file, "image/jpeg") { }
            confirmUpload(repository, publicUrl)
            return com.example.util.VideoPoster.tagOf(publicUrl)
        } finally { try { file.delete() } catch (_: Throwable) {} }
    }

    /** Best effort: remove a video from R2 when its post is deleted - and its poster, if its address names one. Never throws. */
    suspend fun deleteRemote(repository: SalogRepository, publicUrl: String) {
        for (url in listOfNotNull(publicUrl, com.example.util.VideoPoster.urlOf(publicUrl))) {
            try {
                repository.callRenderBackend("/api/video/delete", "POST", JSONObject().put("url", url))
            } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        }
    }

    /** Asks the server to check the first real bytes of the object just PUT to R2 against what its
     *  address claims to be (/api/media/confirm-upload). R2 already enforced the content-type/length
     *  the phone *declared* when it asked for the upload address; this is the one check on what the
     *  bytes actually ARE. Throws [VideoUploadException] on a mismatch (the server has already deleted
     *  the object by then) or on any other failure - every caller must call this before using the
     *  public URL for anything (a post, a message, a comment). */
    internal suspend fun confirmUpload(repository: SalogRepository, publicUrl: String) {
        val url = publicUrl.substringBefore('?')   // "?r=width/height" is a local display hint, not part of the R2 address
        val res = repository.callRenderBackend("/api/media/confirm-upload", "POST", JSONObject().put("url", url))
        if (res.isFailure) {
            val msg = res.exceptionOrNull()?.message.orEmpty()
            throw VideoUploadException(msg.ifBlank { "Could not confirm the upload. Please try again." })
        }
    }

    // ---------------------------------------------------------------- helpers

    private class Info(val durationMs: Long, val width: Int, val height: Int)

    private suspend fun readInfo(context: Context, uri: Uri): Info = withContext(Dispatchers.IO) {
        val r = MediaMetadataRetriever()
        try {
            r.setDataSource(context, uri)
            val dur = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            var w = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            var h = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            val rot = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            if (rot == 90 || rot == 270) { val t = w; w = h; h = t }   // size as the viewer sees it
            Info(dur, w, h)
        } catch (e: Throwable) {
            throw VideoUploadException("This video could not be read. Please choose another one.")
        } finally {
            try { r.release() } catch (_: Throwable) {}
        }
    }

    private suspend fun sizeOf(context: Context, uri: Uri): Long = withContext(Dispatchers.IO) {
        try {
            context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
        } catch (_: Throwable) { -1L }
    }

    private suspend fun copyToCache(context: Context, uri: Uri): File = withContext(Dispatchers.IO) {
        val out = File(context.cacheDir, "upload_${System.currentTimeMillis()}.bin")
        context.contentResolver.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } }
            ?: throw VideoUploadException("This video could not be read.")
        out
    }

    /** Shrinks to the admin's size (default 540p on the shorter side), H.264 + AAC, default ~1.8 Mbps. Returns false when the phone cannot do it. */
    @OptIn(UnstableApi::class)
    private suspend fun compress(context: Context, source: Uri, out: File, info: Info, onStatus: (String) -> Unit): Boolean =
        withContext(Dispatchers.Main) {
            coroutineScope {
                val videoEffects = ArrayList<androidx.media3.common.Effect>()
                val shortSide = minOf(info.width, info.height)
                val maxShort = FeeConfig.videoMaxHeight
                if (shortSide > maxShort && info.width > 0 && info.height > 0) {
                    val target = (info.height * maxShort.toFloat() / shortSide).roundToInt()
                    videoEffects.add(Presentation.createForHeight(target - (target % 2)))
                }
                val item = EditedMediaItem.Builder(MediaItem.fromUri(source))
                    .setEffects(Effects(emptyList(), videoEffects))
                    .build()
                val encoder = DefaultEncoderFactory.Builder(context)
                    .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(FeeConfig.videoQualityKbps * 1000).build())
                    .build()
                var transformer: Transformer? = null
                val poll = launch {
                    val holder = ProgressHolder()
                    while (isActive) {
                        delay(600)
                        val t = transformer ?: continue
                        if (t.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) onStatus("Compressing video… ${holder.progress}%")
                    }
                }
                val ok = suspendCancellableCoroutine<Boolean> { cont ->
                    val t = Transformer.Builder(context)
                        .setVideoMimeType(MimeTypes.VIDEO_H264)
                        .setAudioMimeType(MimeTypes.AUDIO_AAC)
                        .setEncoderFactory(encoder)
                        .addListener(object : Transformer.Listener {
                            override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                                if (cont.isActive) cont.resume(true)
                            }
                            override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                                Log.w(TAG, "transformer error: ${exportException.message}")
                                if (cont.isActive) cont.resume(false)
                            }
                        })
                        .build()
                    transformer = t
                    cont.invokeOnCancellation { try { t.cancel() } catch (_: Throwable) {} }
                    // Phones record many videos in HDR (10-bit). Without an explicit conversion the picture comes out dark and
                    // washed out once it is saved as normal (SDR) video, so ask for a proper HDR -> SDR brightness mapping.
                    val composition = androidx.media3.transformer.Composition.Builder(androidx.media3.transformer.EditedMediaItemSequence(item))
                        .setHdrMode(androidx.media3.transformer.Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
                        .build()
                    try { t.start(composition, out.absolutePath) } catch (e: Throwable) {
                        Log.w(TAG, "transformer start failed: ${e.message}")
                        if (cont.isActive) cont.resume(false)
                    }
                }
                poll.cancel()
                ok
            }
        }

    private suspend fun wakeServer() = withContext(Dispatchers.IO) {
        // The free server sleeps; the first call can take ~50 s. Wake it before asking for the upload address.
        try {
            val c = (URL(BackendConfig.BASE_URL + "/api/config").openConnection() as HttpURLConnection).apply {
                connectTimeout = 60_000; readTimeout = 60_000
            }
            c.responseCode
            c.disconnect()
        } catch (_: Throwable) {}
    }

    internal suspend fun requestUploadUrl(repository: SalogRepository, contentType: String, size: Long, path: String = "/api/video/upload-url"): Pair<String, String> {
        wakeServer()
        val body = JSONObject().put("contentType", contentType).put("sizeBytes", size)
        var res = repository.callRenderBackend(path, "POST", body)
        if (res.isFailure) {
            val msg = res.exceptionOrNull()?.message.orEmpty()
            // Real refusals from the server (limit, format, login) are shown as they are; only network problems are retried.
            val isNetwork = res.exceptionOrNull() !is IllegalStateException
            if (!isNetwork) throw VideoUploadException(msg.ifBlank { "Could not start the upload." })
            res = repository.callRenderBackend(path, "POST", body)
        }
        val j = res.getOrNull() ?: throw VideoUploadException("Could not reach the server. Check your internet and try again.")
        val up = j.optString("uploadUrl")
        val pub = j.optString("publicUrl")
        if (up.isBlank() || pub.isBlank()) throw VideoUploadException("The server did not return an upload address.")
        return up to pub
    }

    internal suspend fun putFile(uploadUrl: String, file: File, contentType: String, onPercent: (Int) -> Unit) =
        withContext(Dispatchers.IO) {
            val total = file.length()
            val conn = (URL(uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                connectTimeout = 30_000
                readTimeout = 120_000
                setRequestProperty("Content-Type", contentType)
                setFixedLengthStreamingMode(total)          // sends Content-Length exactly as the server signed it
            }
            try {
                conn.outputStream.use { os ->
                    file.inputStream().use { input ->
                        val buf = ByteArray(64 * 1024)
                        var sent = 0L
                        var lastPct = -1
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            os.write(buf, 0, n)
                            sent += n
                            val pct = (sent * 100 / total).toInt()
                            if (pct != lastPct) { lastPct = pct; onPercent(pct) }
                        }
                    }
                }
                val code = conn.responseCode
                if (code !in 200..299) {
                    val err = try { conn.errorStream?.bufferedReader()?.readText()?.take(200) } catch (_: Throwable) { null }
                    Log.w(TAG, "R2 PUT failed $code $err")
                    throw VideoUploadException("Upload failed (code $code). Please try again.")
                }
            } catch (e: VideoUploadException) {
                throw e
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                throw VideoUploadException("Upload was interrupted. Check your internet and try again.")
            } finally {
                conn.disconnect()
            }
        }
}

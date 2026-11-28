package com.example.data.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.media.ExifInterface
import com.example.data.repository.SalogRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.max
import kotlin.math.min

/**
 * Puts a photo on Cloudflare R2 (sharp, up to 1280 px) and returns its public address.
 * The photo's real shape travels with the address (?r=width/height) so the feed can size the frame before anything loads.
 */
object ImageUploader {
    private const val MAX_SIDE = 1280   // enough for any phone screen; keeps each photo small (saves everyone's mobile data)

    private const val SMALL_SIDE = 360  // the marketplace grid's small copy: a card is about half a phone wide

    // photo address -> its small copy, for the photos this app has put up since it started (see smallCopyOf)
    private val smallCopies = java.util.concurrent.ConcurrentHashMap<String, String>()

    /** The small copy made of [photoUrl] when it was uploaded with smallCopy = true; null if none was. */
    fun smallCopyOf(photoUrl: String): String? = smallCopies[photoUrl] ?: smallCopies[photoUrl.substringBefore('?')]

    // smallCopy: also put up a SMALL_SIDE copy (a listing's photos - the grid shows it instead of the
    // full photo, which saves buyers' data). Best effort: if it fails, the photo is still uploaded.
    suspend fun upload(context: Context, repository: SalogRepository, source: Uri, smallCopy: Boolean = false, onStatus: (String) -> Unit = {}): String {
        val main = uploadSized(context, repository, source, MAX_SIDE, onStatus)
        if (smallCopy) try {
            val small = uploadSized(context, repository, source, SMALL_SIDE) {}
            smallCopies[main] = small
            smallCopies[main.substringBefore('?')] = small
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { }
        return main
    }

    private suspend fun uploadSized(context: Context, repository: SalogRepository, source: Uri, side: Int, onStatus: (String) -> Unit): String {
        val app = context.applicationContext
        val prepared = withContext(Dispatchers.IO) { prepare(app, source, side) }
            ?: throw VideoUploadException("This photo could not be read.")
        val (file, ratio) = prepared
        try {
            val (uploadUrl, publicUrl) = VideoUploader.requestUploadUrl(repository, "image/jpeg", file.length(), "/api/image/upload-url")
            try {
                VideoUploader.putFile(uploadUrl, file, "image/jpeg") { pct -> onStatus("Uploading photo… $pct%") }
            } catch (e: VideoUploadException) {
                // A weak signal often drops a photo halfway. Putting the same file again is safe, so try once more by itself.
                if (e.message?.contains("interrupted") != true) throw e
                onStatus("Connection dropped. Trying again…")
                VideoUploader.putFile(uploadUrl, file, "image/jpeg") { pct -> onStatus("Uploading photo… $pct%") }
            }
            VideoUploader.confirmUpload(repository, publicUrl)
            return publicUrl + "?r=" + String.format(java.util.Locale.US, "%.4f", ratio)
        } finally {
            try { file.delete() } catch (_: Throwable) {}
        }
    }

    /**
     * Best effort: remove a photo we uploaded but that never became part of a saved listing.
     * Fire-and-forget (outlives the screen), never throws. The server only allows deleting your OWN files.
     */
    @OptIn(kotlinx.coroutines.DelicateCoroutinesApi::class)
    fun deleteQuietly(repository: SalogRepository, publicUrl: String) {
        // (a newer voice message is named by its key, "r2key:audio/...", not by an address)
        if (publicUrl.isBlank() || !(publicUrl.startsWith("https://") || publicUrl.startsWith("r2key:"))) return
        kotlinx.coroutines.GlobalScope.launch(Dispatchers.IO) {
            VideoUploader.deleteRemote(repository, publicUrl)
        }
    }

    private fun prepare(context: Context, uri: Uri, side: Int = MAX_SIDE): Pair<File, Float>? {
        return try {
            val cr = context.contentResolver
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            var sample = 1
            while (bounds.outWidth / (sample * 2) >= side && bounds.outHeight / (sample * 2) >= side) sample *= 2
            val decoded = cr.openInputStream(uri)?.use {
                BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
            } ?: return null
            val degrees = try {
                cr.openInputStream(uri)?.use {
                    when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                        ExifInterface.ORIENTATION_ROTATE_90 -> 90
                        ExifInterface.ORIENTATION_ROTATE_180 -> 180
                        ExifInterface.ORIENTATION_ROTATE_270 -> 270
                        else -> 0
                    }
                } ?: 0
            } catch (_: Throwable) { 0 }
            var bmp: Bitmap = decoded
            if (degrees != 0) {
                val r = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, Matrix().apply { postRotate(degrees.toFloat()) }, true)
                if (r != bmp) bmp.recycle()
                bmp = r
            }
            val scale = min(1f, side.toFloat() / max(bmp.width, bmp.height))
            if (scale < 1f) {
                val s = Bitmap.createScaledBitmap(bmp, max(1, (bmp.width * scale).toInt()), max(1, (bmp.height * scale).toInt()), true)
                if (s != bmp) bmp.recycle()
                bmp = s
            }
            val ratio = bmp.width.toFloat() / bmp.height
            val out = File(context.cacheDir, "photo_${System.nanoTime()}.jpg")
            out.outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 80, it) }
            bmp.recycle()
            if (out.length() <= 0) null else out to ratio
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
    }
}

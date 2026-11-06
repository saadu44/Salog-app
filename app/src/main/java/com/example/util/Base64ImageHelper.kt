package com.example.util

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.util.Base64
import android.util.Log
import android.util.LruCache
import com.example.ui.components.optimizeDisplayUrl
import java.io.ByteArrayOutputStream
import java.io.InputStream
import kotlin.math.max
import kotlin.math.min

/**
 * High-performance, zero-cost utility for encoding, scaling, and rendering
 * Base64 JPEG images for Salog posts without requiring Firebase Storage.
 */
object Base64ImageHelper {
    private const val TAG = "Base64ImageHelper"
    const val DATA_URL_PREFIX = "data:image/jpeg;base64,"

    // In-memory memory cache for decoded Base64 bitmaps to ensure zero jank during lazy column scrolling
    private val bitmapCache = object : LruCache<String, Bitmap>(30 * 1024 * 1024) { // 30 MB cache
        override fun sizeOf(key: String, bitmap: Bitmap): Int {
            return bitmap.byteCount
        }
    }

    /**
     * Checks if the given URL string is a Base64 data URL.
     */
    fun isBase64DataUrl(url: String): Boolean {
        return url.startsWith("data:image", ignoreCase = true)
    }

    /**
     * Resolves the Coil image model:
     * - If it's a Base64 data URL: Decodes and returns the Bitmap from cache/decoder.
     * - If it's a standard remote URL (e.g. https://...): Returns the optimized display URL.
     */
    fun resolveImageModel(url: String, targetWidth: Int = 1080): Any {
        if (url.isBlank()) return url
        if (isBase64DataUrl(url)) {
            val decodedBitmap = decodeBase64ToBitmap(url)
            if (decodedBitmap != null) {
                return decodedBitmap
            }
        }
        return optimizeDisplayUrl(url, targetWidth)
    }

    /**
     * Parses a post's mediaUrlsJson string cleanly:
     * - If it's a Base64 data URL, preserves it without erroneously splitting at the mime-type comma.
     * - If it's comma-separated standard URLs, splits into list items.
     */
    /**
     * Formats a list of image URLs (Base64 data URLs and/or remote URLs) into a storage-safe JSON string.
     */
    fun formatMediaUrls(urls: List<String>): String {
        val filtered = urls.filter { it.isNotBlank() }
        if (filtered.isEmpty()) return ""
        if (filtered.size == 1) return filtered[0]
        val jsonArray = org.json.JSONArray()
        filtered.forEach { jsonArray.put(it) }
        return jsonArray.toString()
    }

    /**
     * Parses a post's mediaUrlsJson string cleanly:
     * - If JSON array format: ["url1", "url2", ...], extracts each URL.
     * - If custom pipe delimiter: url1|||url2, splits by pipe.
     * - If single Base64 data URL, preserves it without splitting on commas.
     * - If comma-separated standard remote URLs, splits into list items.
     */
    fun parseMediaUrls(mediaUrlsJson: String): List<String> {
        val trimmed = mediaUrlsJson.trim()
        if (trimmed.isEmpty()) return emptyList()

        // 1. JSON Array format: ["url1", "url2"]
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            try {
                val jsonArray = org.json.JSONArray(trimmed)
                val list = mutableListOf<String>()
                for (i in 0 until jsonArray.length()) {
                    val item = jsonArray.optString(i).trim()
                    if (item.isNotBlank() && item != "null") list.add(item)
                }
                if (list.isNotEmpty()) return list
            } catch (e: Exception) {
                Log.w(TAG, "Notice parsing JSON array: ${e.message}")
            }
        }

        // 2. Custom pipe delimiter
        if (trimmed.contains("|||")) {
            return trimmed.split("|||").map { it.trim() }.filter { it.isNotEmpty() }
        }

        // 3. Single Base64 data URL
        if (isBase64DataUrl(trimmed)) {
            val parts = trimmed.split("data:image")
            return if (parts.size <= 2) listOf(trimmed)
            else parts.filter { it.isNotBlank() }.map { "data:image$it".trim().removeSuffix(",").trim() }
        }

        // 4. Comma-separated remote URLs
        return trimmed.split(",")
            .map { it.trim() }
            .filter { it.isNotEmpty() }
    }

    /**
     * Reads an image Uri, scales it (max dimension <= maxWidth / maxHeight),
     * applies EXIF rotation if needed, and compresses it to JPEG at 65% quality (< 100 KB payload).
     * Returns a valid data URL: "data:image/jpeg;base64,<encoded-bytes>".
     */
    fun uriToBase64Jpeg(
        context: Context,
        uri: Uri,
        maxWidth: Int = 800,
        maxHeight: Int = 800,
        quality: Int = 65
    ): String? {
        return try {
            val contentResolver = context.contentResolver

            // 1. Measure original dimensions using inJustDecodeBounds
            val options = BitmapFactory.Options().apply {
                inJustDecodeBounds = true
            }
            contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, options)
            }

            val origWidth = options.outWidth
            val origHeight = options.outHeight
            if (origWidth <= 0 || origHeight <= 0) {
                Log.w(TAG, "Invalid bitmap dimensions for Uri: $uri")
                return null
            }

            // 2. Calculate inSampleSize to decode efficiently without OOM
            var inSampleSize = 1
            while (origWidth / (inSampleSize * 2) >= maxWidth && origHeight / (inSampleSize * 2) >= maxHeight) {
                inSampleSize *= 2
            }

            val decodeOptions = BitmapFactory.Options().apply {
                this.inSampleSize = inSampleSize
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }

            val sampledBitmap = contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, decodeOptions)
            } ?: return null

            // 3. Inspect EXIF orientation and correct rotation
            val rotationDegrees = getExifRotation(contentResolver.openInputStream(uri))
            val orientedBitmap = if (rotationDegrees != 0) {
                val matrix = Matrix().apply { postRotate(rotationDegrees.toFloat()) }
                val rotated = Bitmap.createBitmap(
                    sampledBitmap,
                    0,
                    0,
                    sampledBitmap.width,
                    sampledBitmap.height,
                    matrix,
                    true
                )
                if (rotated != sampledBitmap) {
                    sampledBitmap.recycle()
                }
                rotated
            } else {
                sampledBitmap
            }

            // 4. Scale down proportionally if larger than maxWidth or maxHeight
            val currentWidth = orientedBitmap.width
            val currentHeight = orientedBitmap.height
            val scaleFactor = min(1.0f, min(maxWidth.toFloat() / currentWidth, maxHeight.toFloat() / currentHeight))

            val finalBitmap = if (scaleFactor < 1.0f) {
                val targetW = max(1, (currentWidth * scaleFactor).toInt())
                val targetH = max(1, (currentHeight * scaleFactor).toInt())
                val scaled = Bitmap.createScaledBitmap(orientedBitmap, targetW, targetH, true)
                if (scaled != orientedBitmap) {
                    orientedBitmap.recycle()
                }
                scaled
            } else {
                orientedBitmap
            }

            // 5. Compress to JPEG at 65% quality
            val outputStream = ByteArrayOutputStream()
            finalBitmap.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(10, 100), outputStream)
            val bytes = outputStream.toByteArray()

            // 6. Encode to Base64 with NO_WRAP and data URL prefix
            val base64String = Base64.encodeToString(bytes, Base64.NO_WRAP)
            val result = "$DATA_URL_PREFIX$base64String"

            // Cache bitmap for immediate snappy UI rendering
            bitmapCache.put(result, finalBitmap)

            Log.d(TAG, "Compressed image size: ${bytes.size / 1024} KB (${finalBitmap.width}x${finalBitmap.height})")
            result
        } catch (e: Throwable) {
            Log.e(TAG, "Error encoding Uri to Base64 JPEG: ${e.message}", e)
            null
        }
    }

    /**
     * Decodes a Base64 data URL into an Android Bitmap with LRU caching.
     */
    fun decodeBase64ToBitmap(dataUrl: String): Bitmap? {
        val cached = bitmapCache.get(dataUrl)
        if (cached != null && !cached.isRecycled) {
            return cached
        }

        return try {
            val base64Data = if (dataUrl.contains(",")) {
                dataUrl.substringAfter(",")
            } else {
                dataUrl
            }
            val decodedBytes = Base64.decode(base64Data, Base64.DEFAULT)
            val bitmap = BitmapFactory.decodeByteArray(decodedBytes, 0, decodedBytes.size)
            if (bitmap != null) {
                bitmapCache.put(dataUrl, bitmap)
            }
            bitmap
        } catch (e: Throwable) {
            Log.e(TAG, "Failed to decode Base64 data URL: ${e.message}")
            null
        }
    }

    /**
     * Extracts rotation angle from EXIF data.
     */
    private fun getExifRotation(inputStream: InputStream?): Int {
        if (inputStream == null) return 0
        return try {
            inputStream.use { stream ->
                val exif = ExifInterface(stream)
                when (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                    ExifInterface.ORIENTATION_ROTATE_90 -> 90
                    ExifInterface.ORIENTATION_ROTATE_180 -> 180
                    ExifInterface.ORIENTATION_ROTATE_270 -> 270
                    else -> 0
                }
            }
        } catch (e: Throwable) {
            0
        }
    }
}

package com.example.ui.components

import com.example.util.tr
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest

private val photoRatioCache = java.util.concurrent.ConcurrentHashMap<String, Float>()

private fun photoUrlRatio(url: String): Float? =
    Regex("[?&]r=([0-9]+\\.?[0-9]*)").find(url)?.groupValues?.get(1)?.toFloatOrNull()?.takeIf { it > 0.1f && it < 10f }
        ?: photoRatioCache[url]

/**
 * Photos in the feed, shaped like X.
 * - 1 photo: one rounded frame as wide as the card, always filled by the photo (roughly square up to 3:2). The real shape comes from the address (?r=).
 * - 2 to 5+ photos: one tidy rounded collage with thin even gaps; the layout follows the shape of the first photo.
 */
@Composable
fun AdaptiveMediaCollage(
    photos: List<String>,
    modifier: Modifier = Modifier,
    onPhotoClick: (Int) -> Unit
) {
    val cleanPhotos = remember(photos) { photos.filter { it.isNotBlank() } }
    val count = cleanPhotos.size
    if (count == 0) return

    if (count == 1) {
        SingleAdaptivePhotoView(url = cleanPhotos[0], onClick = { onPhotoClick(0) })
        return
    }

    val gap = 3.dp
    val shown = cleanPhotos.take(5)
    val extra = count - shown.size
    val firstRatio = photoUrlRatio(cleanPhotos[0]) ?: 0.8f
    val firstWide = firstRatio > 1.1f
    val bothWide = count == 2 && firstWide && (photoUrlRatio(cleanPhotos[1]) ?: firstRatio) > 1.1f

    val frame = modifier
        .fillMaxWidth()   // collages also run edge to edge, like Facebook

    @Composable
    fun T(i: Int, m: Modifier, overlay: Int = 0) {
        CollageTile(url = shown[i], modifier = m, onClick = { onPhotoClick(i) }, overlay = overlay)
    }

    when (shown.size) {
        2 -> if (bothWide) {
            Column(frame.aspectRatio(1.2f), verticalArrangement = Arrangement.spacedBy(gap)) {
                T(0, Modifier.weight(1f).fillMaxWidth()); T(1, Modifier.weight(1f).fillMaxWidth())
            }
        } else {
            Row(frame.aspectRatio(1.25f), horizontalArrangement = Arrangement.spacedBy(gap)) {
                T(0, Modifier.weight(1f).fillMaxHeight()); T(1, Modifier.weight(1f).fillMaxHeight())
            }
        }
        3 -> if (firstWide) {
            Column(frame.aspectRatio(1.0f), verticalArrangement = Arrangement.spacedBy(gap)) {
                T(0, Modifier.weight(1.3f).fillMaxWidth())
                Row(Modifier.weight(1f).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                    T(1, Modifier.weight(1f).fillMaxHeight()); T(2, Modifier.weight(1f).fillMaxHeight())
                }
            }
        } else {
            Row(frame.aspectRatio(1.15f), horizontalArrangement = Arrangement.spacedBy(gap)) {
                T(0, Modifier.weight(1.35f).fillMaxHeight())
                Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(gap)) {
                    T(1, Modifier.weight(1f).fillMaxWidth()); T(2, Modifier.weight(1f).fillMaxWidth())
                }
            }
        }
        4 -> Column(frame.aspectRatio(1.0f), verticalArrangement = Arrangement.spacedBy(gap)) {
            Row(Modifier.weight(1f).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                T(0, Modifier.weight(1f).fillMaxHeight()); T(1, Modifier.weight(1f).fillMaxHeight())
            }
            Row(Modifier.weight(1f).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                T(2, Modifier.weight(1f).fillMaxHeight()); T(3, Modifier.weight(1f).fillMaxHeight())
            }
        }
        else -> Column(frame.aspectRatio(1.0f), verticalArrangement = Arrangement.spacedBy(gap)) {
            Row(Modifier.weight(1.15f).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                T(0, Modifier.weight(1f).fillMaxHeight()); T(1, Modifier.weight(1f).fillMaxHeight())
            }
            Row(Modifier.weight(1f).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                T(2, Modifier.weight(1f).fillMaxHeight()); T(3, Modifier.weight(1f).fillMaxHeight())
                T(4, Modifier.weight(1f).fillMaxHeight(), overlay = extra)
            }
        }
    }
}

/** Result of decoding a post image off the main thread. */
class DecodedMedia(val model: Any, val ratio: Float?)

private val decodedBitmapCache = object : android.util.LruCache<String, android.graphics.Bitmap>(48 * 1024 * 1024) {
    override fun sizeOf(key: String, value: android.graphics.Bitmap): Int = value.byteCount
}
private val decodedRatioCache = java.util.concurrent.ConcurrentHashMap<String, Float>()

private fun isInlineImage(clean: String) =
    clean.startsWith("data:image") || (!clean.startsWith("http") && clean.length > 100)

/**
 * Decodes inline (base64) images on a background thread, down-sampled to [maxSide],
 * and keeps them in a memory cache. Remote URLs are returned instantly (Coil loads them).
 * Returns null only while a base64 image is still being decoded.
 */
@Composable
fun rememberDecodedMedia(url: String, maxSide: Int = 1080): DecodedMedia? {
    val clean = remember(url) { url.trim() }
    if (!isInlineImage(clean)) return remember(clean) { DecodedMedia(url, null) }
    val key = remember(clean, maxSide) { "${clean.length}:${clean.hashCode()}:$maxSide" }
    val state = produceState<DecodedMedia?>(
        initialValue = decodedBitmapCache.get(key)?.takeIf { !it.isRecycled }?.let { DecodedMedia(it, decodedRatioCache[key]) },
        key
    ) {
        if (value != null) return@produceState
        value = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
            try {
                val b64 = if (clean.contains(",")) clean.substringAfter(",") else clean
                val bytes = Base64.decode(b64, Base64.DEFAULT)
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                var sample = 1
                while (bounds.outWidth / (sample * 2) >= maxSide && bounds.outHeight / (sample * 2) >= maxSide) sample *= 2
                val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
                if (bmp == null) DecodedMedia(url, null) else {
                    val ratio = if (bounds.outWidth > 0 && bounds.outHeight > 0) bounds.outWidth.toFloat() / bounds.outHeight else null
                    decodedBitmapCache.put(key, bmp)
                    if (ratio != null) decodedRatioCache[key] = ratio
                    DecodedMedia(bmp, ratio)
                }
            } catch (e: Throwable) { DecodedMedia(url, null) }
        }
    }
    return state.value
}

/**
 * One photo, X style: a rounded frame that is as wide as the card and always FILLED by the photo (no bars, no empty space).
 * The frame follows the photo's own shape, from 3:4 (tall) up to 1.91:1 (wide); only an extreme photo is trimmed a little at the edges.
 * Tap the photo to see it whole.
 */
@Composable
private fun SingleAdaptivePhotoView(url: String, onClick: () -> Unit) {
    val context = LocalContext.current
    val decoded = rememberDecodedMedia(url, 1280)
    var learned by remember(url) { mutableStateOf<Float?>(null) }
    val real = photoUrlRatio(url) ?: learned ?: decoded?.ratio ?: 0.8f
    val frameRatio = real.coerceIn(0.5625f, 1.91f)
    val isPortrait = real < 0.78f   // 4:5 (0.8) photos, like Facebook, still run edge to edge; only really tall ones get the narrow frame

    // Exactly like a video: a tall photo is a narrow rounded frame (max height 440dp, width follows its shape, at the start);
    // every other photo (square / a bit wide / wide) runs edge to edge across the screen, as wide as its own shape.
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val sizeModifier = if (isPortrait) {
            val h = minOf(440.dp, (maxWidth - 24.dp) / frameRatio).coerceAtLeast(1.dp)
            Modifier
                .padding(start = 12.dp)
                .size(width = h * frameRatio, height = h)
                .clip(RoundedCornerShape(16.dp))
        } else {
            Modifier
                .fillMaxWidth()
                .aspectRatio(frameRatio)
        }
        Box(
            modifier = sizeModifier
                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                .clickable(onClick = onClick)
        ) {
        AsyncImage(
            model = ImageRequest.Builder(context).data(decoded?.model).crossfade(true).build(),
            contentDescription = tr("Post image"),
            contentScale = ContentScale.Crop,
            onSuccess = { r ->
                val w = r.result.drawable.intrinsicWidth
                val h = r.result.drawable.intrinsicHeight
                if (w > 0 && h > 0) {
                    val nr = w.toFloat() / h
                    photoRatioCache[url] = nr
                    learned = nr
                }
            },
            modifier = Modifier.fillMaxSize()
        )
        }
    }
}

/** Single tile inside the collage (cropped to fill). */
@Composable
private fun CollageTile(
    url: String,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
    overlay: Int = 0
) {
    val context = LocalContext.current
    val imageModel = rememberDecodedMedia(url, 800)?.model

    Box(modifier = modifier.background(MaterialTheme.colorScheme.surfaceVariant).clickable(onClick = onClick)) {
        AsyncImage(
            model = ImageRequest.Builder(context).data(imageModel).crossfade(true).build(),
            contentDescription = tr("Post media item"),
            contentScale = ContentScale.Crop,
            onSuccess = { r ->
                val w = r.result.drawable.intrinsicWidth
                val h = r.result.drawable.intrinsicHeight
                if (w > 0 && h > 0) photoRatioCache[url] = w.toFloat() / h
            },
            modifier = Modifier.fillMaxSize()
        )
        if (overlay > 0) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.55f)), contentAlignment = Alignment.Center) {
                Text("+$overlay", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
            }
        }
    }
}

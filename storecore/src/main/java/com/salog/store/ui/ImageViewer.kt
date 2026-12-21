package com.salog.store.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.salog.store.T
import kotlinx.coroutines.launch

/**
 * THE PICTURES, FULL SCREEN - opened by tapping a product's picture. Each picture whole (not cut to a square), on black:
 * two fingers to zoom in and out, a double tap to zoom on that spot (and again to go back), a finger to move about
 * while zoomed, a swipe to the next picture when not (or at the picture's edge), small pictures below to jump to one,
 * and the phone's back button or the cross to close. A buyer of goods by the carton looks closely: the stitching,
 * the label, the sizes printed on the box.
 */
@Composable
fun ImageViewer(images: List<String>, start: Int, onClose: () -> Unit) {
    if (images.isEmpty()) return
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val pager = rememberPagerState(initialPage = start.coerceIn(0, images.size - 1), pageCount = { images.size })
        val scope = rememberCoroutineScope()
        var chrome by remember { mutableStateOf(true) }   // the cross, the count and the small pictures: a single tap hides and shows them
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            HorizontalPager(state = pager, modifier = Modifier.fillMaxSize(), beyondViewportPageCount = 1) { i ->
                ZoomableImage(images[i], current = pager.settledPage == i, onTap = { chrome = !chrome })
            }
            if (chrome) {
                Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.clip(CircleShape).background(Color(0x66000000)).clickable(onClick = onClose).padding(12.dp)) {
                        Icon(Icons.Filled.Close, T.t("Close", "Rufe"), tint = Color.White, modifier = Modifier.size(24.dp))
                    }
                    Spacer(Modifier.weight(1f))
                    if (images.size > 1) Text("${pager.currentPage + 1}/${images.size}", color = Color.White, style = MaterialTheme.typography.titleSmall,
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(Color(0x66000000)).padding(horizontal = 12.dp, vertical = 6.dp))
                }
                if (images.size > 1) {
                    val strip = rememberLazyListState()
                    LaunchedEffect(pager.currentPage) { strip.animateScrollToItem((pager.currentPage - 2).coerceAtLeast(0)) }
                    Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0x66000000)).navigationBarsPadding().padding(vertical = 10.dp)) {
                        LazyRow(state = strip, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth(),
                            contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp)) {
                            itemsIndexed(images) { i, url ->
                                val on = i == pager.currentPage
                                AsyncImage(model = url, contentDescription = T.t("Picture ${i + 1}", "Hoto na ${i + 1}"), contentScale = ContentScale.Crop,
                                    modifier = Modifier.size(56.dp).clip(RoundedCornerShape(8.dp))
                                        .border(if (on) 2.dp else 0.dp, if (on) Color.White else Color.Transparent, RoundedCornerShape(8.dp))
                                        .graphicsLayer { alpha = if (on) 1f else 0.6f }
                                        .clickable { scope.launch { pager.animateScrollToPage(i) } })
                            }
                        }
                    }
                }
            }
        }
    }
}

/** One picture that zooms (1× to 5×) and moves while zoomed; it gives the swipe to the pager when it is not zoomed or is at its edge. */
@Composable
private fun ZoomableImage(url: String, current: Boolean, onTap: () -> Unit) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    var size by remember { mutableStateOf(IntSize.Zero) }
    // back to whole when another picture is swiped to
    LaunchedEffect(current) { if (!current) { scale = 1f; offset = Offset.Zero } }
    fun bounded(o: Offset, s: Float): Offset {
        val maxX = size.width * (s - 1f) / 2f; val maxY = size.height * (s - 1f) / 2f
        return Offset(o.x.coerceIn(-maxX, maxX), o.y.coerceIn(-maxY, maxY))
    }
    Box(Modifier.fillMaxSize().onSizeChanged { size = it }
        .pointerInput(url) {
            detectTapGestures(onTap = { onTap() }, onDoubleTap = { at ->
                if (scale > 1.05f) { scale = 1f; offset = Offset.Zero }
                else {
                    // zoom on the spot tapped: it stays under the finger
                    val s = 2.5f
                    val centre = Offset(size.width / 2f, size.height / 2f)
                    scale = s; offset = bounded((centre - at) * (s - 1f), s)
                }
            })
        }
        .pointerInput(url) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                do {
                    val event = awaitPointerEvent()
                    val fingers = event.changes.count { it.pressed }
                    if (fingers > 1 || scale > 1.01f) {
                        val zoom = event.calculateZoom()
                        val pan = event.calculatePan()
                        val s = (scale * zoom).coerceIn(1f, 5f)
                        val wanted = offset + pan
                        val next = bounded(wanted, s)
                        // one finger, zoomed, already at the edge in the way it is moving: let the pager have it (next picture)
                        val atEdge = fingers == 1 && zoom == 1f && kotlin.math.abs(pan.x) > kotlin.math.abs(pan.y) && next.x == offset.x
                        if (!atEdge) {
                            scale = s
                            offset = if (s <= 1.01f) Offset.Zero else next
                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                        }
                    }
                } while (event.changes.any { it.pressed })
                if (scale < 1.01f) { scale = 1f; offset = Offset.Zero }
            }
        }, contentAlignment = Alignment.Center) {
        AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Fit,
            modifier = Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y })
    }
}

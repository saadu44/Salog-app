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
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import coil.compose.AsyncImage
import com.salog.store.T
import kotlinx.coroutines.launch

/**
 * THE PICTURES, FULL SCREEN - opened by tapping a product's picture. Each picture whole (not cut to a square), on black:
 * two fingers to zoom in and out, a double tap to zoom on that spot (and again to go back), a finger to move about
 * while zoomed, a swipe to the next picture when not (or at the picture's edge), small pictures below to jump to one,
 * and the phone's back button or the cross to close. A buyer of goods by the carton looks closely: the stitching,
 * the label, the sizes printed on the box.
 *
 * It covers the whole screen, the phone's bars hidden, as a phone's own gallery does: drawn over the app's own window
 * (Overlay.kt), which reaches every edge on every phone. Until 22 December 2026 it was a dialog, whose window fell
 * short of the edges on a buyer's phone - a grey strip above the picture, the small pictures under the phone's
 * buttons. A dialog is now only what it falls back to where there is no layer to draw on.
 */
@Composable
fun ImageViewer(images: List<String>, start: Int, onClose: () -> Unit) {
    if (images.isEmpty()) return
    WholeScreen(onClose) { Pictures(images, start, onClose) }
}

/**
 * WHAT MUST COVER THE WHOLE SCREEN, the phone's bars hidden while it is open - pictures, a video (the shop's pictures
 * above; Salog's own pictures and videos too). Drawn over the app's own window (Overlay.kt), which reaches every edge
 * on every phone. Where there is no such layer - or where it is opened from inside a window of its own, a dialog or a
 * sheet, above which nothing drawn in the app's window could be seen - it is a dialog made as whole as a dialog can
 * be (DialogWholeScreen below). The phone's back button closes it, as [onClose] does.
 *
 * [content] fills the screen, on whatever it draws for itself; it keeps what must be touched clear of the camera's
 * notch and of the bars' places with WindowInsets.safeDrawing (the bars themselves are hidden, so statusBars is 0).
 */
@Composable
fun WholeScreen(onClose: () -> Unit, content: @Composable () -> Unit) {
    val shown = Overlay {
        BarsHidden()
        BackHandler(onBack = onClose)
        content()
    }
    if (!shown) Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        DialogWholeScreen()
        content()
    }
}

/** The pictures themselves, the cross, the count and the small pictures below. */
@Composable
private fun Pictures(images: List<String>, start: Int, onClose: () -> Unit) {
    val pager = rememberPagerState(initialPage = start.coerceIn(0, images.size - 1), pageCount = { images.size })
    val scope = rememberCoroutineScope()
    var chrome by remember { mutableStateOf(true) }   // the cross, the count and the small pictures: a single tap hides and shows them
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        HorizontalPager(state = pager, modifier = Modifier.fillMaxSize(), beyondViewportPageCount = 1) { i ->
            ZoomableImage(images[i], current = pager.settledPage == i, onTap = { chrome = !chrome })
        }
        if (chrome) {
            Row(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)).padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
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
                Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0x66000000)).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)).padding(vertical = 10.dp)) {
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

/**
 * The phone's own bars (the clock's strip, the buttons) hidden while the pictures are looked at - a swipe from the
 * edge shows them for a moment - and shown again when they close.
 */
@Composable
private fun BarsHidden() {
    val view = LocalView.current
    DisposableEffect(view) {
        val window = view.context.activityWindow()
        val bars = window?.let { WindowCompat.getInsetsController(it, view) }
        try {
            bars?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars?.hide(WindowInsetsCompat.Type.systemBars())
        } catch (e: Exception) { /* a phone that will not: the pictures are still shown, under its bars */ }
        onDispose { try { bars?.show(WindowInsetsCompat.Type.systemBars()) } catch (e: Exception) { } }
    }
}

private fun android.content.Context.activityWindow(): android.view.Window? {
    var c: android.content.Context? = this
    while (c is android.content.ContextWrapper) {
        if (c is android.app.Activity) return c.window
        c = c.baseContext
    }
    return null
}

/**
 * Only where there is no layer to draw on (no OverlayHost): the dialog made as whole as a dialog can be. Compose
 * gives a dialog's window the size of its content, at most the screen size Android reports - which, before Android 15,
 * leaves out the bars - so it cannot be made larger; instead, what is behind it is darkened to black (not left
 * showing), it is not kept off the bars or the camera's notch, and the bars are hidden (for this window only: they
 * come back by themselves when it closes).
 */
@Composable
private fun DialogWholeScreen() {
    val view = LocalView.current
    DisposableEffect(view) {
        val window = ((view as? DialogWindowProvider) ?: (view.parent as? DialogWindowProvider))?.window
        if (window != null) {
            try {
                window.addFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                window.setDimAmount(1f)
                window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(android.graphics.Color.BLACK))
                WindowCompat.setDecorFitsSystemWindows(window, false)
                val a = window.attributes
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    a.fitInsetsTypes = 0; a.fitInsetsSides = 0
                    a.layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                } else if (android.os.Build.VERSION.SDK_INT >= 28) {
                    a.layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
                a.gravity = android.view.Gravity.CENTER
                window.attributes = a
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    hide(WindowInsetsCompat.Type.systemBars())
                }
            } catch (e: Exception) { /* a phone that will not: the pictures are still shown, in the dialog as it was */ }
        }
        onDispose { }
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

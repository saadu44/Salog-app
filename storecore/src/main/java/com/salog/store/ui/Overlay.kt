package com.salog.store.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics

/**
 * A LAYER OVER THE WHOLE SCREEN, in the app's own window: for what must cover everything - the pictures full screen,
 * the list of the world's countries.
 *
 * Not a dialog. A dialog is a window of its own, and two things made such windows fall short of the screen's edges
 * (22 December 2026, on a buyer's phone): Compose sizes a dialog's window from the screen size Android reports, which
 * before Android 15 leaves the phone's bars out; and some phones (Tecno, Infinix) lay a dialog's window under their
 * navigation buttons without saying how tall those are. The app's own window is drawn edge to edge on every phone and
 * is told where its bars are, so what is drawn here reaches every edge and keeps clear of them as the rest of the app
 * does.
 *
 * OverlayHost goes once at the root of an app's screens (StoreActivity; Salog's MainActivity). Overlay { } anywhere
 * below it shows its content over all of them while it is itself in the composition - as a dialog would be - and the
 * content is gone when it leaves. What is under it stays as it was, unread by the phone's screen reader meanwhile.
 *
 * Only from the app's own window: a dialog or a bottom sheet is a window of its own, ABOVE the app's - what the layer
 * drew for a call made inside one would be hidden under it. There Overlay answers false (as with no host), and the
 * caller shows its content as a dialog of its own, which opens above the one it was called from.
 */
class OverlayLayer internal constructor(internal val view: android.view.View) {
    internal var content: (@Composable () -> Unit)? by mutableStateOf<(@Composable () -> Unit)?>(null)
}

val LocalOverlay = staticCompositionLocalOf<OverlayLayer?> { null }

@Composable
fun OverlayHost(content: @Composable () -> Unit) {
    val view = LocalView.current   // the app's own window: Overlay is drawn here, for calls made from here
    val layer = remember(view) { OverlayLayer(view) }
    CompositionLocalProvider(LocalOverlay provides layer) {
        Box(Modifier.fillMaxSize()) {
            val over = layer.content
            Box(if (over != null) Modifier.fillMaxSize().clearAndSetSemantics { } else Modifier.fillMaxSize()) { content() }
            if (over != null) Box(Modifier.fillMaxSize()) { over() }
        }
    }
}

/**
 * Shows [content] over the whole screen for as long as this call is in the composition. Answers false when there is
 * no OverlayHost above it, or when it is called from inside another window (a dialog, a sheet - see above): the
 * caller then shows it another way.
 */
@Composable
fun Overlay(content: @Composable () -> Unit): Boolean {
    val layer = LocalOverlay.current ?: return false
    if (LocalView.current !== layer.view) return false
    val latest by rememberUpdatedState(content)
    DisposableEffect(layer) {
        val mine: @Composable () -> Unit = { latest() }
        layer.content = mine
        onDispose { if (layer.content === mine) layer.content = null }
    }
    return true
}

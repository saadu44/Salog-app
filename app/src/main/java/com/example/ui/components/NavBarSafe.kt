package com.example.ui.components

import android.content.Context
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp

/**
 * Some phones (e.g. Tecno / Infinix) draw a full-screen window UNDER their three navigation buttons and do not tell
 * the app how tall those buttons are, so a bottom button ends up hidden behind them.
 *
 * Use on the OUTER container of a full-screen dialog: it returns the space to leave at the bottom.
 *  - the phone reports the navigation bar  -> that height;
 *  - it reports nothing but the window really reaches the bottom edge of the screen and the phone uses the
 *    three-button bar -> the bar's standard height (read from Android itself);
 *  - keyboard open, gesture navigation, or the window already ends above the bar -> 0.
 */
@Composable
fun rememberNavBarSafeBottom(onlyWhenUnreported: Boolean = false): Pair<Modifier, androidx.compose.ui.unit.Dp> {
    val context = LocalContext.current
    val density = LocalDensity.current
    var bottomOnScreenPx by remember { mutableStateOf(0) }
    val navInsetPx = WindowInsets.navigationBars.getBottom(density)
    val imePx = WindowInsets.ime.getBottom(density)

    val measure = Modifier.onGloballyPositioned { c ->
        bottomOnScreenPx = (c.positionOnScreen().y + c.size.height).toInt()
    }

    val extraPx = when {
        imePx > 0 -> 0
        navInsetPx > 0 -> if (onlyWhenUnreported) 0 else navInsetPx   // sheets already pad for a reported bar
        else -> {
            val bar = standardNavBarHeightPx(context)
            val screenH = realScreenHeightPx(context)
            if (bar > 0 && screenH > 0 && bottomOnScreenPx >= screenH - 2) bar else 0
        }
    }
    return measure to with(density) { extraPx.toDp() }
}

/** Height of the three-button navigation bar from Android's own resources; 0 when the phone uses gestures. */
private fun standardNavBarHeightPx(context: Context): Int {
    val res = context.resources
    val modeId = res.getIdentifier("config_navBarInteractionMode", "integer", "android")
    val mode = if (modeId > 0) runCatching { res.getInteger(modeId) }.getOrDefault(0) else 0
    if (mode == 2) return 0   // gesture navigation
    val id = res.getIdentifier("navigation_bar_height", "dimen", "android")
    return if (id > 0) res.getDimensionPixelSize(id) else 0
}

@Suppress("DEPRECATION")
private fun realScreenHeightPx(context: Context): Int {
    val wm = context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager ?: return 0
    val dm = DisplayMetrics()
    wm.defaultDisplay.getRealMetrics(dm)
    return dm.heightPixels
}

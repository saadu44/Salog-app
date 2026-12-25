package com.example.ui.theme

import android.content.Context
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Light or dark, as the person chose it in Settings (25 Dec 2026): always light, always dark, or as the phone is set.
 * Kept on this phone. Light until something else is chosen - the app has always been light.
 */
object SalogLook {
    const val LIGHT = "light"
    const val DARK = "dark"
    const val PHONE = "phone"
    private const val PREFS = "salog_look"

    var mode by mutableStateOf(LIGHT)
        private set

    fun load(context: Context) {
        mode = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("mode", LIGHT)
            ?.takeIf { it == LIGHT || it == DARK || it == PHONE } ?: LIGHT
    }

    fun choose(context: Context, chosen: String) {
        if (chosen != LIGHT && chosen != DARK && chosen != PHONE) return
        mode = chosen
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("mode", chosen).apply()
    }

    /** Whether the app is dark right now. */
    @Composable
    fun dark(): Boolean = when (mode) {
        DARK -> true
        PHONE -> isSystemInDarkTheme()
        else -> false
    }

    /** The choice, in words. */
    fun label(m: String = mode): String = when (m) {
        DARK -> "Dark"
        PHONE -> "Same as the phone"
        else -> "Light"
    }
}

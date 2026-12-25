package com.example.ui.theme

import android.app.Activity
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat

// The same two schemes as Salog Store's (25 Dec 2026), written out here as literal colours: they are made once, when this
// file is first read, so they must not depend on the light/dark choice of that moment.
//
// By day: the page a quiet grey and what sits on it white - cards stand out with no line drawn round each; near-black words;
// the royal purple for the brand, what is selected and the main thing to press; its soft lavender behind an icon or a label.
private val SalogLightColorScheme = lightColorScheme(
    primary = Color(0xFF6D28D9), onPrimary = Color.White,
    primaryContainer = Color(0xFFEDE9FE), onPrimaryContainer = Color(0xFF4C1D95),
    secondary = Color(0xFF657786), onSecondary = Color.White,
    secondaryContainer = Color(0xFFEDE9FE), onSecondaryContainer = Color(0xFF4C1D95),
    tertiary = Color(0xFF16A34A), onTertiary = Color.White,
    tertiaryContainer = Color(0xFFDCFCE7), onTertiaryContainer = Color(0xFF14532D),
    background = Color(0xFFF4F5F7), onBackground = Color(0xFF14171A),
    surface = Color.White, onSurface = Color(0xFF14171A),
    surfaceVariant = Color(0xFFF3F4F6), onSurfaceVariant = Color(0xFF657786),
    outline = Color(0xFFD1D5DB), outlineVariant = Color(0xFFE5E7EB),
    error = Color(0xFFDC2626), onError = Color.White,
    errorContainer = Color(0xFFFEE2E2), onErrorContainer = Color(0xFF991B1B),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color.White, surfaceContainer = Color(0xFFF9FAFB),
    surfaceContainerHigh = Color.White, surfaceContainerHighest = Color(0xFFF3F4F6),
)

// At night: near-black page, dark grey cards, a lighter purple that reads on the dark, a deep purple behind icons.
private val SalogDarkColorScheme = darkColorScheme(
    primary = Color(0xFF8B5CF6), onPrimary = Color.White,
    primaryContainer = Color(0xFF2E1F5E), onPrimaryContainer = Color(0xFFEDE9FE),
    secondary = Color(0xFF9CA3AF), onSecondary = Color.Black,
    secondaryContainer = Color(0xFF2E1F5E), onSecondaryContainer = Color(0xFFEDE9FE),
    tertiary = Color(0xFF4ADE80), onTertiary = Color.Black,
    tertiaryContainer = Color(0xFF14532D), onTertiaryContainer = Color(0xFFDCFCE7),
    background = Color(0xFF0A0A0A), onBackground = Color(0xFFF8FAFC),
    surface = Color(0xFF161616), onSurface = Color(0xFFF8FAFC),
    surfaceVariant = Color(0xFF1F1F1F), onSurfaceVariant = Color(0xFFCBD5E1),
    outline = Color(0xFF3A3A3A), outlineVariant = Color(0xFF2A2A2A),
    error = Color(0xFFF87171), onError = Color.Black,
    errorContainer = Color(0xFF451A1A), onErrorContainer = Color(0xFFFECACA),
    surfaceContainerLowest = Color(0xFF0A0A0A), surfaceContainerLow = Color(0xFF0A0A0A), surfaceContainer = Color(0xFF141414),
    surfaceContainerHigh = Color(0xFF141414), surfaceContainerHighest = Color(0xFF1F1F1F),
)

// The corners, as the Store's: fields, menus and small notes 12dp; small parts 10dp; cards 16dp; sheets 20dp - one family,
// so a field, a card and a button sit together as one thing.
private val SalogShapes = Shapes(
    extraSmall = RoundedCornerShape(12.dp), small = RoundedCornerShape(10.dp), medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(20.dp), extraLarge = RoundedCornerShape(28.dp)
)

@Composable
fun SalogTheme(
    darkTheme: Boolean = false,
    content: @Composable () -> Unit
) {
    // Before anything below reads a colour: ColorTheme follows this (see SalogPalette)
    if (SalogPalette.dark != darkTheme) SalogPalette.dark = darkTheme
    val colorScheme = if (darkTheme) SalogDarkColorScheme else SalogLightColorScheme
    val view = LocalView.current

    if (!view.isInEditMode) {
        SideEffect {
            try {
                var ctx: android.content.Context? = view.context
                while (ctx is android.content.ContextWrapper && ctx !is Activity) ctx = ctx.baseContext
                val window = (ctx as? Activity)?.window ?: return@SideEffect
                val barColor = (if (darkTheme) ColorTheme.darkSurface else Color.White).toArgb()
                window.statusBarColor = barColor
                window.navigationBarColor = barColor
                val insetsController = WindowCompat.getInsetsController(window, view)
                insetsController.isAppearanceLightStatusBars = !darkTheme
                insetsController.isAppearanceLightNavigationBars = !darkTheme
            } catch (_: Throwable) {}
        }
    }

    MaterialTheme(
        colorScheme = colorScheme,
        typography = Typography,
        shapes = SalogShapes,
        content = content
    )
}

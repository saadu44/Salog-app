package com.example.ui.theme

import android.app.Activity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat

// Light scheme: white surfaces, near-black text, royal purple for primary actions only
private val SalogLightColorScheme = lightColorScheme(
    primary = ColorTheme.brand,
    onPrimary = Color.White,
    primaryContainer = ColorTheme.surfaceVariant,
    onPrimaryContainer = ColorTheme.textPrimary,
    secondary = ColorTheme.accentGold,
    onSecondary = ColorTheme.onAccentGold,
    secondaryContainer = ColorTheme.accentGoldBg,
    onSecondaryContainer = ColorTheme.accentGoldDark,
    tertiary = ColorTheme.info,
    onTertiary = Color.White,
    background = ColorTheme.background,
    onBackground = ColorTheme.textPrimary,
    surface = ColorTheme.surface,
    onSurface = ColorTheme.textPrimary,
    surfaceVariant = ColorTheme.surfaceVariant,
    onSurfaceVariant = ColorTheme.textSecondary,
    outline = ColorTheme.border,
    outlineVariant = ColorTheme.borderSubtle,
    error = ColorTheme.error,
    onError = Color.White
)

// Deep Violet / Obsidian Dark Color Scheme (Optional User Toggle)
private val SalogDarkColorScheme = darkColorScheme(
    primary = Color(0xFF8B5CF6),
    onPrimary = Color.White,
    primaryContainer = Color(0xFF1F2937),
    onPrimaryContainer = Color(0xFFF3F4F6),
    secondary = ColorTheme.accentGoldLight,
    onSecondary = Color.Black,
    secondaryContainer = Color(0xFF1F2937),
    onSecondaryContainer = ColorTheme.accentGoldLight,
    tertiary = Color(0xFF38BDF8),
    onTertiary = Color.Black,
    background = ColorTheme.darkBackground,
    onBackground = ColorTheme.darkTextPrimary,
    surface = ColorTheme.darkSurface,
    onSurface = ColorTheme.darkTextPrimary,
    surfaceVariant = ColorTheme.darkSurfaceVariant,
    onSurfaceVariant = ColorTheme.darkTextSecondary,
    outline = ColorTheme.darkBorder,
    outlineVariant = Color(0xFF1F1F1F),
    error = Color(0xFFF87171),
    onError = Color.White
)

@Composable
fun SalogTheme(
    darkTheme: Boolean = false, // Default is Light Mode per requirements
    content: @Composable () -> Unit
) {
    val colorScheme = if (darkTheme) SalogDarkColorScheme else SalogLightColorScheme
    val view = LocalView.current

    if (!view.isInEditMode) {
        SideEffect {
            try {
                var ctx: android.content.Context? = view.context
                while (ctx is android.content.ContextWrapper && ctx !is Activity) ctx = ctx.baseContext
                val window = (ctx as? Activity)?.window ?: return@SideEffect
                val barColor = (if (darkTheme) ColorTheme.darkSurface else ColorTheme.surface).toArgb()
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
        content = content
    )
}

package com.example.ui.theme

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color

/**
 * Salog design tokens: ONE restrained palette used everywhere.
 * White surfaces, near-black text, neutral gray secondary text, hairline borders,
 * and a single mature royal purple (brand) used sparingly for primary actions,
 * selected navigation and focus states. Status colors (success/error/warning/info)
 * are used only when they carry meaning.
 */
@Immutable
object ColorTheme {
    // -------------------------------------------------------------
    // 1. Salog Brand Purple Identity
    // -------------------------------------------------------------
    // Minimalist / clean palette: near-black accent on white, neutral grays.
    val brand = Color(0xFF6D28D9)            // Royal purple: THE brand color (primary actions, selected tab, focus)
    val primary = brand                      // Primary action fill (buttons, FAB)
    val accent = Color(0xFF14171A)           // Near-black: icons / emphasis text (neutral, not colored)
    val primaryDark = Color(0xFF5B21B6)      // Pressed / darker brand
    val primaryLight = Color(0xFF9CA3AF)     // Neutral gray: secondary icons / hints
    val primaryTint = Color(0xFFF3F4F6)      // Neutral light gray: chip / container background
    val primaryUltraLight = Color(0xFFF9FAFB)// Very light neutral wash
    val onPrimary = Color(0xFFFFFFFF)        // White ON the brand fill
    val onPrimaryContainer = Color(0xFF14171A)

    // -------------------------------------------------------------
    // 2. High-Contrast Text Colors (Slate scale for razor-sharp readability)
    // -------------------------------------------------------------
    val textPrimary = Color(0xFF14171A)      // Near-black: headings, names, body
    val textSecondary = Color(0xFF657786)    // Neutral gray: secondary info
    val textMuted = Color(0xFF657786)        // Neutral gray: timestamps, hints
    val textOnDark = Color(0xFFFFFFFF)       // Pure white for video/media overlays

    // -------------------------------------------------------------
    // 3. Clean Surfaces & Backgrounds
    // -------------------------------------------------------------
    val background = Color(0xFFFFFFFF)       // Warm light-gray canvas (cards stand out like Facebook)
    val backgroundSubtle = Color(0xFFFFFFFF) // Warm light-gray canvas
    val surface = Color(0xFFFFFFFF)          // Near-white card surfaces
    val surfaceElevated = Color(0xFFFFFFFF)  // Elevated card surface
    val surfaceVariant = Color(0xFFF3F4F6)   // Neutral light gray: container / pill

    // -------------------------------------------------------------
    // 4. Modern Crisp Borders & Outlines
    // -------------------------------------------------------------
    val border = Color(0xFFE5E7EB)           // Hairline border / divider
    val borderSubtle = Color(0xFFE5E7EB)     // Divider
    val borderStrong = Color(0xFFD1D5DB)     // Stronger border

    // -------------------------------------------------------------
    // 5. Escrow Commerce Colors
    // -------------------------------------------------------------
    val accentGold = Color(0xFF657786)           // Neutral gray
    val accentGoldLight = Color(0xFF9CA3AF)      // Light neutral gray
    val accentGoldBg = Color(0xFFF3F4F6)         // Light neutral gray
    val accentGoldDark = Color(0xFF14171A)       // Near-black
    val onAccentGold = Color(0xFFFFFFFF)

    // -------------------------------------------------------------
    // 6. Status & Functional Accents
    // -------------------------------------------------------------
    val success = Color(0xFF16A34A)          // Emerald 600: Escrow released / confirmed
    val successBg = Color(0xFFDCFCE7)        // Emerald 100: Soft green badge bg
    val successText = Color(0xFF14532D)      // Emerald 900: High-contrast green text

    val error = Color(0xFFDC2626)            // Red 600: Alerts, cancellations, disputes
    val errorBg = Color(0xFFFEE2E2)          // Red 100: Soft red badge bg
    val errorText = Color(0xFF991B1B)        // Red 900: High-contrast red text

    val warning = Color(0xFFD97706)          // Amber 600: Warnings, pending state
    val warningBg = Color(0xFFFEF3C7)        // Amber 100: Soft amber badge bg
    val warningText = Color(0xFF78350F)      // Amber 900: High-contrast amber text

    val info = Color(0xFF0284C7)             // Sky 600: Verified checkmark / Live indicator
    val infoBg = Color(0xFFE0F2FE)           // Sky 100: Soft sky badge bg
    val infoText = Color(0xFF075985)         // Sky 900: High-contrast blue text

    val heart = Color(0xFFE11D48)            // Rose 600: Like heart / engagement
    val heartBg = Color(0xFFFFE4E6)          // Rose 100: Soft rose badge bg

    // -------------------------------------------------------------
    // 7. Dark Mode Palette (for optional theme toggle)
    // -------------------------------------------------------------
    val darkBackground = Color(0xFF0A0A0A)   // Near-black canvas
    val darkSurface = Color(0xFF141414)      // Elevated card surface
    val darkSurfaceVariant = Color(0xFF1F1F1F)// Input / chip background
    val darkBorder = Color(0xFF2A2A2A)       // Dark stroke border
    val darkTextPrimary = Color(0xFFF8FAFC)  // Slate 50
    val darkTextSecondary = Color(0xFFCBD5E1)// Slate 300
    val darkTextMuted = Color(0xFF94A3B8)    // Slate 400
}

// =================================================================
// Backward-Compatible Top-Level Aliases
// Ensuring existing code across all modules continues to build cleanly
// =================================================================

// Salog Signature Brand Purples
val SalogPurple = ColorTheme.accent   // NOTE: now neutral near-black (legacy name); use ColorTheme.brand for purple
val SalogPurpleLight = ColorTheme.primaryLight
val SalogPurpleTint = ColorTheme.primaryTint
val SalogPurplePrimary = ColorTheme.accent

// Accent Gold & Escrow
val AccentGold = ColorTheme.accentGold
val AccentGoldLight = ColorTheme.accentGoldLight
val AccentGoldBg = ColorTheme.accentGoldBg
val AccentGoldDark = ColorTheme.accentGoldDark

// Accents
val SalogPink = ColorTheme.heart
val SalogCyan = ColorTheme.info
val SalogGreen = ColorTheme.success
val SalogGreenBg = ColorTheme.successBg
val SalogRed = ColorTheme.error



// Semantic aliases matching default Light Mode
val SalogBackground = ColorTheme.backgroundSubtle
val SalogSurface = ColorTheme.surface
val SalogSurfaceVariant = ColorTheme.surfaceVariant
val SalogSurfaceBorder = ColorTheme.border
val SalogTextPrimary = ColorTheme.textPrimary
val SalogTextSecondary = ColorTheme.textSecondary
val SalogTextMuted = ColorTheme.textMuted

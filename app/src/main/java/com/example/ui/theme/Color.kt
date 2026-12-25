package com.example.ui.theme

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color

/**
 * Light or dark, for every colour below (25 Dec 2026). SalogTheme keeps it in step with the theme it is given; the colours
 * are read inside composables, so each screen redraws in the other set the moment it changes. Before, these colours were
 * fixed light ones, so a dark screen showed black words on black.
 */
object SalogPalette {
    var dark by mutableStateOf(false)
}

private fun pick(light: Color, dark: Color): Color = if (SalogPalette.dark) dark else light

/**
 * Salog's colours - the same family as Salog Store's (25 Dec 2026): a quiet grey page with white cards on it (no line drawn
 * round each), near-black words, grey for what matters less, and one royal purple for the brand, for what is selected and for
 * the main thing to press. The brand's band (purple by day, deep purple at night) runs across the top of the main screens.
 * Green, amber and red appear only where they mean something (paid, waiting, a problem).
 */
object ColorTheme {
    // 1. The brand
    val brand: Color get() = pick(Color(0xFF6D28D9), Color(0xFF8B5CF6))            // THE purple: main buttons, what is selected, links
    val primary: Color get() = brand
    val accent: Color get() = pick(Color(0xFF14171A), Color(0xFFF8FAFC))           // near-black (near-white at night): icons, strong words
    val primaryDark: Color get() = pick(Color(0xFF5B21B6), Color(0xFF7C3AED))       // pressed purple
    val primaryLight: Color get() = pick(Color(0xFF9CA3AF), Color(0xFF6B7280))      // grey: secondary icons, hints
    val primaryTint: Color get() = pick(Color(0xFFF3F4F6), Color(0xFF1F1F1F))       // grey wash: chips, small containers
    val primaryUltraLight: Color get() = pick(Color(0xFFF5F3FF), Color(0xFF1C1530)) // the softest purple: something new / unread
    val onPrimary: Color get() = Color(0xFFFFFFFF)
    val onPrimaryContainer: Color get() = pick(Color(0xFF14171A), Color(0xFFF3F4F6))
    /** The brand's soft colour (as the Store's icon squares): behind an icon or a word in purple. */
    val brandSoft: Color get() = pick(Color(0xFFEDE9FE), Color(0xFF2E1F5E))
    val onBrandSoft: Color get() = pick(Color(0xFF4C1D95), Color(0xFFEDE9FE))

    // 2. The band across the top of the main screens (as the Store's front page)
    val band: Color get() = pick(Color(0xFF6D28D9), Color(0xFF221641))              // at night a deep purple: a lit slab of purple is glare
    val onBand: Color get() = pick(Color(0xFFFFFFFF), Color(0xFFF5F3FF))
    val onBandQuiet: Color get() = pick(Color(0xFFE9DFFF), Color(0xFFC4B5FD))
    val bandField: Color get() = pick(Color(0xFFFFFFFF), Color(0xFF2E2452))         // a search box sitting on the band

    // 3. Words
    val textPrimary: Color get() = pick(Color(0xFF14171A), Color(0xFFF8FAFC))
    val textSecondary: Color get() = pick(Color(0xFF657786), Color(0xFFCBD5E1))
    val textMuted: Color get() = pick(Color(0xFF657786), Color(0xFF94A3B8))
    val textOnDark: Color get() = Color(0xFFFFFFFF)                                 // on a video or a photo

    // 4. The page and what sits on it
    val background: Color get() = pick(Color(0xFFF4F5F7), Color(0xFF0A0A0A))        // the page: a quiet grey
    val backgroundSubtle: Color get() = background
    val surface: Color get() = pick(Color(0xFFFFFFFF), Color(0xFF161616))           // a card on the page
    val surfaceElevated: Color get() = pick(Color(0xFFFFFFFF), Color(0xFF1F1F1F))
    val surfaceVariant: Color get() = pick(Color(0xFFF3F4F6), Color(0xFF1F1F1F))    // a field, a pill

    // 5. Lines
    val border: Color get() = pick(Color(0xFFE5E7EB), Color(0xFF2A2A2A))
    val borderSubtle: Color get() = border
    val borderStrong: Color get() = pick(Color(0xFFD1D5DB), Color(0xFF3A3A3A))

    // 6. Quiet greys (old names, kept for the screens that use them)
    val accentGold: Color get() = pick(Color(0xFF657786), Color(0xFF94A3B8))
    val accentGoldLight: Color get() = pick(Color(0xFF9CA3AF), Color(0xFF6B7280))
    val accentGoldBg: Color get() = pick(Color(0xFFF3F4F6), Color(0xFF1F1F1F))
    val accentGoldDark: Color get() = pick(Color(0xFF14171A), Color(0xFFF3F4F6))
    val onAccentGold: Color get() = Color(0xFFFFFFFF)

    // 7. Colours that mean something
    val success: Color get() = pick(Color(0xFF16A34A), Color(0xFF4ADE80))           // paid, released, done
    val successBg: Color get() = pick(Color(0xFFDCFCE7), Color(0xFF14532D))
    val successText: Color get() = pick(Color(0xFF14532D), Color(0xFFDCFCE7))

    val error: Color get() = pick(Color(0xFFDC2626), Color(0xFFF87171))             // cancelled, disputed, wrong
    val errorBg: Color get() = pick(Color(0xFFFEE2E2), Color(0xFF451A1A))
    val errorText: Color get() = pick(Color(0xFF991B1B), Color(0xFFFECACA))

    val warning: Color get() = pick(Color(0xFFD97706), Color(0xFFFBBF24))           // waiting
    val warningBg: Color get() = pick(Color(0xFFFEF3C7), Color(0xFF422006))
    val warningText: Color get() = pick(Color(0xFF78350F), Color(0xFFFDE68A))

    val info: Color get() = pick(Color(0xFF0284C7), Color(0xFF38BDF8))              // verified, live
    val infoBg: Color get() = pick(Color(0xFFE0F2FE), Color(0xFF0C2A3E))
    val infoText: Color get() = pick(Color(0xFF075985), Color(0xFFBAE6FD))

    val heart: Color get() = pick(Color(0xFFE11D48), Color(0xFFFB7185))             // a like
    val heartBg: Color get() = pick(Color(0xFFFFE4E6), Color(0xFF3F0F1A))

    // 8. The night set itself (the same as the Store's), for the few places that name it
    val darkBackground = Color(0xFF0A0A0A)
    val darkSurface = Color(0xFF161616)
    val darkSurfaceVariant = Color(0xFF1F1F1F)
    val darkBorder = Color(0xFF2A2A2A)
    val darkTextPrimary = Color(0xFFF8FAFC)
    val darkTextSecondary = Color(0xFFCBD5E1)
    val darkTextMuted = Color(0xFF94A3B8)
}

// =================================================================
// The older names, still used across the screens. They follow light and dark like the rest.
// =================================================================

// Near-black (near-white at night), despite the old names: the social screens - the feed, posts, comments, profiles -
// stay in one colour, as the big apps are (the owner, 25 Dec 2026: "social media; not many colours"). Purple is named
// as ColorTheme.brand wherever it is meant.
val SalogPurple: Color get() = ColorTheme.accent
val SalogPurpleLight: Color get() = ColorTheme.primaryLight
val SalogPurpleTint: Color get() = ColorTheme.primaryTint
val SalogPurplePrimary: Color get() = ColorTheme.accent

val AccentGold: Color get() = ColorTheme.accentGold
val AccentGoldLight: Color get() = ColorTheme.accentGoldLight
val AccentGoldBg: Color get() = ColorTheme.accentGoldBg
val AccentGoldDark: Color get() = ColorTheme.accentGoldDark

val SalogPink: Color get() = ColorTheme.heart
val SalogCyan: Color get() = ColorTheme.info
val SalogGreen: Color get() = ColorTheme.success
val SalogGreenBg: Color get() = ColorTheme.successBg
val SalogRed: Color get() = ColorTheme.error

val SalogBackground: Color get() = ColorTheme.backgroundSubtle
val SalogSurface: Color get() = ColorTheme.surface
val SalogSurfaceVariant: Color get() = ColorTheme.surfaceVariant
val SalogSurfaceBorder: Color get() = ColorTheme.border
val SalogTextPrimary: Color get() = ColorTheme.textPrimary
val SalogTextSecondary: Color get() = ColorTheme.textSecondary
val SalogTextMuted: Color get() = ColorTheme.textMuted

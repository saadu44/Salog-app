package com.example.ui.components

import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Dp
import kotlin.math.roundToInt

/**
 * A button's fixed height that makes room for bigger letters (24 Dec 2026).
 *
 * At the phone's normal text size this is exactly `height(height)`, so nothing changes in how the app looks. When the
 * person has chosen bigger letters in the phone's settings, the height grows in step with them and, if the words still
 * need more room (a label that wraps onto a second line), it grows further - before, the fixed height cut the words in
 * half ("Edit Profile" showed as "Edit").
 */
fun Modifier.textHeight(height: Dp): Modifier = this.layout { measurable, constraints ->
    val base = height.roundToPx()
    if (fontScale <= 1f) {
        val h = base.coerceIn(constraints.minHeight, constraints.maxHeight)
        val placeable = measurable.measure(constraints.copy(minHeight = h, maxHeight = h))
        layout(placeable.width, h) { placeable.place(0, 0) }
    } else {
        val least = (base * fontScale).roundToInt().coerceIn(constraints.minHeight, constraints.maxHeight)
        val placeable = measurable.measure(constraints.copy(minHeight = least))
        layout(placeable.width, placeable.height) { placeable.place(0, 0) }
    }
}

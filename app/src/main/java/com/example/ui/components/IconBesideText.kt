package com.example.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * A small picture with its words beside it, where the picture steps aside when the two do not fit on one line
 * (24 Dec 2026) - so a narrow tab keeps its words on one line instead of breaking them over three.
 *
 * A plain layout (no BoxWithConstraints): tabs ask their contents for their natural sizes, which a
 * BoxWithConstraints refuses with a crash.
 */
@Composable
fun IconBesideText(
    icon: @Composable () -> Unit,
    text: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    gap: Dp = 6.dp
) {
    Layout(contents = listOf(icon, text), modifier = modifier) { (iconParts, textParts), constraints ->
        val space = gap.roundToPx()
        val iconPart = iconParts.first()
        val textPart = textParts.first()
        val tall = if (constraints.hasBoundedHeight) constraints.maxHeight else Constraints.Infinity
        val iconWidth = iconPart.maxIntrinsicWidth(tall)
        val textWidth = textPart.maxIntrinsicWidth(tall)
        val withIcon = !constraints.hasBoundedWidth || iconWidth + space + textWidth <= constraints.maxWidth
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val iconPlaced = if (withIcon) iconPart.measure(loose) else null
        val textRoom = if (!constraints.hasBoundedWidth) Constraints.Infinity
            else (constraints.maxWidth - (iconPlaced?.let { it.width + space } ?: 0)).coerceAtLeast(0)
        val textPlaced = textPart.measure(loose.copy(maxWidth = textRoom))
        val width = (iconPlaced?.let { it.width + space } ?: 0) + textPlaced.width
        val height = maxOf(iconPlaced?.height ?: 0, textPlaced.height)
        val w = width.coerceIn(constraints.minWidth, constraints.maxWidth)
        val h = height.coerceIn(constraints.minHeight, constraints.maxHeight)
        layout(w, h) {
            val startX = (w - width) / 2
            var x = startX
            if (iconPlaced != null) {
                iconPlaced.place(x, (h - iconPlaced.height) / 2)
                x += iconPlaced.width + space
            }
            textPlaced.place(x, (h - textPlaced.height) / 2)
        }
    }
}

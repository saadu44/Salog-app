package com.example.ui.components

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp

/**
 * One line of text, made a little smaller when it does not fit across (24 Dec 2026) - for amounts of money, which
 * must never be cut ("₦1,250,0") nor end in "…". It starts at [fontSize] and steps down, no lower than [smallest];
 * nothing is drawn until the size that fits is known, so it never shows cut first.
 */
@Composable
fun FitText(
    text: String,
    color: Color,
    fontSize: TextUnit,
    fontWeight: FontWeight? = null,
    modifier: Modifier = Modifier,
    smallest: TextUnit = 11.sp
) {
    var size by remember(text, fontSize) { mutableStateOf(fontSize) }
    var settled by remember(text, fontSize) { mutableStateOf(false) }
    Text(
        text = text,
        color = color,
        fontSize = size,
        fontWeight = fontWeight,
        maxLines = 1,
        softWrap = false,
        onTextLayout = { layout ->
            if (layout.didOverflowWidth && size.value > smallest.value) {
                size = maxOf(smallest.value, size.value * 0.9f).sp
            } else {
                settled = true
            }
        },
        modifier = modifier.drawWithContent { if (settled) drawContent() }
    )
}

package com.example.ui.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import com.example.util.TextLinks

/**
 * [text] with the web addresses in it as links: shown in [linkColor], opened in the browser with a tap
 * (a tap anywhere else on the text still does what the text itself does). Until 28 November 2026 an
 * address written in a post was plain letters: it could not be opened, only copied out by hand.
 */
fun linkedText(text: String, linkColor: Color, underline: Boolean = false): AnnotatedString = buildAnnotatedString {
    append(text)
    // (underlined where colour alone cannot mark a link: white words on a chat bubble of the brand colour)
    val style = SpanStyle(color = linkColor, textDecoration = if (underline) androidx.compose.ui.text.style.TextDecoration.Underline else null)
    for (l in TextLinks.find(text)) addLink(LinkAnnotation.Url(l.url, TextLinkStyles(style = style)), l.start, l.end)
}

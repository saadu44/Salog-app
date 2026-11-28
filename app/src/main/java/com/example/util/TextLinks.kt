package com.example.util

/**
 * The web addresses written in a piece of text (a post, a comment), so they can be shown as links and
 * opened with a tap. Only http and https ("www." is taken as https) - never another kind of address,
 * which could open something other than a web page.
 */
object TextLinks {
    data class Link(val start: Int, val end: Int, val url: String)

    private val ADDRESS = Regex("(?i)(?<![\\w@./])(?:https?://|www\\.)[^\\s<>\"']+")
    private const val NOT_THE_END = ".,;:!?)]}*"

    fun find(text: String, most: Int = 20): List<Link> {
        if (text.length < 5) return emptyList()
        val out = ArrayList<Link>()
        for (m in ADDRESS.findAll(text)) {
            var end = m.range.last + 1
            while (end > m.range.first && text[end - 1] in NOT_THE_END) end--        // "see www.salogapp.com." - the full stop is the sentence's
            val shown = text.substring(m.range.first, end)
            val rest = shown.substringAfter("://", shown).removePrefix("www.").removePrefix("WWW.")
            if (rest.length < 4 || !rest.substringBefore('/').contains('.')) continue   // "http://" alone, or no real site name
            out.add(Link(m.range.first, end, if (shown.startsWith("http", ignoreCase = true)) shown else "https://$shown"))
            if (out.size >= most) break
        }
        return out
    }
}

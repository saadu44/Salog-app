package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Test

class TextLinksTest {
    private fun urls(t: String) = TextLinks.find(t).map { it.url }
    private fun shown(t: String) = TextLinks.find(t).map { t.substring(it.start, it.end) }

    @Test
    fun `web addresses are found where they are written, without the sentence's own punctuation`() {
        val t = "Order here: https://salogapp.com/p/abc_1?x=2. Or see (www.example.ng/shop), thanks!"
        assertEquals(listOf("https://salogapp.com/p/abc_1?x=2", "www.example.ng/shop"), shown(t))
        assertEquals(listOf("https://salogapp.com/p/abc_1?x=2", "https://www.example.ng/shop"), urls(t))
    }

    @Test
    fun `only http and https are links`() {
        assertEquals(emptyList<String>(), urls("call tel:08012345678 or intent://x#Intent;end or javascript:alert(1) or file:///sdcard/a"))
        assertEquals(emptyList<String>(), urls("mail me at ada@www.example.com"))
        assertEquals(emptyList<String>(), urls("http:// and www. and https://x and price 2.500"))
        assertEquals(listOf("HTTP://Example.com"), urls("HTTP://Example.com"))
    }

    @Test
    fun `plain text has no links, and a long text gives no more than the most asked for`() {
        assertEquals(emptyList<String>(), urls("Good morning Kano. New ankara in the shop!"))
        assertEquals(3, TextLinks.find((1..9).joinToString(" ") { "https://a$it.example.com" }, most = 3).size)
    }
}

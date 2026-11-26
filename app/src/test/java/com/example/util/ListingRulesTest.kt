package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Covers ListingRules: who may write a marketplace listing from this phone, and what a new
 * listing's id looks like.
 *
 * The first is here because of a real fault: a Page's listing carries the Page OWNER's uid as
 * sellerId, so the app's own check "caller == sellerId" refused every admin of a Page - on
 * creating, changing and deleting a listing - although the repository had just allowed them and
 * Firestore's rules allow them too. Found by reading the code on 26 November 2026.
 */
class ListingRulesTest {

    private val placeholders = setOf("", "guest", "anonymous", "null", "undefined", "user_current")
    private fun may(caller: String?, seller: String?, pageId: String?, runsPage: Boolean) =
        ListingRules.mayWrite(caller, seller, pageId, runsPage, placeholders)

    // --- a person's own listing ---

    @Test
    fun `a person may write their own listing`() {
        assertTrue(may("uid_ada", "uid_ada", null, false))
        assertTrue(may(" uid_ada ", "uid_ada", "", false))
    }

    @Test
    fun `nobody else may write a person's own listing - whatever they say about running a Page`() {
        assertFalse(may("uid_bola", "uid_ada", null, false))
        assertFalse("there is no Page on this listing, so running one means nothing here", may("uid_bola", "uid_ada", null, true))
        assertFalse(may("uid_bola", "uid_ada", "", true))
        assertFalse(may("uid_bola", "uid_ada", "   ", true))
    }

    // --- a Page's listing: sellerId is the Page's OWNER ---

    @Test
    fun `the Page's owner may write the Page's listing`() {
        assertTrue(may("uid_owner", "uid_owner", "page_1", false))
        assertTrue(may("uid_owner", "uid_owner", "page_1", true))
    }

    @Test
    fun `an admin of the Page may write the Page's listing - this is what used to be refused`() {
        assertTrue(may("uid_admin", "uid_owner", "page_1", true))
    }

    @Test
    fun `someone who does not run the Page may not write its listing`() {
        assertFalse(may("uid_editor", "uid_owner", "page_1", false))
        assertFalse(may("uid_stranger", "uid_owner", "page_1", false))
    }

    // --- ids that are never a real person ---

    @Test
    fun `a placeholder id is never allowed, on either side, Page or not`() {
        for (fake in listOf("", "guest", "Anonymous", "NULL", "undefined", "user_current")) {
            assertFalse("caller '$fake'", may(fake, "uid_ada", null, false))
            assertFalse("caller '$fake' on a Page", may(fake, "uid_owner", "page_1", true))
            assertFalse("seller '$fake'", may("uid_ada", fake, "page_1", true))
            assertFalse("both '$fake'", may(fake, fake, null, false))
        }
        assertFalse(may(null, "uid_ada", null, false))
        assertFalse(may("uid_ada", null, "page_1", true))
    }

    // --- ids of new listings ---

    @Test
    fun `a new listing's id is prod, the time, and 8 random letters or digits`() {
        val id = ListingRules.newId(1764000000000L, "3F2504E0-4F89-11D3-9A0C-0305E82C3301")
        assertEquals("prod_1764000000000_3f2504e0", id)
        assertTrue(Regex("^prod_\\d{13}_[a-z0-9]{8}$").matches(ListingRules.newId()))
    }

    @Test
    fun `two listings made in the same millisecond do not share an id`() {
        val now = 1764000000000L
        val ids = (1..100).map { ListingRules.newId(now) }.toSet()
        assertEquals(100, ids.size)
        assertNotEquals(ListingRules.newId(now), ListingRules.newId(now))
    }

    @Test
    fun `ids still sort in the order the listings were made, old style and new together`() {
        val made = listOf(
            "prod_1763999999999",                                   // an id from before this change
            ListingRules.newId(1764000000000L, "ffffffff"),
            ListingRules.newId(1764000000001L, "00000000"),
            ListingRules.newId(1764000005000L, "abcdef12")
        )
        assertEquals(made, made.sorted())
    }

    @Test
    fun `an id is made of what the server accepts as an id - letters, digits, underscore`() {
        repeat(50) { assertTrue(Regex("^[A-Za-z0-9_\\-:.]{1,200}$").matches(ListingRules.newId())) }
        assertEquals("a short random part is filled out, never left short", "prod_5_ab000000", ListingRules.newId(5L, "ab"))
    }
}

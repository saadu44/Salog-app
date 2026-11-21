package com.example.data.pages

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Covers resolveRole() - the pure decision PageService.roleOf()/roleAndOwner() hand off to once
 * they already know ownerId (from the public page document) and, for a non-owner, adminIds/
 * editorIds (from team/roster). This is deliberately the only part of that flow under test: the
 * two suspend functions themselves call FirebaseFirestore.getInstance(), which
 * ShadowFirebaseFirestore (app/src/test/.../shadows) makes throw immediately in every Robolectric
 * test in this app, so no test here can exercise their actual Firestore reads end-to-end (see
 * ReviewServiceTest for the same pattern on aggregateSellerStats). What these cases DO prove: given
 * the facts roleOf()/roleAndOwner() will have gathered by the time they call resolveRole(), the
 * owner always resolves correctly - including the exact case the #164 follow-up regression broke,
 * an owner who is not separately listed as an admin or editor of their own page.
 */
class PageServiceTest {

    @Test
    fun `owner who is not in either team list still resolves to OWNER`() {
        val role = resolveRole(ownerId = "alice", uid = "alice", adminIds = listOf("bob"), editorIds = listOf("carol"))
        assertEquals("OWNER", role)
    }

    @Test
    fun `admin reading their own role gets ADMIN`() {
        val role = resolveRole(ownerId = "alice", uid = "bob", adminIds = listOf("bob"), editorIds = listOf("carol"))
        assertEquals("ADMIN", role)
    }

    @Test
    fun `editor reading their own role gets EDITOR`() {
        val role = resolveRole(ownerId = "alice", uid = "carol", adminIds = listOf("bob"), editorIds = listOf("carol"))
        assertEquals("EDITOR", role)
    }

    @Test
    fun `unrelated user gets an empty role, not a crash or someone else's role`() {
        val role = resolveRole(ownerId = "alice", uid = "mallory", adminIds = listOf("bob"), editorIds = listOf("carol"))
        assertEquals("", role)
    }

    @Test
    fun `brand-new page with no roster document yet still resolves its owner to OWNER`() {
        // A page just created by POST /api/pages/create has no team/roster document at all until
        // its first admin or editor is added, so adminIds/editorIds are both null here (never an
        // empty list) - exactly what PageService.roleOf() sees from a not-exists team snapshot.
        val role = resolveRole(ownerId = "alice", uid = "alice", adminIds = null, editorIds = null)
        assertEquals("OWNER", role)
    }

    @Test
    fun `brand-new page with no roster document gives a non-owner an empty role, not a crash`() {
        val role = resolveRole(ownerId = "alice", uid = "bob", adminIds = null, editorIds = null)
        assertEquals("", role)
    }

    @Test
    fun `a blank ownerId is never treated as a match, even against a blank uid`() {
        // Defensive case: malformed/missing data (ownerId blank) must never let an equally-blank
        // uid resolve as OWNER. roleOf()/roleAndOwner() already refuse a blank uid before this
        // point, but resolveRole() guards it too since it is the one place the owner check lives.
        val role = resolveRole(ownerId = "", uid = "", adminIds = null, editorIds = null)
        assertEquals("", role)
    }
}

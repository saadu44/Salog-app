package com.example.ui.profile

import com.example.data.model.User
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Covers buildProfileSyncMap() - the pure map-building step performProfileSave() hands off to once
 * it already has the final [User] to save in hand (after the username-claim step above it, if any,
 * has already run). This is deliberately the only part of performProfileSave() under test: the rest
 * of that function calls FirebaseFirestore.getInstance() directly, which ShadowFirebaseFirestore
 * (app/src/test/.../shadows) makes throw immediately in every Robolectric test in this app, so no
 * test here can exercise the actual Firestore write end-to-end (see ReviewServiceTest/PageServiceTest
 * for the same pattern, and SalogRepositoryUsernameTest for the matching fix on the sync-FROM-
 * Firestore side). What these cases DO prove: whatever username happens to be sitting on the [User]
 * passed in - a real one, a blank one, or an old "member" placeholder - it is never included in the
 * map this function hands back, so it can never again reach users/{uid} except through the claim
 * transaction (security/correctness audit, 2026-11-25).
 */
class ProfileScreenSyncMapTest {

    private val deleteSentinel = "DELETE_SENTINEL"

    @Test
    fun `username is never included, even when the user object carries a real one`() {
        val user = User(id = "u1", username = "saadu123", displayName = "Saadu", bio = "hello")
        assertFalse(buildProfileSyncMap(user, deleteSentinel).containsKey("username"))
    }

    @Test
    fun `username is never included when the user object still carries the old member placeholder`() {
        // Exactly the state ChatGPT's report flagged: a profile loaded with the leftover "member"
        // placeholder, then saved from Edit Profile without the person touching that field at all.
        val user = User(id = "u1", username = "member", displayName = "Saadu", bio = "hello")
        assertFalse(buildProfileSyncMap(user, deleteSentinel).containsKey("username"))
    }

    @Test
    fun `fullName, displayName and bio are always synced`() {
        val user = User(id = "u1", displayName = "Saadu Bello", bio = "Seller on Salog")
        val map = buildProfileSyncMap(user, deleteSentinel)
        assertEquals("Saadu Bello", map["fullName"])
        assertEquals("Saadu Bello", map["displayName"])
        assertEquals("Seller on Salog", map["bio"])
    }

    @Test
    fun `bank fields are always scrubbed with the given delete sentinel`() {
        val user = User(id = "u1", bankName = "GTB", accountNumber = "0123456789", accountName = "Saadu")
        val map = buildProfileSyncMap(user, deleteSentinel)
        assertEquals(deleteSentinel, map["bankName"])
        assertEquals(deleteSentinel, map["accountNumber"])
        assertEquals(deleteSentinel, map["accountName"])
    }

    @Test
    fun `a normal small avatar and cover url are included`() {
        val user = User(id = "u1", avatarUrl = "https://example.com/a.jpg", coverUrl = "https://example.com/c.jpg")
        val map = buildProfileSyncMap(user, deleteSentinel)
        assertEquals("https://example.com/a.jpg", map["profilePicUrl"])
        assertEquals("https://example.com/a.jpg", map["avatarUrl"])
        assertEquals("https://example.com/c.jpg", map["coverUrl"])
    }

    @Test
    fun `a huge base64 avatar and cover image are left out, not pushed past Firestore's 1MB limit`() {
        val huge = "data:image/png;base64," + "a".repeat(500_001)
        val user = User(id = "u1", avatarUrl = huge, coverUrl = huge)
        val map = buildProfileSyncMap(user, deleteSentinel)
        assertFalse(map.containsKey("avatarUrl"))
        assertFalse(map.containsKey("profilePicUrl"))
        assertFalse(map.containsKey("coverUrl"))
    }

    @Test
    fun `a small base64 avatar is still included`() {
        val small = "data:image/png;base64," + "a".repeat(100)
        val user = User(id = "u1", avatarUrl = small)
        assertTrue(buildProfileSyncMap(user, deleteSentinel).containsKey("avatarUrl"))
    }

    // --- profileNameAllowed(): the check performProfileSave() makes before saving anything ---

    @Test
    fun `a new name that is a reserved one is not allowed, however it is spelt`() {
        assertFalse(profileNameAllowed("Amina Yusuf", "Salog Support"))
        assertFalse(profileNameAllowed("Amina Yusuf", "Admin"))
        assertFalse(profileNameAllowed("", "The Real Admin"))
        // A Cyrillic letter that looks exactly like an "a", and a zero-width space: both built from
        // their Unicode numbers, because typed as themselves they could not be told apart or seen.
        assertFalse(profileNameAllowed("Amina Yusuf", "S" + Char(0x0430) + "log Support"))
        assertFalse(profileNameAllowed("Amina Yusuf", "Sa" + Char(0x200B) + "log Help"))
        assertFalse(profileNameAllowed("Amina Yusuf", "Sa Log Help"))
    }

    @Test
    fun `an ordinary new name is allowed`() {
        assertTrue(profileNameAllowed("Amina Yusuf", "Amina Bello"))
        assertTrue(profileNameAllowed("Amina Yusuf", "Muhammad Minjibir"))
        assertTrue(profileNameAllowed("", "Isa Logistics"))
    }

    @Test
    fun `the name a person already has can always be saved again`() {
        // An account whose name was accepted before these checks existed must still be able to edit
        // its bio and photo.
        assertTrue(profileNameAllowed("Kano Support Centre", "Kano Support Centre"))
        assertTrue(profileNameAllowed("Kano Support Centre ", " Kano Support Centre"))
    }
}

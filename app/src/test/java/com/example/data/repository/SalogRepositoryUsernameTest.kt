package com.example.data.repository

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Covers resolveSyncedUsername()/resolveFallbackUsername() - the two pure username-fallback
 * helpers syncUserProfileFromFirestore()/getActiveUser() hand off to once they already have the
 * raw data in hand (a Firestore document's field map, or the prefs/Room values already read).
 * This is deliberately the only part of either function under test: both suspend functions
 * themselves call FirebaseFirestore.getInstance(), which ShadowFirebaseFirestore (app/src/test/
 * .../shadows) makes throw immediately in every Robolectric test in this app, so no test here can
 * exercise their actual Firestore reads end-to-end (see ReviewServiceTest/PageServiceTest for the
 * same pattern). What these cases DO prove: given the facts those functions will have gathered by
 * the time they call these two helpers, a genuinely-unknown username always comes back "" - never
 * the literal word "member", which used to get written into Room/SharedPreferences as if it were a
 * real claimed handle every time the app started (security/correctness audit, 2026-11-25).
 */
class SalogRepositoryUsernameTest {

    // --- resolveSyncedUsername() ---

    @Test
    fun `a real username field is used as-is`() {
        assertEquals("saadu123", resolveSyncedUsername(mapOf("username" to "saadu123")))
    }

    @Test
    fun `a blank username field falls through to the legacy userName field`() {
        assertEquals("oldname", resolveSyncedUsername(mapOf("username" to "", "userName" to "oldname")))
    }

    @Test
    fun `a missing username field falls through to the legacy handle field`() {
        assertEquals("legacyhandle", resolveSyncedUsername(mapOf("handle" to "legacyhandle")))
    }

    @Test
    fun `no username anywhere in the document comes back blank, never the word member`() {
        assertEquals("", resolveSyncedUsername(emptyMap()))
    }

    @Test
    fun `blank username and blank legacy fields together still come back blank`() {
        assertEquals("", resolveSyncedUsername(mapOf("username" to "", "userName" to "", "handle" to "")))
    }

    // --- resolveFallbackUsername() ---

    @Test
    fun `a saved prefs username wins over whatever Room has cached`() {
        assertEquals("fromprefs", resolveFallbackUsername("fromprefs", "fromroom"))
    }

    @Test
    fun `a blank prefs username falls through to Room's cached value`() {
        assertEquals("fromroom", resolveFallbackUsername("", "fromroom"))
    }

    @Test
    fun `nothing saved anywhere comes back blank, never the word member`() {
        assertEquals("", resolveFallbackUsername(null, null))
    }

    @Test
    fun `an old cached literal member placeholder is never trusted as a real username`() {
        // Exactly the state a device could already be in from before this fix: Room's own username
        // column was stamped with the literal word "member" by the old fallback. The very next call
        // must stop treating that word as if it were this person's real handle.
        assertEquals("", resolveFallbackUsername(null, "member"))
    }

    @Test
    fun `a blank cached Room value comes back blank too`() {
        assertEquals("", resolveFallbackUsername(null, ""))
    }
}

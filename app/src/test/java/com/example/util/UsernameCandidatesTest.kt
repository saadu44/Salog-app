package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Covers UsernameCandidates - the pure part of AuthViewModel.claimMissingUsername(), which gives an
 * account that has a profile but no @username another try at getting one every time the app opens
 * (security audit, 2026-11-25; see UsernameCandidates' own comment for what went wrong before).
 * The Firestore/network half of that retry cannot run in a unit test here (ShadowFirebaseFirestore
 * makes FirebaseFirestore.getInstance() throw in every Robolectric test in this app); what these
 * cases prove is that whatever it asks the server for is something the server can accept, and -
 * through claimFirstGranted(), with a stand-in for the server - WHICH names it asks for and when it
 * stops. That second part is where the retry went wrong once already: the list was cut to three in
 * AuthViewModel, out of reach of any test, and the always-valid last candidate was never asked for.
 */
class UsernameCandidatesTest {

    // --- forAccount(): the order ---

    @Test
    fun `the name chosen at sign-up comes first`() {
        assertEquals(
            listOf("amina_y", "amina.yusuf", "amina_yusuf", "user_${number("uid1")}"),
            UsernameCandidates.forAccount("amina_y", "amina.yusuf@example.com", "Amina Yusuf", "uid1")
        )
    }

    @Test
    fun `with nothing chosen it starts from the e-mail address, as first login always has`() {
        assertEquals("amina.yusuf", UsernameCandidates.forAccount(null, "Amina.Yusuf@Example.com", "Amina Yusuf", "uid1").first())
        assertEquals("amina.yusuf", UsernameCandidates.forAccount("", "amina.yusuf@example.com", "", "uid1").first())
    }

    @Test
    fun `with no usable e-mail part it uses the person's name`() {
        assertEquals("musa_ibrahim", UsernameCandidates.forAccount(null, "a@example.com", "Musa Ibrahim", "uid1").first())
        assertEquals("musa_ibrahim", UsernameCandidates.forAccount(null, null, "  Musa   Ibrahim  ", "uid1").first())
    }

    @Test
    fun `there is always at least one candidate, even with nothing to go on`() {
        val only = UsernameCandidates.forAccount(null, null, null, "uid1")
        assertEquals(listOf("user_${number("uid1")}"), only)
        assertEquals(1, UsernameCandidates.forAccount("", "", "", "").size)
        assertEquals(1, UsernameCandidates.forAccount(null, null, null, null).size)
    }

    @Test
    fun `the same candidate is never listed twice`() {
        val list = UsernameCandidates.forAccount("amina", "amina@example.com", "Amina", "uid1")
        assertEquals(list.distinct(), list)
        assertEquals("amina", list.first())
        assertEquals(2, list.size)
    }

    @Test
    fun `the last-resort candidate is the same every time for the same account, and differs between accounts`() {
        val a1 = UsernameCandidates.forAccount(null, null, null, "uidA").last()
        val a2 = UsernameCandidates.forAccount(null, null, null, "uidA").last()
        val b = UsernameCandidates.forAccount(null, null, null, "uidB").last()
        assertEquals(a1, a2)
        assertFalse(a1 == b)
    }

    // --- every candidate is one the server accepts ---

    @Test
    fun `every candidate passes the server's own username rule`() {
        val inputs = listOf(
            listOf("Amina_Y", "amina@example.com", "Amina Yusuf", "u1"),
            listOf("@amina", "AMINA.YUSUF+shop@example.com", "Amina  Yusuf", "u2"),
            listOf(null, "a@example.com", "A", "u3"),
            listOf("__x__", "..@example.com", "._.", "u4"),
            listOf("a".repeat(40), "b".repeat(40) + "@example.com", "c ".repeat(30), "u5"),
            listOf("salog_help", "support@example.com", "Admin Official", "u6"),
            listOf("\u00E9milie", "\u0645\u062D\u0645\u062F@example.com", "\u0645\u062D\u0645\u062F", "u7"),
            listOf("has space", "has-dash@example.com", "Tab\tName", "u8")
        )
        for (i in inputs) {
            val list = UsernameCandidates.forAccount(i[0], i[1], i[2], i[3])
            assertTrue("no candidate at all for $i", list.isNotEmpty())
            for (c in list) assertTrue("'$c' (from $i) would be refused by the server", serverUsernameOk(c))
        }
    }

    @Test
    fun `a reserved word is never proposed - the server would refuse it every single time`() {
        val list = UsernameCandidates.forAccount("salog_support", "admin.musa@example.com", "Official Staff", "uid1")
        assertEquals(listOf("user_${number("uid1")}"), list)
    }

    @Test
    fun `a candidate too short to be a username is skipped, not padded into something the person never chose`() {
        val list = UsernameCandidates.forAccount("ab", "xy@example.com", "Al", "uid1")
        assertEquals(listOf("user_${number("uid1")}"), list)
    }

    // --- clean() ---

    @Test
    fun `clean lower-cases, drops a leading at-sign and anything a username cannot hold`() {
        assertEquals("amina_y", UsernameCandidates.clean("@Amina_Y"))
        assertEquals("aminayusuf", UsernameCandidates.clean("Amina Yusuf!"))
        assertEquals("amina.yusuf", UsernameCandidates.clean("  amina.yusuf  "))
        assertEquals("", UsernameCandidates.clean(null))
        assertEquals("", UsernameCandidates.clean("   "))
    }

    @Test
    fun `clean never leaves a dot or underscore at either end, including after cutting to 20`() {
        assertEquals("amina", UsernameCandidates.clean("__amina.."))
        // 19 letters, then "_x": cutting at 20 would end on the underscore
        assertEquals("a".repeat(19), UsernameCandidates.clean("a".repeat(19) + "_xyz"))
        assertEquals(20, UsernameCandidates.clean("a".repeat(50)).length)
    }

    // --- isValid() ---

    @Test
    fun `isValid agrees with the server's rule on the edges`() {
        assertTrue(UsernameCandidates.isValid("abc"))
        assertTrue(UsernameCandidates.isValid("a".repeat(20)))
        assertTrue(UsernameCandidates.isValid("amina_y.2"))
        assertFalse(UsernameCandidates.isValid(""))
        assertFalse(UsernameCandidates.isValid("ab"))
        assertFalse(UsernameCandidates.isValid("a".repeat(21)))
        assertFalse(UsernameCandidates.isValid("Amina"))
        assertFalse(UsernameCandidates.isValid("amina y"))
        assertFalse(UsernameCandidates.isValid(".amina"))
        assertFalse(UsernameCandidates.isValid("amina_"))
        assertFalse(UsernameCandidates.isValid("salog_fan"))
        assertFalse(UsernameCandidates.isValid("the_admin"))
        assertFalse(UsernameCandidates.isValid("help"))
    }

    // --- claimFirstGranted(): which candidates are asked for, and when the asking stops ---

    /** The kind of failure that is the server's own "no" to one name (in the app: BackendHttpException 400 / 409). */
    private class Refused : Exception("refused")

    /**
     * Runs claimFirstGranted() with [answers] standing in for the server, and returns what it handed
     * back together with every candidate that was actually asked for, in order.
     */
    private fun ask(candidates: List<String>, answers: (String) -> Result<String>): Pair<String, List<String>> {
        val asked = ArrayList<String>()
        val got = kotlinx.coroutines.runBlocking {
            UsernameCandidates.claimFirstGranted(candidates, refused = { it is Refused }) { candidate ->
                asked.add(candidate)
                answers(candidate)
            }
        }
        return Pair(got, asked)
    }

    @Test
    fun `the always-valid last candidate is asked for when the server refuses every name before it`() {
        // The ordinary case - a chosen name, an e-mail name and a real name - gives FOUR candidates.
        // The caller used to keep only the first three, so the fourth was never asked for: an account
        // whose first three were refused stayed without a username for good.
        val candidates = UsernameCandidates.forAccount("amina_y", "amina.yusuf@example.com", "Amina Yusuf", "uid1")
        val lastResort = "user_${number("uid1")}"
        assertEquals(4, candidates.size)
        assertEquals(lastResort, candidates.last())

        val (got, asked) = ask(candidates) { c -> if (c == lastResort) Result.success(c) else Result.failure(Refused()) }

        assertEquals(lastResort, got)
        assertEquals(candidates, asked)
    }

    @Test
    fun `asking stops at the first name the server grants`() {
        val candidates = listOf("amina_y", "amina.yusuf", "amina_yusuf", "user_1")
        val (got, asked) = ask(candidates) { c -> if (c == "amina.yusuf") Result.success(c) else Result.failure(Refused()) }
        assertEquals("amina.yusuf", got)
        assertEquals(listOf("amina_y", "amina.yusuf"), asked)
    }

    @Test
    fun `the name is handed back as the server gave it, which may have digits added`() {
        val (got, asked) = ask(listOf("amina_y", "user_1")) { c -> Result.success(c + "4821") }
        assertEquals("amina_y4821", got)
        assertEquals(listOf("amina_y"), asked)
    }

    @Test
    fun `a failure that is not a refusal stops the asking, so the person is not moved on to a worse name`() {
        // No network, the server still waking up, too many requests: nothing was said about the name.
        val (got, asked) = ask(listOf("amina_y", "amina.yusuf", "user_1")) { _ ->
            Result.failure(java.io.IOException("Cannot reach Salog right now."))
        }
        assertEquals("", got)
        assertEquals(listOf("amina_y"), asked)
    }

    @Test
    fun `a refusal followed by a failure stops there too`() {
        val (got, asked) = ask(listOf("amina_y", "amina.yusuf", "user_1")) { c ->
            if (c == "amina_y") Result.failure(Refused()) else Result.failure(IllegalStateException("Something went wrong (error 500). Please try again."))
        }
        assertEquals("", got)
        assertEquals(listOf("amina_y", "amina.yusuf"), asked)
    }

    @Test
    fun `when every name is refused nothing is claimed, and every one of them was asked for`() {
        val candidates = listOf("amina_y", "amina.yusuf", "amina_yusuf", "user_1")
        val (got, asked) = ask(candidates) { _ -> Result.failure(Refused()) }
        assertEquals("", got)
        assertEquals(candidates, asked)
    }

    @Test
    fun `a success that carries no name is not taken for one, and nothing further is asked`() {
        val (got, asked) = ask(listOf("amina_y", "user_1")) { _ -> Result.success("") }
        assertEquals("", got)
        assertEquals(listOf("amina_y"), asked)
    }

    @Test
    fun `with no candidates nothing is asked`() {
        val (got, asked) = ask(emptyList()) { c -> Result.success(c) }
        assertEquals("", got)
        assertEquals(emptyList<String>(), asked)
    }

    /** The server's usernameOk (functions/index.js), written out again here so the two can be compared. */
    private fun serverUsernameOk(u: String): Boolean =
        Regex("^[a-z0-9_.]{3,20}$").matches(u) && !ReservedNames.hasReservedWord(u) && !Regex("^[._]|[._]$").containsMatchIn(u)

    private fun number(uid: String): Long = uid.hashCode().toLong() and 0x7fffffffL
}

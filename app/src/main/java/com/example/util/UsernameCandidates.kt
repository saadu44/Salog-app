package com.example.util

/**
 * Which @usernames to ask the server for when an account has a profile but no username yet.
 *
 * Pure on purpose - no Android, no Firebase, no network - so it can be unit-tested directly (see
 * UsernameCandidatesTest): the part of AuthViewModel that uses it talks to Firestore, which no unit
 * test in this app can do.
 *
 * Why this exists (security audit, 2026-11-25): an account could be left without a username for
 * good. The name chosen at sign-up was never saved anywhere the server could see it, and when the
 * one automatic claim at first login failed (no network at that moment, the server still waking
 * up), nothing ever tried again - a comment in AuthViewModel said a later login would, but the
 * function it named returns at once when the username is blank. Such a person then showed up as
 * "@member" in other people's lists. AuthViewModel.claimMissingUsername() now retries, with these
 * candidates, every time the app opens until one is claimed.
 */
object UsernameCandidates {
    private val NOT_ALLOWED = Regex("[^a-z0-9_.]")
    private val SPACES = Regex("\\s+")

    /**
     * The server's own rule for a username (usernameOk in functions/index.js), mirrored exactly:
     * 3 to 20 of a-z 0-9 _ and . , not starting or ending with . or _ , and no reserved word.
     * Asking for anything else is a wasted request - the server answers 400 without looking further.
     */
    fun isValid(u: String): Boolean =
        u.length in 3..20 &&
            !NOT_ALLOWED.containsMatchIn(u) &&
            u.first() != '.' && u.first() != '_' &&
            u.last() != '.' && u.last() != '_' &&
            !ReservedNames.hasReservedWord(u)

    /** Lower-cases [raw], drops a leading @ and every character a username cannot hold, and cuts it to 20. */
    fun clean(raw: String?): String {
        val kept = raw.orEmpty().trim().removePrefix("@").lowercase().replace(NOT_ALLOWED, "").trim('.', '_')
        return kept.take(20).trimEnd('.', '_')
    }

    /**
     * Candidates in the order they should be tried, each one valid, none repeated:
     *  1. [chosen] - the name the person picked at sign-up, if it is still on record;
     *  2. the part of their e-mail address before the @ (what first login has always fallen back to);
     *  3. their name, with spaces turned into _ ;
     *  4. "user_" and a number worked out from [uid] - always valid, so the list is never empty.
     * The server adds digits by itself when a candidate is already taken (claim with auto = true),
     * so "taken" is not something this function has to plan for.
     */
    fun forAccount(chosen: String?, email: String?, fullName: String?, uid: String?): List<String> {
        val fromEmail = clean(email?.substringBefore("@"))
        val fromName = clean(fullName?.trim()?.replace(SPACES, "_"))
        val number = uid.orEmpty().hashCode().toLong() and 0x7fffffffL
        val out = ArrayList<String>()
        for (candidate in listOf(clean(chosen), fromEmail, fromName, "user_$number")) {
            if (isValid(candidate) && candidate !in out) out.add(candidate)
        }
        return out
    }
}

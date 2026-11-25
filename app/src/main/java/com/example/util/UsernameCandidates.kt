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

    /**
     * Asks the server for each of [candidates] in turn, through [claim], and returns the @username
     * it granted - or "" when none was granted this time.
     *
     * EVERY candidate is asked for if need be, the last one included. forAccount() ends its list with
     * a "user_<number>" that is always valid precisely so that the list can never run out - but the
     * caller used to cut the list to its first three before asking, which threw away exactly that
     * one whenever the person had a chosen name, an e-mail name and a real name. If the server
     * refused all three, such an account got no username: not that time, and not on any later
     * opening of the app either, because the same three were asked for again.
     *
     * The NEXT candidate is asked for only when the server REFUSED the one before it - it looked at
     * that name and said no (not a valid username, a reserved one, or taken); [refused] says whether
     * a failure was that kind. Any other failure - no network, the server still waking up, too many
     * requests, a session that has expired - stops the asking at once and returns "": the same list
     * is tried again, from the top, the next time the app opens. Moving on after a failure like that
     * would hand the person a worse name than the one they chose - in the end the "user_<number>"
     * one - for no better reason than that the first request timed out.
     *
     * Pure like the rest of this object: what [claim] does (a network call, in the app) is the
     * caller's business, so a unit test can stand in for the server.
     */
    suspend fun claimFirstGranted(
        candidates: List<String>,
        refused: (Throwable) -> Boolean,
        claim: suspend (String) -> Result<String>
    ): String {
        for (candidate in candidates) {
            val result = claim(candidate)
            val granted = result.getOrNull().orEmpty()
            if (granted.isNotBlank()) return granted
            // A success that carries no name is not an answer about this candidate: do not guess.
            val error = result.exceptionOrNull() ?: return ""
            if (!refused(error)) return ""
        }
        return ""
    }
}

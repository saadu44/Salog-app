package com.example.util

/**
 * Mirrors functions/index.js's hasReservedWord() EXACTLY - same two lists, same algorithm
 * (lowercase, strip everything but a-z, then check an exact-match set and a substring list) -
 * so a display name or username can never carry an impersonation word ("Salog Support",
 * "the_real_admin") through a path that writes straight to Firestore instead of through
 * /api/auth/signup, which already checks this server-side at account-creation time only.
 * Keep both copies in sync if the word lists ever change.
 *
 * RESERVED_EXACT words (help, mod, root, team, null, undefined) are checked as a WHOLE-STRING
 * match only, deliberately - a substring check would block real names that happen to contain
 * them (e.g. "Modupe" contains "mod"). RESERVED_WORDS are distinctive enough to check as
 * substrings without catching real names.
 */
object ReservedNames {
    private val RESERVED_WORDS = listOf(
        "admin", "administrator", "salog", "support", "official", "moderator",
        "system", "security", "billing", "payments", "staff"
    )
    private val RESERVED_EXACT = setOf("help", "mod", "root", "team", "null", "undefined")

    fun hasReservedWord(s: String?): Boolean {
        val norm = (s ?: "").lowercase().filter { it in 'a'..'z' }
        return norm in RESERVED_EXACT || RESERVED_WORDS.any { norm.contains(it) }
    }
}

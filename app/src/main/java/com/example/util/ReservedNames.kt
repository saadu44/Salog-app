package com.example.util

import java.text.Normalizer

/**
 * Mirrors functions/index.js's hasReservedWord() - same two word lists, same look-alike table, same
 * way of reading a name - so a display name or username can never carry an impersonation word
 * ("Salog Support", "the_real_admin") through a path that writes straight to Firestore instead of
 * through /api/auth/signup, which checks this server-side at account-creation time.
 * Keep both copies in step if either the lists or the rules below ever change; ReservedNamesTest
 * holds the cases both must agree on.
 *
 * How a name is read (changed with the security audit of 2026-11-25, on the server and here):
 *  - letter by letter, each letter as the a-z it is OR LOOKS LIKE: a Cyrillic or Greek twin, a
 *    "fancy text" small capital, a fullwidth/bold/circled/accented form. Before, every character
 *    that was not a-z was simply dropped, so one look-alike letter ("Salog" typed with the Cyrillic
 *    letter that looks exactly like an a) was enough to get any word through.
 *  - WORD BY WORD. Anything that is not a letter separates two words (an apostrophe or accent does
 *    not: "Sa'ad" is one word). A name is reserved when one of its words CONTAINS a reserved word,
 *    when two or more words standing next to each other, joined, ARE one ("Ad min", "Sup-port",
 *    "Sa Log Help", "ad_min_ng"), or when all its letters together are one of the short words
 *    ("help"). Before, the name was judged as one long run of letters with every separator removed -
 *    which also "found" a reserved word across two ordinary words, and refused real names:
 *    "Muhammad Minjibir" (..ad min..), "Isa Logistics" (..sa log..), "Sa'ad Minna". The joined-words
 *    rule counts WHOLE words only, so those stay accepted: "Sa" + "Log" is "salog", "Isa" +
 *    "Logistics" is not.
 *  - three or more single letters in a row are read as one word, so "S a l o g" and "A.D.M.I.N" are
 *    still seen for what they spell while the initials in "A. D. Minjibir" stay initials.
 *
 * RESERVED_EXACT words (help, mod, root, team, null, undefined) only count when they are the WHOLE
 * name - a substring check would block real names that happen to contain them ("Modupe" has "mod").
 */
object ReservedNames {
    private val RESERVED_WORDS = listOf(
        "admin", "administrator", "salog", "support", "official", "moderator",
        "system", "security", "billing", "payments", "staff"
    )
    private val RESERVED_EXACT = setOf("help", "mod", "root", "team", "null", "undefined")

    // The longest reserved word: no run of joined words longer than this can be one.
    private val RESERVED_MAX_LEN = RESERVED_WORDS.maxOf { it.length }

    // Letters that are not a-z but look like one on a phone screen. The same table, entry for
    // entry, as LOOKALIKE in functions/index.js - a test on the server side compares the two files
    // (names-and-blocks.test.js, RW-8). Each one is written by its Unicode number, not as the letter
    // itself, so that no editor or encoding can quietly turn it into the plain letter it resembles.
    private val LOOKALIKE: Map<Char, Char> = mapOf(
        '\u0430' to 'a', '\u0251' to 'a', '\u03B1' to 'a', '\u1D00' to 'a',
        '\u0432' to 'b', '\u03B2' to 'b', '\u0299' to 'b', '\u0253' to 'b',
        '\u0441' to 'c', '\u03F2' to 'c', '\u1D04' to 'c',
        '\u0501' to 'd', '\u0257' to 'd', '\u0111' to 'd', '\u1D05' to 'd',
        '\u0435' to 'e', '\u0454' to 'e', '\u03B5' to 'e', '\u1D07' to 'e',
        '\uA730' to 'f',
        '\u0261' to 'g', '\u0262' to 'g',
        '\u04BB' to 'h', '\u043D' to 'h', '\u029C' to 'h',
        '\u0456' to 'i', '\u0131' to 'i', '\u0269' to 'i', '\u03B9' to 'i', '\u026A' to 'i',
        '\u0458' to 'j', '\u03F3' to 'j', '\u1D0A' to 'j',
        '\u043A' to 'k', '\u03BA' to 'k', '\u0199' to 'k', '\u1D0B' to 'k',
        '\u04CF' to 'l', '\u0142' to 'l', '\u029F' to 'l',
        '\u043C' to 'm', '\u1D0D' to 'm',
        '\u03B7' to 'n', '\u0274' to 'n',
        '\u043E' to 'o', '\u03BF' to 'o', '\u00F8' to 'o', '\u1D0F' to 'o',
        '\u0440' to 'p', '\u03C1' to 'p', '\u1D18' to 'p',
        '\u051B' to 'q',
        '\u0280' to 'r',
        '\u0455' to 's', '\u03C2' to 's', '\uA731' to 's',
        '\u0442' to 't', '\u03C4' to 't', '\u1D1B' to 't',
        '\u03C5' to 'u', '\u1D1C' to 'u',
        '\u03BD' to 'v', '\u1D20' to 'v',
        '\u051D' to 'w', '\u03C9' to 'w', '\u1D21' to 'w',
        '\u0445' to 'x', '\u03C7' to 'x',
        '\u0443' to 'y', '\u03B3' to 'y', '\u01B4' to 'y', '\u028F' to 'y',
        '\u1D22' to 'z',
        // Greek CAPITALS whose twin differs from their own small form's (capital Eta is an H, small
        // eta an n; capital Nu an N, small nu a v) - matched before anything is lower-cased.
        '\u0397' to 'h', '\u039C' to 'm', '\u039D' to 'n', '\u03A5' to 'y', '\u0396' to 'z'
    )

    // Apostrophes and accents belong to the word they are in; they do not split it.
    private val IN_WORD_MARKS = Regex("['\u2019\u02BC`\\p{M}]+")
    private val NOT_LETTERS = Regex("[^a-z]+")

    private fun foldLookalikes(s: String): String {
        val out = StringBuilder(s.length)
        for (ch in s) out.append(LOOKALIKE[ch] ?: ch)
        return out.toString()
    }

    /** The words of [s], each as plain a-z (see the comment on this object). */
    fun words(s: String?): List<String> {
        // Folded three times on purpose: on the raw text (for the capitals in the table), again once
        // lower-cased, and again after NFKD - which itself rewrites a few look-alikes into a different
        // letter, and is what unfolds an accented Cyrillic or Greek one.
        val lowered = foldLookalikes(foldLookalikes(s.orEmpty()).lowercase())
        val unfolded = foldLookalikes(Normalizer.normalize(lowered, Normalizer.Form.NFKD).lowercase())
        val raw = unfolded.replace(IN_WORD_MARKS, "").split(NOT_LETTERS).filter { it.isNotEmpty() }
        val out = ArrayList<String>()
        var i = 0
        while (i < raw.size) {
            var j = i
            while (j < raw.size && raw[j].length == 1) j++
            if (j - i >= 3) {
                out.add(raw.subList(i, j).joinToString(""))
                i = j
            } else {
                out.add(raw[i])
                i++
            }
        }
        return out
    }

    /**
     * Every run of two or more words standing next to each other in [w], joined together, as long as
     * the result is no longer than [maxLen] letters. Same as joinedRuns() in functions/index.js.
     */
    private fun joinedRuns(w: List<String>, maxLen: Int): List<String> {
        val out = ArrayList<String>()
        for (i in w.indices) {
            val joined = StringBuilder(w[i])
            for (j in i + 1 until w.size) {
                joined.append(w[j])
                if (joined.length > maxLen) break
                out.add(joined.toString())
            }
        }
        return out
    }

    fun hasReservedWord(s: String?): Boolean {
        val w = words(s)
        val all = w.joinToString("")
        return all in RESERVED_EXACT || all in RESERVED_WORDS ||
            w.any { word -> RESERVED_WORDS.any { word.contains(it) } } ||
            joinedRuns(w, RESERVED_MAX_LEN).any { it in RESERVED_WORDS }
    }
}

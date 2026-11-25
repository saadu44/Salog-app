package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Covers ReservedNames.hasReservedWord() - the app's copy of the server's reserved-name check
 * (hasReservedWord in functions/index.js). The two must give the same answer for the same name, so
 * the cases below are the same ones the server's own tests use
 * (functions/test/mocked/names-and-blocks.test.js, RW-1 to RW-5). Every look-alike letter is written
 * by its Unicode number on purpose: typed as the letter itself it could not be told apart, on
 * screen, from the plain letter it imitates.
 *
 * Three things changed with the security audit of 2026-11-25, all tested here:
 *  - a look-alike letter from another alphabet no longer hides a reserved word;
 *  - a name is read word by word, so real names that only contain a reserved word ACROSS two
 *    ordinary words ("Muhammad Minjibir", "Isa Logistics") are no longer refused;
 *  - words standing next to each other are also read joined together, so a reserved word typed as
 *    separate words is still refused wherever it stands in the name ("Sa Log Help", "ad_min_ng").
 */
class ReservedNamesTest {

    private fun refused(name: String?) = assertTrue("should be reserved: \"$name\"", ReservedNames.hasReservedWord(name))
    private fun accepted(name: String?) = assertFalse("should NOT be reserved: \"$name\"", ReservedNames.hasReservedWord(name))

    @Test
    fun `a reserved word is refused inside a longer word and as one word among several`() {
        for (name in listOf(
            "Salog", "salog", "SALOG Support", "SalogSupport", "xXadminXx", "salogofficial1",
            "The Real Admin", "Kano Customer Support", "the_real_admin", "Official", "Billing Dept", "Staff"
        )) refused(name)
    }

    @Test
    fun `a reserved word spelt out letter by letter is still refused`() {
        for (name in listOf("S a l o g", "S.a.l.o.g", "A.D.M.I.N", "s_u_p_p_o_r_t team")) refused(name)
    }

    @Test
    fun `a reserved word split in two is refused when it is the whole name`() {
        for (name in listOf("Ad min", "Sup-port", "Sa log", "ad.min", "Sa1log", "Sal-og")) refused(name)
    }

    @Test
    fun `a reserved word split into words next to each other is refused wherever it stands in the name`() {
        for (name in listOf(
            "Sa Log Help", "Sa log Nigeria", "Sal og team", "Kano Sup Port", "Ad min Kano", "Real Ad-Min Here",
            "S A Log Deals", "Of fi cial Store"
        )) refused(name)
    }

    @Test
    fun `an invisible character put inside a reserved word does not hide it`() {
        // Characters that take up no room on a screen, or look like a plain space: the name still
        // DISPLAYS as the reserved word. Each is built from its Unicode number - typed as itself it
        // could not be seen in this file either.
        val zeroWidthSpace = Char(0x200B)
        val zeroWidthJoiner = Char(0x200D)
        val softHyphen = Char(0x00AD)
        val noBreakSpace = Char(0x00A0)
        refused("Sa" + zeroWidthSpace + "log")
        refused("Sa" + zeroWidthSpace + "log Help")
        refused("Sal" + zeroWidthJoiner + "og Team")
        refused("Sup" + softHyphen + "port Help")
        refused("Sa" + noBreakSpace + "log Help")
    }

    @Test
    fun `words that only overlap a reserved word are not joined into one`() {
        // The reserved word has to begin where one word begins and end where another ends.
        for (name in listOf(
            "Sa Logan Ibrahim", "Sa Logistics Ltd", "Ad Minna Stores", "Isa Log Cabins", "Lisa Log Homes",
            "Bill Ingram Motors", "A D Minjibir", "Musa Sup Porter"
        )) accepted(name)
    }

    @Test
    fun `an apostrophe or an accent put inside a reserved word does not hide it`() {
        refused("Ad'min")
        refused("Sal\u00F3g")
        refused("S\u00E1log")
    }

    @Test
    fun `a line break or other white space does not hide a reserved word`() {
        refused("Salog\nSupport")
        refused("Good name\nAdmin")
        refused("Salog\tTeam")
    }

    @Test
    fun `the short words are refused only when they are the whole name`() {
        for (name in listOf("help", " Help! ", "MOD", "M. O. D.", "t-e-a-m", "root", "null", "undefined")) refused(name)
        for (name in listOf("Modupe Adeyemi", "Helpful Hands", "Teamwork Stores", "Rooted Farms", "Nullah Traders", "M. O. D. Abiola")) accepted(name)
    }

    @Test
    fun `look-alike letters from other alphabets are read as the letter they look like`() {
        refused("S\u0430log")                                             // one Cyrillic letter swapped in
        refused("\u0405\u0430l\u043Eg")                                   // a whole word in Cyrillic look-alikes
        refused("\u0405U\u0420\u0420\u041ER\u0422")                       // Cyrillic capitals
        refused("Su\u03C1\u03C1ort")                                      // Greek small letters
        refused("\u0391D\u039C\u0399\u039D")                              // Greek capitals
        refused("offi\u03F2ial")                                          // the c-shaped Greek lunate sigma
        refused("\uA731\u1D00\u029F\u1D0F\u0262 \uA731\u1D1C\u1D18\u1D18\u1D0F\u0280\u1D1B")   // "fancy text" small capitals
        refused("A\u0257min")                                             // a hooked Hausa letter standing in for a plain one
        refused("S\u0430\u0301log")                                       // an accented Cyrillic letter
    }

    @Test
    fun `styled forms of ordinary letters are read as the ordinary letter`() {
        refused("\uFF33\uFF41\uFF4C\uFF4F\uFF47")                                           // fullwidth
        refused("\uD835\uDC12\uD835\uDC1A\uD835\uDC25\uD835\uDC28\uD835\uDC20")             // mathematical bold
        refused("\u24C8\u24D0\u24DB\u24DE\u24D6")                                           // circled
    }

    @Test
    fun `real names that only spell a reserved word across two words are accepted`() {
        for (name in listOf(
            "Muhammad Minjibir", "Ahmad Minna", "Sa'ad Minjibir", "Sa\u2019ad Minna", "Hamad Mindaudu",   // ..ad min..
            "Isa Logistics", "Musa Logistics", "Hafsa Logo Designs", "Nafisa Logun",                     // ..sa log..
            "A. D. Minjibir", "S. A. Logistics", "A.D. Minna",                                           // initials stay initials
            "Bill Ingram", "Badmus Aminu"
        )) accepted(name)
    }

    @Test
    fun `ordinary names in any alphabet are accepted`() {
        for (name in listOf(
            "Musa Ibrahim", "Amina Yusuf", "Hauwa'u Bello", "Ngozi Okonjo-Iweala",
            "\u018Aanladi \u0198ofar",                                    // Hausa hooked letters
            "\u1E62\u1ECDl\u00E1 Ad\u00E9y\u1EB9m\u00ED",                 // Yoruba tone marks and dots
            "\u0418\u0432\u0430\u043D \u041F\u0435\u0442\u0440\u043E\u0432",   // Cyrillic
            "\u0393\u03B9\u03CE\u03C1\u03B3\u03BF\u03C2",                 // Greek
            "\u0645\u062D\u0645\u062F"                                    // Arabic
        )) accepted(name)
    }

    @Test
    fun `nothing at all is not a reserved name`() {
        accepted(null)
        accepted("")
        accepted("   ")
        accepted("12345")
    }

    @Test
    fun `usernames go through the same check`() {
        for (u in listOf("isa_logistics", "muhammad.minjibir", "amina_y", "helpful", "musa.logo", "sa_logan_ng", "bill_ingram", "ad_minna")) accepted(u)
        for (u in listOf(
            "salog_fan", "the_real_admin", "ad.min", "sa_log", "s_a_l_o_g", "support", "help", "x_official_x",
            "sa_log_ng", "sa.log.help", "ad_min_ng", "sup.port.ng"
        )) refused(u)
    }

    @Test
    fun `words are split on anything that is not a letter, and three or more single letters are joined`() {
        assertEquals(listOf("muhammad", "minjibir"), ReservedNames.words("Muhammad Minjibir"))
        assertEquals(listOf("saad", "minna"), ReservedNames.words("Sa'ad  Minna"))
        assertEquals(listOf("a", "d", "minjibir"), ReservedNames.words("A. D. Minjibir"))
        assertEquals(listOf("salog", "deals"), ReservedNames.words("S a l o g Deals"))
        assertEquals(listOf("sa", "log"), ReservedNames.words("Sa1log"))
        assertEquals(emptyList<String>(), ReservedNames.words("  42 !! "))
        assertEquals(emptyList<String>(), ReservedNames.words(null))
    }
}

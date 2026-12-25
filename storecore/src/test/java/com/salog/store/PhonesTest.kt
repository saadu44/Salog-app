package com.salog.store

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The world's countries and their telephone numbers (Phones.kt, with Google's libphonenumber): what sign-up asks, and
// that the server's list of calling codes (functions/countries.js DIAL, copied to contract/dial-codes.json) is the same.
// (Robolectric: org.json here is the real one, as on a phone)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PhonesTest {
    @Test fun `the server's calling codes are the world's`() {
        val text = javaClass.classLoader!!.getResource("contract/dial-codes.json")!!.readText()
        val o = JSONObject(text)
        val dial = o.getJSONObject("dial")
        val wrong = dial.keys().asSequence().filter { Phones.dial(it) != dial.getString(it) }.map { "$it ${dial.getString(it)} (libphonenumber: ${Phones.dial(it)})" }.toList()
        assertEquals(emptyList<String>(), wrong)
        val countries = o.getJSONArray("countries").let { a -> (0 until a.length()).map { a.getString(it) } }
        // every country of the world's list that has a code of its own has it on the server too
        assertEquals(emptyList<String>(), countries.filter { it in Phones.regions && !dial.has(it) })
        // and every country the server can be told is one these apps offer, and every one they offer the server takes
        assertEquals(emptyList<String>(), dial.keys().asSequence().filter { it !in Phones.regions }.toList())
        assertEquals(emptyList<String>(), Phones.regions.filter { !dial.has(it) })
    }

    @Test fun `a number written as its country writes it`() {
        assertEquals("+2348031234567", Phones.full("0803 123 4567", "NG"))
        assertEquals("+2348031234567", Phones.full("803 123 4567", "NG"))
        assertEquals("08031234567", Api.mobileNumber(Phones.full("0803-123-4567", "NG")))
        assertEquals("+447400123456", Phones.full("07400 123456", "GB"))
        assertEquals("+33612345678", Phones.full("06 12 34 56 78", "FR"))
        assertEquals("", Phones.full("0803", "NG"))
        assertEquals("", Phones.full("", "GB"))
        assertEquals("", Phones.full("hello", "FR"))
    }

    @Test fun `a number is grouped as it is typed, and still read the same`() {
        // libphonenumber's AsYouTypeFormatter, as the big apps group a number while one writes it (25 Dec 2026)
        val shown = Phones.asTyped("NG", "08031234567")
        assertTrue(shown, shown.contains(' '))
        assertEquals("08031234567", shown.filter { it.isDigit() })
        assertEquals("+2348031234567", Phones.full(shown, "NG"))
        assertEquals("", Phones.asTyped("NG", ""))
        assertEquals("+447400123456", Phones.full(Phones.asTyped("GB", "07400123456"), "GB"))   // (07700 900... is kept for films: no one's number)
    }

    @Test fun `a number written with its own code is that country's`() {
        assertEquals("+447400123456", Phones.full("+44 7400 123456", "NG"))
        assertEquals("+447400123456", Phones.full("0044 7400 123456", "NG"))
        assertEquals("GB", Phones.regionOf("+44 7400 123456"))
        assertEquals("NG", Phones.regionOf("+2348031234567"))
        assertEquals("", Phones.regionOf("0803 123 4567"))
        assertEquals("NG" to "0803 123 4567", Phones.split("08031234567", "GB"))
        assertEquals("GB", Phones.split("+447400123456", "NG").first)
    }

    @Test fun `every country's own example of a mobile number is taken, and kept by the server`() {
        val refused = Phones.regions.mapNotNull { r ->
            val ex = Phones.example(r)
            if (ex.isEmpty()) null
            else { val full = Phones.full(ex, r); if (full.isEmpty() || Api.mobileNumber(full).isEmpty()) "$r $ex -> $full" else null }
        }
        assertEquals(emptyList<String>(), refused)
        assertTrue(Phones.regions.size > 230)
    }

    @Test fun `a number kept, written for reading`() {
        assertEquals("0803 123 4567", Phones.pretty("08031234567"))
        assertEquals("+44 7400 123456", Phones.pretty("+447400123456"))
        assertEquals("", Phones.pretty(""))
        assertEquals("not a number", Phones.pretty("not a number"))
    }

    @Test fun `flags, codes, names and the search`() {
        assertEquals("\uD83C\uDDF3\uD83C\uDDEC", Phones.flag("NG"))
        assertEquals("234", Phones.dial("NG"))
        assertEquals("44", Phones.dial("gb"))
        assertEquals("", Phones.dial("ZZ"))
        assertEquals("Nigeria", Phones.name("NG", "en"))
        assertEquals("Allemagne", Phones.name("DE", "fr"))
        // Hausa, Yoruba and Igbo from the names kept with the app (CLDR), whatever the phone has (25 Dec 2026);
        // Hausa "Najeriya" as the official Hausa name spells it, and Niger in Yoruba not "Nàìjá" (that is Nigeria too)
        assertEquals("Najeriya", Phones.name("NG", "ha"))
        assertEquals("Nijẹr", Phones.name("NE", "yo"))
        assertEquals("Amurka", Phones.name("US", "ha"))
        assertEquals("Nàìjíríà", Phones.name("NG", "yo"))
        assertEquals("Naịjịrịa", Phones.name("NG", "ig"))
        assertTrue(Phones.matches("GB", "en", "+44"))
        assertTrue(Phones.matches("GB", "en", "united king"))
        assertTrue(Phones.matches("GB", "en", "gb"))
        assertFalse(Phones.matches("NG", "en", "+44"))
        assertTrue(Phones.matches("NG", "en", ""))
        val all = Phones.sorted("en")
        assertEquals(Phones.regions.size, all.toSet().size)
        assertEquals("AF", all.first())
    }
}

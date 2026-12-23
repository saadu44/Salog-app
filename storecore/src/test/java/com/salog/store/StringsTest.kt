package com.salog.store

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The shop in French, Arabic, Yoruba and Igbo (i18n/store-strings.json): whole sentences, sentences with something in
// them, the units, Arabic read right to left, and English for anything not translated.
// (Robolectric: org.json here is the real one, as on a phone - the table is read with it)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StringsTest {
    private var was = "en"
    @Before fun keep() { was = T.lang }
    @After fun back() { T.lang = was }

    @Test fun `whole sentences in each language`() {
        T.lang = "fr"; assertEquals("Panier", T.t("Basket", "Kwando"))
        T.lang = "ar"; assertEquals("السلة", T.t("Basket", "Kwando"))
        T.lang = "yo"; assertEquals("Agbọ̀n", T.t("Basket", "Kwando"))
        T.lang = "ig"; assertEquals("Nkata", T.t("Basket", "Kwando"))
        T.lang = "ha"; assertEquals("Kwando", T.t("Basket", "Kwando"))
        T.lang = "en"; assertEquals("Basket", T.t("Basket", "Kwando"))
    }

    @Test fun `a sentence with something in it`() {
        T.lang = "fr"
        assertEquals("Plus que 4", T.t("Only 4 left", "Saura 4 kawai"))
        assertEquals("Vous devez ₦5,000 sur votre limite de ₦20,000 · 14 jours pour payer chaque commande",
            T.t("You owe ₦5,000 of your ₦20,000 limit · 14 days to pay each order", ""))
        T.lang = "yo"
        assertEquals("{1} péré ló kù".replace("{1}", "4"), T.t("Only 4 left", "Saura 4 kawai"))
    }

    @Test fun `the front page's words (23 Dec 2026)`() {
        T.lang = "fr"
        assertEquals("Dès 10 : ₦13,200", T.t("From 10: ₦13,200", "Daga 10: ₦13,200"))
        assertEquals("Rechercher dans Salog Store", T.t("Search Salog Store", "Nemo kaya a Salog Store"))
        assertEquals("Vous devez ₦120,000 sur votre limite de ₦500,000", T.t("You owe ₦120,000 of your ₦500,000 limit", ""))
        // the whole sentence with the days is still its own, not this shorter one
        assertEquals("Vous devez ₦5,000 sur votre limite de ₦20,000 · 14 jours pour payer chaque commande",
            T.t("You owe ₦5,000 of your ₦20,000 limit · 14 days to pay each order", ""))
        assertEquals("Rechercher dans la boutique", T.t("Search the shop", "Nemo kaya a shago"))
        T.lang = "yo"; assertEquals("Ọjà 3", T.t("3 items", "Kaya 3")); assertEquals("Ọjà kan", T.t("1 item", "Kaya ɗaya"))
        T.lang = "ar"; assertEquals("خصم حتى 25%", T.t("Up to 25% off", "Ragi har zuwa 25%"))
        T.lang = "ig"; assertEquals("Oke gị bụ ₦500,000", T.t("Your limit is ₦500,000", ""))
    }

    // Each sentence with something in it is said by its own translation - even when what is in it has spaces, which
    // "{1} {2}" (any two things with a space between) matched before 23 Dec 2026, keeping "{1} left", "Add {1}",
    // "Basket ({1})", "To {1}" ... in English in all four languages.
    @Test fun `every sentence with something in it is said by its own translation`() {
        val text = Strings::class.java.classLoader!!.getResourceAsStream("i18n/store-strings.json")!!.bufferedReader(Charsets.UTF_8).use { it.readText() }
        val ps = org.json.JSONObject(text).getJSONArray("patterns")
        val fill = { s: String -> Regex("\\{(\\d)\\}").replace(s) { m -> "v${m.groupValues[1]} w" } }
        var checked = 0
        for (i in 0 until ps.length()) {
            val p = ps.getJSONObject(i)
            val en = p.getString("en")
            val tr = p.getJSONArray("tr")
            listOf("fr", "ar", "yo", "ig").forEachIndexed { at, lang ->
                T.lang = lang
                assertEquals("$en ($lang)", fill(tr.getString(at)), T.t(fill(en), ""))
                checked++
            }
        }
        assertTrue("$checked", checked > 150)
        T.lang = "fr"
        assertEquals("4 restant", T.t("4 left", "saura 4")); assertEquals("Panier (3)", T.t("Basket (3)", "Kwando (3)")); assertEquals("Vers Kano", T.t("To Kano", "Zuwa Kano"))
    }

    @Test fun `not translated - said in English`() {
        T.lang = "ig"
        assertEquals("Something nobody wrote down", T.t("Something nobody wrote down", "Wani abu"))
    }

    @Test fun `units`() {
        T.lang = "fr"; assertEquals("cartons", unitWord("carton", 3)); assertEquals("carton", unitWord("carton", 1))
        T.lang = "ar"; assertEquals("أكياس", unitWord("bag", 2))
        T.lang = "ig"; assertEquals("iberibe", unitWord("something-new", 2))
    }

    @Test fun `Arabic from right to left, the others not`() {
        T.lang = "ar"; assertTrue(T.rtl)
        for (l in listOf("en", "ha", "fr", "yo", "ig")) { T.lang = l; assertFalse(l, T.rtl) }
        T.hausa = true; assertEquals("ha", T.lang)
        assertEquals("fr", T.phoneLang("fr")); assertEquals("en", T.phoneLang("de")); assertEquals("en", T.phoneLang(null))
    }
}

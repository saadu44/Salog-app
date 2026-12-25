package com.salog.store

import com.google.i18n.phonenumbers.NumberParseException
import com.google.i18n.phonenumbers.PhoneNumberUtil
import com.google.i18n.phonenumbers.PhoneNumberUtil.PhoneNumberFormat
import com.google.i18n.phonenumbers.PhoneNumberUtil.PhoneNumberType
import java.text.Collator
import java.util.Locale

/**
 * THE COUNTRIES OF THE WORLD AND THEIR TELEPHONE NUMBERS, as the world's apps ask for them at sign-up: a country chosen
 * from a list (its flag, its name in the person's language, its code), and a number written as it is written in that
 * country ("0803 123 4567", "07700 900123", "06 12 34 56 78"), checked against that country's own rules - Google's
 * libphonenumber, which Android and the big apps use. Used by Salog Store and by Salog itself (it embeds this library).
 *
 * What is sent to the server is the number in the world's form (+ and the country code), which the server keeps as it
 * always has (functions/phones.js: a Nigerian one as 0 and ten digits, another as +code) - so Api.mobileNumber() is
 * still the last word on what is kept. The list of countries and codes is the server's too (functions/countries.js
 * DIAL; DialCodesTest checks it against this library).
 */
object Phones {
    private val util: PhoneNumberUtil by lazy { PhoneNumberUtil.getInstance() }

    /** Every country with a telephone code of its own, by its two-letter code. */
    val regions: List<String> by lazy { util.supportedRegions.filter { it.length == 2 }.sorted() }

    /** Its calling code: "234" for "NG"; "" for one there is no such country. */
    fun dial(region: String): String = util.getCountryCodeForRegion(region.uppercase()).let { if (it > 0) it.toString() else "" }

    /** Its flag, from its two letters (the way phones draw flags): "🇳🇬". */
    fun flag(region: String): String {
        val r = region.uppercase()
        if (r.length != 2 || !r.all { it in 'A'..'Z' }) return "🏳"
        return String(Character.toChars(0x1F1E6 + (r[0] - 'A'))) + String(Character.toChars(0x1F1E6 + (r[1] - 'A')))
    }

    /**
     * The countries' names in Hausa, Yoruba and Igbo from CLDR 48 (i18n/country-names.json, 25 Dec 2026): many phones have
     * none in these languages, or older ones, so they are kept here and every phone shows the same. Only the names that
     * differ from the English one are kept - Igbo itself calls most countries by their English names ("United States").
     */
    private val bundled: Map<String, Map<String, String>> by lazy {
        try {
            val text = Phones::class.java.classLoader!!.getResourceAsStream("i18n/country-names.json")!!.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val langs = org.json.JSONObject(text).getJSONObject("langs")
            langs.keys().asSequence().associateWith { l -> langs.getJSONObject(l).let { o -> o.keys().asSequence().associateWith { o.getString(it) } } }
        } catch (e: Exception) { emptyMap() }
    }

    /** Its name in the person's language ("Nigeria", "نيجيريا", "Najeriya", "Nàìjíríà"), or in English when there is none. */
    fun name(region: String, lang: String): String {
        val r = region.uppercase()
        bundled[lang]?.get(r)?.let { return it }
        val inLang = try { Locale("", r).getDisplayCountry(Locale(lang)) } catch (e: Exception) { "" }
        return inLang.ifBlank { try { Locale("", r).getDisplayCountry(Locale.ENGLISH) } catch (e: Exception) { r } }.ifBlank { r }
    }

    /** All of them in the order of their names in that language (as the person reads them), each once. */
    fun sorted(lang: String): List<String> {
        val c = try { Collator.getInstance(Locale(lang)) } catch (e: Exception) { Collator.getInstance() }
        return regions.sortedWith { a, b -> c.compare(name(a, lang), name(b, lang)) }
    }

    /** Whether a country fits what is searched for: its name (in that language or English), its two letters, or its code ("+44", "44"). */
    fun matches(region: String, lang: String, typed: String): Boolean {
        val q = typed.trim().lowercase(Locale.ROOT)
        if (q.isEmpty()) return true
        val digits = q.filter { it.isDigit() }
        if (digits.isNotEmpty() && q.trimStart('+').all { it.isDigit() }) return dial(region).startsWith(digits)
        return name(region, lang).lowercase().contains(q) || name(region, "en").lowercase(Locale.ROOT).contains(q) || region.lowercase(Locale.ROOT) == q
    }

    /** A mobile number of that country as its people write it, to show as an example ("0802 123 4567"); "" when none is known. */
    fun example(region: String): String = try {
        util.getExampleNumberForType(region.uppercase(), PhoneNumberType.MOBILE)?.let { util.format(it, PhoneNumberFormat.NATIONAL) } ?: ""
    } catch (e: Exception) { "" }

    private val ANSWERS = setOf(PhoneNumberType.MOBILE, PhoneNumberType.FIXED_LINE_OR_MOBILE, PhoneNumberType.PERSONAL_NUMBER)

    /**
     * The number in the world's form ("+2348031234567"), when what was written is a number one can be reached on
     * (a mobile) in that country; "" when it is not. Written with + (or 00) and another code, it is that country's.
     */
    fun full(typed: String, region: String): String = try {
        val t = typed.trim().let { if (it.startsWith("00")) "+" + it.drop(2) else it }
        val n = util.parse(t, region.uppercase())
        if (util.isValidNumber(n) && util.getNumberType(n) in ANSWERS) util.format(n, PhoneNumberFormat.E164) else ""
    } catch (e: NumberParseException) { "" } catch (e: Exception) { "" }

    /**
     * A number as it is being typed, grouped as its country writes it ("08031234567" → "0803 123 4567"), as the big
     * apps do while one types (libphonenumber's AsYouTypeFormatter). Only its digits count; what is not one yet stays.
     */
    fun asTyped(region: String, typed: String): String = try {
        val f = util.getAsYouTypeFormatter(region.uppercase())
        var out = ""
        for (c in typed) if (c.isDigit()) out = f.inputDigit(c)
        if (out.isEmpty()) typed else out
    } catch (e: Exception) { typed }

    /** The country a number written with + is from ("+447700900123" → "GB"); "" when that is not known. */
    fun regionOf(typed: String): String = try {
        val t = typed.trim().let { if (it.startsWith("00")) "+" + it.drop(2) else it }
        if (!t.startsWith("+")) "" else util.getRegionCodeForNumber(util.parse(t, "ZZ")) ?: ""
    } catch (e: Exception) { "" }

    /** A number kept ("08031234567" or "+447700900123") split into its country and the number as written there ("0803 123 4567"), to show it again. */
    fun split(kept: String, fallback: String): Pair<String, String> = try {
        val k = kept.trim()
        val n = util.parse(k, if (k.startsWith("+")) "ZZ" else "NG")
        val region = util.getRegionCodeForNumber(n) ?: fallback
        region to util.format(n, PhoneNumberFormat.NATIONAL)
    } catch (e: Exception) { fallback to kept }

    /** A number kept, written for reading: a Nigerian one as Nigerians write it ("0803 123 4567"), another with its code ("+44 7400 123456"). */
    fun pretty(kept: String): String {
        val k = kept.trim()
        if (k.isEmpty()) return ""
        return try {
            val n = util.parse(k, if (k.startsWith("+")) "ZZ" else "NG")
            util.format(n, if (k.startsWith("+")) PhoneNumberFormat.INTERNATIONAL else PhoneNumberFormat.NATIONAL)
        } catch (e: Exception) { k }
    }

    /**
     * The country the phone is in, as the world's apps guess it before asking: its SIM's, else the network's, else the
     * phone's own setting; Nigeria when none is known. Only ever a first choice: the person can choose another.
     */
    fun guess(context: android.content.Context): String {
        val tm = try { context.getSystemService(android.content.Context.TELEPHONY_SERVICE) as? android.telephony.TelephonyManager } catch (e: Exception) { null }
        val seen = listOfNotNull(
            try { tm?.simCountryIso } catch (e: Exception) { null },
            try { tm?.networkCountryIso } catch (e: Exception) { null },
            try { Locale.getDefault().country } catch (e: Exception) { null },
        )
        return seen.map { it.uppercase(Locale.ROOT) }.firstOrNull { it.length == 2 && it in regions } ?: "NG"
    }
}

package com.example.util

import android.content.Context
import android.os.Build
import com.salog.store.T

/**
 * SALOG'S WORDS IN OTHER LANGUAGES (25 Dec 2026): Hausa, French, Arabic, Yoruba and Igbo, keyed by the English -
 * i18n/salog-strings.json, a resource of this app, made the same way as the Store's (storecore Core.kt, Strings).
 * "exact" holds whole sentences; "patterns" those with something in them ("{1} followers"), found by matching the English
 * as it was said. A sentence with no translation yet is said in English. Read once, the first time it is needed.
 */
object Words {
    private var langs: List<String> = emptyList()
    private var exact: Map<String, List<String>> = emptyMap()
    /** A sentence with holes. [nest]: what fills its holes is itself words of the app or of Salog's server (a reason, an
     *  error: "Could not save the product. {1}"), said in the language too - never set where a hole holds a name or a title. */
    private class Pat(val re: Regex, val tr: List<String>, val nest: Boolean)
    private var patterns: List<Pat> = emptyList()
    private val seen = java.util.concurrent.ConcurrentHashMap<String, String>()
    @Volatile private var loaded = false

    private fun load() {
        if (loaded) return
        synchronized(this) {
            if (loaded) return
            try {
                val text = Words::class.java.classLoader!!.getResourceAsStream("i18n/salog-strings.json")!!
                    .bufferedReader(Charsets.UTF_8).use { it.readText() }
                val o = org.json.JSONObject(text)
                val ls = o.getJSONArray("langs"); langs = (0 until ls.length()).map { ls.getString(it) }
                val ex = o.getJSONObject("exact")
                exact = ex.keys().asSequence().associateWith { k -> ex.getJSONArray(k).let { a -> (0 until a.length()).map { a.getString(it) } } }
                val ps = o.getJSONArray("patterns")
                patterns = (0 until ps.length()).map { ps.getJSONObject(it) }.map { p ->
                    val en = p.getString("en")
                    // "{1} followers" -> ^(.+?) followers$ : the words as they are, each {n} anything
                    val re = Regex("^" + Regex("\\{(\\d)\\}").split(en).joinToString("(.+?)") { Regex.escape(it) } + "$", RegexOption.DOT_MATCHES_ALL)
                    val order = Regex("\\{(\\d)\\}").findAll(en).map { it.groupValues[1] }.toList()
                    val tr = p.getJSONArray("tr").let { a -> (0 until a.length()).map { a.getString(it) } }
                    Regex("\\{\\d\\}").replace(en, "").length to Pat(re, tr.map { t -> order.foldIndexed(t) { i, acc, n -> acc.replace("{$n}", "\u0000${i + 1}\u0000") } }, p.optBoolean("nest", false))
                }
                    // the most particular first (the most words of its own, then the longest)
                    .sortedWith(compareByDescending<Pair<Int, Pat>> { it.first }.thenByDescending { it.second.re.pattern.length })
                    .map { it.second }
            } catch (e: Exception) { /* none: English */ }
            loaded = true
        }
    }

    fun of(lang: String, english: String): String {
        load()
        val at = langs.indexOf(lang)
        if (at < 0) return english
        exact[english]?.let { return it.getOrNull(at)?.takeIf { s -> s.isNotEmpty() } ?: english }
        return seen.getOrPut("$lang|$english") {
            for (p in patterns) {
                val m = p.re.matchEntire(english) ?: continue
                var out = p.tr.getOrNull(at)?.takeIf { it.isNotEmpty() } ?: return@getOrPut english
                // a hole of a "nest" sentence is itself said in the language (always shorter than the whole, so this ends)
                m.groupValues.drop(1).forEachIndexed { i, v -> out = out.replace("\u0000${i + 1}\u0000", if (p.nest) of(lang, v) else v) }
                return@getOrPut out
            }
            english
        }
    }

    /** Every English sentence that has a translation (for the tests). */
    fun known(): Set<String> { load(); return exact.keys }

    /** The translation kept under [key] exactly (no patterns), or null: for words that mean two things ("context|word"). */
    fun exactOrNull(lang: String, key: String): String? {
        load()
        val at = langs.indexOf(lang)
        if (at < 0) return null
        return exact[key]?.getOrNull(at)?.takeIf { it.isNotEmpty() }
    }
}

/**
 * [english] in the language the app is showing - the phone's own, or the one chosen in Settings - or in English where there
 * is no translation yet. Read inside a composable, the words change the moment the language does.
 */
fun tr(english: String): String {
    val lang = T.lang
    if (lang == "en" || english.isBlank()) return english
    return Words.of(lang, english)
}

/**
 * The app's language as a Locale, for dates - the names of months and days, "SF"/"YM" in Hausa for am/pm (25 Dec 2026):
 * the language Salog shows, even when it is not the phone's. Arabic with the digits 0-9 that Salog's prices and counts use.
 */
fun appLocale(): java.util.Locale =
    if (T.lang == "ar") java.util.Locale.forLanguageTag("ar-u-nu-latn") else java.util.Locale.forLanguageTag(T.lang)

/**
 * How long ago, as a post's or a comment's header says it ("Just now", "5m", "3h", "2d", "1w"), in the app's language
 * (25 Dec 2026): "minti 5", "5 min", "5 د"... - the short forms are kept as "age|{1}m" and so on in i18n/salog-strings.json,
 * so they can only ever match these. A date (an older post) is already written in the app's language: left as it is.
 */
private val shortAge = Regex("^\\d+[mhdw]$")
fun shownAge(english: String): String = when {
    T.lang == "en" -> english
    english == "Just now" -> tr(english)
    shortAge.matches(english) -> Words.of(T.lang, "age|$english").let { if (it.startsWith("age|")) english else it }
    else -> english
}

/**
 * [english] as it is said in one [context] (25 Dec 2026): a word that means two things in another language is kept
 * once more as "context|word" in i18n/salog-strings.json - "Following" is "Kana bi" on a button (you follow them),
 * "Waɗanda kake bi" on the feed's tab, and a market category called "Home" is a house, not the Home tab. In English, or
 * where the context has no word of its own, it is [tr] as usual.
 */
fun trIn(context: String, english: String): String {
    val lang = T.lang
    if (lang == "en" || english.isBlank()) return english
    return Words.exactOrNull(lang, "$context|$english") ?: Words.of(lang, english)
}

/**
 * WORDS SALOG'S SERVER WROTE (25 Dec 2026): a notification's title and text, a step of an order's history. They are kept in
 * English, as they were sent, and shown in the app's language here - so they follow a change of language, even the ones
 * that came before it. Someone's own words are left as they were written, even where they read like one of Salog's
 * sentences ("Done", "Pay me"): what a like, comment or reply is about, a chat message, a Page's post and its name, a
 * reply from Salog Support, a message in a dispute, the note on a listing that was not approved.
 */
object ServerWords {
    private val ownTextTypes = setOf(
        com.example.data.model.NotificationType.LIKE, com.example.data.model.NotificationType.COMMENT,
        com.example.data.model.NotificationType.REPLY, com.example.data.model.NotificationType.MESSAGE
    )
    /** Titles whose text is a person's own words, not Salog's. */
    private val ownTextTitles = setOf("Salog Support replied", "New message about your dispute", "Your listing was not approved")

    /** A Page's post (INFO with a post): its title is the Page's name. */
    private fun pagePost(type: String, relatedId: String?) = type == com.example.data.model.NotificationType.INFO && !relatedId.isNullOrBlank()

    fun title(title: String, type: String = "", relatedId: String? = null): String =
        if (pagePost(type, relatedId)) title else tr(title)

    fun text(title: String, text: String, type: String = "", relatedId: String? = null): String =
        if (type in ownTextTypes || title in ownTextTitles || pagePost(type, relatedId)) text else tr(text)
}

/**
 * A chat's last message, or the one a reply quotes, as a screen shows it (25 Dec 2026): the app's own words for what has no
 * words of its own - a photo, a voice message, an offer, a deleted message - begin with their sign ("📷 Photo", "💰 Price
 * Offer: ₦5,000.00") and are shown in the app's language; what a person wrote stays as they wrote it.
 */
private val ownSign = Regex("^(📷|🎤|🎬|🚫|💰|✅|💸|❌|🤝)")
fun shownPreview(text: String): String = if (ownSign.containsMatchIn(text)) tr(text) else text

/**
 * The words of the country and phone fields Salog borrows from Salog Store (storecore PhoneField), in the app's language.
 */
fun salogPhoneWords() = com.salog.store.ui.PhoneWords(
    country = tr("Country"), phone = tr("Phone number"), chooseCountry = tr("Choose your country"),
    search = tr("Search for a country or code"), close = tr("Close"), none = tr("No country by that name"),
)

/**
 * The app's language (25 Dec 2026), as the big apps do it: the phone's language unless another is chosen - in Salog's
 * Settings or, on Android 13 and newer, in the phone's own Settings > Apps > Salog > Language (the two are kept as one).
 */
object SalogLanguage {
    /** null: the phone's language; then each language the app speaks. */
    val choices: List<String?> get() = listOf<String?>(null) + T.LANGS

    /** On opening, and whenever the phone's settings change: take the language the phone's Settings hold for Salog. */
    fun sync(context: Context) {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                val app = context.getSystemService(android.app.LocaleManager::class.java)?.applicationLocales
                if (app != null) {
                    val code = if (app.isEmpty) null else app[0]?.language
                    T.choose(context, code?.takeIf { it in T.LANGS })
                    return
                }
            } catch (_: Throwable) { }
        }
        T.load(context)
    }

    fun choose(context: Context, code: String?) {
        T.choose(context, code)
        if (Build.VERSION.SDK_INT >= 33) try {
            context.getSystemService(android.app.LocaleManager::class.java)?.applicationLocales =
                if (code == null) android.os.LocaleList.getEmptyLocaleList() else android.os.LocaleList.forLanguageTags(code)
        } catch (_: Throwable) { }
    }

    /** A language's name, in itself ("Hausa", "Français"); null: the phone's. */
    fun name(code: String?): String = if (code == null) tr("Same as the phone") else T.NAMES[code] ?: code
}

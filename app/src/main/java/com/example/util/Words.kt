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
    private var patterns: List<Pair<Regex, List<String>>> = emptyList()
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
                    Triple(Regex("\\{\\d\\}").replace(en, "").length, re, tr.map { t -> order.foldIndexed(t) { i, acc, n -> acc.replace("{$n}", "\u0000${i + 1}\u0000") } })
                }
                    // the most particular first (the most words of its own, then the longest)
                    .sortedWith(compareByDescending<Triple<Int, Regex, List<String>>> { it.first }.thenByDescending { it.second.pattern.length })
                    .map { it.second to it.third }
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
            for ((re, tr) in patterns) {
                val m = re.matchEntire(english) ?: continue
                var out = tr.getOrNull(at)?.takeIf { it.isNotEmpty() } ?: return@getOrPut english
                m.groupValues.drop(1).forEachIndexed { i, v -> out = out.replace("\u0000${i + 1}\u0000", v) }
                return@getOrPut out
            }
            english
        }
    }

    /** Every English sentence that has a translation (for the tests). */
    fun known(): Set<String> { load(); return exact.keys }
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

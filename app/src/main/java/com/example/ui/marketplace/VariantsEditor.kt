package com.example.ui.marketplace

import com.example.util.tr
import com.example.ui.components.textHeight
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AddAPhoto
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.Product
import com.example.data.model.ProductVariants
import com.example.data.model.VariantAttr
import com.example.data.model.parseProductVariants

/** One EXTRA option group beyond the built-in Size/Color sections below (see [VariantsEditorState]),
 *  e.g. a seller adds "Material" with values ["Leather","Canvas"]. Size and Color never use this -
 *  they're their own always-visible sections precisely so naming them correctly is never the
 *  seller's job. Each choice is added one at a time (typed, then Add) instead of a single
 *  comma-separated text field - easier to read back and nothing to silently mis-split on a comma. */
class VariantAttrRow(name: String, initialValues: List<String> = emptyList()) {
    var name by mutableStateOf(name)
    val values: SnapshotStateList<String> = mutableStateListOf<String>().apply { addAll(initialValues) }
}

/** Root words/spellings that mark an option group as the Size one, so an existing listing's Size
 *  values load into the dedicated Size section below instead of the generic "other option" list. */
private val SIZE_ATTR_ROOTS = listOf("size", "girma")

private fun isSizeAttr(attrName: String): Boolean {
    val n = attrName.lowercase()
    return SIZE_ATTR_ROOTS.any { n.contains(it) }
}

/**
 * All of one listing's variant-editor state: the two built-in Size and Color sections (always
 * shown, nothing to name - the seller only ever adds values) plus any extra option added beyond
 * those via "Add another option". Loading an existing product sorts its saved groups into
 * Size / Color / "other" by name - keeping each matched group's EXACT original name rather than
 * forcing it to the literal word "Size"/"Color" - because that name is part of every
 * stock-per-combination key already saved for this listing; silently renaming it here would orphan
 * every stock count already entered. See [stockByKey] for the same care around key ORDER.
 */
class VariantsEditorState(product: Product?) {
    private val saved = parseProductVariants(product?.variantsJson)
    private val savedAttrs = saved?.attrs.orEmpty()
    private val savedSize = savedAttrs.firstOrNull { isSizeAttr(it.name) }
    private val savedColor = savedAttrs.firstOrNull { isColorAttr(it.name) }

    var sizeAttrName by mutableStateOf(savedSize?.name ?: "Size")
    var colorAttrName by mutableStateOf(savedColor?.name ?: "Color")
    val sizeValues: SnapshotStateList<String> = mutableStateListOf<String>().apply { addAll(savedSize?.values.orEmpty()) }
    val colorValues: SnapshotStateList<String> = mutableStateListOf<String>().apply { addAll(savedColor?.values.orEmpty()) }
    val colorImages: SnapshotStateMap<String, String> = mutableStateMapOf<String, String>().apply {
        saved?.images?.forEach { (k, v) -> put(k, v) }
    }
    val otherRows: SnapshotStateList<VariantAttrRow> = mutableStateListOf<VariantAttrRow>().apply {
        savedAttrs.filter { it !== savedSize && it !== savedColor }.forEach { add(VariantAttrRow(it.name, it.values)) }
    }
    // Stock keys are built from attrs IN ORDER (e.g. "Size: M, Color: Black" - see
    // ProductVariants.keyFor), and this editor always writes Size first, then Color, then any other
    // option, no matter what order they were originally saved in. Re-keyed here to that same fixed
    // order so a listing whose Color happened to be saved before Size (from the old free-form
    // editor, where the seller could add rows in any order) still matches every stock count already
    // entered, instead of silently losing them and asking the seller to redo the whole list.
    val stockByKey: SnapshotStateMap<String, String> = mutableStateMapOf<String, String>().apply {
        val orderedNames = listOfNotNull(savedSize?.name, savedColor?.name) +
            savedAttrs.filter { it !== savedSize && it !== savedColor }.map { it.name }
        saved?.stock?.forEach { (oldKey, v) ->
            val pairs = oldKey.split(", ").mapNotNull { part ->
                val idx = part.indexOf(": ")
                if (idx < 0) null else part.substring(0, idx) to part.substring(idx + 2)
            }.toMap()
            val newKey = orderedNames.joinToString(", ") { n -> "$n: ${pairs[n] ?: ""}" }
            put(newKey, v.toString())
        }
    }

    // A Size+Color combination whose key never made it into stockByKey above was deliberately left
    // out of this listing's saved stock the last time it was edited (see the "not offered in this
    // colour" switch in ColorStockGroup, below) - remembered here so re-opening the listing shows
    // that switch already off, instead of showing the combination as newly available with an empty
    // stock box. Only inferred when the saved listing had JUST Size+Color (nothing else) - that's
    // the only shape the grouped switch view ever applies to.
    val excludedKeys: SnapshotStateMap<String, Boolean> = mutableStateMapOf<String, Boolean>().apply {
        if (savedSize != null && savedColor != null && savedAttrs.size == 2) {
            for (s in savedSize.values) for (c in savedColor.values) {
                val k = "${savedSize.name}: $s, ${savedColor.name}: $c"
                if (k !in stockByKey) put(k, true)
            }
        }
    }

    /** True once the seller has entered at least one real choice somewhere - i.e. this listing will
     *  be saved with per-combination stock instead of the one plain "in stock" count. */
    fun hasAnyChoice(): Boolean =
        sizeValues.isNotEmpty() || colorValues.isNotEmpty() || otherRows.any { it.name.isNotBlank() && it.values.isNotEmpty() }
}

/**
 * Checks the current Size/Color/other state and builds the final ProductVariants (option groups +
 * a stock count for every combination), or returns an error to show the seller. Nothing entered
 * anywhere is not an error - it just means this listing stays a plain, single-stock product (first
 * of the Pair is null, second is null too).
 */
fun validateVariants(state: VariantsEditorState): Pair<ProductVariants?, String?> {
    val attrs = mutableListOf<VariantAttr>()
    val usedNames = mutableSetOf<String>()
    if (state.sizeValues.isNotEmpty()) {
        if (state.sizeValues.size > 20) return null to "Size has too many choices (20 max)."
        val name = state.sizeAttrName.trim().ifBlank { "Size" }
        usedNames.add(name.lowercase())
        attrs.add(VariantAttr(name, state.sizeValues.distinct()))
    }
    if (state.colorValues.isNotEmpty()) {
        if (state.colorValues.size > 20) return null to "Color has too many choices (20 max)."
        val name = state.colorAttrName.trim().ifBlank { "Color" }
        if (!usedNames.add(name.lowercase())) return null to "\"$name\" is listed twice. Remove the repeat."
        attrs.add(VariantAttr(name, state.colorValues.distinct()))
    }
    for (r in state.otherRows) {
        val name = r.name.trim()
        if (name.isBlank()) return null to "Name every option (e.g. Material)."
        if (!usedNames.add(name.lowercase())) return null to "\"$name\" is listed twice. Remove the repeat."
        val values = r.values.distinct()
        if (values.isEmpty()) return null to "Add at least one choice for \"$name\" (e.g. S, M, L)."
        if (values.size > 20) return null to "\"$name\" has too many choices (20 max)."
        attrs.add(VariantAttr(name, values))
    }
    if (attrs.isEmpty()) return null to null
    val keys = ProductVariants(attrs, emptyMap()).allKeys()
    if (keys.size > 60) return null to "That's ${keys.size} combinations in total - please use fewer choices (60 max)."
    val stock = LinkedHashMap<String, Int>()
    for (key in keys) {
        // Turned off with the "not offered in this colour" switch - simply not sold in that
        // combination, not an error, so nothing is required or stored for it.
        if (key in state.excludedKeys) continue
        val n = state.stockByKey[key]?.trim()?.toIntOrNull()
        if (n == null || n < 0) return null to "Enter the stock for every combination below (0 if none right now)."
        stock[key] = n
    }
    if (stock.isEmpty()) return null to "You've turned off every combination - leave at least one available."
    val allValues = attrs.flatMap { it.values }.toSet()
    val images = state.colorImages.filterKeys { it in allValues }.filterValues { it.isNotBlank() }
    return ProductVariants(attrs, stock, images) to null
}

// ============================================================================
// Shared look for both the seller's editor and the buyer's picker: an option
// named "Color"/"Colour"/"Launi" shows as a little swatch instead of plain text,
// everything else as a rounded pill. Keeping this in one place means a buyer
// sees exactly the same swatch colour the seller saw while setting it up.
// ============================================================================

private val NAMED_SWATCH_COLORS: List<Pair<String, Color>> = listOf(
    "black" to Color(0xFF111111), "baki" to Color(0xFF111111),
    "white" to Color(0xFFFFFFFF), "fari" to Color(0xFFFFFFFF),
    "navy" to Color(0xFF1E3A8A),
    "blue" to Color(0xFF2563EB), "shuɗi" to Color(0xFF2563EB), "shudi" to Color(0xFF2563EB),
    "red" to Color(0xFFDC2626), "ja" to Color(0xFFDC2626),
    "maroon" to Color(0xFF7F1D1D),
    "pink" to Color(0xFFEC4899),
    "purple" to Color(0xFF9333EA),
    "orange" to Color(0xFFF97316),
    "yellow" to Color(0xFFEAB308), "rawaya" to Color(0xFFEAB308),
    "gold" to Color(0xFFCA8A04), "zinariya" to Color(0xFFCA8A04),
    "green" to Color(0xFF16A34A), "kore" to Color(0xFF16A34A),
    "brown" to Color(0xFF92400E), "ruwan kasa" to Color(0xFF92400E),
    "beige" to Color(0xFFD6CCC2),
    "cream" to Color(0xFFFFFDD0),
    "gray" to Color(0xFF6B7280), "grey" to Color(0xFF6B7280), "toka" to Color(0xFF6B7280),
    "silver" to Color(0xFF9CA3AF), "azurfa" to Color(0xFF9CA3AF)
)

/** Root words/spellings that mark an option group as a Color-type one, so it renders as swatches
 *  with the photo-picker instead of plain pills. "laun" (not the longer "launi") also matches
 *  "launuka"/"launin" - and "kala"/"kalol" cover the other common Hausa words for colour ("kala",
 *  "kaloli", "kalolin kaya") that the English/Hausa-singular check alone was missing. */
private val COLOR_ATTR_ROOTS = listOf("color", "colour", "laun", "kala", "kalol")

/** True for an option group that should render as colour swatches (name mentions one of [COLOR_ATTR_ROOTS]). */
private fun isColorAttr(attrName: String): Boolean {
    val n = attrName.lowercase()
    return COLOR_ATTR_ROOTS.any { n.contains(it) }
}

/** Best-effort swatch colour for a value like "Navy Blue" or "Ja" (Hausa for red): matches a known
 *  colour word inside the text, or - if none match (a brand name, a local word not in the list) -
 *  derives a stable colour from the text itself so every value still gets its own distinct, consistent
 *  swatch instead of a blank box, and the SAME value always renders the same colour everywhere. */
private fun swatchColorFor(value: String): Color {
    val lower = value.lowercase().trim()
    // Whole-word match for a single-word key (so "Jade" is never mistaken for "Ja", Hausa for red,
    // just because it starts with those two letters) - a multi-word key like "ruwan kasa" (brown)
    // still matches as a substring, since it's long enough that a false match is not realistic.
    val words = lower.split(Regex("[\\s,/-]+")).filter { it.isNotBlank() }
    NAMED_SWATCH_COLORS.firstOrNull { (name, _) -> if (' ' in name) lower.contains(name) else name in words }
        ?.let { return it.second }
    val hash = lower.fold(0) { acc, c -> acc * 31 + c.code }
    val hue = ((hash % 360) + 360) % 360
    return Color.hsv(hue.toFloat(), 0.55f, 0.75f)
}

/** Common colours a seller can add with one tap instead of typing (see the Color section of
 *  [VariantsEditor]) - real swatches to tap, so adding a colour never means typing an English word.
 *  Picked from [NAMED_SWATCH_COLORS] so a preset's dot and the same value typed later always match. */
private val PRESET_COLORS = listOf("Black", "White", "Red", "Blue", "Green", "Yellow", "Pink", "Purple", "Orange", "Brown", "Grey", "Gold")

/** A colour from [PRESET_COLORS] is kept in English on the listing and shown in the app's language (25 Dec 2026); a value
 *  the seller typed themselves is shown as they wrote it. */
internal fun shownColorValue(value: String): String = if (value in PRESET_COLORS) tr(value) else value

/** [photoUrl] is one of the listing's own photo URLs the seller tagged as "this is what this
 *  colour looks like" (see [ProductVariants.images]) - shown instead of a flat colour swatch
 *  whenever one was provided, null/blank falls back to the flat swatch. */
@Composable
private fun ColorSwatchChip(value: String, photoUrl: String? = null, selected: Boolean, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(58.dp)) {
        Box(
            modifier = Modifier
                .size(44.dp)
                .clip(RoundedCornerShape(10.dp))
                .then(if (photoUrl.isNullOrBlank()) Modifier.background(swatchColorFor(value)) else Modifier)
                .border(
                    width = if (selected) 2.5.dp else 1.dp,
                    color = if (selected) com.example.ui.theme.ColorTheme.brand else Color(0x33000000),
                    shape = RoundedCornerShape(10.dp)
                )
                .clickable(onClick = onClick)
        ) {
            if (!photoUrl.isNullOrBlank()) {
                coil.compose.AsyncImage(
                    model = com.example.util.Base64ImageHelper.resolveImageModel(photoUrl, 200),
                    contentDescription = value,
                    contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                    modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp))
                )
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(
            shownColorValue(value),
            fontSize = 10.5.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
            color = if (selected) com.example.ui.theme.ColorTheme.brand else com.example.ui.theme.ColorTheme.textSecondary
        )
    }
}

@Composable
private fun OptionPillChip(value: String, selected: Boolean, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(50),
        color = if (selected) com.example.ui.theme.ColorTheme.brand else com.example.ui.theme.ColorTheme.surface,
        border = androidx.compose.foundation.BorderStroke(1.3.dp, if (selected) com.example.ui.theme.ColorTheme.brand else com.example.ui.theme.ColorTheme.borderStrong)
    ) {
        Box(
            modifier = Modifier.defaultMinSize(minWidth = 46.dp).padding(horizontal = 14.dp, vertical = 9.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(shownColorValue(value), fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = if (selected) Color.White else com.example.ui.theme.ColorTheme.textPrimary)
        }
    }
}

/** A finished combination's key (e.g. "Size: S, Color: Black" - see [ProductVariants.keyFor]) shown
 *  as one small badge per attribute instead of one long comma-separated line, with a colour dot on
 *  any attribute that looks like a Color option. Used in the seller's "stock per combination" list. */
@Composable
private fun ComboBadges(key: String, modifier: Modifier = Modifier) {
    val parts = remember(key) {
        key.split(", ").mapNotNull { part ->
            val idx = part.indexOf(": ")
            if (idx < 0) null else part.substring(0, idx) to part.substring(idx + 2)
        }
    }
    Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        parts.forEach { (attrName, value) ->
            Surface(shape = RoundedCornerShape(8.dp), color = com.example.ui.theme.ColorTheme.surfaceVariant) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)) {
                    if (isColorAttr(attrName)) {
                        Box(modifier = Modifier.size(11.dp).clip(CircleShape).background(swatchColorFor(value)).border(0.5.dp, Color(0x33000000), CircleShape))
                        Spacer(Modifier.width(5.dp))
                    }
                    Text(shownColorValue(value), fontSize = 12.sp, fontWeight = FontWeight.Medium, color = com.example.ui.theme.ColorTheme.textPrimary)
                }
            }
        }
    }
}

/** One size's row inside a colour's group below (see [ColorStockGroup]): a switch for "this
 *  colour comes in this size", and - only while that's on - the stock count for that exact
 *  combination. Off hides the stock box instead of asking for a number that doesn't apply. */
@Composable
private fun ColorSizeRow(
    sizeValue: String,
    included: Boolean,
    stockText: String,
    onToggle: (Boolean) -> Unit,
    onStockChange: (String) -> Unit,
    colors: TextFieldColors
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Text(sizeValue, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
        Switch(checked = included, onCheckedChange = onToggle)
        if (included) {
            OutlinedTextField(
                value = stockText,
                onValueChange = { v -> if (v.length <= 6 && v.all { it.isDigit() }) onStockChange(v) },
                modifier = Modifier.width(84.dp),
                shape = RoundedCornerShape(12.dp),
                colors = colors,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true
            )
        } else {
            Box(modifier = Modifier.width(84.dp), contentAlignment = Alignment.Center) {
                Text(tr("Not offered"), fontSize = 10.5.sp, color = Color(0xFF9CA3AF), textAlign = TextAlign.Center)
            }
        }
    }
}

/** One colour's card in the grouped "stock per combination" view: its swatch/photo + name, then
 *  one [ColorSizeRow] per Size value - so which sizes belong to which colour is obvious at a
 *  glance, and a size that colour doesn't come in is one tap to turn off instead of a confusing
 *  "0" sitting in a long flat list of every Size x Color pair. */
@Composable
private fun ColorStockGroup(
    colorValue: String,
    colorPhotoUrl: String?,
    sizeValues: List<String>,
    keyFor: (String) -> String,
    stockByKey: SnapshotStateMap<String, String>,
    excludedKeys: SnapshotStateMap<String, Boolean>,
    colors: TextFieldColors
) {
    Column(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
            .background(com.example.ui.theme.ColorTheme.surface).border(1.dp, com.example.ui.theme.ColorTheme.border, RoundedCornerShape(12.dp))
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier.size(20.dp).clip(CircleShape)
                    .then(if (colorPhotoUrl.isNullOrBlank()) Modifier.background(swatchColorFor(colorValue)) else Modifier)
                    .border(0.5.dp, Color(0x33000000), CircleShape)
            ) {
                if (!colorPhotoUrl.isNullOrBlank()) {
                    coil.compose.AsyncImage(
                        model = com.example.util.Base64ImageHelper.resolveImageModel(colorPhotoUrl, 100),
                        contentDescription = colorValue,
                        contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                        modifier = Modifier.fillMaxSize().clip(CircleShape)
                    )
                }
            }
            Spacer(Modifier.width(8.dp))
            Text(colorValue, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
        }
        sizeValues.forEach { size ->
            val key = keyFor(size)
            ColorSizeRow(
                sizeValue = size,
                included = key !in excludedKeys,
                stockText = stockByKey[key] ?: "",
                onToggle = { on -> if (on) excludedKeys.remove(key) else excludedKeys.put(key, true) },
                onStockChange = { v -> stockByKey[key] = v },
                colors = colors
            )
        }
    }
}

/** One title + card wrapper shared by the Size and Color sections below. */
@Composable
private fun VariantSection(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
            .background(com.example.ui.theme.ColorTheme.background).border(1.dp, com.example.ui.theme.ColorTheme.border, RoundedCornerShape(12.dp))
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Text(tr(title), fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp)
        content()
    }
}

// A bare fraction on its own, e.g. "1/2" - the second half of a shoe size like "9 1/2".
private val BARE_FRACTION = Regex("^\\d+/\\d+$")

// A single "vulgar fraction" character some keyboards offer directly - ½ ⅓ ⅔ ¼ ¾ ⅕...⅞ - used the
// same way as "1/2" but typed as one character instead of three.
private val VULGAR_FRACTION_CHAR = Regex("^[¼½¾⅐-⅞]$")

// The standard single-character fraction glyphs, keyed by their reduced "numerator/denominator" -
// what a slash fraction like "1/2" or "3/4" is turned into (see [vulgarFractionOf]), since buyers
// recognise ½ or ¾ at a glance faster than reading three characters with a slash in them.
private val VULGAR_FRACTION_GLYPHS: Map<String, Char> = mapOf(
    "1/2" to '½', "1/4" to '¼', "3/4" to '¾',
    "1/3" to '⅓', "2/3" to '⅔',
    "1/5" to '⅕', "2/5" to '⅖', "3/5" to '⅗', "4/5" to '⅘',
    "1/6" to '⅙', "5/6" to '⅚',
    "1/7" to '⅐',
    "1/8" to '⅛', "3/8" to '⅜', "5/8" to '⅝', "7/8" to '⅞',
    "1/9" to '⅑',
    "1/10" to '⅒'
)

private tailrec fun gcdOf(a: Int, b: Int): Int = if (b == 0) a else gcdOf(b, a % b)

/** Turns a numerator/denominator into the glyph buyers recognise at a glance - reducing it first
 *  (2/4 -> 1/2) and folding an improper fraction into a whole number plus that glyph (3/2 -> 1½).
 *  Returns null when there's no glyph for it (an unusual denominator, like sevenths beyond 1/7, or
 *  an invalid zero one) - the original "N/D" text is kept exactly as typed in that case, rather
 *  than forcing an odd result. */
private fun vulgarFractionOf(numerator: Int, denominator: Int): String? {
    if (denominator == 0 || numerator < 0) return null
    val whole = numerator / denominator
    val remainder = numerator % denominator
    if (remainder == 0) return whole.toString()
    val g = gcdOf(remainder, denominator)
    val glyph = VULGAR_FRACTION_GLYPHS["${remainder / g}/${denominator / g}"] ?: return null
    return if (whole != 0) "$whole$glyph" else glyph.toString()
}

// A plain size written as a slash fraction, with an optional leading whole number - "1/2", "3/4",
// "9 1/2" - recognised so it can be shown the nicer way instead (see [normalizeFractionDisplay]).
private val WHOLE_PLUS_FRACTION = Regex("^(?:(\\d+)\\s+)?(\\d+)/(\\d+)$")

/** Shows a slash fraction - typed alone ("1/2", "3/2") or after a whole number ("9 1/2") - as the
 *  glyph buyers recognise at a glance (½, 1½, 9½...). Anything else - a combined size like "S/M"
 *  or "30/32", a plain word, a fraction with no matching glyph - is returned exactly as given.
 *  Run over every value this editor ends up with, however it was typed or split, so the nicer form
 *  always wins regardless of which seller typed it or how. */
private fun normalizeFractionDisplay(value: String): String {
    val m = WHOLE_PLUS_FRACTION.matchEntire(value.trim()) ?: return value
    val leadingWhole = m.groupValues[1].toIntOrNull() ?: 0
    val numerator = m.groupValues[2].toIntOrNull() ?: return value
    val denominator = m.groupValues[3].toIntOrNull() ?: return value
    return vulgarFractionOf(leadingWhole * denominator + numerator, denominator) ?: value
}

/** Splits one line of typed input into several values when it looks like a list someone typed in
 *  one go instead of pressing + after each one - whatever kind of seller, whatever kind of size
 *  (clothes letters, shoe/waist/ring numbers, age ranges, a seller's own codes) and whichever way
 *  they're used to separating them:
 *    - comma, semicolon, pipe, or a line break ("30, 32, 34" / "S; M; L" / pasted one-per-line)
 *    - a slash, but only once it separates three or more pieces ("S/M/L", "6/7/8") - a slash
 *      between exactly two pieces almost always names one combined size instead of a list of two
 *      ("S/M", "30/32" waist/inseam, "12/13" a dual shoe size, or a plain fraction like "1/2"), so
 *      that's kept together as the single value it is
 *    - plain spaces, but only when every piece is short or has a digit in it ("30 31 32",
 *      "M30 M32 X43") - an ordinary phrase like "Free size" or "6-12 months" has a word with no
 *      digit in it, so it's left together as the one value it actually is, not torn apart on its
 *      spaces; a whole number immediately followed by its own fraction - "9" then "1/2", or "9"
 *      then "½" - is rejoined into one piece before this check runs, for the same reason.
 *  Every value that comes out, however it was split, is then passed through
 *  [normalizeFractionDisplay] so a fraction anyone typed - "1/2", "3/4", "9 1/2", "3/2" - shows up
 *  the way buyers actually recognise it: ½, ¾, 9½, 1½.
 *  Whichever way someone is used to writing their sizes, one of these matches it; if none do, the
 *  whole thing is kept as a single value exactly as typed - never guessed into pieces. */
private fun splitMultiValueInput(raw: String): List<String> {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return emptyList()

    // These almost never appear inside one legitimate value, in any business's sizing - treat any
    // of them as "here's my list", wherever they show up.
    val strongDelimiters = Regex("[,;|\\n]")
    if (strongDelimiters.containsMatchIn(trimmed)) {
        return trimmed.split(strongDelimiters).map { normalizeFractionDisplay(it.trim()) }.filter { it.isNotEmpty() }
    }

    // Three or more slash-separated pieces reads as a list ("S/M/L", "6/7/8"); exactly two is kept
    // as the one combined value it almost always is instead (see the rule above) and falls through
    // to the checks below.
    val slashPieces = trimmed.split('/')
    if (slashPieces.size >= 3) {
        return slashPieces.map { normalizeFractionDisplay(it.trim()) }.filter { it.isNotEmpty() }
    }

    val rawTokens = trimmed.split(Regex("\\s+")).filter { it.isNotEmpty() }
    // Re-join a whole number immediately followed by its own fraction - "9", "1/2" or "9", "½" -
    // into one token, so a mixed-number half-size survives the next step as one value, not two.
    // ("9½" / "9 1/2" with no space before the whole part isn't affected - it's already one token.)
    val tokens = mutableListOf<String>()
    var i = 0
    while (i < rawTokens.size) {
        val cur = rawTokens[i]
        val next = rawTokens.getOrNull(i + 1)
        when {
            next != null && cur.all { it.isDigit() } && BARE_FRACTION.matches(next) -> {
                tokens.add("$cur $next") // e.g. "9 1/2" - normalizeFractionDisplay turns this into "9½" below
                i += 2
            }
            next != null && cur.all { it.isDigit() } && VULGAR_FRACTION_CHAR.matches(next) -> {
                tokens.add("$cur$next") // already the nice glyph - just attach it: "9" + "½" = "9½"
                i += 2
            }
            else -> {
                tokens.add(cur)
                i += 1
            }
        }
    }

    if (tokens.size <= 1) return listOf(normalizeFractionDisplay(tokens.firstOrNull() ?: trimmed))
    // Every token short or containing a digit (S, M, 42, M30, XZ52...) reads as a typed-fast list of
    // separate codes rather than the words of one phrase - anything else (e.g. "Free size", two
    // ordinary words with no digit, or "6-12 months" where "months" has neither) is kept together
    // as the single value it was meant to be.
    val looksLikeCodeList = tokens.all { it.any { c -> c.isDigit() } || it.length <= 3 }
    return if (looksLikeCodeList) tokens.map { normalizeFractionDisplay(it) } else listOf(trimmed)
}

/** The "type a choice, tap + (or hit done) to add it" row shared by every option group. Also
 *  accepts several values typed in one go (see [splitMultiValueInput]) so someone who just lists
 *  them all out - with spaces or commas between - doesn't have to add them one at a time. */
@Composable
private fun AddValueRow(placeholder: String, colors: TextFieldColors, label: String = "Add a choice", onAdd: (String) -> Unit) {
    var text by remember { mutableStateOf("") }
    fun commit() {
        splitMultiValueInput(text).forEach { onAdd(it) }
        text = ""
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = text,
            onValueChange = { if (it.length <= 200) text = it },
            label = { Text(tr(label)) },
            placeholder = { Text(tr(placeholder)) },
            modifier = Modifier.weight(1f),
            shape = RoundedCornerShape(10.dp),
            colors = colors,
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { commit() })
        )
        FilledIconButton(onClick = { commit() }, modifier = Modifier.size(44.dp)) {
            Icon(Icons.Default.Add, contentDescription = tr("Add choice"))
        }
    }
}

/** A removable chip for a plain (non-colour) value, e.g. one Size. */
@Composable
private fun PlainValueChip(value: String, onRemove: () -> Unit) {
    Surface(shape = RoundedCornerShape(16.dp), color = com.example.ui.theme.ColorTheme.surface, border = androidx.compose.foundation.BorderStroke(1.dp, com.example.ui.theme.ColorTheme.borderStrong)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 10.dp, end = 4.dp, top = 5.dp, bottom = 5.dp)) {
            Text(value, fontSize = 12.5.sp)
            IconButton(onClick = onRemove, modifier = Modifier.size(20.dp)) {
                Icon(Icons.Default.Close, contentDescription = tr("Remove $value"), modifier = Modifier.size(14.dp))
            }
        }
    }
}

/** One of the two fixed boxes above the Color section (see [VariantsEditor]): "Color" opens the
 *  colour choices, "Photo" opens the photo choices for whichever colour is active - nothing per-item
 *  sits on screen, these two boxes are the whole input. */
@Composable
private fun PickerTriggerBox(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, active: Boolean, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(60.dp)) {
        Box(
            modifier = Modifier.size(52.dp).clip(RoundedCornerShape(12.dp))
                .background(if (active) com.example.ui.theme.ColorTheme.brand.copy(alpha = 0.12f) else com.example.ui.theme.ColorTheme.surfaceVariant)
                .border(1.5.dp, if (active) com.example.ui.theme.ColorTheme.brand else com.example.ui.theme.ColorTheme.borderStrong, RoundedCornerShape(12.dp))
                .clickable(onClick = onClick),
            contentAlignment = Alignment.Center
        ) {
            Icon(icon, contentDescription = label, modifier = Modifier.size(22.dp), tint = if (active) com.example.ui.theme.ColorTheme.brand else com.example.ui.theme.ColorTheme.textSecondary)
        }
        Spacer(Modifier.height(4.dp))
        Text(tr(label), fontSize = 11.5.sp, fontWeight = FontWeight.Medium, color = if (active) com.example.ui.theme.ColorTheme.brand else com.example.ui.theme.ColorTheme.textSecondary)
    }
}

/** One already-added Color value: its swatch (or assigned photo), its name, and a remove X. Tapping
 *  the chip itself (not the X) makes it the one the "Photo" box above acts on - shown with a brand-
 *  coloured border while it's the active one. */
@Composable
private fun ColorChip(value: String, photoUrl: String?, active: Boolean, onSelect: () -> Unit, onRemove: () -> Unit) {
    Surface(
        onClick = onSelect,
        shape = RoundedCornerShape(16.dp),
        color = com.example.ui.theme.ColorTheme.surface,
        border = androidx.compose.foundation.BorderStroke(if (active) 2.dp else 1.dp, if (active) com.example.ui.theme.ColorTheme.brand else com.example.ui.theme.ColorTheme.borderStrong)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 6.dp, end = 4.dp, top = 5.dp, bottom = 5.dp)) {
            Box(
                modifier = Modifier.size(20.dp).clip(CircleShape)
                    .then(if (photoUrl.isNullOrBlank()) Modifier.background(swatchColorFor(value)) else Modifier)
                    .border(0.5.dp, Color(0x33000000), CircleShape)
            ) {
                if (!photoUrl.isNullOrBlank()) {
                    coil.compose.AsyncImage(
                        model = com.example.util.Base64ImageHelper.resolveImageModel(photoUrl, 100),
                        contentDescription = value,
                        contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                        modifier = Modifier.fillMaxSize().clip(CircleShape)
                    )
                }
            }
            Spacer(Modifier.width(6.dp))
            Text(value, fontSize = 12.5.sp)
            IconButton(onClick = onRemove, modifier = Modifier.size(20.dp)) {
                Icon(Icons.Default.Close, contentDescription = tr("Remove $value"), modifier = Modifier.size(14.dp))
            }
        }
    }
}

/** The "tap a photo to use for Black" strip shown below the Color chips while one value's picker is open. */
@Composable
private fun ColorPhotoPicker(
    forValue: String,
    availablePhotos: List<String>,
    assigned: String?,
    onPick: (String) -> Unit,
    onClearAssigned: () -> Unit,
    onClose: () -> Unit
) {
    Surface(shape = RoundedCornerShape(10.dp), color = com.example.ui.theme.ColorTheme.surface, border = androidx.compose.foundation.BorderStroke(1.dp, com.example.ui.theme.ColorTheme.border)) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(tr("Tap a photo to use for \"$forValue\""), fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
            if (availablePhotos.isEmpty()) {
                Text(tr("Add photos above first, then come back here to pick one for this colour."), fontSize = 11.5.sp, color = com.example.ui.theme.ColorTheme.textSecondary)
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                    availablePhotos.forEach { photo ->
                        val isPicked = assigned == photo
                        Box(
                            modifier = Modifier.size(52.dp).clip(RoundedCornerShape(8.dp))
                                .border(if (isPicked) 2.5.dp else 1.dp, if (isPicked) com.example.ui.theme.ColorTheme.brand else com.example.ui.theme.ColorTheme.borderStrong, RoundedCornerShape(8.dp))
                                .clickable { onPick(photo) }
                        ) {
                            coil.compose.AsyncImage(
                                model = com.example.util.Base64ImageHelper.resolveImageModel(photo, 150),
                                contentDescription = null,
                                contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                                modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp))
                            )
                        }
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                if (assigned != null) {
                    TextButton(onClick = onClearAssigned, contentPadding = PaddingValues(0.dp)) {
                        Text(tr("Use plain colour instead"), fontSize = 12.sp)
                    }
                }
                TextButton(onClick = onClose, contentPadding = PaddingValues(0.dp)) {
                    Text(tr("Close"), fontSize = 12.sp)
                }
            }
        }
    }
}

/** Shown in the "Photo" box when no colour is active yet: lets the seller tap one of the listing's
 *  own photos first, then just type the name that photo goes with, instead of being forced to name
 *  the colour before they can even see any photos. After each one is added, this goes straight back
 *  to the photo strip instead of closing - so adding several colours this way is tap, name, Add, tap
 *  the next photo, name, Add... with no detour through the "Color" box in between. */
@Composable
private fun NewColorFromPhotoPicker(
    availablePhotos: List<String>,
    usedPhotos: Set<String>,
    pendingPhoto: String?,
    name: String,
    colors: TextFieldColors,
    onPickPhoto: (String) -> Unit,
    onChangeName: (String) -> Unit,
    onChoosePhotoAgain: () -> Unit,
    onConfirm: () -> Unit,
    onDone: () -> Unit
) {
    Surface(shape = RoundedCornerShape(12.dp), color = com.example.ui.theme.ColorTheme.background, border = androidx.compose.foundation.BorderStroke(1.dp, com.example.ui.theme.ColorTheme.border)) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (pendingPhoto == null) {
                Text(tr("Tap a photo to add a colour for it - tap as many as you need, one at a time."), fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                if (availablePhotos.isEmpty()) {
                    Text(tr("Add photos above first, then come back here to pick one."), fontSize = 11.5.sp, color = com.example.ui.theme.ColorTheme.textSecondary)
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                        availablePhotos.forEach { photo ->
                            Box(
                                modifier = Modifier.size(52.dp).clip(RoundedCornerShape(8.dp))
                                    .border(1.dp, com.example.ui.theme.ColorTheme.borderStrong, RoundedCornerShape(8.dp))
                                    .clickable { onPickPhoto(photo) }
                            ) {
                                coil.compose.AsyncImage(
                                    model = com.example.util.Base64ImageHelper.resolveImageModel(photo, 150),
                                    contentDescription = null,
                                    contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp))
                                )
                                if (photo in usedPhotos) {
                                    Box(
                                        modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)).background(Color(0x66000000)),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Icon(Icons.Default.Check, contentDescription = tr("Already used"), tint = Color.White, modifier = Modifier.size(20.dp))
                                    }
                                }
                            }
                        }
                    }
                }
                TextButton(onClick = onDone, contentPadding = PaddingValues(0.dp)) {
                    Text(tr("Done adding colours"), fontSize = 12.sp)
                }
            } else {
                Text(tr("What colour is this?"), fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(modifier = Modifier.size(44.dp).clip(RoundedCornerShape(8.dp))) {
                        coil.compose.AsyncImage(
                            model = com.example.util.Base64ImageHelper.resolveImageModel(pendingPhoto, 150),
                            contentDescription = null,
                            contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                            modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp))
                        )
                    }
                    OutlinedTextField(
                        value = name,
                        onValueChange = { if (it.length <= 24) onChangeName(it) },
                        placeholder = { Text(tr("e.g. Maroon")) },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp),
                        colors = colors,
                        singleLine = true
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    TextButton(onClick = onConfirm, contentPadding = PaddingValues(0.dp), enabled = name.trim().isNotEmpty()) {
                        Text(tr("Add"), fontSize = 12.sp)
                    }
                    TextButton(onClick = onChoosePhotoAgain, contentPadding = PaddingValues(0.dp)) {
                        Text(tr("Choose a different photo"), fontSize = 12.sp)
                    }
                }
            }
        }
    }
}

/** One "other option" row (anything beyond the built-in Size/Color), e.g. name="Material". Kept
 *  only as a fallback for the rare listing that needs more than Size and Color. */
@androidx.compose.foundation.layout.ExperimentalLayoutApi
@Composable
private fun OtherOptionRow(row: VariantAttrRow, colors: TextFieldColors, onRemove: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
            .background(com.example.ui.theme.ColorTheme.background).border(1.dp, com.example.ui.theme.ColorTheme.border, RoundedCornerShape(12.dp))
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = row.name,
                onValueChange = { if (it.length <= 30) row.name = it },
                label = { Text(tr("Option name")) },
                placeholder = { Text(tr("e.g. Material")) },
                modifier = Modifier.weight(1f),
                shape = RoundedCornerShape(10.dp),
                colors = colors,
                singleLine = true
            )
            IconButton(onClick = onRemove) {
                Icon(Icons.Default.Close, contentDescription = tr("Remove option"))
            }
        }
        AddValueRow(placeholder = "e.g. Leather", colors = colors) { v ->
            if (row.values.none { it.equals(v, ignoreCase = true) }) row.values.add(v)
        }
        if (row.values.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                row.values.forEachIndexed { vi, v ->
                    PlainValueChip(value = v, onRemove = { row.values.removeAt(vi) })
                }
            }
        }
    }
}

/**
 * Lets the seller add Size values and Color values (each with an optional real photo per colour)
 * in their own always-visible, pre-labelled sections - never a "name your own option" field, so
 * there's nothing to mis-type and no way for Size or Color to fail to be recognised as such. An
 * optional "Add another option" below covers anything beyond those two (e.g. Material). For every
 * resulting combination, the seller sets how many are in stock. Leaving everything empty keeps the
 * listing a plain product with one overall stock count (the ordinary "in stock" field next to this
 * editor) exactly as before.
 */
@androidx.compose.foundation.layout.ExperimentalLayoutApi
@Composable
fun VariantsEditor(
    state: VariantsEditorState,
    availablePhotos: List<String>,
    error: String?,
    colors: TextFieldColors,
    modifier: Modifier = Modifier
) {
    // A colour's assigned photo must be one of the listing's own photos (see the picker below) -
    // if that photo is later removed from the Photos section above, drop the now-dangling
    // assignment instead of quietly keeping a reference to a photo that is no longer there.
    // Keyed on a plain copy (availablePhotos.toList()), not the live list itself: the caller's
    // list is a stable SnapshotStateList whose REFERENCE never changes, so keying on it directly
    // would only ever run this once and never notice a later removal.
    LaunchedEffect(availablePhotos.toList()) {
        val valid = availablePhotos.toSet()
        state.colorImages.keys.toList().forEach { k -> if (state.colorImages[k] !in valid) state.colorImages.remove(k) }
    }
    var showOtherOptions by remember { mutableStateOf(state.otherRows.isNotEmpty()) }
    // The preset swatches used to always sit on screen as a full row - folded behind one "Color"
    // box instead, so the section starts as two small boxes, not a shelf of squares.
    var showColorPicker by remember { mutableStateOf(false) }
    // Which Color value a tap on the "Photo" box applies to - the one just added (or tapped in the
    // list below), so adding a colour and then giving it a photo is two taps, not a search for which
    // tiny icon on which chip does that.
    var activeColorForPhoto by remember { mutableStateOf<String?>(null) }
    var showPhotoPicker by remember { mutableStateOf(false) }
    // Lets someone start from a photo instead of a colour name: tap "Photo" with nothing active yet,
    // pick one of the listing's own photos, then just type the name it goes with - no need to add the
    // colour first if a photo is what they already have in mind.
    var pendingPhotoForNewColor by remember { mutableStateOf<String?>(null) }
    var newColorNameForPhoto by remember { mutableStateOf("") }

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text(tr("Options"), fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
        Text(
            tr("Optional. Add sizes and/or colours below - leave both empty to sell with one overall stock count instead."),
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )

        VariantSection(title = "Size") {
            // No preset list any more - just type the size, whatever word or number the seller
            // actually uses for it (S/M/L, a number, "Free size", anything). Several can be typed
            // at once too - "30 32 34" or "S, M, L" - see splitMultiValueInput.
            AddValueRow(label = "Add a size", placeholder = "e.g. S, M, L or 30 32 34", colors = colors) { v ->
                if (state.sizeValues.none { it.equals(v, ignoreCase = true) }) state.sizeValues.add(v)
            }
            if (state.sizeValues.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    state.sizeValues.forEachIndexed { vi, v ->
                        PlainValueChip(value = v, onRemove = { state.sizeValues.removeAt(vi) })
                    }
                }
            }
        }

        VariantSection(title = "Color") {
            // Exactly two boxes: tap "Color" and the colour choices open; tap "Photo" and the photo
            // choices open, for whichever colour was picked or tapped most recently. Nothing about a
            // colour or its photo sits permanently on screen as a shelf of squares any more.
            Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                PickerTriggerBox(
                    icon = Icons.Default.Add,
                    label = "Color",
                    active = showColorPicker,
                    onClick = { showColorPicker = !showColorPicker; if (showColorPicker) showPhotoPicker = false }
                )
                PickerTriggerBox(
                    icon = Icons.Default.AddAPhoto,
                    label = "Photo",
                    active = showPhotoPicker,
                    onClick = {
                        showPhotoPicker = !showPhotoPicker
                        if (showPhotoPicker) {
                            showColorPicker = false
                        } else {
                            pendingPhotoForNewColor = null
                            newColorNameForPhoto = ""
                        }
                    }
                )
            }
            if (showColorPicker) {
                Surface(shape = RoundedCornerShape(12.dp), color = com.example.ui.theme.ColorTheme.background, border = androidx.compose.foundation.BorderStroke(1.dp, com.example.ui.theme.ColorTheme.border)) {
                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(tr("Tap a colour to add it."), fontSize = 11.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            PRESET_COLORS.forEach { preset ->
                                val existing = state.colorValues.firstOrNull { it.equals(preset, ignoreCase = true) }
                                ColorSwatchChip(value = preset, photoUrl = null, selected = existing != null) {
                                    if (existing != null) {
                                        state.colorValues.remove(existing)
                                        state.colorImages.remove(existing)
                                        if (activeColorForPhoto == existing) activeColorForPhoto = null
                                    } else {
                                        state.colorValues.add(preset)
                                        activeColorForPhoto = preset
                                    }
                                }
                            }
                        }
                        AddValueRow(label = "Add a different colour", placeholder = "e.g. Maroon", colors = colors) { v ->
                            if (state.colorValues.none { it.equals(v, ignoreCase = true) }) {
                                state.colorValues.add(v)
                                activeColorForPhoto = v
                            }
                        }
                    }
                }
            }
            if (showPhotoPicker) {
                val target = activeColorForPhoto
                if (target != null) {
                    ColorPhotoPicker(
                        forValue = target,
                        availablePhotos = availablePhotos,
                        assigned = state.colorImages[target],
                        onPick = { photo -> state.colorImages[target] = photo; showPhotoPicker = false },
                        onClearAssigned = { state.colorImages.remove(target) },
                        onClose = { showPhotoPicker = false }
                    )
                } else {
                    // No colour picked yet - start from the photo instead: pick one, then just name
                    // it. Stays open after each "Add" so the next photo can be picked right away -
                    // closing only when the seller taps "Done adding colours".
                    NewColorFromPhotoPicker(
                        availablePhotos = availablePhotos,
                        usedPhotos = state.colorImages.values.toSet(),
                        pendingPhoto = pendingPhotoForNewColor,
                        name = newColorNameForPhoto,
                        colors = colors,
                        onPickPhoto = { photo -> pendingPhotoForNewColor = photo },
                        onChangeName = { newColorNameForPhoto = it },
                        onChoosePhotoAgain = { pendingPhotoForNewColor = null },
                        onConfirm = {
                            val photo = pendingPhotoForNewColor
                            val name = newColorNameForPhoto.trim()
                            if (photo != null && name.isNotEmpty() && state.colorValues.none { it.equals(name, ignoreCase = true) }) {
                                state.colorValues.add(name)
                                state.colorImages[name] = photo
                                pendingPhotoForNewColor = null
                                newColorNameForPhoto = ""
                            }
                        },
                        onDone = {
                            pendingPhotoForNewColor = null
                            newColorNameForPhoto = ""
                            showPhotoPicker = false
                        }
                    )
                }
            }
            if (state.colorValues.isNotEmpty()) {
                Text(tr("Your colours - tap one to give it a photo above."), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    state.colorValues.forEachIndexed { vi, v ->
                        ColorChip(
                            value = v,
                            photoUrl = state.colorImages[v],
                            active = activeColorForPhoto == v,
                            onSelect = {
                                activeColorForPhoto = v
                                showPhotoPicker = true
                                showColorPicker = false
                                pendingPhotoForNewColor = null
                                newColorNameForPhoto = ""
                            },
                            onRemove = {
                                state.colorValues.removeAt(vi)
                                state.colorImages.remove(v)
                                if (activeColorForPhoto == v) activeColorForPhoto = null
                            }
                        )
                    }
                }
            }
        }

        if (!showOtherOptions) {
            TextButton(onClick = { showOtherOptions = true }, contentPadding = PaddingValues(horizontal = 4.dp)) {
                Icon(Icons.Default.Add, null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text(tr("Add another option (e.g. Material)"), fontSize = 13.sp)
            }
        } else {
            state.otherRows.forEachIndexed { index, row ->
                // key(row), not just position: removing an earlier row must not let this row's own
                // "Add a choice" draft text get reused by whichever row slides up into its old
                // position - Compose's default positional memoization would do exactly that.
                key(row) {
                    OtherOptionRow(row = row, colors = colors, onRemove = { state.otherRows.removeAt(index) })
                }
            }
            TextButton(
                onClick = { state.otherRows.add(VariantAttrRow("")) },
                contentPadding = PaddingValues(horizontal = 4.dp)
            ) {
                Icon(Icons.Default.Add, null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text(if (state.otherRows.isEmpty()) tr("Add another option") else tr("Add one more option"), fontSize = 13.sp)
            }
        }

        // Stock per combination, once there's at least one real Size/Color/other choice.
        val readyOther = state.otherRows.filter { it.name.isNotBlank() && it.values.isNotEmpty() }
        val previewAttrs = buildList {
            if (state.sizeValues.isNotEmpty()) add(VariantAttr(state.sizeAttrName.trim().ifBlank { "Size" }, state.sizeValues.distinct()))
            if (state.colorValues.isNotEmpty()) add(VariantAttr(state.colorAttrName.trim().ifBlank { "Color" }, state.colorValues.distinct()))
            readyOther.forEach { add(VariantAttr(it.name.trim(), it.values.distinct())) }
        }
        if (previewAttrs.isNotEmpty()) {
            val keys = ProductVariants(previewAttrs, emptyMap()).allKeys()
            if (keys.size > 60) {
                Text(tr("That's ${keys.size} combinations in total - please use fewer choices (60 max)."), color = Color(0xFFDC2626), fontSize = 12.sp)
            } else if (state.sizeValues.isNotEmpty() && state.colorValues.isNotEmpty() && readyOther.isEmpty()) {
                // The common case: Size and Color are both set (nothing else) - group the stock
                // entry by colour, with a switch per size, so which sizes belong to which colour is
                // clear at a glance instead of one long flat list of every Size x Color pair.
                val sizeName = state.sizeAttrName.trim().ifBlank { "Size" }
                val colorName = state.colorAttrName.trim().ifBlank { "Color" }
                Text(tr("Stock per combination"), fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                Text(
                    tr("Turn off a size under a colour that doesn't come in it."),
                    fontSize = 11.5.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    state.colorValues.distinct().forEach { color ->
                        ColorStockGroup(
                            colorValue = color,
                            colorPhotoUrl = state.colorImages[color],
                            sizeValues = state.sizeValues.distinct(),
                            keyFor = { size -> "$sizeName: $size, $colorName: $color" },
                            stockByKey = state.stockByKey,
                            excludedKeys = state.excludedKeys,
                            colors = colors
                        )
                    }
                }
            } else {
                Text(tr("Stock per combination"), fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                keys.forEach { key ->
                    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ComboBadges(key = key, modifier = Modifier.weight(1f))
                        OutlinedTextField(
                            value = state.stockByKey[key] ?: "",
                            onValueChange = { v -> if (v.length <= 6 && v.all { it.isDigit() }) state.stockByKey[key] = v },
                            modifier = Modifier.width(90.dp),
                            shape = RoundedCornerShape(12.dp),
                            colors = colors,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            singleLine = true
                        )
                    }
                }
            }
        }
        if (error != null) Text(tr(error), color = Color(0xFFDC2626), fontSize = 12.sp)
    }
}

/**
 * Lets the buyer choose one value per option (Size, Color, ...) before they can buy. [chosen] maps
 * attribute name -> the value picked so far; the product detail screen owns that state and, once it
 * has one entry per [ProductVariants.attrs], can build the final key with [ProductVariants.keyFor].
 * A "Color"/"Colour"/"Launi" option shows as swatches; anything else (Size, Material, ...) as pills.
 */
@Composable
fun VariantPicker(
    variants: ProductVariants,
    chosen: Map<String, String>,
    onChoose: (attrName: String, value: String) -> Unit,
    modifier: Modifier = Modifier
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        variants.attrs.forEach { attr ->
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(attr.name, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    val pickedValue = chosen[attr.name]
                    if (pickedValue != null) {
                        Text(": $pickedValue", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                val scrollState = rememberScrollState()
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(scrollState),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    attr.values.forEach { v ->
                        if (isColorAttr(attr.name)) {
                            ColorSwatchChip(value = v, photoUrl = variants.images[v], selected = chosen[attr.name] == v) { onChoose(attr.name, v) }
                        } else {
                            OptionPillChip(value = v, selected = chosen[attr.name] == v) { onChoose(attr.name, v) }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Bottom sheet shown when the buyer taps "Add to cart" on a product that has Size/Color/etc
 * options: picks one value per option, then a quantity bounded by that exact combination's own
 * stock, and reports the result to [onAdd]. Used by a Page shop's cart (PagesUi.kt), which can hold
 * several different variants of the same product as separate lines - see CartLine in CartCheckout.kt.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddVariantToCartSheet(
    product: Product,
    variants: ProductVariants,
    onDismiss: () -> Unit,
    onAdd: (variant: String, quantity: Int) -> Unit
) {
    var chosen by remember(product.id) { mutableStateOf<Map<String, String>>(emptyMap()) }
    var qty by remember(product.id) { mutableStateOf(1) }
    val key = if (variants.attrs.all { chosen.containsKey(it.name) }) variants.keyFor(chosen) else null
    val available = key?.let { variants.stock[it] ?: 0 } ?: 0

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp).padding(bottom = 28.dp)) {
            Text(product.title, fontWeight = FontWeight.Bold, fontSize = 16.sp, maxLines = 2)
            Spacer(Modifier.height(14.dp))
            VariantPicker(variants = variants, chosen = chosen, onChoose = { name, value -> chosen = chosen + (name to value); qty = 1 })
            Spacer(Modifier.height(16.dp))
            if (key != null) {
                if (available <= 0) {
                    Text(tr("Out of stock for this choice."), color = Color(0xFFDC2626), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                } else {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(tr("Quantity"), fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                            IconButton(onClick = { if (qty > 1) qty-- }, enabled = qty > 1) { Icon(Icons.Default.Remove, null) }
                            Text("$qty", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                            IconButton(onClick = { if (qty < available) qty++ }, enabled = qty < available) { Icon(Icons.Default.Add, null) }
                        }
                    }
                    Spacer(Modifier.height(16.dp))
                    Button(
                        onClick = { onAdd(key, qty) },
                        modifier = Modifier.fillMaxWidth().textHeight(48.dp),
                        shape = RoundedCornerShape(12.dp)
                    ) { Text(tr("Add to cart"), fontWeight = FontWeight.Bold) }
                }
            }
        }
    }
}

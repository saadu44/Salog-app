package com.salog.store.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.salog.store.Phones

/** The words these show, in the language of the app showing them (Salog Store: shopPhoneWords(); Salog: English). */
data class PhoneWords(
    val country: String = "Country",
    val phone: String = "Phone number",
    val chooseCountry: String = "Choose your country",
    val search: String = "Search for a country or code",
    val close: String = "Close",
    val none: String = "No country by that name",
)

/** A telephone number and its code are read left to right in every language (Arabic too): kept so inside a right-to-left line. */
internal fun leftToRight(s: String) = "\u2066$s\u2069"

/**
 * THE COUNTRY THE PERSON LIVES IN, chosen from the list of the world's countries (its flag and name). Shown like any
 * other field; a tap opens the list. onOpen: the caller opens the list itself (where it cannot be opened from here -
 * from inside a dialog, see Salog's PhonePrompt).
 */
@Composable
fun CountryField(region: String, onRegion: (String) -> Unit, lang: String, words: PhoneWords = PhoneWords(), modifier: Modifier = Modifier,
                 shape: Shape = OutlinedTextFieldDefaults.shape, colors: TextFieldColors = OutlinedTextFieldDefaults.colors(),
                 onOpen: (() -> Unit)? = null) {
    var open by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    Box(modifier.fillMaxWidth()) {
        OutlinedTextField(value = "${Phones.flag(region)}  ${Phones.name(region, lang)}", onValueChange = {}, readOnly = true, singleLine = true,
            label = { Text(words.country) }, trailingIcon = { Icon(Icons.Filled.ArrowDropDown, null) }, shape = shape, colors = colors, modifier = Modifier.fillMaxWidth())
        // the whole field opens the list (a read-only field would otherwise take the tap for itself); the keyboard of
        // the field being typed in goes away first
        Box(Modifier.matchParentSize().clickable(onClickLabel = words.chooseCountry, role = Role.Button) {
            focus.clearFocus()
            if (onOpen != null) onOpen() else open = true
        })
    }
    if (open) CountryPicker(region, lang, words, onPick = { onRegion(it); open = false }, onClose = { open = false })
}

/**
 * The phone's own numbers (its SIM cards'), offered once as one starts to write a number, as the big apps do: Google's
 * Phone Number Hint (25 Dec 2026) - a list from Google Play services, with no permission asked; nothing at all where
 * there is no Google Play, no SIM, or nothing to start it from. The answer is in the world's form ("+2348031234567").
 */
@Composable
private fun rememberSimNumbers(onPicked: (String) -> Unit): () -> Unit {
    if (LocalActivityResultRegistryOwner.current == null) return remember { {} }
    val context = LocalContext.current
    var asked by rememberSaveable { mutableStateOf(false) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { r ->
        if (r.resultCode == android.app.Activity.RESULT_OK) try {
            val n = com.google.android.gms.auth.api.identity.Identity.getSignInClient(context).getPhoneNumberFromIntent(r.data)
            if (n.isNotBlank()) onPicked(n)
        } catch (_: Throwable) { }
    }
    return remember(launcher) {
        {
            if (!asked) {
                asked = true
                try {
                    com.google.android.gms.auth.api.identity.Identity.getSignInClient(context)
                        .getPhoneNumberHintIntent(com.google.android.gms.auth.api.identity.GetPhoneNumberHintIntentRequest.builder().build())
                        .addOnSuccessListener { pi -> try { launcher.launch(IntentSenderRequest.Builder(pi).build()) } catch (_: Throwable) { } }
                } catch (_: Throwable) { }
            }
        }
    }
}

/**
 * A PHONE NUMBER, as the world's apps ask it: the country's flag and code in front (a tap there chooses another), and
 * the number written as it is written in that country, with an example of one, grouped as it is typed ("0803 123 4567").
 * A number pasted with + and its code moves the code to that country by itself; the phone's own numbers are offered
 * once, as one starts (simNumbers). isError: the number was found not right (the screen says why).
 */
@Composable
fun PhoneNumberField(region: String, onRegion: (String) -> Unit, number: String, onNumber: (String) -> Unit, lang: String,
                     words: PhoneWords = PhoneWords(), isError: Boolean = false, modifier: Modifier = Modifier,
                     shape: Shape = OutlinedTextFieldDefaults.shape, colors: TextFieldColors = OutlinedTextFieldDefaults.colors(),
                     supporting: (@Composable () -> Unit)? = null, onOpen: (() -> Unit)? = null, simNumbers: Boolean = true) {
    var open by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    // where the cursor is, kept while the number is grouped as it is typed (the text this field itself last gave: "mine";
    // a number put in from outside has the cursor at its end)
    var sel by remember { mutableStateOf(TextRange(number.length)) }
    var mine by remember { mutableStateOf(number) }
    val selection = if (number == mine) TextRange(sel.start.coerceIn(0, number.length), sel.end.coerceIn(0, number.length)) else TextRange(number.length)
    val offerSim = rememberSimNumbers { e164 ->
        val from = Phones.regionOf(e164)
        if (from.isNotEmpty()) {
            val (r, national) = Phones.split(e164, from)
            val shown = Phones.asTyped(r, national)
            onRegion(r); mine = shown; sel = TextRange(shown.length); onNumber(shown)
        }
    }
    OutlinedTextField(
        value = TextFieldValue(number, selection),
        onValueChange = { v ->
            val t = v.text.filter { it.isDigit() || it == '+' || it == ' ' || it == '-' || it == '(' || it == ')' }.take(22)
            // written with its own code ("+44 7400 123456", "0044..."): that country's - its code goes in front, the rest stays here
            val from = if (t.startsWith("+") || t.startsWith("00")) Phones.regionOf(t) else ""
            if (from.isNotEmpty()) {
                val (r, national) = Phones.split(Phones.full(t, from).ifEmpty { if (t.startsWith("00")) "+" + t.drop(2) else t }, from)
                onRegion(r); mine = national; sel = TextRange(national.length); onNumber(national)
            } else {
                // typed at its end: grouped as the country writes it; changed in the middle: left as typed, the cursor kept
                val atEnd = v.selection.collapsed && v.selection.end >= v.text.length
                val shown = if (atEnd && !t.startsWith("+") && !t.startsWith("00")) Phones.asTyped(region, t) else t
                mine = shown
                sel = if (atEnd) TextRange(shown.length) else TextRange(v.selection.start.coerceIn(0, shown.length), v.selection.end.coerceIn(0, shown.length))
                onNumber(shown)
            }
        },
        label = { Text(words.phone) },
        placeholder = { Text(leftToRight(Phones.example(region))) },
        leadingIcon = {
            Row(Modifier.clickable(onClickLabel = words.chooseCountry, role = Role.Button) {
                    focus.clearFocus()
                    if (onOpen != null) onOpen() else open = true
                }.padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(leftToRight("${Phones.flag(region)} +${Phones.dial(region)}"), style = MaterialTheme.typography.bodyLarge)
                Icon(Icons.Filled.ArrowDropDown, null, modifier = Modifier.size(20.dp))
            }
        },
        // the digits left to right, in an Arabic screen too
        textStyle = LocalTextStyle.current.copy(textDirection = TextDirection.Ltr),
        isError = isError,
        supportingText = supporting,
        shape = shape,
        colors = colors,
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
        modifier = modifier.fillMaxWidth().onFocusChanged { if (it.isFocused && simNumbers && number.isEmpty()) offerSim() },
    )
    if (open) CountryPicker(region, lang, words, onPick = { onRegion(it); open = false }, onClose = { open = false })
}

/**
 * The list of the world's countries, over the whole screen (Overlay.kt: in the app's own window, so that it reaches
 * every edge and keeps clear of the phone's bars and keyboard on every phone): a search by name, two letters or code,
 * and each country with its flag, name and code. The phone's back button closes it. A dialog only where there is no
 * layer to draw on, or where it is opened from inside a window of its own (a dialog: see Overlay).
 */
@Composable
fun CountryPicker(current: String, lang: String, words: PhoneWords, onPick: (String) -> Unit, onClose: () -> Unit) {
    val shown = Overlay {
        BackHandler(onBack = onClose)
        CountryList(current, lang, words, onPick, onClose)
    }
    if (!shown) Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        CountryList(current, lang, words, onPick, onClose)
    }
}

@Composable
private fun CountryList(current: String, lang: String, words: PhoneWords, onPick: (String) -> Unit, onClose: () -> Unit) {
    var q by remember { mutableStateOf("") }
    val all = remember(lang) { Phones.sorted(lang) }
    // the one chosen now first, then the rest by name
    val shown = remember(q, current, all) { (listOf(current) + all.filter { it != current }).filter { Phones.matches(it, lang, q) } }
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
            Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 16.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onClose) { Icon(Icons.Filled.Close, words.close) }
                Text(words.chooseCountry, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            }
            OutlinedTextField(q, { q = it.take(40) }, singleLine = true, placeholder = { Text(words.search) },
                leadingIcon = { Icon(Icons.Filled.Search, null) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp))
            if (shown.isEmpty()) Text(words.none, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(24.dp))
            LazyColumn(Modifier.fillMaxSize()) {
                items(shown, key = { it }) { r ->
                    val on = r == current
                    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable { onPick(r) }
                        .background(if (on) MaterialTheme.colorScheme.primary.copy(alpha = 0.08f) else MaterialTheme.colorScheme.surface)
                        .padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        Text(Phones.flag(r), style = MaterialTheme.typography.titleLarge)
                        Text(Phones.name(r, lang), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        Text(leftToRight("+${Phones.dial(r)}"), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (on) Icon(Icons.Filled.Check, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp)) else Box(Modifier.width(20.dp))
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f), modifier = Modifier.padding(start = 64.dp))
                }
            }
        }
    }
}

/** The same words in Salog Store, in the language it shows. */
@Composable
fun shopPhoneWords(): PhoneWords = PhoneWords(
    country = com.salog.store.T.t("Country", "Ƙasa"),
    phone = com.salog.store.T.t("Phone number", "Lambar waya"),
    chooseCountry = com.salog.store.T.t("Choose your country", "Zaɓi ƙasarka"),
    search = com.salog.store.T.t("Search for a country or code", "Nemi ƙasa ko lambarta"),
    close = com.salog.store.T.t("Close", "Rufe"),
    none = com.salog.store.T.t("No country by that name", "Babu ƙasa mai wannan suna"),
)

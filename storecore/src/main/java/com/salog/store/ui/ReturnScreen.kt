package com.salog.store.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.salog.store.Api
import com.salog.store.AppState
import com.salog.store.Order
import com.salog.store.Pricing
import com.salog.store.T
import com.salog.store.dayText
import com.salog.store.unitWord
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

// Asking to return goods of a delivered order: which of them and how many, why, and up to three
// pictures. Nothing here decides anything - what the goods are worth, whether it is still in time,
// and how the money goes back are all the server's. The company answers; the order's own page
// shows where the return stands.

private val REASONS = listOf("DAMAGED", "WRONG_ITEM", "NOT_AS_DESCRIBED", "WRONG_SIZE", "MISSING_ITEMS", "NOT_WORKING", "CHANGED_MIND", "OTHER")
private fun reasonWord(reason: String) = when (reason) {
    "DAMAGED" -> T.t("They arrived damaged", "Sun iso a lalace")
    "WRONG_ITEM" -> T.t("Not what I ordered", "Ba abin da na yi oda ba")
    "NOT_AS_DESCRIBED" -> T.t("Not as described", "Ba kamar yadda aka bayyana ba")
    "WRONG_SIZE" -> T.t("Wrong size", "Girma ba daidai ba")
    "MISSING_ITEMS" -> T.t("Some are missing", "Wasu sun ɓace")
    "NOT_WORKING" -> T.t("They do not work", "Ba sa aiki")
    "CHANGED_MIND" -> T.t("I changed my mind", "Na canza ra'ayi")
    else -> T.t("Another reason", "Wani dalili")
}

/** Where a return stands, in the buyer's words. */
fun returnWord(status: String) = when (status) {
    "REQUESTED" -> T.t("Return asked for: waiting for the shop's answer", "An nemi mayarwa: ana jiran amsar shago")
    "APPROVED" -> T.t("Return approved: send or bring the goods back", "An amince da mayarwa: aika ko kawo kayan")
    "REJECTED" -> T.t("Return not approved", "Ba a amince da mayarwa ba")
    "REFUNDING" -> T.t("Goods received: your money is on its way back", "An karɓi kayan: kuɗinka suna kan hanyar dawowa")
    "REFUND_DUE" -> T.t("Goods received: the shop will return your money", "An karɓi kayan: shagon zai mayar maka da kuɗinka")
    "REFUNDED" -> T.t("Return completed", "An kammala mayarwa")
    "CANCELLED" -> T.t("You took this return request back", "Ka janye wannan buƙatar mayarwa")
    else -> status
}

/**
 * A picture chosen on the phone, made small enough to send (its longer side at most 1280) and
 * written as a JPEG. Null if it is not a picture that can be read.
 */
internal fun jpegOf(context: Context, uri: Uri): ByteArray? = try {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2560) sample *= 2
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    val first = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
    if (first == null) null else {
        val k = minOf(1f, 1280f / maxOf(first.width, first.height, 1))
        val small = if (k < 1f) Bitmap.createScaledBitmap(first, maxOf(1, (first.width * k).toInt()), maxOf(1, (first.height * k).toInt()), true) else first
        ByteArrayOutputStream().use { out -> small.compress(Bitmap.CompressFormat.JPEG, 82, out); out.toByteArray() }
    }
} catch (e: Exception) { null } catch (e: OutOfMemoryError) { null }

@Composable
fun ReturnScreen(state: AppState, orderId: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var order by remember(orderId) { mutableStateOf<Order?>(Api.orderSeen(orderId)) }
    var error by remember { mutableStateOf("") }
    val chosen = remember { mutableStateMapOf<String, Int>() }      // product -> how many are going back
    var reason by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    val photos = remember { mutableStateListOf<String>() }          // addresses of pictures already sent
    var video by remember { mutableStateOf("") }                    // and of the one short video, if one was sent
    var busy by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }

    LaunchedEffect(orderId) { try { order = Api.order(orderId) } catch (e: Exception) { if (order == null) error = e.message ?: "" } }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            busy = true; said = ""
            try {
                val bytes = withContext(Dispatchers.IO) { jpegOf(context, uri) }
                if (bytes == null) said = T.t("That picture could not be read. Choose another.", "Ba a iya karanta wannan hoton ba. Zaɓi wani.")
                else photos.add(Api.returnPhoto(bytes))
            } catch (e: Exception) { said = e.message ?: "" }
            busy = false
        }
    }

    // a short video: sent as it is (not made smaller here), so only one of 15 MB or less - the server checks again
    val videoPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            busy = true; said = ""
            try {
                val mime = if (context.contentResolver.getType(uri) == "video/webm") "video/webm" else "video/mp4"
                val bytes = withContext(Dispatchers.IO) {
                    try { context.contentResolver.openInputStream(uri)?.use { input ->
                        val out = ByteArrayOutputStream(); val buf = ByteArray(64 * 1024); var total = 0L; var tooBig = false
                        while (true) { val n = input.read(buf); if (n < 0) break; total += n; if (total > 15L * 1024 * 1024) { tooBig = true; break }; out.write(buf, 0, n) }
                        if (tooBig) ByteArray(0) else out.toByteArray()
                    } } catch (e: Exception) { null } catch (e: OutOfMemoryError) { null }
                }
                when {
                    bytes == null -> said = T.t("That video could not be read. Choose another.", "Ba a iya karanta wannan bidiyon ba. Zaɓi wani.")
                    bytes.isEmpty() -> said = T.t("The video is too big (15 MB at most). Record a shorter one.", "Bidiyon ya yi nauyi (iyaka 15 MB). Ɗauki gajere.")
                    else -> video = Api.returnVideo(bytes, mime)
                }
            } catch (e: Exception) { said = e.message ?: "" }
            busy = false
        }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        Header(T.t("Return goods", "Mayar da kaya"), onBack = { state.back() })
        val o = order
        when {
            o == null && error.isNotEmpty() -> Failed(error) { state.back() }
            o == null -> Loading()
            else -> Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
                // HOW A RETURN WORKS, before anything is asked: four short steps, so nobody is surprised later
                Card {
                    Text(T.t("How it works", "Yadda ake yi"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    listOf(
                        T.t("Tell us what is wrong, with a picture.", "Faɗa mana matsalar, da hoto."),
                        T.t("The shop looks at it and answers here.", "Shago zai duba ya amsa a nan."),
                        T.t("If it agrees, bring or send the goods back.", "Idan ya amince, ka kai ko aika kayan."),
                        T.t("Once the shop has them, your money comes back the way you paid (or off what you owe).", "Da zarar shago ya karɓe su, kuɗinka zai dawo ta hanyar da ka biya (ko a rage daga bashinka)."),
                    ).forEachIndexed { i, w ->
                        Row(Modifier.padding(top = 6.dp)) {
                            Text("${i + 1}", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary, modifier = Modifier.width(18.dp))
                            Text(w, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
                if (o.returnBy > 0) Text(T.t("You can ask until ", "Za ka iya nema har zuwa ") + dayText(o.returnBy) + ".", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 4.dp, bottom = 8.dp))
                val policy = state.config?.returnPolicy.orEmpty()
                if (policy.isNotEmpty()) { Card { Text(T.t("The shop's policy", "Manufar shago"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant); Text(policy, style = MaterialTheme.typography.bodyMedium) }; Spacer(Modifier.height(12.dp)) }

                Card {
                    Text(T.t("Which goods are you returning?", "Waɗanne kaya kake mayarwa?"), style = MaterialTheme.typography.titleMedium)
                    o.items.filter { it.productId.isNotEmpty() }.forEachIndexed { i, line ->
                        if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        val qty = chosen[line.productId] ?: 0
                        Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = qty > 0, onCheckedChange = { on -> if (on) chosen[line.productId] = line.qty else chosen.remove(line.productId) })
                            Column(Modifier.weight(1f)) {
                                Text(line.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                                Text(T.t("You bought ", "Ka sayi ") + "${line.qty} ${unitWord(line.unit, line.qty)} · ${Pricing.naira(line.lineKobo)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            if (qty > 0 && line.qty > 1) QtyStepper(qty, onChange = { n -> chosen[line.productId] = n.coerceIn(1, line.qty) }, canLess = qty > 1, canMore = qty < line.qty)
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
                Card {
                    Text(T.t("Why?", "Me ya sa?"), style = MaterialTheme.typography.titleMedium)
                    REASONS.forEach { r ->
                        Row(Modifier.fillMaxWidth().clickable { reason = r }, verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(selected = reason == r, onClick = { reason = r })
                            Text(reasonWord(r), style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    OutlinedTextField(value = note, onValueChange = { if (it.length <= 500) note = it }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp), minLines = 3, shape = RoundedCornerShape(12.dp),
                        label = { Text(T.t("Describe what is wrong", "Bayyana abin da ke damun kayan")) })
                }
                Spacer(Modifier.height(12.dp))
                Card {
                    Text(T.t("Pictures (up to 3)", "Hotuna (har 3)"), style = MaterialTheme.typography.titleMedium)
                    Text(T.t("A clear picture of the fault helps the shop answer quickly.", "Hoto bayyananne na matsalar yana taimaka wa shago ya amsa da sauri."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        photos.forEach { url ->
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                ProductImage(url, Modifier.size(76.dp))
                                TextButton(onClick = { photos.remove(url) }) { Text(T.t("Remove", "Cire")) }
                            }
                            Spacer(Modifier.width(8.dp))
                        }
                    }
                    if (photos.size < 3) OutlinedButton(enabled = !busy, shape = RoundedCornerShape(12.dp), onClick = { try { picker.launch("image/*") } catch (e: Exception) { said = T.t("No app on this phone can choose a picture.", "Babu manhaja a wayar nan da za ta zaɓi hoto.") } }) {
                        Text(if (busy) T.t("Sending…", "Ana aikawa…") else T.t("Add a picture", "Ƙara hoto"))
                    }
                }
                Spacer(Modifier.height(12.dp))
                Card {
                    Text(T.t("A short video (optional)", "Gajeren bidiyo (ba dole ba)"), style = MaterialTheme.typography.titleMedium)
                    Text(T.t("A few seconds showing the fault. 15 MB at most; it uses your data.", "Daƙiƙoƙi kaɗan masu nuna matsalar. Iyaka 15 MB; yana cin data ɗinka."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (video.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(T.t("Video added", "An ƙara bidiyo"), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                        TextButton(onClick = { video = "" }) { Text(T.t("Remove", "Cire")) }
                    } else OutlinedButton(enabled = !busy, shape = RoundedCornerShape(12.dp), modifier = Modifier.padding(top = 8.dp), onClick = { try { videoPicker.launch("video/*") } catch (e: Exception) { said = T.t("No app on this phone can choose a video.", "Babu manhaja a wannan wayar da za ta zaɓi bidiyo.") } }) {
                        Text(if (busy) T.t("Sending…", "Ana aikawa…") else T.t("Add a video", "Ƙara bidiyo"))
                    }
                }
                if (said.isNotEmpty()) { Spacer(Modifier.height(12.dp)); Notice(said) }
                Spacer(Modifier.height(12.dp))
                Button(enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp), onClick = {
                    said = when {
                        chosen.isEmpty() -> T.t("Choose the goods you are returning.", "Zaɓi kayan da kake mayarwa.")
                        reason.isEmpty() -> T.t("Choose why you are returning them.", "Zaɓi dalilin mayarwa.")
                        note.trim().length < 5 -> T.t("Describe what is wrong with the goods.", "Bayyana abin da ke damun kayan.")
                        else -> ""
                    }
                    if (said.isEmpty()) scope.launch {
                        busy = true
                        try { Api.askReturn(o.id, chosen.toMap(), reason, note.trim(), photos.toList(), if (video.isNotEmpty()) listOf(video) else emptyList()); state.back() } catch (e: Exception) { said = e.message ?: "" }
                        busy = false
                    }
                }) { Text(T.t("Send the request", "Aika buƙatar"), fontWeight = FontWeight.Bold) }
                Text(T.t("The shop will answer. Keep the goods as they are until then; nothing is refunded before the shop has them back.", "Shagon zai amsa. Ka bar kayan yadda suke har zuwa lokacin; ba a mayar da kuɗi sai kayan sun koma hannun shago."),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp, start = 4.dp))
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}

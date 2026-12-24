package com.salog.store.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.material.icons.Icons
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Icon
import androidx.compose.ui.draw.clip
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Warning
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.salog.store.Api
import com.salog.store.AppState
import com.salog.store.NoticeItem
import com.salog.store.Pricing
import com.salog.store.Refund
import com.salog.store.Screen
import com.salog.store.T
import com.salog.store.Ticket
import com.salog.store.TicketMessage
import com.salog.store.dayText
import com.salog.store.dayTimeText
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// CUSTOMER SERVICE, as the buyer sees it: complaints and writing to the shop's support (one thing:
// a numbered ticket with a conversation), reporting an order that went wrong, the money that has
// been given back, and everything the shop has told this account.
//
// Nothing here decides anything. A conversation is NOT live: while it is open the app asks the
// server again every few seconds, and an answer is also pushed to the phone.

private val ABOUT = listOf("PAYMENT", "NOT_RECEIVED", "WRONG_PRODUCT", "DAMAGED", "MISSING_ITEMS", "NOT_AS_DESCRIBED", "DELIVERY", "REFUND", "RETURN", "ACCOUNT", "OTHER")
private val ORDER_WRONG = listOf("NOT_RECEIVED", "WRONG_PRODUCT", "DAMAGED", "MISSING_ITEMS", "NOT_AS_DESCRIBED")
private fun aboutWord(k: String) = when (k) {
    "PAYMENT" -> T.t("A payment", "Biyan kuɗi")
    "NOT_RECEIVED" -> T.t("My order has not arrived", "Odata ba ta iso ba")
    "WRONG_PRODUCT" -> T.t("I was sent the wrong goods", "An aiko min kaya ba daidai ba")
    "DAMAGED" -> T.t("The goods arrived damaged", "Kayan sun iso a lalace")
    "MISSING_ITEMS" -> T.t("Some goods are missing", "Wasu kaya sun ɓace")
    "NOT_AS_DESCRIBED" -> T.t("The goods are not as shown", "Kayan ba kamar yadda aka nuna ba")
    "DELIVERY" -> T.t("Delivery", "Kawowa")
    "REFUND" -> T.t("Money to be returned to me", "Kuɗin da za a mayar min")
    "RETURN" -> T.t("Returning goods", "Mayar da kaya")
    "ACCOUNT" -> T.t("My account", "Asusuna")
    else -> T.t("Something else", "Wani abu")
}
fun ticketWord(status: String) = when (status) {
    "OPEN" -> T.t("Received", "An karɓa")
    "UNDER_REVIEW" -> T.t("Being looked into", "Ana dubawa")
    "WAITING_FOR_CUSTOMER" -> T.t("Waiting for your answer", "Ana jiran amsarka")
    "WAITING_FOR_ADMIN" -> T.t("Waiting for the shop", "Ana jiran shago")
    "RESOLVED" -> T.t("Settled", "An warware")
    "CLOSED" -> T.t("Closed", "An rufe")
    else -> status
}
/** What a chosen file holds, if it is no bigger than [max] bytes: null if it cannot be read, empty if it is too big. */
private fun bytesOf(context: android.content.Context, uri: android.net.Uri, max: Long): ByteArray? = try {
    context.contentResolver.openInputStream(uri)?.use { input ->
        val out = java.io.ByteArrayOutputStream(); val buf = ByteArray(64 * 1024); var total = 0L; var tooBig = false
        while (true) { val n = input.read(buf); if (n < 0) break; total += n; if (total > max) { tooBig = true; break }; out.write(buf, 0, n) }
        if (tooBig) ByteArray(0) else out.toByteArray()
    }
} catch (e: Exception) { null } catch (e: OutOfMemoryError) { null }
/** Sends a chosen PDF and answers its name - or says, in [said], why it was not sent. */
private suspend fun sendPdf(context: android.content.Context, uri: android.net.Uri, said: (String) -> Unit): String? {
    val bytes = withContext(Dispatchers.IO) { bytesOf(context, uri, 5L * 1024 * 1024) }
    return when {
        bytes == null -> { said(T.t("That document could not be read. Choose another.", "Ba a iya karanta wannan takardar ba. Zaɓi wata.")); null }
        bytes.isEmpty() -> { said(T.t("The document is too big (5 MB at most).", "Takardar ta yi nauyi (iyaka 5 MB).")); null }
        else -> try { Api.supportDoc(bytes) } catch (e: Exception) { said(e.message ?: ""); null }
    }
}
private fun newKey() = java.util.UUID.randomUUID().toString().replace("-", "").take(24)

/** My complaints, newest first; and the way to the money returned to me. */
@Composable
fun SupportScreen(state: AppState) {
    var list by remember { mutableStateOf<List<Ticket>?>(null) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt, state.resumes) {
        error = ""
        try { list = Api.tickets().first } catch (e: Exception) { if (list == null) error = e.message ?: "" }
    }
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Help and complaints", "Taimako da ƙorafi"), onBack = { state.back() })
        val all = list
        when {
            all == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            all == null -> Loading()
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item { MainButton(T.t("Write to the shop", "Rubuta wa shago"), { state.open(Screen.NewTicketPage("", false)) }, icon = Icons.Filled.Email) }
                item {
                    Card(Modifier.padding(top = 2.dp)) {
                        MenuRow(T.t("Money returned to me", "Kuɗin da aka mayar min"), T.t("Refunds for returned goods and cancelled orders", "Na kayan da aka mayar da odar da aka soke"), icon = Icons.Filled.Refresh) { state.open(Screen.RefundsPage) }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        MenuRow(T.t("What the shop has told me", "Abin da shago ya gaya min"), icon = Icons.Filled.Notifications) { state.open(Screen.NoticesPage) }
                    }
                }
                if (all.isEmpty()) item {
                    Text(T.t("You have no complaints. To report an order, open it under My orders.", "Ba ka da ƙorafi. Don kai ƙarar oda, buɗe ta a Odar da na yi."),
                        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(8.dp))
                }
                items(all, key = { it.id }) { t ->
                    Card(onClick = { state.open(Screen.TicketPage(t.id)) }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Tag(ticketWord(t.status), warn = t.status == "WAITING_FOR_CUSTOMER")
                            if (t.unread > 0) { Spacer(Modifier.width(8.dp)); Tag(T.t("New answer", "Sabuwar amsa"), warn = true) }
                            Spacer(Modifier.weight(1f))
                            Text(dayText(t.lastMessageAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Text(t.subject, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 6.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(t.id + " · " + aboutWord(t.category), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (t.last.isNotEmpty()) Text(t.last, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
                    }
                }
            }
        }
    }
}

/** A new complaint - or, with [dispute], a report of the order [orderId] having gone wrong. */
@Composable
fun NewTicketScreen(state: AppState, orderId: String, dispute: Boolean) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var category by remember { mutableStateOf("") }
    var subject by remember { mutableStateOf("") }
    var text by remember { mutableStateOf("") }
    val files = remember { mutableStateListOf<String>() }
    val docs = remember { mutableStateListOf<String>() }            // names of documents (PDF) already sent
    var busy by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }
    val pdfPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch { busy = true; said = ""; sendPdf(context, uri) { said = it }?.let { docs.add(it) }; busy = false }
    }
    val key = remember { newKey() }   // one attempt, however many times the button is pressed
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            busy = true; said = ""
            try {
                val bytes = withContext(Dispatchers.IO) { jpegOf(context, uri) }
                if (bytes == null) said = T.t("That picture could not be read. Choose another.", "Ba a iya karanta wannan hoton ba. Zaɓi wani.") else files.add(Api.supportPhoto(bytes))
            } catch (e: Exception) { said = e.message ?: "" }
            busy = false
        }
    }
    Column(Modifier.fillMaxSize().imePadding()) {
        Header(if (dispute) T.t("Report this order", "Kai ƙarar wannan oda") else T.t("Write to the shop", "Rubuta wa shago"), onBack = { state.back() })
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
            if (orderId.isNotEmpty()) Text(T.t("Order ", "Oda ") + orderId, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 4.dp, bottom = 8.dp))
            Card {
                Text(if (dispute) T.t("What went wrong?", "Me ya faru?") else T.t("What is it about?", "Game da me?"), style = MaterialTheme.typography.titleMedium)
                (if (dispute) ORDER_WRONG else ABOUT).forEach { k ->
                    Row(Modifier.fillMaxWidth().clickable { category = k }, verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = category == k, onClick = { category = k })
                        Text(aboutWord(k), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            Card {
                OutlinedTextField(value = subject, onValueChange = { if (it.length <= 120) subject = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, shape = RoundedCornerShape(12.dp), label = { Text(T.t("Subject", "Take")) })
                OutlinedTextField(value = text, onValueChange = { if (it.length <= 2000) text = it }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp), minLines = 4, shape = RoundedCornerShape(12.dp),
                    label = { Text(T.t("Describe the problem", "Bayyana matsalar")) })
                Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    files.forEach { url ->
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            ProductImage(url, Modifier.size(72.dp))
                            TextButton(onClick = { files.remove(url) }) { Text(T.t("Remove", "Cire")) }
                        }
                        Spacer(Modifier.width(8.dp))
                    }
                }
                if (files.size < 3) OutlinedButton(enabled = !busy, shape = RoundedCornerShape(12.dp), onClick = { try { picker.launch("image/*") } catch (e: Exception) { said = T.t("No app on this phone can choose a picture.", "Babu manhaja a wannan wayar da za ta zaɓi hoto.") } }) {
                    Text(if (busy) T.t("Sending…", "Ana aikawa…") else T.t("Add a picture", "Ƙara hoto"))
                }
                if (docs.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(T.t("Documents attached: ", "Takardun da aka haɗa: ") + docs.size, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    TextButton(onClick = { docs.clear() }) { Text(T.t("Remove", "Cire")) }
                }
                if (docs.size < 2) TextButton(enabled = !busy, onClick = { try { pdfPicker.launch("application/pdf") } catch (e: Exception) { said = T.t("No app on this phone can choose a document.", "Babu manhaja a wannan wayar da za ta zaɓi takarda.") } }) {
                    Text(T.t("Add a PDF document", "Ƙara takardar PDF"))
                }
            }
            if (said.isNotEmpty()) { Spacer(Modifier.height(12.dp)); Notice(said) }
            Spacer(Modifier.height(12.dp))
            Button(enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp), onClick = {
                said = when {
                    category.isEmpty() -> if (dispute) T.t("Choose what went wrong.", "Zaɓi abin da ya faru.") else T.t("Choose what it is about.", "Zaɓi abin da ya shafa.")
                    subject.trim().length < 3 -> T.t("Write a short subject.", "Rubuta taƙaitaccen take.")
                    text.trim().length < 10 -> T.t("Describe the problem in a few words.", "Bayyana matsalar a taƙaice.")
                    else -> ""
                }
                if (said.isEmpty()) scope.launch {
                    busy = true
                    try {
                        val t = Api.openTicket(category, subject.trim(), text.trim(), orderId, dispute, files.toList(), key, docs.toList())
                        state.back(); state.open(Screen.TicketPage(t.id))
                    } catch (e: Exception) { said = e.message ?: "" }
                    busy = false
                }
            }) { Text(T.t("Send", "Aika"), fontWeight = FontWeight.Bold) }
            Text(T.t("The shop's team reads every message and answers here in the app. Sending a complaint does not by itself return any money.", "Ma'aikatan shago suna karanta kowane saƙo, kuma suna amsawa a nan cikin manhaja. Aika ƙorafi ba ya mayar da kuɗi da kansa."),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp, start = 4.dp))
            Spacer(Modifier.height(16.dp))
        }
    }
}

/** One complaint and its conversation. Asked for again every few seconds while it is open. */
@Composable
fun TicketScreen(state: AppState, id: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var ticket by remember(id) { mutableStateOf<Ticket?>(null) }
    var messages by remember(id) { mutableStateOf<List<TicketMessage>>(emptyList()) }
    var error by remember { mutableStateOf("") }
    var text by remember { mutableStateOf("") }
    val files = remember { mutableStateListOf<String>() }
    val docs = remember { mutableStateListOf<String>() }            // names of documents (PDF) already sent
    var busy by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }
    val pdfPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch { busy = true; said = ""; sendPdf(context, uri) { said = it }?.let { docs.add(it) }; busy = false }
    }
    var key by remember { mutableStateOf(newKey()) }
    val listState = rememberLazyListState()
    suspend fun load() {
        try { val got = Api.ticket(id); ticket = got.first; messages = got.second; error = "" } catch (e: Exception) { if (ticket == null) error = e.message ?: "" }
    }
    // (asked again every eight seconds, for ten minutes: a conversation left open does not go on asking all day)
    LaunchedEffect(id, state.resumes) { repeat(75) { load(); delay(8000) } }
    LaunchedEffect(messages.size) { if (messages.isNotEmpty()) listState.scrollToItem(messages.size - 1) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            busy = true; said = ""
            try {
                val bytes = withContext(Dispatchers.IO) { jpegOf(context, uri) }
                if (bytes == null) said = T.t("That picture could not be read. Choose another.", "Ba a iya karanta wannan hoton ba. Zaɓi wani.") else files.add(Api.supportPhoto(bytes))
            } catch (e: Exception) { said = e.message ?: "" }
            busy = false
        }
    }
    Column(Modifier.fillMaxSize().imePadding()) {
        Header(ticket?.id ?: T.t("Complaint", "Ƙorafi"), onBack = { state.back() })
        val t = ticket
        when {
            t == null && error.isNotEmpty() -> Failed(error) { scope.launch { load() } }
            t == null -> Loading()
            else -> {
                Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
                    Text(t.subject, style = MaterialTheme.typography.titleMedium)
                    Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Tag(ticketWord(t.status), warn = t.status == "WAITING_FOR_CUSTOMER")
                        Spacer(Modifier.width(8.dp))
                        Text(aboutWord(t.category) + if (t.orderId.isNotEmpty()) " · " + t.orderId else "", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState, contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(messages, key = { it.id }) { m ->
                        val mine = m.from == "BUYER"
                        val settled = m.from == "SYSTEM"
                        // (23 December 2026) the buyer's words in the brand's colour on the right, the shop's on white on the left - each
                        // bubble's corner on its own side cut small, as chats draw them
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start) {
                            Surface(shape = if (mine) RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp) else RoundedCornerShape(16.dp, 16.dp, 16.dp, 4.dp), modifier = Modifier.widthIn(max = 300.dp),
                                color = if (mine) MaterialTheme.colorScheme.primary else if (settled) MaterialTheme.colorScheme.tertiaryContainer else MaterialTheme.colorScheme.surface,
                                contentColor = if (mine) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface) {
                                Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                                    if (settled) Text(T.t("Settled", "An warware"), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                                    if (m.text.isNotEmpty()) Text(m.text, style = MaterialTheme.typography.bodyMedium.ownWords())
                                    m.files.forEach { url -> ProductImage(url, Modifier.padding(top = 6.dp).size(160.dp)) }
                                    // a document is fetched as the signed-in person, kept among the app's papers, and opened from there
                                    for (n in 0 until m.docs) TextButton(enabled = !busy, onClick = {
                                        scope.launch {
                                            busy = true; said = ""
                                            try { com.salog.store.Papers.open(context, com.salog.store.Papers.keep(context, "$id-document-${n + 1}.pdf", Api.ticketDoc(id, m.id, n))) } catch (e: Exception) { said = e.message ?: "" }
                                            busy = false
                                        }
                                    }) { Text(T.t("Open document ", "Buɗe takarda ") + (n + 1) + " (PDF)") }
                                    Text((if (mine) T.t("You", "Kai") else T.t("Salog Store support", "Support na Salog Store")) + " · " + dayTimeText(m.at) + if (mine && m.read) " · " + T.t("read", "an karanta") else "",
                                        style = MaterialTheme.typography.labelSmall, color = if (mine) MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.8f) else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                                }
                            }
                        }
                    }
                }
                if (said.isNotEmpty()) Notice(said)
                if (t.status == "CLOSED") {
                    Text(T.t("This complaint is closed. Open a new one if you still need help.", "An rufe wannan ƙorafin. Buɗe sabo idan har yanzu kana buƙatar taimako."),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(12.dp))
                } else {
                    if (t.status == "RESOLVED") Text(T.t("Settled. If it is not, write again and it opens again.", "An warware. Idan ba haka ba, sake rubutu zai buɗe shi."),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp))
                    if (files.isNotEmpty() || docs.isNotEmpty()) Row(Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        files.forEach { url -> ProductImage(url, Modifier.size(48.dp)); Spacer(Modifier.width(6.dp)) }
                        if (docs.isNotEmpty()) Text("PDF × " + docs.size, style = MaterialTheme.typography.bodySmall)
                        TextButton(onClick = { files.clear(); docs.clear() }) { Text(T.t("Remove", "Cire")) }
                    }
                    // writing back: what to add above (a picture, a PDF), then the words and the round button that sends them
                    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface)) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Row(Modifier.padding(start = 4.dp, top = 2.dp)) {
                            if (files.size < 3) TextButton(enabled = !busy, onClick = { try { picker.launch("image/*") } catch (e: Exception) { said = T.t("No app on this phone can choose a picture.", "Babu manhaja a wannan wayar da za ta zaɓi hoto.") } }) { Text("+ " + T.t("Picture", "Hoto")) }
                            if (docs.size < 2) TextButton(enabled = !busy, onClick = { try { pdfPicker.launch("application/pdf") } catch (e: Exception) { said = T.t("No app on this phone can choose a document.", "Babu manhaja a wannan wayar da za ta zaɓi takarda.") } }) { Text("+ PDF") }
                        }
                        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 10.dp), verticalAlignment = Alignment.Bottom) {
                            OutlinedTextField(value = text, onValueChange = { if (it.length <= 2000) text = it }, modifier = Modifier.weight(1f), maxLines = 4,
                                placeholder = { Text(T.t("Write a message", "Rubuta saƙo")) })
                            Spacer(Modifier.width(8.dp))
                            val canSend = !busy && (text.isNotBlank() || files.isNotEmpty() || docs.isNotEmpty())
                            Box(Modifier.padding(bottom = 2.dp).size(52.dp).clip(CircleShape).background(if (canSend) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant)
                                .clickable(enabled = canSend) {
                                    scope.launch {
                                        busy = true; said = ""
                                        try { Api.writeTicket(id, text.trim(), files.toList(), key, docs.toList()); text = ""; files.clear(); docs.clear(); key = newKey(); load() } catch (e: Exception) { said = e.message ?: "" }
                                        busy = false
                                    }
                                }, contentAlignment = Alignment.Center) {
                                Icon(Icons.AutoMirrored.Filled.Send, T.t("Send", "Aika"), tint = if (canSend) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun refundWord(status: String) = when (status) {
    "REFUNDED" -> T.t("Returned to you", "An mayar maka")
    "PROCESSING" -> T.t("On its way back", "Yana kan hanyar dawowa")
    "PENDING" -> T.t("The shop is to return it", "Shago zai mayar")
    "FAILED" -> T.t("Did not go through: the shop is looking into it", "Bai tafi ba: shago yana dubawa")
    else -> status
}

/** Money that has been given back to me, or is on its way: only what has really happened. */
@Composable
fun RefundsScreen(state: AppState) {
    var list by remember { mutableStateOf<List<Refund>?>(null) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt, state.resumes) { error = ""; try { list = Api.refunds() } catch (e: Exception) { if (list == null) error = e.message ?: "" } }
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Money returned to me", "Kuɗin da aka mayar min"), onBack = { state.back() })
        val all = list
        when {
            all == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            all == null -> Loading()
            all.isEmpty() -> Empty(T.t("No money has been returned to you.", "Ba a mayar maka da kuɗi ba."))
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(all, key = { it.reference + it.orderId }) { r ->
                    Card(onClick = { state.open(Screen.OrderPage(r.orderId)) }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Tag(refundWord(r.status), warn = r.status != "REFUNDED")
                            Spacer(Modifier.weight(1f))
                            Text(Pricing.naira(r.amountKobo), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        }
                        Text(if (r.why == "RETURN") T.t("For goods you returned", "Na kayan da ka mayar") else T.t("For an order that was cancelled", "Na odar da aka soke"), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 6.dp))
                        if (r.offDebtKobo > 0) Text(Pricing.naira(r.offDebtKobo) + T.t(" of it was taken off what you owe", " daga ciki an cire daga bashinka"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(T.t("Order ", "Oda ") + r.orderId + " · " + dayText(r.at), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(T.t("Reference: ", "Lambar shaida: ") + r.reference, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

/** What a notice is about, as a mark: a complaint, a return, money, goods back in the shop - else an order. */
private fun noticeIcon(kind: String): androidx.compose.ui.graphics.vector.ImageVector = when {
    kind.startsWith("TICKET") || kind == "SUPPORT_REPLY" || kind == "NEW_MESSAGE" || kind == "NEW_TICKET" -> Icons.Filled.Email
    kind.contains("RETURN") -> Icons.Filled.Refresh
    kind == "DUE_SOON" -> Icons.Filled.DateRange
    kind in NOTICE_BAD -> Icons.Filled.Warning
    kind.startsWith("REFUND") || kind == "REPAID" || kind.startsWith("CREDIT") || kind == "PAYMENT" -> Icons.Filled.CheckCircle
    kind == "BACK_IN_STOCK" -> Icons.Filled.Star
    kind == "LOW_STOCK" -> Icons.Filled.Warning
    kind.isEmpty() -> Icons.Filled.Notifications
    else -> Icons.Filled.ShoppingCart
}
/** Notices of something gone wrong: their mark is drawn in the colour of harm. */
private val NOTICE_BAD = setOf("OVERDUE", "REFUND_FAILED", "CREDIT_SUSPENDED", "CREDIT_REFUSED", "RETURN_REJECTED", "CANCELLED", "CHARGEBACK_OPENED")

/** Everything the shop has told this account, newest first. Opening the list is reading it. */
@Composable
fun NoticesScreen(state: AppState) {
    var list by remember { mutableStateOf<List<NoticeItem>?>(null) }
    var error by remember { mutableStateOf("") }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt, state.resumes) {
        error = ""
        try { list = Api.notices().first; Api.noticesRead() } catch (e: Exception) { if (list == null) error = e.message ?: "" }
    }
    Column(Modifier.fillMaxSize()) {
        Header(T.t("Notifications", "Sanarwa"), onBack = { state.back() })
        val all = list
        when {
            all == null && error.isNotEmpty() -> Failed(error) { attempt++ }
            all == null -> Loading()
            all.isEmpty() -> Empty(T.t("Nothing yet. News of your orders appears here.", "Babu komai tukuna. Labarin odarka zai bayyana a nan."))
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(all, key = { it.id }) { n ->
                    Card(onClick = {
                        when {
                            n.kind == "BACK_IN_STOCK" && n.ref.isNotEmpty() -> state.open(Screen.ProductPage(n.ref))   // (a product asked about is back)
                            n.ref.startsWith("TKT-") -> state.open(Screen.TicketPage(n.ref))
                            n.orderId.isNotEmpty() -> state.open(Screen.OrderPage(n.orderId))
                        }
                    }) {
                        // (23 December 2026) each notice with the mark of what it is about: an order, money, a complaint, goods
                        Row(verticalAlignment = Alignment.Top) {
                            IconChip(noticeIcon(n.kind), danger = n.kind in NOTICE_BAD, size = 40.dp)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(n.title, style = MaterialTheme.typography.titleSmall, fontWeight = if (n.read) FontWeight.SemiBold else FontWeight.Bold, modifier = Modifier.weight(1f))
                                    if (!n.read) Tag(T.t("New", "Sabo"), warn = true)
                                }
                                Text(n.body, style = MaterialTheme.typography.bodyMedium, color = if (n.read) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(top = 2.dp))
                                Text(dayTimeText(n.at), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

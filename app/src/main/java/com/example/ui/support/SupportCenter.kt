package com.example.ui.support

import com.example.util.tr
import com.example.ui.components.textHeight
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AddPhotoAlternate
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.model.SupportTicket
import com.example.data.model.SupportThread
import com.example.data.repository.SalogRepository
import com.example.ui.components.rememberNavBarSafeBottom
import com.example.ui.orders.MessageBubble
import com.example.ui.orders.cleanUrl
import com.example.ui.orders.timeLabel
import com.example.ui.theme.ColorTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val TOPICS = listOf("Order problem", "Payment or refund", "My account", "Report a bug", "Other")

private sealed interface SupportScreen {
    data object Inbox : SupportScreen
    data object Form : SupportScreen
    data class Thread(val id: String) : SupportScreen
}

/** Customer support: a person writes to Salog and reads the answers. Reached from the profile. */
@Composable
fun SupportCenterDialog(
    repository: SalogRepository,
    onDismiss: () -> Unit,
    /** Opens straight on the new-request form, linked to an order (used from the order page). */
    orderId: String = "",
    orderLabel: String = ""
) {
    var screen by remember { mutableStateOf<SupportScreen>(if (orderId.isNotBlank()) SupportScreen.Form else SupportScreen.Inbox) }
    val (safeModifier, navBottom) = rememberNavBarSafeBottom()

    Dialog(
        onDismissRequest = { if (screen is SupportScreen.Inbox) onDismiss() else screen = SupportScreen.Inbox },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = true)
    ) {
        Surface(modifier = Modifier.fillMaxSize().then(safeModifier).testTag("support_center"), color = ColorTheme.background) {
            Column(modifier = Modifier.fillMaxSize().padding(bottom = navBottom).imePadding()) {
                when (val s = screen) {
                    SupportScreen.Inbox -> TicketList(
                        repository = repository,
                        onClose = onDismiss,
                        onNew = { screen = SupportScreen.Form },
                        onOpen = { screen = SupportScreen.Thread(it) }
                    )
                    SupportScreen.Form -> NewRequest(
                        repository = repository,
                        orderId = orderId, orderLabel = orderLabel,
                        onBack = { if (orderId.isNotBlank()) onDismiss() else screen = SupportScreen.Inbox },
                        onCreated = { screen = SupportScreen.Thread(it) }
                    )
                    is SupportScreen.Thread -> TicketThread(
                        repository = repository, ticketId = s.id,
                        onBack = { screen = SupportScreen.Inbox }
                    )
                }
            }
        }
    }
}

@Composable
private fun TopBar(title: String, subtitle: String? = null, onBack: () -> Unit, trailing: @Composable () -> Unit = {}) {
    Row(
        modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 4.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = ColorTheme.textPrimary) }
        Column(modifier = Modifier.weight(1f)) {
            Text(tr(title), fontWeight = FontWeight.Bold, fontSize = 17.sp, color = ColorTheme.textPrimary)
            if (subtitle != null) Text(tr(subtitle), fontSize = 12.sp, color = ColorTheme.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        trailing()
    }
    HorizontalDivider(color = ColorTheme.border)
}

@Composable
private fun StatusChip(t: SupportTicket) {
    val (label, bg, fg) = when {
        !t.isOpen -> Triple("Closed", ColorTheme.surfaceVariant, ColorTheme.textSecondary)
        t.answered -> Triple("Salog replied", ColorTheme.successBg, ColorTheme.successText)
        else -> Triple("Waiting for Salog", ColorTheme.warningBg, ColorTheme.warningText)
    }
    Surface(shape = RoundedCornerShape(50), color = bg) {
        Text(tr(label), color = fg, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp))
    }
}

// ---------------------------------------------------------------- list
@Composable
private fun ColumnScope.TicketList(repository: SalogRepository, onClose: () -> Unit, onNew: () -> Unit, onOpen: (String) -> Unit) {
    var tickets by remember { mutableStateOf<List<SupportTicket>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var tick by remember { mutableIntStateOf(0) }
    com.example.ui.components.ForegroundEffect(tick) {
        while (true) {
            val r = repository.listSupportTickets()
            if (r.isSuccess) { tickets = r.getOrNull(); failed = false } else if (tickets == null) failed = true
            delay(com.example.data.payment.FeeConfig.supportPollSec * 1000L)
        }
    }
    TopBar("Help and support", "Write to Salog. We reply here.", onClose)
    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
        val list = tickets
        when {
            list == null && failed -> Column(Modifier.align(Alignment.Center).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(tr("Could not load your requests"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
                Text(tr("Check your internet connection and try again."), fontSize = 13.sp, color = ColorTheme.textSecondary)
                Spacer(Modifier.height(10.dp))
                OutlinedButton(onClick = { failed = false; tick++ }) { Text(tr("Try again")) }
            }
            list == null -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = ColorTheme.brand)
            list.isEmpty() -> Column(Modifier.align(Alignment.Center).padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(tr("Need help?"), fontWeight = FontWeight.Bold, fontSize = 18.sp, color = ColorTheme.textPrimary)
                Text(
                    tr("Tell us what went wrong with an order, a payment or your account. A real person from Salog will reply here."),
                    fontSize = 14.sp, color = ColorTheme.textSecondary, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 6.dp)
                )
            }
            else -> LazyColumn(
                contentPadding = PaddingValues(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxSize()
            ) {
                items(list.distinctBy { it.id }, key = { it.id }) { t ->
                    Surface(
                        shape = RoundedCornerShape(14.dp), color = ColorTheme.surface, border = BorderStroke(1.dp, ColorTheme.border),
                        modifier = Modifier.fillMaxWidth().clickable { onOpen(t.id) }
                    ) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text(tr(t.topic), fontWeight = FontWeight.Bold, fontSize = 15.sp, color = ColorTheme.textPrimary)
                                Text(timeLabel(t.lastMessageAt), fontSize = 11.5.sp, color = ColorTheme.textMuted)
                            }
                            StatusChip(t)
                            Text(
                                (if (t.answered) "Salog: " else "You: ") + t.lastMessageText,
                                fontSize = 13.sp, color = ColorTheme.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }
        }
    }
    HorizontalDivider(color = ColorTheme.border)
    Button(
        onClick = onNew,
        modifier = Modifier.fillMaxWidth().padding(14.dp).textHeight(50.dp),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.brand, contentColor = ColorTheme.onPrimary)
    ) { Text(tr("New request"), fontWeight = FontWeight.Bold) }
}

// ---------------------------------------------------------------- photos shared by the form and the thread
@Composable
private fun rememberPhotoPicker(repository: SalogRepository, photos: List<String>, onPhotos: (List<String>) -> Unit, setBusy: (Boolean) -> Unit): () -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        setBusy(true)
        scope.launch {
            try {
                val url = com.example.data.media.ImageUploader.upload(context, repository, uri)
                onPhotos((photos + url).take(3))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                Toast.makeText(context, tr("The photo could not be uploaded. Try again."), Toast.LENGTH_SHORT).show()
            } finally { setBusy(false) }
        }
    }
    return { launcher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
}

@Composable
private fun PhotoStrip(photos: List<String>, uploading: Boolean, onRemove: (String) -> Unit) {
    if (photos.isEmpty() && !uploading) return
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 8.dp, start = 4.dp)) {
        photos.forEach { url ->
            Box {
                AsyncImage(
                    model = cleanUrl(url), contentDescription = tr("Attached photo"), contentScale = ContentScale.Crop,
                    modifier = Modifier.size(56.dp).clip(RoundedCornerShape(10.dp)).background(ColorTheme.surfaceVariant)
                )
                Box(
                    Modifier.align(Alignment.TopEnd).size(20.dp).clip(CircleShape).background(ColorTheme.textPrimary).clickable { onRemove(url) },
                    contentAlignment = Alignment.Center
                ) { Icon(Icons.Default.Close, contentDescription = tr("Remove photo"), tint = ColorTheme.onPrimary, modifier = Modifier.size(13.dp)) }
            }
        }
        if (uploading) Box(Modifier.size(56.dp), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp, color = ColorTheme.brand)
        }
    }
}

// ---------------------------------------------------------------- new request
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ColumnScope.NewRequest(repository: SalogRepository, orderId: String, orderLabel: String, onBack: () -> Unit, onCreated: (String) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var topic by remember { mutableStateOf(if (orderId.isNotBlank()) "Order problem" else "") }
    var text by remember { mutableStateOf(if (orderLabel.isNotBlank()) tr("About order $orderLabel: ") else "") }
    var photos by remember { mutableStateOf(listOf<String>()) }
    var uploading by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val pick = rememberPhotoPicker(repository, photos, { photos = it }, { uploading = it })

    TopBar("New request", onBack = onBack)
    Column(
        modifier = Modifier.weight(1f).fillMaxWidth().verticalScrollCompat().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text(tr("What is it about?"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            TOPICS.forEach { t ->
                FilterChip(
                    selected = topic == t, onClick = { topic = t }, label = { Text(tr(t)) },
                    colors = FilterChipDefaults.filterChipColors(selectedContainerColor = ColorTheme.brand, selectedLabelColor = ColorTheme.onPrimary)
                )
            }
        }
        Text(tr("Tell us what happened"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
        OutlinedTextField(
            value = text, onValueChange = { text = it.take(2000) },
            placeholder = { Text(tr("Write as much detail as you can. For an order, add the order number.")) },
            modifier = Modifier.fillMaxWidth().heightIn(min = 140.dp),
            shape = RoundedCornerShape(14.dp),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = ColorTheme.brand, unfocusedBorderColor = ColorTheme.border,
                focusedTextColor = ColorTheme.textPrimary, unfocusedTextColor = ColorTheme.textPrimary
            )
        )
        PhotoStrip(photos, uploading) { photos = photos - it }
        OutlinedButton(onClick = pick, enabled = !uploading && photos.size < 3, shape = RoundedCornerShape(12.dp)) {
            Icon(Icons.Default.AddPhotoAlternate, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp)); Text(tr("Add a photo or screenshot (${photos.size}/3)"))
        }
        if (error != null) Text(tr(error!!), color = ColorTheme.error, fontSize = 13.sp)
    }
    HorizontalDivider(color = ColorTheme.border)
    Button(
        onClick = {
            sending = true; error = null
            scope.launch {
                val r = repository.createSupportTicket(topic.ifBlank { "Other" }, text, orderId, photos)
                sending = false
                if (r.isSuccess) onCreated(r.getOrThrow())
                else error = com.example.util.friendlyError(r.exceptionOrNull() ?: Exception(), "Could not send. Check your internet connection and try again.")
            }
        },
        enabled = !sending && !uploading && topic.isNotBlank() && text.trim().length >= 5,
        modifier = Modifier.fillMaxWidth().padding(14.dp).textHeight(50.dp),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.brand, contentColor = ColorTheme.onPrimary)
    ) {
        if (sending) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = ColorTheme.onPrimary)
        else Text(tr("Send to Salog support"), fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun Modifier.verticalScrollCompat(): Modifier = this.then(Modifier.verticalScroll(rememberScrollState()))

// ---------------------------------------------------------------- one request
@Composable
private fun ColumnScope.TicketThread(repository: SalogRepository, ticketId: String, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    var thread by remember { mutableStateOf<SupportThread?>(null) }
    var failed by remember { mutableStateOf(false) }
    var tick by remember { mutableIntStateOf(0) }
    var text by remember { mutableStateOf("") }
    var photos by remember { mutableStateOf(listOf<String>()) }
    var uploading by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val pick = rememberPhotoPicker(repository, photos, { photos = it }, { uploading = it })

    com.example.ui.components.ForegroundEffect(ticketId, tick) {
        while (true) {
            val r = repository.fetchSupportThread(ticketId)
            if (r.isSuccess) { thread = r.getOrNull(); failed = false } else if (thread == null) failed = true
            delay(6_000)
        }
    }
    val count = thread?.messages?.size ?: 0
    LaunchedEffect(count) { if (count > 0) listState.animateScrollToItem(count - 1) }

    TopBar(thread?.ticket?.topic ?: "Request", "Salog support", onBack) { thread?.ticket?.let { StatusChip(it); Spacer(Modifier.width(12.dp)) } }
    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
        val t = thread
        when {
            t == null && failed -> Column(Modifier.align(Alignment.Center).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(tr("Could not load this request"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
                Spacer(Modifier.height(10.dp))
                OutlinedButton(onClick = { failed = false; tick++ }) { Text(tr("Try again")) }
            }
            t == null -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = ColorTheme.brand)
            else -> LazyColumn(
                state = listState, modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                items(t.messages.distinctBy { it.id }, key = { it.id }) { m ->
                    MessageBubble(m, mine = m.role != "ADMIN", onOpenPhoto = { runCatching { uriHandler.openUri(cleanUrl(it)) } })
                }
                if (t.ticket.isOpen && !t.ticket.answered) item {
                    Text(
                        tr("We received your request. Salog support will reply here, usually within a day."),
                        fontSize = 12.5.sp, color = ColorTheme.textSecondary, textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)
                    )
                }
                if (!t.ticket.isOpen) item {
                    Text(
                        tr("Salog marked this request as solved. Write below if you still need help."),
                        fontSize = 12.5.sp, color = ColorTheme.textSecondary, textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)
                    )
                }
            }
        }
    }
    HorizontalDivider(color = ColorTheme.border)
    Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp)) {
        PhotoStrip(photos, uploading) { photos = photos - it }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            IconButton(onClick = pick, enabled = !uploading && photos.size < 3) {
                Icon(Icons.Default.AddPhotoAlternate, contentDescription = tr("Add photo"), tint = ColorTheme.textSecondary)
            }
            OutlinedTextField(
                value = text, onValueChange = { text = it.take(2000) },
                placeholder = { Text(tr("Write a message…"), fontSize = 14.sp) },
                modifier = Modifier.weight(1f), maxLines = 4, shape = RoundedCornerShape(22.dp),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = ColorTheme.brand, unfocusedBorderColor = ColorTheme.border,
                    focusedTextColor = ColorTheme.textPrimary, unfocusedTextColor = ColorTheme.textPrimary
                )
            )
            FilledIconButton(
                onClick = {
                    val msg = text.trim(); val ph = photos
                    sending = true
                    scope.launch {
                        val ok = repository.sendSupportMessage(ticketId, msg, ph)
                        sending = false
                        if (ok) { text = ""; photos = emptyList(); tick++ }
                        else Toast.makeText(context, tr("Could not send. Check your connection and try again."), Toast.LENGTH_SHORT).show()
                    }
                },
                enabled = !sending && !uploading && text.trim().length >= 2,
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = ColorTheme.brand, contentColor = ColorTheme.onPrimary)
            ) {
                if (sending) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = ColorTheme.onPrimary)
                else Icon(Icons.AutoMirrored.Filled.Send, contentDescription = tr("Send"))
            }
        }
    }
}

package com.example.ui.orders

import com.example.util.tr
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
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
import androidx.compose.material.icons.filled.Shield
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.model.DisputeMessage
import com.example.data.model.DisputeThread
import com.example.data.model.Order
import com.example.data.repository.SalogRepository
import com.example.ui.components.rememberNavBarSafeBottom
import com.example.ui.theme.ColorTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

internal fun timeLabel(at: Long): String {
    if (at <= 0L) return ""
    val now = System.currentTimeMillis()
    val sameDay = SimpleDateFormat("yyyyMMdd", Locale.US).let { it.format(Date(at)) == it.format(Date(now)) }
    return if (sameDay) SimpleDateFormat("h:mm a", com.example.util.appLocale()).format(Date(at))
    else SimpleDateFormat("d MMM, h:mm a", com.example.util.appLocale()).format(Date(at))
}

internal fun cleanUrl(u: String) = u.substringBefore("?")

/**
 * One screen for the whole dispute conversation. The same screen serves the buyer and the seller; Salog support
 * writes from the admin page. Everything the three sides say is kept in order, with photos.
 */
@Composable
fun DisputeChatDialog(
    order: Order,
    repository: SalogRepository,
    isSellerView: Boolean,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    val myRole = if (isSellerView) "SELLER" else "BUYER"

    var thread by remember { mutableStateOf<DisputeThread?>(null) }
    var loadFailed by remember { mutableStateOf(false) }
    var reloadTick by remember { mutableIntStateOf(0) }
    var text by remember { mutableStateOf("") }
    var photos by remember { mutableStateOf(listOf<String>()) }
    // Photos uploaded to storage for the reply currently being composed but not yet attached to a
    // sent message. Cleared (without deleting) right after a successful send, since those photos
    // are then legitimately part of that message. Anything still here when the dialog closes is an
    // orphaned upload (picked but never sent) and gets deleted below - same pattern as
    // WriteReviewDialog/ProductUploadDialog's sessionUploads, adapted for a chat that can send many
    // times instead of once.
    val stagedPhotos = remember { mutableSetOf<String>() }
    var uploading by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()

    DisposableEffect(Unit) {
        onDispose { stagedPhotos.forEach { com.example.data.media.ImageUploader.deleteQuietly(repository, it) } }
    }

    // Read the thread now, then again every few seconds while the screen is open.
    com.example.ui.components.ForegroundEffect(order.id, reloadTick) {
        while (true) {
            val r = repository.fetchDisputeThread(order)
            if (r.isSuccess) { thread = r.getOrNull(); loadFailed = false } else if (thread == null) loadFailed = true
            if (thread?.isOpen == false) break
            delay(com.example.data.payment.FeeConfig.disputePollSec * 1000L)
        }
    }
    val messageCount = thread?.messages?.size ?: 0
    LaunchedEffect(messageCount) { if (messageCount > 0) listState.animateScrollToItem(messageCount) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        if (uri == null || uploading) return@rememberLauncherForActivityResult
        uploading = true
        scope.launch {
            try {
                val url = com.example.data.media.ImageUploader.upload(context, repository, uri)
                photos = (photos + url).take(3)
                stagedPhotos.add(url)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                Toast.makeText(context, tr("The photo could not be uploaded. Try again."), Toast.LENGTH_SHORT).show()
            } finally { uploading = false }
        }
    }

    val (safeModifier, navBottom) = rememberNavBarSafeBottom()

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = true)
    ) {
        Surface(
            modifier = Modifier.fillMaxSize().then(safeModifier).testTag("dispute_chat_dialog"),
            color = ColorTheme.background
        ) {
            Column(modifier = Modifier.fillMaxSize().padding(bottom = navBottom).imePadding()) {
                // ---- top bar ----
                Row(
                    modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 4.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(onClick = onDismiss) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = ColorTheme.textPrimary)
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(tr("Dispute"), fontWeight = FontWeight.Bold, fontSize = 17.sp, color = ColorTheme.textPrimary)
                        Text(
                            "${order.productTitle} · #${order.orderNumber}",
                            fontSize = 12.sp, color = ColorTheme.textSecondary, maxLines = 1,
                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
                        )
                    }
                    val t = thread
                    if (t != null) {
                        val (label, bg, fg) = when {
                            t.isOpen -> Triple("Under review", ColorTheme.warningBg, ColorTheme.warningText)
                            t.releasedToSeller -> Triple("Paid to seller", ColorTheme.successBg, ColorTheme.successText)
                            else -> Triple("Refunded", ColorTheme.infoBg, ColorTheme.infoText)
                        }
                        Surface(shape = RoundedCornerShape(50), color = bg, modifier = Modifier.padding(end = 12.dp)) {
                            Text(tr(label), color = fg, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp))
                        }
                    }
                }
                HorizontalDivider(color = ColorTheme.border)

                // ---- conversation ----
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    val t = thread
                    when {
                        t == null && loadFailed -> Column(
                            modifier = Modifier.align(Alignment.Center).padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text(tr("Could not load the conversation"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
                            Text(tr("Check your internet connection and try again."), fontSize = 13.sp, color = ColorTheme.textSecondary)
                            Spacer(Modifier.height(10.dp))
                            OutlinedButton(onClick = { loadFailed = false; reloadTick++ }) { Text(tr("Try again")) }
                        }
                        t == null -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center), color = ColorTheme.brand)
                        else -> LazyColumn(
                            state = listState,
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            item {
                                ComplaintCard(order = order, thread = t, isSellerView = isSellerView, onOpenPhoto = { runCatching { uriHandler.openUri(cleanUrl(it)) } })
                            }
                            if (t.messages.isEmpty()) {
                                item {
                                    Column(
                                        modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally
                                    ) {
                                        Text(tr("No messages yet"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary)
                                        Text(
                                            tr(if (!t.isOpen) "This dispute is closed."
                                            else if (isSellerView) "Tell Salog your side and add proof, like the parcel receipt."
                                            else "Add anything that helps, like photos of what you received."),
                                            fontSize = 13.sp, color = ColorTheme.textSecondary,
                                            modifier = Modifier.padding(top = 2.dp, start = 24.dp, end = 24.dp),
                                            textAlign = androidx.compose.ui.text.style.TextAlign.Center
                                        )
                                    }
                                }
                            }
                            items(t.messages.distinctBy { it.id }, key = { it.id }) { m ->
                                MessageBubble(m, mine = m.role == myRole, onOpenPhoto = { runCatching { uriHandler.openUri(cleanUrl(it)) } })
                            }
                            if (!t.isOpen && t.resolutionNote.isNotBlank()) {
                                item { DecisionCard(t) }
                            }
                        }
                    }
                }

                // ---- composer / closed notice ----
                HorizontalDivider(color = ColorTheme.border)
                val t = thread
                if (t != null && !t.isOpen) {
                    Text(
                        tr("This dispute is closed. You can no longer send messages."),
                        color = ColorTheme.textSecondary, fontSize = 13.sp,
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center
                    )
                } else {
                    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp)) {
                        if (photos.isNotEmpty() || uploading) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 8.dp, start = 4.dp)) {
                                photos.forEach { url ->
                                    Box {
                                        AsyncImage(
                                            model = cleanUrl(url), contentDescription = tr("Attached photo"),
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier.size(56.dp).clip(RoundedCornerShape(10.dp)).background(ColorTheme.surfaceVariant)
                                        )
                                        Box(
                                            modifier = Modifier.align(Alignment.TopEnd).size(20.dp).clip(CircleShape)
                                                .background(ColorTheme.textPrimary).clickable {
                                                    photos = photos - url
                                                    stagedPhotos.remove(url)
                                                    com.example.data.media.ImageUploader.deleteQuietly(repository, url)
                                                },
                                            contentAlignment = Alignment.Center
                                        ) { Icon(Icons.Default.Close, contentDescription = tr("Remove photo"), tint = ColorTheme.onPrimary, modifier = Modifier.size(13.dp)) }
                                    }
                                }
                                if (uploading) Box(modifier = Modifier.size(56.dp), contentAlignment = Alignment.Center) {
                                    CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = ColorTheme.brand)
                                }
                            }
                        }
                        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            IconButton(
                                onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                                enabled = !uploading && photos.size < 3
                            ) { Icon(Icons.Default.AddPhotoAlternate, contentDescription = tr("Add photo"), tint = ColorTheme.textSecondary) }
                            OutlinedTextField(
                                value = text, onValueChange = { text = it.take(2000) },
                                placeholder = { Text(if (isSellerView) tr("Tell your side…") else tr("Write a message…"), fontSize = 14.sp) },
                                modifier = Modifier.weight(1f), maxLines = 4,
                                shape = RoundedCornerShape(22.dp),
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
                                        val ok = repository.sendDisputeMessage(order, msg, ph)
                                        sending = false
                                        if (ok) { text = ""; photos = emptyList(); stagedPhotos.clear(); reloadTick++ }
                                        else Toast.makeText(
                                            context,
                                            com.example.util.tr("Could not send. " + repository.lastActionError.ifBlank { "Check your connection and try again." }),
                                            Toast.LENGTH_SHORT
                                        ).show()
                                    }
                                },
                                enabled = !sending && !uploading && text.trim().length >= 2,
                                colors = IconButtonDefaults.filledIconButtonColors(containerColor = ColorTheme.brand, contentColor = ColorTheme.onPrimary)
                            ) {
                                if (sending) CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = ColorTheme.onPrimary)
                                else Icon(Icons.AutoMirrored.Filled.Send, contentDescription = tr("Send"))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ComplaintCard(order: Order, thread: DisputeThread, isSellerView: Boolean, onOpenPhoto: (String) -> Unit) {
    Surface(
        shape = RoundedCornerShape(14.dp), color = ColorTheme.surfaceVariant,
        border = BorderStroke(1.dp, ColorTheme.border), modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(if (isSellerView) tr("The buyer's complaint") else tr("Your complaint"), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = ColorTheme.textSecondary)
            Text(thread.reason.ifBlank { order.disputeReason ?: "—" }, fontSize = 14.sp, color = ColorTheme.textPrimary, lineHeight = 19.sp)
            if (thread.evidenceUrls.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    thread.evidenceUrls.forEach { PhotoThumb(it, 64, onOpenPhoto) }
                }
            }
            if (thread.isOpen) {
                Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 4.dp)) {
                    Icon(Icons.Default.Shield, contentDescription = null, tint = ColorTheme.brand, modifier = Modifier.size(16.dp))
                    Text(
                        tr("Salog support reads this conversation and decides. The payment stays on hold until then, so nobody loses money while you talk."),
                        fontSize = 12.sp, color = ColorTheme.textSecondary, lineHeight = 16.sp
                    )
                }
            }
        }
    }
}

@Composable
private fun DecisionCard(thread: DisputeThread) {
    val ok = thread.releasedToSeller
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = if (ok) ColorTheme.successBg else ColorTheme.infoBg,
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                if (ok) tr("Decision: payment released to the seller") else tr("Decision: buyer refunded"),
                fontWeight = FontWeight.Bold, fontSize = 13.sp, color = if (ok) ColorTheme.successText else ColorTheme.infoText
            )
            Text(thread.resolutionNote, fontSize = 13.sp, color = ColorTheme.textPrimary)
        }
    }
}

@Composable
internal fun PhotoThumb(url: String, size: Int, onOpen: (String) -> Unit) {
    AsyncImage(
        model = cleanUrl(url), contentDescription = tr("Photo"),
        contentScale = ContentScale.Crop,
        modifier = Modifier.size(size.dp).clip(RoundedCornerShape(10.dp)).background(ColorTheme.border).clickable { onOpen(url) }
    )
}

@Composable
internal fun MessageBubble(m: DisputeMessage, mine: Boolean, onOpenPhoto: (String) -> Unit) {
    val isAdmin = m.role == "ADMIN"
    val who = when (m.role) { "ADMIN" -> "Salog Support"; "BUYER" -> "Buyer"; else -> "Seller" }
    val bg = when {
        isAdmin -> ColorTheme.brand.copy(alpha = 0.10f)
        mine -> ColorTheme.brand
        else -> ColorTheme.surfaceVariant
    }
    val fg = if (mine && !isAdmin) ColorTheme.onPrimary else ColorTheme.textPrimary
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (mine) Alignment.End else Alignment.Start
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp)) {
            if (isAdmin) Icon(Icons.Default.Shield, contentDescription = null, tint = ColorTheme.brand, modifier = Modifier.size(12.dp))
            Text(if (mine) tr("You") else who, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, color = if (isAdmin) ColorTheme.brand else ColorTheme.textSecondary)
            Text(timeLabel(m.at), fontSize = 11.sp, color = ColorTheme.textMuted)
        }
        Surface(
            shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = if (mine) 16.dp else 4.dp, bottomEnd = if (mine) 4.dp else 16.dp),
            color = bg,
            border = if (isAdmin) BorderStroke(1.dp, ColorTheme.brand.copy(alpha = 0.35f)) else null,
            modifier = Modifier.widthIn(max = 300.dp)
        ) {
            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(m.text, color = fg, fontSize = 14.sp, lineHeight = 19.sp)
                if (m.urls.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { m.urls.forEach { PhotoThumb(it, 84, onOpenPhoto) } }
                }
            }
        }
    }
}

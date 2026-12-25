package com.example.ui.chat

import com.example.util.tr
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Storefront
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.ChatMessage
import com.example.data.model.MessageType
import com.example.data.model.PageConversation
import com.example.data.model.SalogPage
import com.example.data.repository.PageChatDiagnostics
import com.example.data.repository.SalogRepository
import com.example.ui.theme.ColorTheme
import com.example.util.friendlyError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * A Page's own shared DM inbox - any owner/editor/admin of [page] sees the same list of visitor
 * threads here (see SalogRepository.observePageInbox / PageConversation). Shown instead of the
 * personal ChatScreen while "acting as" this Page (see ActiveIdentityStore), the same way the rest
 * of the app already swaps to that Page's identity for posting, liking and commenting.
 */
@Composable
fun PageInboxScreen(
    repository: SalogRepository,
    page: SalogPage,
    initialConversationId: String? = null,
    onConversationOpenChanged: (Boolean) -> Unit = {}
) {
    // Seeds straight to a specific thread when opened from a tapped "new message" push for this
    // Page (see MainApp.kt) - only evaluated once per page.id, the same as every other "open this
    // one thing" seed elsewhere in the chat screens, so it never reopens on its own after Back.
    var openConvId by remember(page.id) { mutableStateOf<String?>(initialConversationId) }

    val current = openConvId
    if (current != null) {
        // PageConversationDetailScreen owns the open/close signal itself (its own DisposableEffect
        // fires onConversationOpenChanged(false) however it leaves composition - back press, or
        // this whole screen being swapped out e.g. by switching identity back to Personal - so
        // nothing extra is needed here beyond forwarding the callback through).
        PageConversationDetailScreen(
            repository = repository,
            pgConvId = current,
            amPageTeam = true,
            onBack = { openConvId = null },
            onConversationOpenChanged = onConversationOpenChanged
        )
        return
    }

    // remember-keyed on page.id: observePageInbox() opens a fresh Firestore listener every call,
    // so leaving it unremembered would tear down and restart that listener on every recomposition
    // of this screen (e.g. just from the badge/unread counts changing elsewhere) - and each restart
    // briefly resets the list back to emptyList() until the next snapshot arrives, which is exactly
    // what made new messages seem to vanish.
    val conversations by remember(page.id) { repository.observePageInbox(page.id) }.collectAsState(initial = emptyList())

    Column(Modifier.fillMaxSize().background(ColorTheme.backgroundSubtle)) {
        Row(
            Modifier.fillMaxWidth().background(ColorTheme.surface).statusBarsPadding().padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            ChatAvatar(url = page.avatarUrl, name = page.name, size = 36.dp)
            Column(Modifier.weight(1f)) {
                Text(page.name, fontWeight = FontWeight.Bold, fontSize = 16.sp, color = ColorTheme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(tr("Page inbox · shared with your team"), fontSize = 12.sp, color = ColorTheme.textMuted)
            }
        }
        if (conversations.isEmpty()) {
            val diagError = PageChatDiagnostics.lastError
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
                    Icon(Icons.Default.Storefront, contentDescription = null, tint = ColorTheme.textMuted, modifier = Modifier.size(38.dp))
                    Spacer(Modifier.height(10.dp))
                    if (diagError != null) {
                        Text(tr("Couldn't load this Page's inbox"), color = ColorTheme.textSecondary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                        Spacer(Modifier.height(4.dp))
                        Text(tr("This looks like a connection or permission problem, not an empty inbox. Try switching away from this Page and back, or check your internet connection."), color = ColorTheme.textMuted, fontSize = 12.5.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                        Spacer(Modifier.height(6.dp))
                        Text("($diagError)", color = ColorTheme.textMuted, fontSize = 10.5.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                    } else {
                        Text(tr("No messages yet"), color = ColorTheme.textSecondary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        Spacer(Modifier.height(4.dp))
                        Text(tr("When someone messages this Page, it shows up here for your whole team."), color = ColorTheme.textMuted, fontSize = 12.5.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                    }
                }
            }
        } else {
            LazyColumn(modifier = Modifier.fillMaxSize()) {
                items(conversations, key = { it.id }) { conv ->
                    PageInboxRow(conv = conv, onClick = { openConvId = conv.id })
                }
            }
        }
    }
}

/** One row for a Page DM thread - shown both in [PageInboxScreen] (the Page team's shared inbox,
 *  [amPageTeam] = true, the default) and reused as-is in ChatScreen's merged Chat tab list for the
 *  VISITOR side ([amPageTeam] = false): same row shape, just showing whichever side is "the other
 *  person" from the viewer's own point of view. */
@Composable
fun PageInboxRow(conv: PageConversation, amPageTeam: Boolean = true, onClick: () -> Unit) {
    val unread = if (amPageTeam) conv.unreadForPage > 0 else conv.unreadForVisitor > 0
    // The visitor is a real person, not a Page - same stale-snapshot fix as elsewhere (posts,
    // comments, reviews): look up their current name/photo instead of the thread-created-time copy.
    val otherName = if (amPageTeam) com.example.ui.components.rememberAuthorName(conv.visitorId, conv.visitorName.ifBlank { tr("Visitor") })
        else conv.pageName.ifBlank { tr("Page") }
    val otherAvatar = if (amPageTeam) com.example.ui.components.rememberAuthorAvatar(conv.visitorId, conv.visitorAvatar)
        else conv.pageAvatar
    val iSentLast = if (amPageTeam) conv.lastSenderIsPage else !conv.lastSenderIsPage
    Row(
        Modifier.fillMaxWidth().clickable { onClick() }.padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ChatAvatar(url = otherAvatar, name = otherName, size = 48.dp)
        Column(Modifier.weight(1f)) {
            Text(
                otherName,
                fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium,
                fontSize = 14.5.sp, color = ColorTheme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
            Spacer(Modifier.height(2.dp))
            Text(
                (if (iSentLast) tr("You") + ": " else "") + (if (conv.lastMessage.isBlank()) tr("Say hello") else com.example.util.shownPreview(conv.lastMessage)),
                fontSize = 12.5.sp,
                color = if (unread) ColorTheme.textPrimary else ColorTheme.textMuted,
                fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Normal,
                maxLines = 1, overflow = TextOverflow.Ellipsis
            )
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(listTime(conv.lastMessageTimestamp), fontSize = 11.sp, color = ColorTheme.textMuted)
            if (unread) {
                Spacer(Modifier.height(6.dp))
                Box(Modifier.size(9.dp).clip(CircleShape).background(ColorTheme.primary))
            }
        }
    }
}

/**
 * One visitor's thread with a Page - opened either by the visitor themselves ([amPageTeam] =
 * false, from the "Message" button on the Page's profile) or by whoever runs the Page, from
 * [PageInboxScreen] ([amPageTeam] = true). Text only for now - the attachment/voice pickers used
 * in the personal ConversationDetailScreen are tied up in that screen's own state and are a
 * natural follow-up to wire in here, not something this pass needed.
 */
@Composable
fun PageConversationDetailScreen(
    repository: SalogRepository,
    pgConvId: String,
    amPageTeam: Boolean,
    onBack: () -> Unit,
    onConversationOpenChanged: (Boolean) -> Unit = {}
) {
    BackHandler { onBack() }
    DisposableEffect(pgConvId) {
        onConversationOpenChanged(true)
        // Same signal personal/group chat already set (see ChatScreen.kt / GroupDetailScreen.kt) -
        // without it, a push for THIS exact thread would still pop up while it's open on screen.
        ChatReadStore.openConvId = pgConvId
        onDispose {
            onConversationOpenChanged(false)
            if (ChatReadStore.openConvId == pgConvId) ChatReadStore.openConvId = ""
        }
    }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val myUid by produceState("") { value = try { repository.getCurrentUserId() } catch (e: CancellationException) { throw e } catch (_: Throwable) { "" } }
    // See ConversationDetailScreen's own copy of this in ChatScreen.kt for the full explanation -
    // a voice message's mediaUrl can be a private-bucket key that only resolves to something
    // playable through the server, which re-checks membership in THIS Page conversation.
    val resolvedVoiceUrls = remember { mutableStateMapOf<String, String>() }
    val onPlayVoice: (ChatMessage) -> Unit = { m ->
        val stored = m.mediaUrl
        if (!stored.startsWith("r2key:") || resolvedVoiceUrls.containsKey(m.id)) {
            VoicePlayback.toggle(resolvedVoiceUrls[m.id] ?: stored)
        } else {
            scope.launch {
                val url = repository.getVoicePlaybackUrl(pgConvId, m.id, kind = "pgchat")
                if (url != null) { resolvedVoiceUrls[m.id] = url; VoicePlayback.toggle(url) }
                else Toast.makeText(context, tr("Could not play the voice message."), Toast.LENGTH_SHORT).show()
            }
        }
    }

    // Same remember-keying as above, and it matters even more here: `text` (the message box's
    // own state) is read further down in this same composable, so every keystroke while typing a
    // reply was recomposing this whole screen - which, without remember, tore down and reopened
    // BOTH Firestore listeners below on every keystroke, repeatedly resetting `messages` back to
    // empty before the new listener's snapshot could arrive.
    val conv by remember(pgConvId) { repository.observePageConversation(pgConvId) }.collectAsState(initial = null)
    val messages by remember(pgConvId) { repository.observePageConversationMessages(pgConvId) }.collectAsState(initial = emptyList())

    LaunchedEffect(pgConvId, messages.size) {
        if (messages.isNotEmpty()) {
            try { repository.markPageConversationRead(pgConvId, amPageTeam) }
            catch (e: CancellationException) { throw e }
            catch (_: Throwable) { /* best-effort - the unread dot just stays until the next try */ }
        }
    }

    // Same live visitor name/photo lookup as PageInboxRow above - only when showing the visitor
    // side (amPageTeam); the Page side is correctly left as its own stored name/avatar.
    val headerName = if (amPageTeam) com.example.ui.components.rememberAuthorName(conv?.visitorId.orEmpty(), conv?.visitorName.orEmpty().ifBlank { tr("Visitor") })
        else conv?.pageName.orEmpty().ifBlank { tr("Page") }
    val headerAvatar = if (amPageTeam) com.example.ui.components.rememberAuthorAvatar(conv?.visitorId.orEmpty(), conv?.visitorAvatar.orEmpty())
        else conv?.pageAvatar.orEmpty()

    var text by remember { mutableStateOf("") }
    var replyTo by remember { mutableStateOf<ChatMessage?>(null) }
    var deleteTarget by remember { mutableStateOf<ChatMessage?>(null) }
    var reportTarget by remember { mutableStateOf<ChatMessage?>(null) }
    var sending by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    LaunchedEffect(messages.size) { if (messages.isNotEmpty()) listState.animateScrollToItem(messages.size - 1) }

    Scaffold(
        containerColor = ColorTheme.backgroundSubtle,
        topBar = {
            Surface(color = ColorTheme.surface, shadowElevation = 1.dp) {
                Row(
                    modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(start = 2.dp, end = 14.dp, top = 6.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back")) }
                    ChatAvatar(url = headerAvatar, name = headerName, size = 38.dp)
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(headerName, fontWeight = FontWeight.Bold, fontSize = 15.sp, color = ColorTheme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            if (amPageTeam) tr("Replying as your Page") else tr("You're messaging this Page"),
                            fontSize = 11.5.sp, color = ColorTheme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        },
        bottomBar = {
            Column(Modifier.background(ColorTheme.surface).navigationBarsPadding().imePadding()) {
                val reply = replyTo
                if (reply != null) {
                    val replyFromName = if (reply.senderIsPage) conv?.pageName.orEmpty().ifBlank { tr("Page") }
                        else com.example.ui.components.rememberAuthorName(conv?.visitorId.orEmpty(), conv?.visitorName.orEmpty().ifBlank { tr("Visitor") })
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
                            .clip(RoundedCornerShape(8.dp)).background(ColorTheme.backgroundSubtle).padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(tr("Replying to $replyFromName"), fontSize = 11.sp, color = ColorTheme.textMuted)
                            Text(reply.messageText.ifBlank { "Message" }, fontSize = 12.5.sp, color = ColorTheme.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        IconButton(onClick = { replyTo = null }, modifier = Modifier.size(26.dp)) {
                            Icon(Icons.Default.Close, contentDescription = tr("Cancel reply"), modifier = Modifier.size(15.dp))
                        }
                    }
                }
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = text, onValueChange = { text = it.take(2000) },   // as in a personal chat (the rules refuse more than 5,000)
                        modifier = Modifier.weight(1f),
                        placeholder = { Text(tr("Message...")) },
                        shape = RoundedCornerShape(22.dp),
                        maxLines = 5
                    )
                    val canSend = text.isNotBlank() && !sending
                    IconButton(
                        enabled = canSend,
                        onClick = {
                            val toSend = text.trim()
                            val sentReply = reply
                            val replyFromName = sentReply?.let { (if (it.senderIsPage) conv?.pageName else conv?.visitorName).orEmpty().ifBlank { if (it.senderIsPage) "Page" else "Visitor" } }
                            text = ""; replyTo = null; sending = true
                            scope.launch {
                                try {
                                    repository.sendPageChatMessage(
                                        pgConvId = pgConvId,
                                        asPageTeam = amPageTeam,
                                        text = toSend,
                                        replyToId = sentReply?.id.orEmpty(),
                                        replyToName = replyFromName.orEmpty().take(80),
                                        replyToText = sentReply?.messageText.orEmpty().take(160)   // a line of what is answered, not all of it again
                                    )
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Throwable) {
                                    // Give the words back so nothing typed is lost - same as
                                    // ChatScreen.kt's sendText(). Only when the box is still empty,
                                    // so it doesn't clobber something new typed while this was in flight.
                                    if (text.isBlank()) text = toSend
                                    Toast.makeText(context, com.example.util.tr(friendlyError(e, "Could not send. Try again.")), Toast.LENGTH_SHORT).show()
                                } finally {
                                    sending = false
                                }
                            }
                        },
                        modifier = Modifier.size(42.dp).clip(CircleShape).background(if (canSend) ColorTheme.primary else ColorTheme.surfaceVariant)
                    ) {
                        Icon(
                            Icons.AutoMirrored.Filled.Send, contentDescription = tr("Send"),
                            tint = if (canSend) ColorTheme.onPrimary else ColorTheme.textMuted,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
        }
    ) { padding ->
        if (messages.isEmpty()) {
            val diagError = PageChatDiagnostics.lastError
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                if (diagError != null) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
                        Text(tr("Couldn't load this conversation"), color = ColorTheme.textSecondary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                        Spacer(Modifier.height(4.dp))
                        Text(tr("This looks like a connection or permission problem. Try going back and opening it again."), color = ColorTheme.textMuted, fontSize = 12.5.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                    }
                } else {
                    Text(
                        if (amPageTeam) tr("Say hello 👋") else tr("Say hello to ${headerName.ifBlank { tr("this Page") }} 👋"),
                        color = ColorTheme.textMuted, fontSize = 13.5.sp
                    )
                }
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().padding(padding),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp)
            ) {
                itemsIndexed(messages, key = { _, m -> m.id }) { index, m ->
                    val mine = m.senderIsPage == amPageTeam
                    val prevSameSender = index > 0 && messages[index - 1].senderIsPage == m.senderIsPage
                    val nextSameSender = index < messages.lastIndex && messages[index + 1].senderIsPage == m.senderIsPage
                    MessageBubble(
                        message = m,
                        isFromMe = mine,
                        first = !prevSameSender,
                        last = !nextSameSender,
                        onImageClick = {},
                        onReply = { replyTo = m },
                        // "Mine" (mine) is shared by the whole page team; only the one real person
                        // who actually typed this may take it back - see MessageBubble.canDelete.
                        canDelete = m.senderId.isNotBlank() && m.senderId == myUid,
                        onDelete = { deleteTarget = m },
                        onReport = { reportTarget = m },
                        resolvedVoiceUrl = { id -> resolvedVoiceUrls[id] },
                        onPlayVoice = onPlayVoice
                    )
                }
            }
        }
    }

    // Same "are you sure" step the personal chat already uses - without it, one accidental tap on
    // Delete in the dropdown removed a team message for good with no chance to back out.
    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            title = { Text(tr("Delete this message?")) },
            text = { Text(tr("It will disappear for both of you.")) },
            confirmButton = {
                TextButton(onClick = {
                    deleteTarget = null
                    scope.launch {
                        try { repository.deletePageChatMessage(pgConvId, target) }
                        catch (e: CancellationException) { throw e }
                        catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendlyError(e, "Could not delete. Try again.")), Toast.LENGTH_SHORT).show() }
                    }
                }) { Text(tr("Delete"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleteTarget = null }) { Text(tr("Cancel")) } }
        )
    }

    // Same reason-picker the personal chat uses, pointed at this Page conversation instead -
    // either side (the visitor or the Page's own team) can report the other's message.
    reportTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { reportTarget = null },
            title = { Text(tr("Why are you reporting this?")) },
            text = {
                Column {
                    listOf("Spam", "Harassment or hate", "Nudity or sexual content", "Scam or fraud", "Violence or danger", "Something else").forEach { r ->
                        TextButton(
                            onClick = {
                                reportTarget = null
                                val preview = target.messageText.ifBlank {
                                    when {
                                        target.messageType == MessageType.VOICE -> "🎤 Voice message"
                                        target.messageType == MessageType.VIDEO -> "🎬 Video"
                                        target.mediaUrl.isNotBlank() -> "📷 Photo"
                                        else -> "Message"
                                    }
                                }
                                scope.launch {
                                    val ok = try {
                                        repository.reportChatMessage(chatId = pgConvId, messageId = target.id, senderId = target.senderId, preview = preview, reason = r, isPageChat = true)
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Throwable) {
                                        false
                                    }
                                    Toast.makeText(context, if (ok) tr("Thank you. Our team will review it.") else tr("Could not send the report. Check your connection."), Toast.LENGTH_LONG).show()
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) { Text(tr(r), modifier = Modifier.fillMaxWidth()) }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { reportTarget = null }) { Text(tr("Cancel")) } }
        )
    }
}

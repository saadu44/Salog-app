package com.example.ui.groupspages

import com.example.util.tr
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.groups.*
import com.example.data.media.ImageUploader
import com.example.data.media.VideoUploadException
import com.example.data.media.VideoUploader
import com.example.data.model.Comment
import com.example.data.repository.SalogRepository
import com.example.ui.components.AdaptiveMediaCollage
import com.example.ui.components.CachedVideoView
import com.example.ui.components.rememberVideoThumbnail
import com.example.ui.home.CommentComposer
import com.example.ui.home.DeleteCommentDialog
import com.example.ui.home.buildCommentThreads
import com.example.ui.home.commentThreadItems
import com.example.ui.home.rememberCommentsUiState
import com.example.ui.theme.ColorTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch

// ------------------------------------------------------------------ small shared pieces

@Composable
fun GroupAvatar(url: String, name: String, size: Dp, shape: Shape = CircleShape) {
    if (url.isBlank()) {
        Box(
            modifier = Modifier.size(size).clip(shape).background(ColorTheme.primaryTint),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = name.trim().firstOrNull()?.uppercase() ?: "?",
                color = ColorTheme.primary, fontWeight = FontWeight.Bold, fontSize = (size.value * 0.42f).sp
            )
        }
    } else {
        AsyncImage(
            model = url, contentDescription = name, contentScale = ContentScale.Crop,
            modifier = Modifier.size(size).clip(shape)
        )
    }
}

/** A person's picture from their real profile (the copy saved inside a message is only a fallback). */
@Composable
internal fun PersonAvatar(userId: String, fallbackUrl: String, fallbackName: String, size: Dp) {
    val url = com.example.ui.components.rememberAuthorAvatar(userId, fallbackUrl)
    val name = com.example.ui.components.rememberAuthorName(userId, fallbackName)
    GroupAvatar(url, name, size)
}

@Composable
internal fun personName(userId: String, fallback: String): String = com.example.ui.components.rememberAuthorName(userId, fallback)

/** Like [PersonAvatar]/[personName], but for a message/post/comment that may have been sent "as"
 *  a Page (senderPageId non-blank - see GroupAuthor/ActiveIdentityStore): shows the Page's own
 *  name/avatar instead, straight from what was saved with it - never a live lookup by senderId,
 *  since a page has no `users/{id}` profile to look up. */
@Composable
internal fun SenderAvatar(userId: String, fallbackUrl: String, fallbackName: String, pageId: String, pageAvatar: String, pageName: String, size: Dp) {
    if (pageId.isNotBlank()) GroupAvatar(pageAvatar, pageName.ifBlank { "Page" }, size)
    else PersonAvatar(userId, fallbackUrl, fallbackName, size)
}

@Composable
internal fun senderDisplayName(userId: String, fallback: String, pageId: String, pageName: String): String =
    if (pageId.isNotBlank()) pageName.ifBlank { "Page" } else personName(userId, fallback)

internal fun timeAgo(ms: Long): String {
    if (ms <= 0L) return ""
    val d = (System.currentTimeMillis() - ms).coerceAtLeast(0L) / 1000
    return when {
        d < 60 -> tr("just now")
        d < 3600 -> tr("${d / 60} min ago")
        d < 86400 -> tr("${d / 3600} h ago")
        d < 86400 * 7 -> tr("${d / 86400} d ago")
        else -> java.text.SimpleDateFormat("d MMM yyyy", java.util.Locale.getDefault()).format(java.util.Date(ms))
    }
}

internal fun clockTime(ms: Long): String =
    if (ms <= 0L) "" else java.text.SimpleDateFormat("h:mm a", java.util.Locale.getDefault()).format(java.util.Date(ms))

private fun dayLabel(ms: Long): String {
    val now = java.util.Calendar.getInstance()
    val then = java.util.Calendar.getInstance().apply { timeInMillis = ms }
    fun sameDay(a: java.util.Calendar, b: java.util.Calendar) = a.get(java.util.Calendar.YEAR) == b.get(java.util.Calendar.YEAR) && a.get(java.util.Calendar.DAY_OF_YEAR) == b.get(java.util.Calendar.DAY_OF_YEAR)
    val yesterday = (now.clone() as java.util.Calendar).apply { add(java.util.Calendar.DAY_OF_YEAR, -1) }
    return when {
        sameDay(now, then) -> tr("Today")
        sameDay(yesterday, then) -> tr("Yesterday")
        now.get(java.util.Calendar.YEAR) == then.get(java.util.Calendar.YEAR) -> java.text.SimpleDateFormat("EEE, d MMM", java.util.Locale.getDefault()).format(java.util.Date(ms))
        else -> java.text.SimpleDateFormat("d MMM yyyy", java.util.Locale.getDefault()).format(java.util.Date(ms))
    }
}

private sealed interface ChatRow {
    val key: String
    class Day(val label: String, val id: Long) : ChatRow { override val key get() = "day_$id" }
    class Msg(val m: GroupMessage, val firstOfRun: Boolean, val lastOfRun: Boolean) : ChatRow { override val key get() = m.id }
}

private fun buildChatRows(messages: List<GroupMessage>): List<ChatRow> {
    val out = ArrayList<ChatRow>()
    var lastLabel = ""
    messages.forEachIndexed { i, m ->
        val label = dayLabel(m.createdAt)
        val newDay = label != lastLabel
        if (newDay) { out.add(ChatRow.Day(label, label.hashCode().toLong())); lastLabel = label }
        val prev = messages.getOrNull(i - 1)
        val next = messages.getOrNull(i + 1)
        val first = newDay || prev == null || prev.senderId != m.senderId || m.createdAt - prev.createdAt > 5 * 60_000L
        val last = next == null || next.senderId != m.senderId || dayLabel(next.createdAt) != label || next.createdAt - m.createdAt > 5 * 60_000L
        out.add(ChatRow.Msg(m, first, last))
    }
    return out
}

private fun urlRatio(url: String): Float =
    Regex("[?&]r=([0-9]+\\.?[0-9]*)").find(url)?.groupValues?.get(1)?.toFloatOrNull()?.takeIf { it > 0.1f && it < 10f } ?: 1f

private fun friendly(e: Throwable): String = when (e) {
    is VideoUploadException -> e.message ?: "Upload failed."
    is GroupService.GroupException -> e.message ?: "Something went wrong."
    else -> if ((e.message ?: "").contains("PERMISSION_DENIED", ignoreCase = true)) "You are not allowed to do this." else "Could not finish. Check your internet and try again."
}

// ------------------------------------------------------------------ report / block helpers

private val REPORT_REASONS = listOf("Spam", "Harassment or hate", "Nudity or sexual content", "Scam or fraud", "Violence or danger", "Something else")

@Composable
private fun ReasonDialog(title: String, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr(title)) },
        text = {
            Column {
                REPORT_REASONS.forEach { r ->
                    TextButton(onClick = { onPick(r) }, modifier = Modifier.fillMaxWidth()) {
                        Text(tr(r), color = ColorTheme.textPrimary, modifier = Modifier.fillMaxWidth())
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text(tr("Cancel")) } }
    )
}

/** Options for a message / post / comment: report it, block its author, or delete it (own content, or admins).
 *  (internal: the comments under an ordinary post use it too - CommentsSheet in CommentsUi.kt.) */
@Composable
internal fun ContentActionsDialog(
    canReport: Boolean, canBlock: Boolean, canDelete: Boolean,
    onReport: (String) -> Unit, onBlock: () -> Unit, onDelete: () -> Unit, onDismiss: () -> Unit,
    canEdit: Boolean = false, onEdit: () -> Unit = {}
) {
    var choosingReason by remember { mutableStateOf(false) }
    if (choosingReason) {
        ReasonDialog("Why are you reporting this?", onPick = { onReport(it); onDismiss() }, onDismiss = onDismiss)
        return
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("Options")) },
        text = {
            Column {
                if (canEdit) TextButton(onClick = { onEdit(); onDismiss() }, modifier = Modifier.fillMaxWidth()) { Text(tr("Edit"), color = ColorTheme.textPrimary, modifier = Modifier.fillMaxWidth()) }
                if (canReport) TextButton(onClick = { choosingReason = true }, modifier = Modifier.fillMaxWidth()) { Text(tr("Report"), color = ColorTheme.textPrimary, modifier = Modifier.fillMaxWidth()) }
                if (canBlock) TextButton(onClick = { onBlock(); onDismiss() }, modifier = Modifier.fillMaxWidth()) { Text(tr("Block this person"), color = ColorTheme.textPrimary, modifier = Modifier.fillMaxWidth()) }
                if (canDelete) TextButton(onClick = { onDelete(); onDismiss() }, modifier = Modifier.fillMaxWidth()) { Text(tr("Delete"), color = ColorTheme.error, modifier = Modifier.fillMaxWidth()) }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text(tr("Close")) } }
    )
}

@Composable
private fun EditPostDialog(initial: String, onSave: (String) -> Unit, onDismiss: () -> Unit) {
    var text by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("Edit post")) },
        text = {
            OutlinedTextField(value = text, onValueChange = { if (it.length <= 5000) text = it }, modifier = Modifier.fillMaxWidth(), minLines = 3, maxLines = 10)
        },
        confirmButton = { TextButton(onClick = { onSave(text) }) { Text(tr("Save")) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(tr("Cancel")) } }
    )
}

private suspend fun saveEdit(context: android.content.Context, groupId: String, postId: String, text: String, hasMedia: Boolean): Boolean = try {
    GroupService.editPost(groupId, postId, text, hasMedia); true
} catch (e: CancellationException) { throw e } catch (e: Throwable) {
    Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show(); false
}

private suspend fun sendReport(
    context: android.content.Context, myUid: String, groupId: String, kind: String,
    targetId: String, parentId: String, ownerId: String, preview: String, reason: String
) {
    try {
        GroupService.report(myUid, groupId, kind, targetId, parentId, ownerId, preview, reason)
        Toast.makeText(context, tr("Thank you. Our team will review it."), Toast.LENGTH_LONG).show()
    } catch (e: CancellationException) { throw e } catch (e: Throwable) {
        Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show()
    }
}

private suspend fun blockPerson(context: android.content.Context, myUid: String, target: String) {
    try {
        BlockList.block(myUid, target)
        Toast.makeText(context, tr("Blocked. You will not see this person in groups any more."), Toast.LENGTH_LONG).show()
    } catch (e: CancellationException) { throw e } catch (e: Throwable) {
        Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show()
    }
}

// ------------------------------------------------------------------ the group page

@Composable
fun GroupDetailScreen(repository: SalogRepository, groupId: String, onBack: () -> Unit) {
    BackHandler { onBack() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    fun toast(msg: String) = Toast.makeText(context, com.example.util.tr(msg), Toast.LENGTH_SHORT).show()

    var gotFirst by remember(groupId) { mutableStateOf(false) }
    val group by remember(groupId) { GroupService.groupFlow(groupId).onEach { gotFirst = true } }.collectAsState(initial = null)
    val myUid by produceState("") { value = try { repository.getCurrentUserId() } catch (e: CancellationException) { throw e } catch (_: Throwable) { "" } }
    // Re-resolves whenever the "acting as" identity changes (see ActiveIdentityStore) - without this
    // key, switching identity while a group is already open would keep posting/messaging under
    // whichever identity was active when the screen first opened.
    val identityVersion = com.example.data.identity.ActiveIdentityStore.version.intValue
    val author by produceState<GroupAuthor?>(null, identityVersion) { value = try { repository.groupAuthor() } catch (e: CancellationException) { throw e } catch (_: Throwable) { null } }
    val requested by remember(groupId, myUid) { GroupService.myRequestFlow(groupId, myUid) }.collectAsState(initial = false)

    val blocked by BlockList.ids.collectAsState()
    LaunchedEffect(myUid) { if (myUid.isNotBlank()) BlockList.load(myUid) }

    var tab by remember { mutableStateOf(0) }
    var showSettings by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize().background(ColorTheme.background).imePadding()) {
        val g = group
        // ---- header
        Surface(color = ColorTheme.surface, border = BorderStroke(1.dp, ColorTheme.border), modifier = Modifier.fillMaxWidth().statusBarsPadding()) {
            Row(modifier = Modifier.padding(horizontal = 6.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = ColorTheme.textPrimary) }
                if (g != null) {
                    GroupAvatar(g.avatarUrl, g.name, 40.dp, RoundedCornerShape(10.dp))
                    Spacer(Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(g.name, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            tr(if (g.isPrivate) "Private group" else "Public group") + " • " + tr(if (g.membersCount == 1) "1 member" else "${g.membersCount} members"),
                            color = ColorTheme.textSecondary, fontSize = 12.sp
                        )
                    }
                    if (g.isAdmin(myUid)) {
                        IconButton(onClick = { showSettings = true }) { Icon(Icons.Default.Settings, contentDescription = tr("Group settings"), tint = ColorTheme.textPrimary) }
                    }
                } else Spacer(Modifier.weight(1f))
            }
        }

        if (g == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                if (!gotFirst) CircularProgressIndicator(color = ColorTheme.primary)
                else Text(tr("This group no longer exists."), color = ColorTheme.textSecondary)
            }
        } else {
            val isMember = g.isMember(myUid)
            val isAdmin = g.isAdmin(myUid)
            val canView = !g.isPrivate || isMember

            if (!canView) {
                // ---- private group, not a member yet
                Column(
                    modifier = Modifier.fillMaxSize().padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center
                ) {
                    Icon(Icons.Default.Lock, contentDescription = null, tint = ColorTheme.primary, modifier = Modifier.size(44.dp))
                    Spacer(Modifier.height(12.dp))
                    Text(tr("This is a private group"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    Spacer(Modifier.height(6.dp))
                    if (g.description.isNotBlank()) {
                        Text(g.description, color = ColorTheme.textSecondary, fontSize = 13.sp)
                        Spacer(Modifier.height(6.dp))
                    }
                    Text(tr("Only members can see the chat and posts. Ask the admins to let you in."), color = ColorTheme.textSecondary, fontSize = 13.sp)
                    Spacer(Modifier.height(16.dp))
                    Button(
                        enabled = !busy && author != null,
                        onClick = {
                            val a = author ?: return@Button
                            scope.launch {
                                busy = true
                                try {
                                    if (requested) GroupService.cancelRequest(g.id, a.id) else GroupService.requestToJoin(g.id, a)
                                } catch (e: CancellationException) { throw e } catch (e: Throwable) { toast(friendly(e)) }
                                busy = false
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = if (requested) ColorTheme.surfaceVariant else ColorTheme.primary),
                        shape = RoundedCornerShape(12.dp)
                    ) {
                        Text(
                            if (requested) tr("Request sent – tap to cancel") else tr("Ask to join"),
                            color = if (requested) ColorTheme.textSecondary else ColorTheme.onPrimary, fontWeight = FontWeight.Bold
                        )
                    }
                }
            } else {
                // ---- join banner for public groups
                if (!isMember) {
                    Surface(color = ColorTheme.primaryTint, modifier = Modifier.fillMaxWidth()) {
                        Row(modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(tr("Join this group to chat, post and comment."), color = ColorTheme.textPrimary, fontSize = 12.5.sp, modifier = Modifier.weight(1f))
                            Button(
                                enabled = !busy && myUid.isNotBlank(),
                                onClick = {
                                    scope.launch {
                                        busy = true
                                        try { GroupService.join(g.id, myUid) } catch (e: CancellationException) { throw e } catch (e: Throwable) { toast(friendly(e)) }
                                        busy = false
                                    }
                                },
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary),
                                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp)
                            ) { Text(tr("Join"), color = ColorTheme.onPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp) }
                        }
                    }
                }

                TabRow(selectedTabIndex = tab, containerColor = ColorTheme.surface, contentColor = ColorTheme.primary) {
                    listOf("Chat", "Posts", "Members").forEachIndexed { i, label ->
                        Tab(selected = tab == i, onClick = { tab = i }, text = {
                            Text(tr(label), fontWeight = if (tab == i) FontWeight.Bold else FontWeight.Medium, fontSize = 13.5.sp,
                                color = if (tab == i) ColorTheme.primary else ColorTheme.textSecondary)
                        })
                    }
                }

                when (tab) {
                    0 -> GroupChatTab(repository, g, myUid, author, isMember, isAdmin, blocked)
                    1 -> GroupPostsTab(repository, g, myUid, author, isMember, isAdmin, blocked)
                    else -> GroupMembersTab(g, myUid, author, blocked, onLeft = onBack)
                }
            }

            if (showSettings && isAdmin) {
                GroupSettingsDialog(
                    repository = repository, group = g, isCreator = g.isCreator(myUid),
                    onDismiss = { showSettings = false },
                    onDeleted = { showSettings = false; onBack() }
                )
            }
        }
    }
}

// ------------------------------------------------------------------ chat

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun GroupChatTab(repository: SalogRepository, group: GroupInfo, myUid: String, author: GroupAuthor?, canWrite: Boolean, isAdmin: Boolean, blocked: Set<String>) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val allMessages by remember(group.id) { GroupService.messagesFlow(group.id) }.collectAsState(initial = emptyList())
    val messages = remember(allMessages, blocked) { allMessages.filter { it.senderId !in blocked } }
    var actionFor by remember { mutableStateOf<GroupMessage?>(null) }
    val listState = rememberLazyListState()
    var text by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var toDelete by remember { mutableStateOf<GroupMessage?>(null) }

    var viewImage by remember { mutableStateOf<String?>(null) }
    // Rows of the chat: a day heading, then messages. A person's name shows on the first message of a run, the picture on the last.
    val rows = remember(messages) { buildChatRows(messages) }
    val atBottom by remember { derivedStateOf {
        val last = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1
        last >= listState.layoutInfo.totalItemsCount - 2
    } }
    var firstScrollDone by remember(group.id) { mutableStateOf(false) }
    LaunchedEffect(rows.size) {
        if (rows.isEmpty()) return@LaunchedEffect
        val newest = messages.lastOrNull()
        // the first time: jump to the newest; later: follow new messages only when already at the bottom or when I sent it
        if (!firstScrollDone) { listState.scrollToItem(rows.lastIndex); firstScrollDone = true }
        else if (atBottom || newest?.senderId == myUid) listState.animateScrollToItem(rows.lastIndex)
    }

    // While this group's chat is on screen, do not pop a notification on top of it
    DisposableEffect(group.id) {
        com.example.ui.chat.ChatReadStore.openConvId = "grp_${group.id}"
        onDispose { if (com.example.ui.chat.ChatReadStore.openConvId == "grp_${group.id}") com.example.ui.chat.ChatReadStore.openConvId = "" }
    }

    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        val a = author
        if (uri != null && a != null) {
            scope.launch {
                sending = true
                try {
                    val url = ImageUploader.upload(context, repository, uri) { status = it }
                    GroupService.sendMessage(group.id, a, "", url)
                } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                    Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show()
                }
                status = ""; sending = false
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (messages.isEmpty()) {
                Text(tr("No messages yet. Say hello!"), color = ColorTheme.textSecondary, fontSize = 13.sp, modifier = Modifier.align(Alignment.Center))
            }
            LazyColumn(
                state = listState, modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp)
            ) {
                items(rows.distinctBy { it.key }, key = { it.key }) { row ->
                    when (row) {
                        is ChatRow.Day -> Box(Modifier.fillMaxWidth().padding(vertical = 10.dp), contentAlignment = Alignment.Center) {
                            Surface(color = ColorTheme.surfaceVariant, shape = RoundedCornerShape(10.dp)) {
                                Text(row.label, color = ColorTheme.textSecondary, fontSize = 11.5.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
                            }
                        }
                        is ChatRow.Msg -> {
                            val m = row.m
                            val mine = m.senderId == myUid
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(top = if (row.firstOfRun) 6.dp else 1.5.dp),
                                horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start,
                                verticalAlignment = Alignment.Bottom
                            ) {
                                if (!mine) {
                                    // keep the same indent for every message of a person; the picture sits beside the last one
                                    Box(Modifier.width(34.dp)) { if (row.lastOfRun) SenderAvatar(m.senderId, m.senderAvatar, m.senderName, m.senderPageId, m.senderPageAvatar, m.senderPageName, 28.dp) }
                                }
                                val big = 18.dp; val small = 5.dp
                                Surface(
                                    color = if (mine) ColorTheme.primary else ColorTheme.surfaceVariant,
                                    shape = RoundedCornerShape(
                                        topStart = if (!mine && !row.firstOfRun) small else big, topEnd = if (mine && !row.firstOfRun) small else big,
                                        bottomStart = if (!mine && row.lastOfRun) small else big, bottomEnd = if (mine && row.lastOfRun) small else big),
                                    modifier = Modifier
                                        .widthIn(max = 280.dp)
                                        .combinedClickable(onClick = {}, onLongClick = { actionFor = m })
                                ) {
                                    Column(modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp)) {
                                        if (!mine && row.firstOfRun) Text(senderDisplayName(m.senderId, m.senderName, m.senderPageId, m.senderPageName), color = ColorTheme.primary, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                        if (m.mediaUrl.isNotBlank()) {
                                            val ratio = urlRatio(m.mediaUrl).coerceIn(0.7f, 1.6f)
                                            Box(
                                                modifier = Modifier.padding(top = 2.dp).width(230.dp).aspectRatio(ratio)
                                                    .clip(RoundedCornerShape(12.dp)).background(Color.Black.copy(alpha = 0.08f))
                                                    .clickable { viewImage = m.mediaUrl },
                                                contentAlignment = Alignment.Center
                                            ) {
                                                coil.compose.SubcomposeAsyncImage(
                                                    model = m.mediaUrl, contentDescription = tr("Photo"), contentScale = ContentScale.Crop,
                                                    loading = { CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(24.dp), color = if (mine) ColorTheme.onPrimary else ColorTheme.primary) },
                                                    error = { Icon(Icons.Default.BrokenImage, contentDescription = tr("Photo could not load"), tint = ColorTheme.textMuted) },
                                                    modifier = Modifier.fillMaxSize()
                                                )
                                            }
                                            Spacer(Modifier.height(3.dp))
                                        }
                                        if (m.text.isNotBlank()) Text(m.text, color = if (mine) ColorTheme.onPrimary else ColorTheme.textPrimary, fontSize = 14.5.sp, lineHeight = 20.sp)
                                        Text(
                                            clockTime(m.createdAt), fontSize = 10.sp,
                                            color = if (mine) ColorTheme.onPrimary.copy(alpha = 0.75f) else ColorTheme.textMuted,
                                            modifier = Modifier.align(Alignment.End)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            // jump to the newest message when the person has scrolled up
            if (!atBottom && rows.isNotEmpty()) {
                SmallFloatingActionButton(
                    onClick = { scope.launch { listState.animateScrollToItem(rows.lastIndex) } },
                    containerColor = ColorTheme.surface, contentColor = ColorTheme.primary,
                    modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp)
                ) { Icon(Icons.Default.KeyboardArrowDown, contentDescription = tr("Go to newest message")) }
            }
        }

        if (status.isNotBlank()) Text(status, color = ColorTheme.textSecondary, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 2.dp))

        if (canWrite) {
            Surface(color = ColorTheme.surface, border = BorderStroke(1.dp, ColorTheme.border), modifier = Modifier.fillMaxWidth().navigationBarsPadding()) {
                Row(modifier = Modifier.padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(enabled = !sending, onClick = { photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) {
                        Icon(Icons.Default.Image, contentDescription = tr("Send a photo"), tint = ColorTheme.primary)
                    }
                    OutlinedTextField(
                        value = text, onValueChange = { text = it.take(2000) },
                        placeholder = { Text(tr("Message"), fontSize = 14.sp) },
                        shape = RoundedCornerShape(24.dp), maxLines = 4,
                        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = ColorTheme.primary, unfocusedBorderColor = ColorTheme.border),
                        modifier = Modifier.weight(1f)
                    )
                    IconButton(
                        enabled = !sending && text.isNotBlank() && author != null,
                        onClick = {
                            val a = author ?: return@IconButton
                            val t = text
                            text = ""
                            scope.launch {
                                sending = true
                                try { GroupService.sendMessage(group.id, a, t) } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                                    text = t
                                    Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show()
                                }
                                sending = false
                            }
                        }
                    ) {
                        Surface(shape = CircleShape, color = if (text.isNotBlank()) ColorTheme.primary else ColorTheme.surfaceVariant, modifier = Modifier.size(40.dp)) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(Icons.AutoMirrored.Filled.Send, contentDescription = tr("Send"), tint = if (text.isNotBlank()) ColorTheme.onPrimary else ColorTheme.textMuted, modifier = Modifier.size(20.dp))
                            }
                        }
                    }
                }
            }
        } else {
            Surface(color = ColorTheme.surfaceVariant, modifier = Modifier.fillMaxWidth().navigationBarsPadding()) {
                Text(tr("Join the group to send messages."), color = ColorTheme.textSecondary, fontSize = 13.sp, modifier = Modifier.padding(14.dp))
            }
        }
    }

    viewImage?.let { u -> com.example.ui.components.FullscreenImageViewer(imageUrl = u, onDismiss = { viewImage = null }) }

    actionFor?.let { m ->
        val mine = m.senderId == myUid
        ContentActionsDialog(
            canReport = !mine && myUid.isNotBlank(), canBlock = !mine && myUid.isNotBlank(), canDelete = mine || isAdmin,
            onReport = { reason -> scope.launch { sendReport(context, myUid, group.id, "GROUP_MESSAGE", m.id, "", m.senderId, m.text.ifBlank { "(photo)" }, reason) } },
            onBlock = { scope.launch { blockPerson(context, myUid, m.senderId) } },
            onDelete = { toDelete = m },
            onDismiss = { actionFor = null }
        )
    }
    toDelete?.let { m ->
        AlertDialog(
            onDismissRequest = { toDelete = null },
            title = { Text(tr("Delete this message?")) },
            confirmButton = {
                TextButton(onClick = {
                    toDelete = null
                    scope.launch { try { GroupService.deleteMessage(group.id, m.id) } catch (e: CancellationException) { throw e } catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show() } }
                }) { Text(tr("Delete"), color = ColorTheme.error) }
            },
            dismissButton = { TextButton(onClick = { toDelete = null }) { Text(tr("Cancel")) } }
        )
    }
}

// ------------------------------------------------------------------ posts

@Composable
private fun GroupPostsTab(repository: SalogRepository, group: GroupInfo, myUid: String, author: GroupAuthor?, canWrite: Boolean, isAdmin: Boolean, blocked: Set<String>) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val allPosts by remember(group.id) { GroupService.postsFlow(group.id) }.collectAsState(initial = emptyList())
    val posts = remember(allPosts, blocked) { allPosts.filter { it.senderId !in blocked } }
    var actionPost by remember { mutableStateOf<GroupPost?>(null) }
    var commentsFor by remember { mutableStateOf<GroupPost?>(null) }
    var videoUrl by remember { mutableStateOf<String?>(null) }
    var viewImage by remember { mutableStateOf<String?>(null) }
    var toDelete by remember { mutableStateOf<GroupPost?>(null) }
    var toEdit by remember { mutableStateOf<GroupPost?>(null) }

    var text by remember { mutableStateOf("") }
    var pickedUri by remember { mutableStateOf<Uri?>(null) }
    var pickedType by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("") }
    var posting by remember { mutableStateOf(false) }

    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        if (uri != null) { pickedUri = uri; pickedType = "IMAGE" }
    }
    val videoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        if (uri != null) { pickedUri = uri; pickedType = "VIDEO" }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        if (canWrite) item(key = "composer") {
            Card(
                shape = RoundedCornerShape(16.dp), colors = CardDefaults.cardColors(containerColor = ColorTheme.surface),
                border = BorderStroke(1.dp, ColorTheme.border), modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(12.dp)) {
                    OutlinedTextField(
                        value = text, onValueChange = { text = it.take(5000) },
                        placeholder = { Text(tr("Write something to the group…"), fontSize = 14.sp) },
                        shape = RoundedCornerShape(12.dp), minLines = 2, maxLines = 6,
                        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = ColorTheme.primary, unfocusedBorderColor = ColorTheme.border),
                        modifier = Modifier.fillMaxWidth()
                    )
                    if (pickedUri != null) {
                        Spacer(Modifier.height(8.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (pickedType == "IMAGE") {
                                AsyncImage(model = pickedUri, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)))
                            } else {
                                Box(Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)).background(ColorTheme.surfaceVariant), contentAlignment = Alignment.Center) {
                                    Icon(Icons.Default.Videocam, contentDescription = null, tint = ColorTheme.primary)
                                }
                            }
                            Spacer(Modifier.width(10.dp))
                            Text(if (pickedType == "IMAGE") tr("Photo attached") else tr("Video attached"), color = ColorTheme.textSecondary, fontSize = 12.5.sp, modifier = Modifier.weight(1f))
                            IconButton(onClick = { pickedUri = null; pickedType = "" }, enabled = !posting) { Icon(Icons.Default.Close, contentDescription = tr("Remove")) }
                        }
                    }
                    if (status.isNotBlank()) Text(status, color = ColorTheme.textSecondary, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
                    Spacer(Modifier.height(8.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        TextButton(enabled = !posting, onClick = { photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) {
                            Icon(Icons.Default.Image, contentDescription = null, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(4.dp)); Text(tr("Photo"))
                        }
                        TextButton(enabled = !posting, onClick = { videoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) }) {
                            Icon(Icons.Default.Videocam, contentDescription = null, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(4.dp)); Text(tr("Video"))
                        }
                        Spacer(Modifier.weight(1f))
                        Button(
                            enabled = !posting && author != null && (text.isNotBlank() || pickedUri != null),
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary),
                            onClick = {
                                val a = author ?: return@Button
                                // Cleared synchronously, before launch() even starts - same safety net
                                // "Send"/"Add comment" already use. Without it, posting=true (set only
                                // once the coroutine body itself starts running) was the only guard,
                                // leaving a window where a fast double-tap could fire createPost twice
                                // with the SAME text/photo, creating two duplicate posts (and uploading
                                // the same media twice over).
                                val t = text; val uri = pickedUri; val type = pickedType
                                text = ""; pickedUri = null; pickedType = ""
                                scope.launch {
                                    posting = true
                                    try {
                                        var url = ""
                                        if (uri != null) {
                                            url = if (type == "VIDEO") VideoUploader.upload(context, repository, uri) { status = it }
                                            else ImageUploader.upload(context, repository, uri) { status = it }
                                        }
                                        status = "Posting…"
                                        GroupService.createPost(group.id, a, t, url, if (url.isBlank()) "" else type)
                                    } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                                        text = t; pickedUri = uri; pickedType = type
                                        Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_LONG).show()
                                    }
                                    status = ""; posting = false
                                }
                            }
                        ) { Text(if (posting) tr("Please wait…") else tr("Post"), color = ColorTheme.onPrimary, fontWeight = FontWeight.Bold) }
                    }
                }
            }
        }

        if (posts.isEmpty()) item(key = "empty") {
            Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                Text(tr("No posts yet."), color = ColorTheme.textSecondary, fontSize = 13.sp)
            }
        }

        items(posts.distinctBy { it.id }, key = { it.id }) { p ->
            GroupPostCard(
                post = p, myUid = myUid, canInteract = canWrite,
                onLike = {
                    scope.launch { try { GroupService.toggleLike(group.id, p.id, myUid) } catch (e: CancellationException) { throw e } catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show() } }
                },
                onComments = { commentsFor = p },
                onPlayVideo = {
                    val go = com.example.ui.videos.VideoLaunch.navigate
                    if (go != null && p.mediaUrl.startsWith("http", ignoreCase = true)) {
                        // Keeps authorId as the real sender (p.senderId) even when posted "as" a
                        // Page - group ownership/like checks elsewhere key off that real id (via
                        // the separate GroupVideoSource below), unlike a top-level Post where
                        // isPagePost normally means authorId itself is the page's id. Only the
                        // DISPLAYED name/avatar are swapped, enough for how the video player shows them.
                        val postedAsPage = p.senderPageId.isNotBlank()
                        val asPost = com.example.data.model.Post(
                            id = "grp_${group.id}_${p.id}",
                            authorId = p.senderId,
                            authorName = if (postedAsPage) p.senderPageName else p.senderName,
                            authorUsername = p.senderName,
                            authorAvatar = if (postedAsPage) p.senderPageAvatar else p.senderAvatar,
                            content = p.text, mediaUrlsJson = p.mediaUrl, mediaType = "VIDEO",
                            likesCount = p.likesCount, commentsCount = p.commentsCount,
                            timestamp = p.createdAt, isLiked = myUid.isNotBlank() && myUid in p.likedBy,
                            isPagePost = postedAsPage, pageId = p.senderPageId.ifBlank { null }, pageName = p.senderPageName.ifBlank { null }
                        )
                        com.example.ui.videos.VideoLaunch.group = com.example.ui.videos.GroupVideoSource(asPost, group, p, myUid, author)
                        go(asPost.id)
                    } else videoUrl = p.mediaUrl
                },
                onViewPhoto = { viewImage = p.mediaUrl },
                onMore = { actionPost = p }
            )
        }
    }

    actionPost?.let { p ->
        val mine = p.senderId == myUid
        ContentActionsDialog(
            canReport = !mine && myUid.isNotBlank(), canBlock = !mine && myUid.isNotBlank(), canDelete = mine || isAdmin,
            canEdit = mine, onEdit = { toEdit = p },
            onReport = { reason -> scope.launch { sendReport(context, myUid, group.id, "GROUP_POST", p.id, "", p.senderId, p.text.ifBlank { "(photo or video)" }, reason) } },
            onBlock = { scope.launch { blockPerson(context, myUid, p.senderId) } },
            onDelete = { toDelete = p },
            onDismiss = { actionPost = null }
        )
    }
    commentsFor?.let { p ->
        // keep the counter live while the dialog is open
        val live = posts.firstOrNull { it.id == p.id } ?: p
        GroupCommentsDialog(group = group, post = live, myUid = myUid, author = author, canWrite = canWrite, isAdmin = isAdmin, blocked = blocked, onDismiss = { commentsFor = null })
    }
    videoUrl?.let { GroupVideoDialog(it) { videoUrl = null } }
    viewImage?.let { u -> com.example.ui.components.FullscreenImageViewer(imageUrl = u, onDismiss = { viewImage = null }) }
    toEdit?.let { p ->
        EditPostDialog(initial = p.text, onSave = { t ->
            toEdit = null
            scope.launch { saveEdit(context, group.id, p.id, t, p.mediaUrl.isNotBlank()) }
        }, onDismiss = { toEdit = null })
    }
    toDelete?.let { p ->
        AlertDialog(
            onDismissRequest = { toDelete = null },
            title = { Text(tr("Delete this post?")) },
            confirmButton = {
                TextButton(onClick = {
                    toDelete = null
                    scope.launch {
                        try {
                            GroupService.deletePost(group.id, p.id)
                            if (p.mediaType == "VIDEO" && p.senderId == myUid) VideoUploader.deleteRemote(repository, p.mediaUrl)
                        } catch (e: CancellationException) { throw e } catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show() }
                    }
                }) { Text(tr("Delete"), color = ColorTheme.error) }
            },
            dismissButton = { TextButton(onClick = { toDelete = null }) { Text(tr("Cancel")) } }
        )
    }
}

@Composable
private fun GroupPostCard(
    post: GroupPost, myUid: String, canInteract: Boolean,
    onLike: () -> Unit, onComments: () -> Unit, onPlayVideo: () -> Unit, onViewPhoto: () -> Unit = {}, onMore: () -> Unit,
    groupHeader: (@Composable () -> Unit)? = null
) {
    val context = LocalContext.current
    val liked = myUid.isNotBlank() && myUid in post.likedBy
    Card(
        shape = RoundedCornerShape(16.dp), colors = CardDefaults.cardColors(containerColor = ColorTheme.surface),
        border = BorderStroke(1.dp, ColorTheme.border), modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(vertical = 12.dp)) {
            if (groupHeader != null) {
                Box(modifier = Modifier.padding(horizontal = 12.dp).padding(bottom = 8.dp)) { groupHeader() }
            }
            Row(modifier = Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                SenderAvatar(post.senderId, post.senderAvatar, post.senderName, post.senderPageId, post.senderPageAvatar, post.senderPageName, 38.dp)
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(senderDisplayName(post.senderId, post.senderName, post.senderPageId, post.senderPageName), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    Text(timeAgo(post.createdAt), color = ColorTheme.textMuted, fontSize = 11.5.sp)
                }
                IconButton(onClick = onMore) { Icon(Icons.Default.MoreVert, contentDescription = tr("Options"), tint = ColorTheme.textSecondary) }
            }
            if (post.text.isNotBlank()) {
                Text(post.text, color = ColorTheme.textPrimary, fontSize = 14.5.sp, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
            }
            if (post.mediaUrl.isNotBlank()) {
                Spacer(Modifier.height(4.dp))
                if (post.mediaType == "VIDEO") {
                    val poster = rememberVideoThumbnail(post.mediaUrl, 720)
                    Box(
                        modifier = Modifier.fillMaxWidth().aspectRatio(urlRatio(post.mediaUrl).coerceIn(0.75f, 1.78f)).background(Color(0xFF0F0F14)).clickable { onPlayVideo() },
                        contentAlignment = Alignment.Center
                    ) {
                        if (poster != null) androidx.compose.foundation.Image(bitmap = poster.asImageBitmap(), contentDescription = tr("Video"), contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                        Surface(shape = CircleShape, color = Color.Black.copy(alpha = 0.6f), border = BorderStroke(2.dp, Color.White), modifier = Modifier.size(54.dp)) {
                            Box(contentAlignment = Alignment.Center) { Icon(Icons.Default.PlayArrow, contentDescription = tr("Play"), tint = Color.White, modifier = Modifier.size(32.dp)) }
                        }
                    }
                } else {
                    AdaptiveMediaCollage(photos = listOf(post.mediaUrl), onPhotoClick = { onViewPhoto() })
                }
            }
            Spacer(Modifier.height(6.dp))
            Row(modifier = Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { if (canInteract) onLike() else Toast.makeText(context, tr("Join the group to like posts."), Toast.LENGTH_SHORT).show() }) {
                    Icon(if (liked) Icons.Default.Favorite else Icons.Default.FavoriteBorder, contentDescription = tr("Like"), tint = if (liked) ColorTheme.error else ColorTheme.textSecondary, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("${post.likesCount}", color = ColorTheme.textSecondary, fontSize = 13.sp)
                }
                TextButton(onClick = onComments) {
                    Icon(Icons.Default.ChatBubbleOutline, contentDescription = tr("Comments"), tint = ColorTheme.textSecondary, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("${post.commentsCount}", color = ColorTheme.textSecondary, fontSize = 13.sp)
                }
            }
        }
    }
}

// over the whole screen, the phone's bars hidden (storecore ui/ImageViewer.kt, WholeScreen): as a dialog, its window
// fell short of the screen's edges on some phones
@Composable
private fun GroupVideoDialog(url: String, onDismiss: () -> Unit) {
    com.salog.store.ui.WholeScreen(onClose = onDismiss) {
        Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
            AndroidView(
                factory = { ctx -> CachedVideoView(ctx).also { it.fillScreen = false; it.load(url, true, false) } },
                onRelease = { v -> v.release() },
                modifier = Modifier.fillMaxSize()
            )
            IconButton(onClick = onDismiss, modifier = Modifier.align(Alignment.TopEnd).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.End)).padding(8.dp)) {
                Icon(Icons.Default.Close, contentDescription = tr("Close"), tint = Color.White)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalMaterial3Api::class)
@Composable
fun GroupCommentsDialog(group: GroupInfo, post: GroupPost, myUid: String, author: GroupAuthor?, canWrite: Boolean, isAdmin: Boolean, blocked: Set<String>, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val allComments by remember(post.id) { GroupService.commentsFlow(group.id, post.id) }.collectAsState(initial = emptyList())
    val visibleComments = remember(allComments, blocked) { allComments.filter { it.senderId !in blocked }.distinctBy { it.id } }

    // Adapted onto the SAME shared Comment model (and the same CommentItem/CommentComposer/
    // commentThreadItems/buildCommentThreads used by Home, Videos, Profile and Post Detail)
    // instead of this dialog's own, simpler lookalike - so replies, likes, delete-with-confirm and
    // "posted as a Page" all behave and look identical here too, not a separately-maintained near
    // copy that can silently drift from the real thing. Every field carries straight through
    // unchanged, so an adapted Comment's .id is still the real GroupComment id - no lookup table
    // needed to act back on it.
    val comments = remember(visibleComments) {
        visibleComments.map { gc ->
            Comment(
                id = gc.id, postId = post.id, authorId = gc.senderId, authorName = gc.senderName, authorAvatar = gc.senderAvatar,
                content = gc.text, timestamp = gc.createdAt, parentId = gc.parentId, replyToId = gc.replyToId, replyToName = gc.replyToName,
                likesCount = gc.likesCount, repliesCount = gc.repliesCount,
                authorPageId = gc.senderPageId, authorPageName = gc.senderPageName, authorPageAvatar = gc.senderPageAvatar
            )
        }
    }
    val threads = remember(comments) { buildCommentThreads(comments) }
    val likedIds by GroupService.likedCommentIds.collectAsState()

    val ui = rememberCommentsUiState(post.id)
    var commentText by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var actionFor by remember { mutableStateOf<Comment?>(null) }
    var likersFor by remember { mutableStateOf<Comment?>(null) }
    val listState = rememberLazyListState()

    // A lighter, swipeable sheet over the content - same as every other comment surface in the
    // app (Home, Videos, Profile, Post Detail) - instead of a Dialog covering the whole screen,
    // which felt heavier to open and (unlike a sheet) cannot be dismissed with a downward swipe.
    val (navMeasure, navExtra) = com.example.ui.components.rememberNavBarSafeBottom(onlyWhenUnreported = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = ColorTheme.background
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().fillMaxHeight(0.82f).then(navMeasure).padding(bottom = navExtra)
                .padding(horizontal = 16.dp, vertical = 6.dp)
        ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    tr("Comments (${comments.count { it.parentId.isBlank() || comments.any { c -> c.id == it.parentId } }})"),
                    fontWeight = FontWeight.Bold, fontSize = 17.sp, color = ColorTheme.textPrimary
                )
                IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, contentDescription = tr("Close")) }
            }
            HorizontalDivider(color = ColorTheme.border)

            if (threads.isEmpty()) {
                Box(modifier = Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(Icons.Default.ChatBubbleOutline, contentDescription = null, tint = ColorTheme.textMuted, modifier = Modifier.size(36.dp))
                        Text(tr("No comments yet. Start the conversation!"), color = ColorTheme.textSecondary, fontSize = 13.sp)
                    }
                }
            } else {
                LazyColumn(
                    state = listState, modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    commentThreadItems(
                        threads = threads, ui = ui, likedIds = likedIds, myId = myUid, isPostOwner = isAdmin,
                        onLike = { c -> scope.launch { GroupService.toggleCommentLike(context, group.id, post.id, c.id, author?.pageId.orEmpty()) } },
                        onShowLikers = { c -> likersFor = c },
                        // Preserves this dialog's own existing Report/Block (long-press -> Options),
                        // which the shared comment UI elsewhere in the app does not have at all -
                        // CommentItem's onLongPress is opt-in and every other screen leaves it unset.
                        onLongPress = { c -> actionFor = c }
                    )
                }
            }

            if (canWrite) {
                if (author?.pageId?.isNotBlank() == true) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
                        modifier = Modifier.padding(top = 6.dp, start = 4.dp)
                    ) {
                        Icon(Icons.Default.Storefront, contentDescription = null, tint = ColorTheme.primary, modifier = Modifier.size(13.dp))
                        Text(tr("Commenting as ${author.pageName}"), fontSize = 11.5.sp, fontWeight = FontWeight.Medium, color = ColorTheme.primary)
                    }
                }
                CommentComposer(
                    ui = ui, text = commentText, onTextChange = { commentText = it }, sending = sending,
                    modifier = Modifier.imePadding().navigationBarsPadding().padding(vertical = 8.dp),
                    onSend = {
                        val a = author
                        val t = commentText.trim()
                        if (t.isNotBlank() && !sending && a != null) {
                            sending = true
                            val replyTarget = ui.replyTo
                            val replyParentId = replyTarget?.let { it.parentId.ifBlank { it.id } }
                            scope.launch {
                                try {
                                    GroupService.addComment(group.id, post.id, a, t, replyParentId)
                                    commentText = ""
                                    // Same as sendCommentFrom (CommentsUi.kt): expand the thread a reply
                                    // landed in, so it does not stay hidden behind "View N replies".
                                    if (replyParentId != null) ui.open(replyParentId)
                                    ui.replyTo = null
                                    kotlinx.coroutines.delay(150)
                                    try { listState.animateScrollToItem(0) } catch (_: Throwable) {}
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Throwable) {
                                    Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show()
                                } finally { sending = false }
                            }
                        }
                    }
                )
            } else {
                Text(tr("Join the group to comment."), color = ColorTheme.textSecondary, fontSize = 13.sp, modifier = Modifier.padding(14.dp))
            }
        }
    }

    actionFor?.let { c ->
        val mine = c.authorId == myUid
        ContentActionsDialog(
            canReport = !mine && myUid.isNotBlank(), canBlock = !mine && myUid.isNotBlank(), canDelete = mine || isAdmin,
            onReport = { reason -> scope.launch { sendReport(context, myUid, group.id, "GROUP_COMMENT", c.id, post.id, c.authorId, c.content, reason) } },
            onBlock = { scope.launch { blockPerson(context, myUid, c.authorId) } },
            // Same pendingDelete slot the shared CommentItem's own inline "Delete" link uses (see
            // commentThreadItems above) - one confirm dialog (DeleteCommentDialog, below) covers
            // both ways of reaching delete instead of two separately-tracked, easy-to-desync ones.
            onDelete = { ui.pendingDelete = c },
            onDismiss = { actionFor = null }
        )
    }
    DeleteCommentDialog(ui, replyCount = ui.pendingDelete?.let { d -> comments.count { it.parentId == d.id } } ?: 0) { c ->
        scope.launch { try { GroupService.deleteComment(group.id, post.id, c.id) } catch (e: CancellationException) { throw e } catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show() } }
    }
    likersFor?.let { c ->
        com.example.ui.components.LikersSheet(
            postId = post.id, commentId = c.id,
            onDismiss = { likersFor = null },
            fetchOverride = { GroupService.fetchCommentLikers(group.id, post.id, c.id) }
        )
    }
}

// ------------------------------------------------------------------ members

@Composable
private fun GroupMembersTab(group: GroupInfo, myUid: String, author: GroupAuthor?, blocked: Set<String>, onLeft: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val isAdmin = group.isAdmin(myUid)
    val isCreator = group.isCreator(myUid)
    val members by produceState<List<GroupMember>>(emptyList(), group.memberIds) { value = GroupService.loadMembers(group.memberIds) }
    val requests by remember(group.id, isAdmin) {
        if (isAdmin && group.isPrivate) GroupService.requestsFlow(group.id) else kotlinx.coroutines.flow.flowOf(emptyList())
    }.collectAsState(initial = emptyList())
    var menuFor by remember { mutableStateOf<String?>(null) }
    var confirmLeave by remember { mutableStateOf(false) }
    var reportMember by remember { mutableStateOf<GroupMember?>(null) }
    var reportGroup by remember { mutableStateOf(false) }
    var showBlocked by remember { mutableStateOf(false) }
    var pendingRemove by remember { mutableStateOf<Pair<GroupMember, Boolean>?>(null) }   // member + ban?

    fun run(block: suspend () -> Unit) {
        scope.launch { try { block() } catch (e: CancellationException) { throw e } catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show() } }
    }

    LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (group.description.isNotBlank()) item(key = "about") {
            Card(shape = RoundedCornerShape(14.dp), colors = CardDefaults.cardColors(containerColor = ColorTheme.surface), border = BorderStroke(1.dp, ColorTheme.border), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    Text(tr("About"), fontWeight = FontWeight.Bold, color = ColorTheme.textPrimary, fontSize = 13.5.sp)
                    Spacer(Modifier.height(4.dp))
                    Text(group.description, color = ColorTheme.textSecondary, fontSize = 13.sp)
                }
            }
        }

        if (requests.isNotEmpty()) {
            item(key = "req_title") { Text(tr("Waiting to join (${requests.size})"), fontWeight = FontWeight.Bold, color = ColorTheme.textPrimary, fontSize = 14.sp) }
            items(requests.distinctBy { it.userId }, key = { "req_" + it.userId }) { r ->
                Card(shape = RoundedCornerShape(14.dp), colors = CardDefaults.cardColors(containerColor = ColorTheme.warningBg), modifier = Modifier.fillMaxWidth()) {
                    Row(modifier = Modifier.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        PersonAvatar(r.userId, r.avatarUrl, r.name, 38.dp)
                        Spacer(Modifier.width(10.dp))
                        Text(personName(r.userId, r.name.ifBlank { tr("Salog member") }), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        IconButton(onClick = { run { GroupService.decline(group.id, r.userId) } }) { Icon(Icons.Default.Close, contentDescription = tr("Decline"), tint = ColorTheme.error) }
                        IconButton(onClick = { run { GroupService.approve(group.id, r.userId) } }) { Icon(Icons.Default.Check, contentDescription = tr("Accept"), tint = ColorTheme.success) }
                    }
                }
            }
        }

        item(key = "members_title") { Text(tr("Members (${group.membersCount})"), fontWeight = FontWeight.Bold, color = ColorTheme.textPrimary, fontSize = 14.sp) }
        items(members.filter { it.userId !in blocked }.distinctBy { it.userId }, key = { "m_" + it.userId }) { m ->
            val role = when { group.isCreator(m.userId) -> "Creator"; group.isAdmin(m.userId) -> "Admin"; else -> "" }
            val canManage = isAdmin && !group.isCreator(m.userId) && m.userId != myUid && (isCreator || !group.isAdmin(m.userId))
            Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                // PersonAvatar/personName (live by uid), not the cached GroupMember fields directly -
                // loadMembers() caches a member's name/photo forever once fetched, so without this,
                // changing your display name or photo never updated how you looked in this list (every
                // other roster here - join requests, chat/post/comment senders - already looks you up
                // live and only falls back to the saved copy while that load is in flight).
                PersonAvatar(m.userId, m.avatarUrl, m.name, 40.dp)
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(personName(m.userId, m.name) + if (m.userId == myUid) tr(" (you)") else "", color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (role.isNotBlank()) Text(tr(role), color = ColorTheme.primary, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                }
                if (m.userId != myUid) {
                    Box {
                        IconButton(onClick = { menuFor = m.userId }) { Icon(Icons.Default.MoreVert, contentDescription = tr("Options"), tint = ColorTheme.textSecondary) }
                        DropdownMenu(expanded = menuFor == m.userId, onDismissRequest = { menuFor = null }) {
                            if (canManage) {
                                if (isCreator) {
                                    val theyAreAdmin = m.userId in group.adminIds
                                    DropdownMenuItem(
                                        text = { Text(if (theyAreAdmin) tr("Remove as admin") else tr("Make admin")) },
                                        onClick = { menuFor = null; run { GroupService.setAdmin(group.id, m.userId, !theyAreAdmin) } }
                                    )
                                }
                                DropdownMenuItem(
                                    text = { Text(tr("Remove from group"), color = ColorTheme.error) },
                                    onClick = { menuFor = null; pendingRemove = m to false }
                                )
                                DropdownMenuItem(
                                    text = { Text(tr("Remove and ban"), color = ColorTheme.error) },
                                    onClick = { menuFor = null; pendingRemove = m to true }
                                )
                            }
                            DropdownMenuItem(text = { Text(tr("Report")) }, onClick = { menuFor = null; reportMember = m })
                            DropdownMenuItem(text = { Text(tr("Block")) }, onClick = { menuFor = null; scope.launch { blockPerson(context, myUid, m.userId) } })
                        }
                    }
                }
            }
        }

        item(key = "safety") {
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                if (!isCreator) OutlinedButton(onClick = { reportGroup = true }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp)) { Text(tr("Report group"), fontSize = 12.5.sp) }
                if (blocked.isNotEmpty()) OutlinedButton(onClick = { showBlocked = true }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp)) { Text(tr("Blocked (${blocked.size})"), fontSize = 12.5.sp) }
            }
        }

        if (group.isMember(myUid) && !isCreator) item(key = "leave") {
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = { confirmLeave = true }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp), border = BorderStroke(1.dp, ColorTheme.error)) {
                Text(tr("Leave group"), color = ColorTheme.error, fontWeight = FontWeight.Bold)
            }
        }
    }

    pendingRemove?.let { (m, ban) ->
        AlertDialog(
            onDismissRequest = { pendingRemove = null },
            title = { Text(if (ban) tr("Remove and ban ${m.name}?") else tr("Remove ${m.name} from the group?")) },
            text = { Text(if (ban) tr("They are removed now and can never join this group again.") else tr("They are removed now. They can join again if the group allows it.")) },
            confirmButton = {
                TextButton(onClick = { pendingRemove = null; run { GroupService.removeMember(group.id, m.userId, ban = ban) } }) {
                    Text(if (ban) tr("Remove and ban") else tr("Remove"), color = ColorTheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { pendingRemove = null }) { Text(tr("Cancel")) } }
        )
    }

    reportMember?.let { m ->
        ReasonDialog("Why are you reporting ${m.name}?", onDismiss = { reportMember = null }, onPick = { reason ->
            reportMember = null
            scope.launch { sendReport(context, myUid, group.id, "GROUP_MEMBER", m.userId, "", m.userId, m.name, reason) }
        })
    }
    if (reportGroup) {
        ReasonDialog("Why are you reporting this group?", onDismiss = { reportGroup = false }, onPick = { reason ->
            reportGroup = false
            scope.launch { sendReport(context, myUid, group.id, "GROUP", group.id, "", group.creatorId, group.name + ": " + group.description, reason) }
        })
    }
    if (showBlocked) BlockedPeopleDialog(myUid = myUid, blocked = blocked, onDismiss = { showBlocked = false })

    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = { confirmLeave = false },
            title = { Text(tr("Leave this group?")) },
            confirmButton = { TextButton(onClick = { confirmLeave = false; run { GroupService.leave(group.id, myUid); onLeft() } }) { Text(tr("Leave"), color = ColorTheme.error) } },
            dismissButton = { TextButton(onClick = { confirmLeave = false }) { Text(tr("Cancel")) } }
        )
    }
}

// ------------------------------------------------------------------ settings (admins)

@Composable
private fun GroupSettingsDialog(repository: SalogRepository, group: GroupInfo, isCreator: Boolean, onDismiss: () -> Unit, onDeleted: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var name by remember { mutableStateOf(group.name) }
    var category by remember { mutableStateOf(group.category) }
    var desc by remember { mutableStateOf(group.description) }
    var isPrivate by remember { mutableStateOf(group.isPrivate) }
    var newPhoto by remember { mutableStateOf<Uri?>(null) }
    var saving by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var confirmDelete by remember { mutableStateOf(false) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? -> if (uri != null) newPhoto = uri }

    Dialog(onDismissRequest = { if (!saving) onDismiss() }) {
        Card(shape = RoundedCornerShape(18.dp), colors = CardDefaults.cardColors(containerColor = ColorTheme.surface), modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text(tr("Group settings"), fontWeight = FontWeight.Bold, fontSize = 16.sp, color = ColorTheme.textPrimary)
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (newPhoto != null) AsyncImage(model = newPhoto, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.size(52.dp).clip(RoundedCornerShape(12.dp)))
                    else GroupAvatar(group.avatarUrl, group.name, 52.dp, RoundedCornerShape(12.dp))
                    Spacer(Modifier.width(10.dp))
                    TextButton(enabled = !saving, onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) { Text(tr("Change photo")) }
                }
                OutlinedTextField(value = name, onValueChange = { name = it.take(60) }, label = { Text(tr("Group name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(value = category, onValueChange = { category = it.take(30) }, label = { Text(tr("Category")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(value = desc, onValueChange = { desc = it.take(500) }, label = { Text(tr("Description & rules")) }, modifier = Modifier.fillMaxWidth().height(100.dp))
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(tr("Private group"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary, fontSize = 14.sp)
                        Text(tr("Only members see the chat and posts; people must ask to join."), color = ColorTheme.textSecondary, fontSize = 11.5.sp)
                    }
                    Switch(checked = isPrivate, onCheckedChange = { isPrivate = it }, enabled = !saving)
                }
                if (group.bannedIds.isNotEmpty()) {
                    val banned by produceState<List<GroupMember>>(emptyList(), group.bannedIds) { value = GroupService.loadMembers(group.bannedIds) }
                    Spacer(Modifier.height(10.dp))
                    Text(tr("Banned people (${group.bannedIds.size})"), fontWeight = FontWeight.SemiBold, color = ColorTheme.textPrimary, fontSize = 14.sp)
                    banned.forEach { m ->
                        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(personName(m.userId, m.name), modifier = Modifier.weight(1f), color = ColorTheme.textSecondary, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            TextButton(onClick = { scope.launch { try { GroupService.unban(group.id, m.userId) } catch (e: CancellationException) { throw e } catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show() } } }) { Text(tr("Allow back")) }
                        }
                    }
                }
                if (status.isNotBlank()) Text(status, color = ColorTheme.textSecondary, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
                Spacer(Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                    OutlinedButton(onClick = onDismiss, enabled = !saving, modifier = Modifier.weight(1f)) { Text(tr("Cancel")) }
                    Button(
                        enabled = !saving, modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary),
                        onClick = {
                            scope.launch {
                                saving = true
                                try {
                                    var avatar: String? = null
                                    val p = newPhoto
                                    if (p != null) avatar = ImageUploader.upload(context, repository, p) { status = it }
                                    GroupService.updateInfo(group.id, name, desc, category, isPrivate, avatar)
                                    onDismiss()
                                } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                                    Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_LONG).show()
                                }
                                status = ""; saving = false
                            }
                        }
                    ) { Text(if (saving) tr("Saving…") else tr("Save"), color = ColorTheme.onPrimary, fontWeight = FontWeight.Bold) }
                }
                if (isCreator) {
                    Spacer(Modifier.height(8.dp))
                    TextButton(onClick = { confirmDelete = true }, enabled = !saving, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                        Text(tr("Delete group"), color = ColorTheme.error, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(tr("Delete this group?")) },
            text = { Text(tr("The group, its chat and all its posts will be removed for everybody. This cannot be undone.")) },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch {
                        try { GroupService.deleteGroup(group.id); onDeleted() } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                            Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_LONG).show()
                        }
                    }
                }) { Text(tr("Delete"), color = ColorTheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(tr("Cancel")) } }
        )
    }
}

// ------------------------------------------------------------------ blocked people

@Composable
private fun BlockedPeopleDialog(myUid: String, blocked: Set<String>, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val people by produceState<List<GroupMember>>(emptyList(), blocked) { value = GroupService.loadMembers(blocked.toList()) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("Blocked people")) },
        text = {
            if (blocked.isEmpty()) Text(tr("Nobody is blocked."), color = ColorTheme.textSecondary)
            else LazyColumn(modifier = Modifier.heightIn(max = 320.dp)) {
                items(people.distinctBy { it.userId }, key = { it.userId }) { m ->
                    Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        PersonAvatar(m.userId, m.avatarUrl, m.name, 36.dp)
                        Spacer(Modifier.width(10.dp))
                        Text(personName(m.userId, m.name), modifier = Modifier.weight(1f), color = ColorTheme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        TextButton(onClick = { scope.launch { try { BlockList.unblock(myUid, m.userId) } catch (e: CancellationException) { throw e } catch (_: Throwable) {} } }) { Text(tr("Unblock")) }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text(tr("Done")) } }
    )
}


/**
 * A post of a group the person belongs to, shown inside the Home feed.
 * It uses the very same card as every other Home post; a thin strip on top names the group (tap = open the group).
 */
@Composable
fun GroupFeedPost(
    repository: SalogRepository, group: GroupInfo, initial: GroupPost, myUid: String, author: GroupAuthor?,
    onOpenGroup: (String) -> Unit, onDeleted: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var post by remember(initial.id) { mutableStateOf(initial) }
    var showComments by remember { mutableStateOf(false) }
    var videoUrl by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }
    var reporting by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    val blocked by BlockList.ids.collectAsState()

    if (post.senderId in blocked) return

    val asPost = remember(post) {
        // Mirrors GroupPostsTab's onPlayVideo a few hundred lines up: a post sent "as" a Page must
        // show the Page's own name/photo and the "Page" badge here too, same as it already correctly
        // does inside the group's own Posts tab - without this, this Home-feed card quietly outed the
        // real person behind a business Page, naming and picturing them instead.
        val postedAsPage = post.senderPageId.isNotBlank()
        com.example.data.model.Post(
            id = "grp_${group.id}_${post.id}",
            authorId = post.senderId,
            authorName = if (postedAsPage) post.senderPageName else post.senderName,
            authorUsername = post.senderName,
            authorAvatar = if (postedAsPage) post.senderPageAvatar else post.senderAvatar,
            content = post.text,
            mediaUrlsJson = post.mediaUrl,
            mediaType = when { post.mediaUrl.isBlank() -> "TEXT"; post.mediaType == "VIDEO" -> "VIDEO"; else -> "IMAGE" },
            likesCount = post.likesCount, commentsCount = post.commentsCount,
            timestamp = post.createdAt, isLiked = myUid.isNotBlank() && myUid in post.likedBy,
            isPagePost = postedAsPage, pageId = post.senderPageId.ifBlank { null }, pageName = post.senderPageName.ifBlank { null }
        )
    }
    val mine = post.senderId == myUid

    Surface(color = MaterialTheme.colorScheme.surface, shape = RoundedCornerShape(0.dp), modifier = Modifier.fillMaxWidth()) {
        Column {
            Row(
                modifier = Modifier.fillMaxWidth().clickable { onOpenGroup(group.id) }.padding(start = 12.dp, end = 12.dp, top = 10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                GroupAvatar(group.avatarUrl, group.name, 22.dp)
                Spacer(Modifier.width(8.dp))
                Text(group.name, color = ColorTheme.primary, fontWeight = FontWeight.Bold, fontSize = 13.sp, maxLines = 1, modifier = Modifier.weight(1f))
                Text(tr("Group"), color = ColorTheme.textMuted, fontSize = 11.sp)
            }
            com.example.ui.home.PostCard(
                post = asPost,
                currentUserId = myUid,
                onLikeClick = {
                    val was = myUid in post.likedBy
                    val before = post
                    post = post.copy(
                        likedBy = if (was) post.likedBy - myUid else post.likedBy + myUid,
                        likesCount = (post.likesCount + if (was) -1 else 1).coerceAtLeast(0)
                    )
                    scope.launch { try { GroupService.toggleLike(group.id, before.id, myUid) } catch (e: CancellationException) { throw e } catch (e: Throwable) { post = before; Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show() } }
                },
                onCommentClick = { showComments = true },
                onShareClick = {
                    val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(android.content.Intent.EXTRA_TEXT, post.text.take(280))
                    }
                    try { context.startActivity(android.content.Intent.createChooser(send, "Share").addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Throwable) {}
                },
                showLocalPlayer = com.example.ui.videos.VideoLaunch.navigate == null,
                onVideoFullscreen = { url ->
                    val go = com.example.ui.videos.VideoLaunch.navigate
                    if (go != null && url.startsWith("http", ignoreCase = true)) {
                        com.example.ui.videos.VideoLaunch.group = com.example.ui.videos.GroupVideoSource(asPost.copy(authorUsername = post.senderName), group, post, myUid, author)
                        go(asPost.id)
                    } else videoUrl = url
                },
                onAuthorClick = {},
                onEditClick = { editing = true },
                onDeleteClick = { confirmDelete = true },
                onReportClick = { reporting = true },
                onCopyLinkClick = { Toast.makeText(context, tr("Open the group to share its posts."), Toast.LENGTH_SHORT).show() },
                onHideClick = { onDeleted(post.id) },
                isOwnerOverride = mine
            )
        }
    }

    if (editing) {
        EditPostDialog(initial = post.text, onSave = { t ->
            editing = false
            scope.launch { if (saveEdit(context, group.id, post.id, t, post.mediaUrl.isNotBlank())) post = post.copy(text = t.trim().take(5000)) }
        }, onDismiss = { editing = false })
    }
    if (reporting) {
        ReasonDialog("Why are you reporting this?", onPick = { reason ->
            reporting = false
            scope.launch { sendReport(context, myUid, group.id, "GROUP_POST", post.id, "", post.senderId, post.text.ifBlank { "(photo or video)" }, reason) }
        }, onDismiss = { reporting = false })
    }
    if (showComments) {
        // isAdmin here used to be hard-coded to false, so a group admin who opened comments from a
        // Home-feed post (instead of from inside the group itself) could not remove a bad comment -
        // group.isAdmin is the same check GroupMembersTab and the main GroupDetailScreen already use.
        GroupCommentsDialog(group = group, post = post, myUid = myUid, author = author, canWrite = true, isAdmin = group.isAdmin(myUid), blocked = blocked, onDismiss = { showComments = false })
    }
    videoUrl?.let { GroupVideoDialog(it) { videoUrl = null } }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(tr("Delete this post?")) },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch {
                        try {
                            GroupService.deletePost(group.id, post.id)
                            // Same cleanup GroupPostsTab's own delete already does for a video post -
                            // without it, deleting the exact same post from the Home feed instead left
                            // the uploaded video file orphaned in storage forever.
                            if (post.mediaType == "VIDEO" && post.senderId == myUid) VideoUploader.deleteRemote(repository, post.mediaUrl)
                            onDeleted(post.id)
                        } catch (e: CancellationException) { throw e } catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendly(e)), Toast.LENGTH_SHORT).show() }
                    }
                }) { Text(tr("Delete"), color = ColorTheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(tr("Cancel")) } }
        )
    }
}

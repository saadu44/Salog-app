package com.example.ui.home

import com.example.util.tr
import android.widget.Toast
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Storefront
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.example.data.model.Comment
import com.example.data.repository.SalogRepository
import com.example.ui.theme.*
import com.example.util.OwnershipUtils
import kotlinx.coroutines.launch

/** One top comment with the replies written under it. */
data class CommentThread(val root: Comment, val replies: List<Comment>)

/**
 * Top comments: the most liked first, then the newest. Replies sit under their top comment, oldest first (a conversation).
 * A reply whose top comment was deleted is not shown.
 */
fun buildCommentThreads(all: List<Comment>): List<CommentThread> {
    val unique = all.distinctBy { it.id }
    val repliesByRoot = unique.filter { it.parentId.isNotBlank() }.groupBy { it.parentId }
    return unique.filter { it.parentId.isBlank() }
        .map { CommentThread(it, repliesByRoot[it.id].orEmpty().sortedBy { r -> r.timestamp }) }
        .sortedWith(compareByDescending<CommentThread> { it.root.likesCount }.thenByDescending { it.root.timestamp })
}

/** What the comments area remembers while it is open: who I am answering, which threads are open, what I am about to delete. */
class CommentsUiState {
    var replyTo by mutableStateOf<Comment?>(null)
    var expanded by mutableStateOf<Set<String>>(emptySet())
    var pendingDelete by mutableStateOf<Comment?>(null)
    fun toggle(id: String) { expanded = if (id in expanded) expanded - id else expanded + id }
    fun open(id: String) { expanded = expanded + id }
}

@Composable
fun rememberCommentsUiState(postId: String): CommentsUiState = remember(postId) { CommentsUiState() }

/** One comment or reply: avatar, bubble, then time · Reply · Delete on the left and the like on the right. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun CommentItem(
    comment: Comment,
    isReply: Boolean,
    liked: Boolean,
    canDelete: Boolean,
    onLike: () -> Unit,
    onReply: () -> Unit,
    onDelete: () -> Unit,
    showMention: Boolean,
    onShowLikers: () -> Unit = {},
    // Optional press-and-hold hook (e.g. Report/Block in Groups' comments - see GroupCommentsDialog).
    // Every other caller omits it, so they get no new gesture and no behavior change at all.
    onLongPress: (() -> Unit)? = null
) {
    // Written "as" a Page: show the Page's name/avatar instead of the real person's, same convention
    // already used for a page's own posts. authorId (used for delete/ownership checks) is unaffected.
    val postedAsPage = comment.authorPageId.isNotBlank()
    // Live lookup either way now - keyed by the Page's own id when posted as a page (so a rename
    // shows up here too, instead of freezing at comment.authorPageName/Avatar forever), or by the
    // real commenter's id otherwise. A comment thread is exactly the long-lived, reopened case this
    // stale-snapshot fix targets (see AuthorAvatarCache's own doc comment).
    val authorName = if (postedAsPage) com.example.ui.components.rememberAuthorName(comment.authorPageId, comment.authorPageName.ifBlank { "Page" }, true)
        else com.example.ui.components.rememberAuthorName(comment.authorId, comment.authorName.ifBlank { tr("Salog Member") })
    val avatarUrl = if (postedAsPage) com.example.ui.components.rememberAuthorAvatar(comment.authorPageId, comment.authorPageAvatar, true)
        else com.example.ui.components.rememberAuthorAvatar(comment.authorId, comment.authorAvatar)
    val avatarSize = if (isReply) 28.dp else 36.dp
    Row(
        modifier = if (onLongPress != null) Modifier.fillMaxWidth().combinedClickable(onClick = {}, onLongClickLabel = "Options", onLongClick = onLongPress)
                    else Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Box(
            modifier = Modifier
                .size(avatarSize)
                .clip(CircleShape)
                .border(0.8.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f), CircleShape)
                .background(SalogPurplePrimary.copy(alpha = 0.15f)),
            contentAlignment = Alignment.Center
        ) {
            Text(text = authorName.take(1).uppercase(), fontSize = 12.sp, fontWeight = FontWeight.Bold, color = SalogPurplePrimary)
            AsyncImage(
                model = rememberMediaModel(avatarUrl, 200),
                contentDescription = authorName,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        }
        Column(modifier = Modifier.weight(1f)) {
            Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f)) {
                Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(text = authorName, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp, color = MaterialTheme.colorScheme.onSurface)
                    Text(
                        text = buildAnnotatedString {
                            if (showMention && comment.replyToName.isNotBlank()) {
                                withStyle(SpanStyle(color = SalogPurplePrimary, fontWeight = FontWeight.SemiBold)) { append("@${comment.replyToName} ") }
                            }
                            // web addresses written in the comment open with a tap, as in a post
                            append(com.example.ui.components.linkedText(comment.content, SalogPurplePrimary))
                        },
                        fontSize = 14.5.sp,
                        lineHeight = 20.sp,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = 6.dp, top = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Text(text = com.example.util.shownAge(formatRelativeFeedTime(comment.timestamp)), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    text = tr("Reply"), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.clickable { onReply() }.padding(vertical = 6.dp)
                )
                if (canDelete) Text(
                    text = tr("Delete"), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.clickable { onDelete() }.padding(vertical = 6.dp)
                )
                Spacer(modifier = Modifier.weight(1f))
                Row(
                    modifier = Modifier.clip(RoundedCornerShape(12.dp)).clickable { onLike() }.padding(horizontal = 6.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(
                        imageVector = if (liked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                        contentDescription = tr("Like comment"),
                        tint = if (liked) SalogRed else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(16.dp)
                    )
                    if (comment.likesCount > 0) Text(
                        text = "${comment.likesCount}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { onShowLikers() }
                    )
                }
            }
        }
    }
}

/** The list of threads, to be placed inside any LazyColumn. */
fun LazyListScope.commentThreadItems(
    threads: List<CommentThread>,
    ui: CommentsUiState,
    likedIds: Set<String>,
    myId: String,
    isPostOwner: Boolean,
    onLike: (Comment) -> Unit,
    onShowLikers: (Comment) -> Unit = {},
    horizontalPad: Dp = 0.dp,
    verticalPad: Dp = 0.dp,
    // See CommentItem's own onLongPress - unset by default, so existing callers are unaffected.
    onLongPress: ((Comment) -> Unit)? = null
) {
    threads.forEach { t ->
        item(key = t.root.id) {
            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = horizontalPad, vertical = verticalPad)) {
                CommentItem(
                    comment = t.root, isReply = false, liked = t.root.id in likedIds,
                    canDelete = isPostOwner || OwnershipUtils.isStrictOwner(myId, t.root.authorId),
                    onLike = { onLike(t.root) }, onReply = { ui.replyTo = t.root }, onDelete = { ui.pendingDelete = t.root },
                    showMention = false, onShowLikers = { onShowLikers(t.root) },
                    onLongPress = onLongPress?.let { cb -> { cb(t.root) } }
                )
                if (t.replies.isNotEmpty()) {
                    val open = t.root.id in ui.expanded
                    if (!open) {
                        Text(
                            text = tr("View ${t.replies.size} ${if (t.replies.size == 1) "reply" else "replies"}"),
                            fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = SalogPurplePrimary,
                            modifier = Modifier.padding(start = 52.dp).clickable { ui.toggle(t.root.id) }.padding(vertical = 8.dp)
                        )
                    } else {
                        Column(
                            modifier = Modifier.padding(start = 46.dp, top = 6.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            t.replies.forEach { r ->
                                CommentItem(
                                    comment = r, isReply = true, liked = r.id in likedIds,
                                    canDelete = isPostOwner || OwnershipUtils.isStrictOwner(myId, r.authorId),
                                    onLike = { onLike(r) }, onReply = { ui.replyTo = r }, onDelete = { ui.pendingDelete = r },
                                    showMention = r.replyToId.isNotBlank() && r.replyToId != t.root.authorId,
                                    onShowLikers = { onShowLikers(r) },
                                    onLongPress = onLongPress?.let { cb -> { cb(r) } }
                                )
                            }
                        }
                        Text(
                            text = tr("Hide replies"), fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(start = 52.dp).clickable { ui.toggle(t.root.id) }.padding(vertical = 8.dp)
                        )
                    }
                }
            }
        }
    }
}

/** The box at the bottom: a banner "Replying to …" when answering someone, the text field and the send button. */
@Composable
fun CommentComposer(
    ui: CommentsUiState,
    text: String,
    onTextChange: (String) -> Unit,
    sending: Boolean,
    onSend: () -> Unit,
    modifier: Modifier = Modifier,
    activePage: com.example.data.model.SalogPage? = null
) {
    val focus = remember { FocusRequester() }
    val reply = ui.replyTo
    LaunchedEffect(reply?.id) { if (reply != null) try { focus.requestFocus() } catch (_: Throwable) {} }
    Column(modifier = modifier.fillMaxWidth()) {
        // Same "acting as a Page" reminder as MainApp's persistent banner, scoped here to this
        // composer so it is clear *before* sending which identity the comment will go out as.
        if (activePage != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.padding(bottom = 6.dp, start = 4.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Storefront,
                    contentDescription = null,
                    tint = SalogPurplePrimary,
                    modifier = Modifier.size(13.dp)
                )
                Text(
                    tr("Commenting as ${activePage.name}"),
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = SalogPurplePrimary
                )
            }
        }
        if (reply != null) {
            Row(
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)).padding(start = 12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                val replyToNameLive = if (reply.authorPageId.isNotBlank())
                    com.example.ui.components.rememberAuthorName(reply.authorPageId, reply.authorPageName.ifBlank { "Page" }, true)
                    else com.example.ui.components.rememberAuthorName(reply.authorId, reply.authorName.ifBlank { tr("Salog Member") })
                Text(
                    text = tr("Replying to $replyToNameLive"),
                    fontSize = 12.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f), maxLines = 1
                )
                IconButton(onClick = { ui.replyTo = null }, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Default.Close, contentDescription = tr("Cancel reply"), modifier = Modifier.size(16.dp))
                }
            }
            Spacer(modifier = Modifier.height(6.dp))
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = text,
                onValueChange = { onTextChange(it.take(1000)) },
                placeholder = { Text(if (reply != null) tr("Write a reply...") else tr("Write a comment..."), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f)) },
                shape = RoundedCornerShape(20.dp),
                modifier = Modifier.weight(1f).focusRequester(focus).testTag("comment_input_field"),
                maxLines = 4,
                enabled = !sending,
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Sentences)
            )
            val canSend = text.isNotBlank() && !sending
            IconButton(
                onClick = onSend,
                enabled = canSend,
                modifier = Modifier.size(42.dp).clip(CircleShape)
                    .background(if (canSend) SalogPurplePrimary else MaterialTheme.colorScheme.surfaceVariant)
                    .testTag("btn_send_comment")
            ) {
                if (sending) CircularProgressIndicator(modifier = Modifier.size(16.dp), color = Color.White, strokeWidth = 2.dp)
                else Icon(
                    imageVector = Icons.AutoMirrored.Filled.Send, contentDescription = tr("Send"),
                    tint = if (canSend) Color.White else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp)
                )
            }
        }
    }
}

/** Asks before a comment (and the replies under it) is deleted. */
@Composable
fun DeleteCommentDialog(ui: CommentsUiState, replyCount: Int, onConfirm: (Comment) -> Unit) {
    val target = ui.pendingDelete ?: return
    AlertDialog(
        onDismissRequest = { ui.pendingDelete = null },
        title = { Text(tr("Delete this comment?")) },
        text = { Text(if (target.parentId.isBlank() && replyCount > 0) tr("The $replyCount ${if (replyCount == 1) "reply" else "replies"} under it will be deleted too.") else tr("This cannot be undone.")) },
        confirmButton = { TextButton(onClick = { ui.pendingDelete = null; onConfirm(target) }) { Text(tr("Delete"), color = SalogRed) } },
        dismissButton = { TextButton(onClick = { ui.pendingDelete = null }) { Text(tr("Cancel")) } }
    )
}

/** Sends the text as a comment or as a reply, and shows the reason if it could not be sent.
 *  Returns the comment that was actually created (so the caller can scroll to where it really
 *  landed - see buildCommentThreads: threads are sorted by likes first, not purely by newest,
 *  so a freshly-sent comment is almost never at the top/first position), or null if it failed. */
suspend fun sendCommentFrom(
    repository: SalogRepository,
    postId: String,
    text: String,
    ui: CommentsUiState,
    context: android.content.Context
): Comment? {
    val target = ui.replyTo
    val r = repository.addComment(postId, text, target)
    if (r.isFailure) {
        Toast.makeText(context, com.example.util.tr(r.exceptionOrNull()?.message ?: "Could not send. Try again."), Toast.LENGTH_LONG).show()
        return null
    }
    if (target != null) ui.open(target.parentId.ifBlank { target.id })
    ui.replyTo = null
    return r.getOrNull()
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommentsSheet(
    postId: String,
    repository: SalogRepository,
    onDismiss: () -> Unit
) {
    val coroutineScope = rememberCoroutineScope()
    val context = LocalContext.current
    val comments by remember(postId) { repository.getCommentsForPost(postId) }.collectAsState(initial = emptyList())
    val likedIds by repository.likedCommentIds.collectAsState()
    val post by repository.getPostById(postId).collectAsState(initial = null)
    val currentUser by repository.currentUser.collectAsState(initial = null)
    val myId = OwnershipUtils.resolveCurrentUid(currentUser)
    // Same managedPageIds pattern as HomeScreen/PostDetailScreen/VideosScreen, computed here too
    // (rather than threaded in as a parameter) so every one of this sheet's three call sites gets
    // the fix for free. Without it, a post made "as a Page" (authorId is then the Page's id, never
    // a real uid) meant isStrictOwner(myId, it.authorId) could never be true for that Page's own
    // owner/admin/editor - so "Delete" never appeared on anyone else's comment there, even though
    // the server (functions/index.js's /api/comments/delete) already allows exactly that moderation.
    val managedPageIds by produceState(emptySet<String>(), myId) {
        value = if (myId.isBlank()) emptySet()
                else try { com.example.data.pages.PageService.managedPageIds(myId).toSet() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { emptySet() }
    }
    val isPostOwner = post?.let { OwnershipUtils.isPostOwner(it, currentUser, managedPageIds) } == true

    // Whichever Page (if any) this phone is currently "acting as" - see ActiveIdentityStore. Shown in
    // the composer so it's clear up front, and read by sendCommentFrom -> repository.addComment.
    val identityVersion = com.example.data.identity.ActiveIdentityStore.version.intValue
    val activePage by produceState<com.example.data.model.SalogPage?>(null, identityVersion) {
        value = try { repository.resolveActivePage() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { null }
    }

    val ui = rememberCommentsUiState(postId)
    var commentText by remember { mutableStateOf("") }
    var isSending by remember { mutableStateOf(false) }
    var likersFor by remember { mutableStateOf<Comment?>(null) }
    // REPORT AND BLOCK, from a comment itself (24 Dec 2026): until now only a group's comments had them, so
    // a hurtful comment under an ordinary post could be neither reported to Salog nor its writer blocked
    // from it. A long press opens the same options as a group's comment (Report, Block this person,
    // Delete). Whoever this person blocked is not shown here either, as on the feed.
    var actionFor by remember { mutableStateOf<Comment?>(null) }
    var blockFor by remember { mutableStateOf<Comment?>(null) }
    val blockedPeople by com.example.data.groups.BlockList.ids.collectAsState()
    LaunchedEffect(myId) { if (myId.isNotBlank()) com.example.data.groups.BlockList.load(myId) }
    val shown = remember(comments, blockedPeople) { if (blockedPeople.isEmpty()) comments else comments.filter { it.authorId !in blockedPeople } }
    val listState = rememberLazyListState()
    val threads = remember(shown) { buildCommentThreads(shown) }
    // Read inside the delayed onSend coroutine below, after threads has had time to include the
    // just-sent comment - a plain captured `threads` would still be whatever list existed at the
    // moment the person tapped Send.
    val latestThreads by rememberUpdatedState(threads)

    DisposableEffect(postId) {
        val listener = repository.startListeningToComments(postId, coroutineScope)
        onDispose { listener?.remove() }
    }

    val (navMeasure, navExtra) = com.example.ui.components.rememberNavBarSafeBottom(onlyWhenUnreported = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.surface
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.82f)
                .then(navMeasure)
                .padding(bottom = navExtra)
                .padding(horizontal = 16.dp, vertical = 6.dp)
        ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    text = tr("Comments (${shown.distinctBy { it.id }.count { it.parentId.isBlank() || shown.any { c -> c.id == it.parentId } }})"),
                    style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface
                )
                IconButton(onClick = onDismiss) { Icon(imageVector = Icons.Default.Close, contentDescription = tr("Close")) }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.25f))

            if (threads.isEmpty()) {
                Box(modifier = Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(
                            imageVector = Icons.Default.ChatBubbleOutline, contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f), modifier = Modifier.size(36.dp)
                        )
                        Text(text = tr("No comments yet. Start the conversation!"), color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f), fontSize = 13.sp)
                    }
                }
            } else {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    commentThreadItems(
                        threads = threads, ui = ui, likedIds = likedIds, myId = myId, isPostOwner = isPostOwner,
                        onLike = { c -> coroutineScope.launch { repository.toggleCommentLike(c) } },
                        onShowLikers = { c -> likersFor = c },
                        onLongPress = { c -> actionFor = c }
                    )
                }
            }

            CommentComposer(
                ui = ui, text = commentText, onTextChange = { commentText = it }, sending = isSending,
                modifier = Modifier.imePadding().navigationBarsPadding().padding(vertical = 8.dp),
                activePage = activePage,
                onSend = {
                    val text = commentText.trim()
                    if (text.isNotBlank() && !isSending) {
                        isSending = true
                        coroutineScope.launch {
                            try {
                                val sent = sendCommentFrom(repository, postId, text, ui, context)
                                if (sent != null) {
                                    commentText = ""
                                    kotlinx.coroutines.delay(150)
                                    // Scroll to wherever the new comment/reply's thread actually
                                    // landed (likes-first order), not always the very top.
                                    val rootId = sent.parentId.ifBlank { sent.id }
                                    val idx = latestThreads.indexOfFirst { it.root.id == rootId }
                                    try { listState.animateScrollToItem(if (idx >= 0) idx else 0) } catch (_: Throwable) {}
                                }
                            } finally { isSending = false }
                        }
                    }
                }
            )
        }
    }
    DeleteCommentDialog(ui, replyCount = ui.pendingDelete?.let { d -> comments.count { it.parentId == d.id } } ?: 0) { c ->
        coroutineScope.launch { repository.deleteComment(c) }
    }
    likersFor?.let { c ->
        com.example.ui.components.LikersSheet(
            repository = repository, postId = postId, commentId = c.id,
            onDismiss = { likersFor = null }
        )
    }
    actionFor?.let { c ->
        val mine = OwnershipUtils.isStrictOwner(myId, c.authorId)
        com.example.ui.groupspages.ContentActionsDialog(
            canReport = !mine && myId.isNotBlank(), canBlock = !mine && myId.isNotBlank(),
            canDelete = mine || isPostOwner,
            onReport = { reason ->
                coroutineScope.launch {
                    val ok = repository.reportComment(c, reason)
                    Toast.makeText(context, if (ok) tr("Thank you. Our team will review it.") else tr("Could not send the report. Check your internet and try again."), Toast.LENGTH_LONG).show()
                }
            },
            onBlock = { blockFor = c },
            onDelete = { ui.pendingDelete = c },
            onDismiss = { actionFor = null }
        )
    }
    blockFor?.let { c ->
        AlertDialog(
            onDismissRequest = { blockFor = null },
            title = { Text(tr("Block ${c.authorName.ifBlank { "this person" }}?")) },
            text = { Text(tr("You will no longer see their posts and comments, and you will not get their chat messages. You can unblock them later.")) },
            confirmButton = {
                TextButton(onClick = {
                    blockFor = null
                    coroutineScope.launch {
                        val ok = myId.isNotBlank() && try { com.example.data.groups.BlockList.block(myId, c.authorId); true } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { false }
                        Toast.makeText(context, if (ok) tr("Blocked. Their posts and comments are hidden.") else tr("Could not block. Check your internet and try again."), Toast.LENGTH_LONG).show()
                    }
                }) { Text(tr("Block"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { blockFor = null }) { Text(tr("Cancel")) } }
        )
    }
}

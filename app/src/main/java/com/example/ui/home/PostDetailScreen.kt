package com.example.ui.home

import com.example.util.tr
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.example.data.model.Comment
import com.example.data.model.Post
import com.example.data.repository.SalogRepository
import com.example.ui.components.AdaptiveMediaCollage
import com.example.ui.components.FullscreenImageViewer
import com.example.ui.theme.*
import com.example.util.Base64ImageHelper
import com.example.util.OwnershipUtils
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PostDetailScreen(
    postId: String,
    repository: SalogRepository,
    onBack: () -> Unit,
    modifier: Modifier = Modifier
) {
    BackHandler { onBack() }

    val coroutineScope = rememberCoroutineScope()
    val clipboardManager = LocalClipboardManager.current
    val snackbarHostState = remember { SnackbarHostState() }

    val currentUser by repository.currentUser.collectAsState(initial = null)
    val currentUserId = OwnershipUtils.resolveCurrentUid(currentUser)
    // A page's own posts carry that Page's id as authorId, never the real poster's - without this,
    // isPostOwner() below can never recognize the page's own owner/admin/editor here, so Edit/
    // Delete silently vanished for a page's own post whenever it was opened from this full screen
    // (the page's own dedicated screen already worked around this itself).
    val managedPageIds by produceState(emptySet<String>(), currentUserId) {
        value = if (currentUserId.isBlank()) emptySet()
            else try { com.example.data.pages.PageService.managedPageIds(currentUserId).toSet() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { emptySet() }
    }
    val identityVersion = com.example.data.identity.ActiveIdentityStore.version.intValue
    // So the composer can show "Commenting as [Page]" the same way CommentsSheet already does -
    // addComment() resolves this independently either way, so this only affects the on-screen
    // reminder, never who the comment actually posts as.
    val activePage by produceState<com.example.data.model.SalogPage?>(null, identityVersion) {
        value = try { repository.resolveActivePage() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { null }
    }

    val post by repository.getPostById(postId).collectAsState(initial = null)
    val comments by repository.getCommentsForPost(postId).collectAsState(initial = emptyList())
    val likedCommentIds by repository.likedCommentIds.collectAsState()
    val commentsUi = rememberCommentsUiState(postId)
    val commentThreads = remember(comments) { buildCommentThreads(comments) }
    // Read inside the delayed onSend coroutine below, after commentThreads has had time to
    // include the just-sent comment - a plain captured `commentThreads` would still be whatever
    // list existed at the moment the person tapped Send.
    val latestCommentThreads by rememberUpdatedState(commentThreads)
    val visibleCommentCount = remember(comments) { comments.distinctBy { it.id }.count { c -> c.parentId.isBlank() || comments.any { it.id == c.parentId } } }
    var isSendingComment by remember { mutableStateOf(false) }
    // Same likers sheet as CommentsSheet (the bottom-sheet version of comments on Home/Videos/
    // Profile) - this screen reused commentThreadItems but never wired onShowLikers, so tapping a
    // comment's like count here (unlike everywhere else) silently did nothing.
    var likersFor by remember { mutableStateOf<Comment?>(null) }
    val screenContext = androidx.compose.ui.platform.LocalContext.current

    // Live real-time listener for comments on this post
    DisposableEffect(postId) {
        val listener = repository.startListeningToComments(postId, coroutineScope)
        onDispose {
            listener?.remove()
        }
    }

    var commentText by remember { mutableStateOf("") }
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    var showMenu by remember { mutableStateOf(false) }
    var showEditDialog by remember { mutableStateOf(false) }
    var showDeleteConfirmDialog by remember { mutableStateOf(false) }
    var fullscreenMediaUrl by remember { mutableStateOf<String?>(null) }
    var galleryStartIndex by remember { mutableStateOf<Int?>(null) }

    // A post this phone does not hold (a search result, a notification about an older post) is fetched;
    // one that cannot be had (deleted, also while this screen is open) says so. Until 28 November 2026
    // neither happened: the screen showed a spinner for good, with no way back on it.
    var postMissing by remember(postId) { mutableStateOf(false) }
    val hasPost = post != null
    LaunchedEffect(postId, hasPost) {
        postMissing = if (hasPost) false else postId.isBlank() || repository.fetchPost(postId) == null
    }
    if (post == null) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(SalogBackground),
            contentAlignment = Alignment.Center
        ) {
            if (postMissing) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
                    Text(tr("This post is not available"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(4.dp))
                    Text(tr("It may have been deleted."), color = ColorTheme.textSecondary)
                    Spacer(Modifier.height(12.dp))
                    TextButton(onClick = onBack) { Text(tr("Go back"), color = ColorTheme.brand) }
                }
            } else {
                CircularProgressIndicator(color = SalogPurplePrimary)
            }
        }
        return
    }

    val currentPost = post!!
    val isAuthor = remember(currentPost.authorId, currentUser, managedPageIds) {
        OwnershipUtils.isPostOwner(currentPost, currentUser, managedPageIds)
    }

    val mediaUrls = remember(currentPost.mediaUrlsJson) {
        Base64ImageHelper.parseMediaUrls(currentPost.mediaUrlsJson)
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text(tr("Post"), fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"))
                    }
                },
                actions = {
                    Box {
                        IconButton(
                            onClick = { showMenu = true },
                            modifier = Modifier.testTag("btn_post_options_menu")
                        ) {
                            Icon(imageVector = Icons.Default.MoreVert, contentDescription = tr("Post options"))
                        }

                        DropdownMenu(
                            expanded = showMenu,
                            onDismissRequest = { showMenu = false }
                        ) {
                            if (isAuthor) {
                                // Author-Only Ownership Actions
                                DropdownMenuItem(
                                    text = { Text(tr("Edit Post")) },
                                    leadingIcon = {
                                        Icon(Icons.Outlined.Edit, contentDescription = null, modifier = Modifier.size(18.dp))
                                    },
                                    onClick = {
                                        showMenu = false
                                        showEditDialog = true
                                    }
                                )
                                DropdownMenuItem(
                                    text = { Text(tr("Delete Post"), color = MaterialTheme.colorScheme.error) },
                                    leadingIcon = {
                                        Icon(Icons.Outlined.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp))
                                    },
                                    onClick = {
                                        showMenu = false
                                        showDeleteConfirmDialog = true
                                    }
                                )
                            } else {
                                // Non-Author Safe Actions Only
                                DropdownMenuItem(
                                    text = { Text(tr("Report Post")) },
                                    leadingIcon = {
                                        Icon(Icons.Outlined.Flag, contentDescription = null, modifier = Modifier.size(18.dp))
                                    },
                                    onClick = {
                                        showMenu = false
                                        coroutineScope.launch {
                                            val ok = try { repository.reportPost(currentPost) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { false }
                                            if (ok) {
                                                // Same as reporting from the feed's own card menu: stop showing it, here too.
                                                repository.hidePost(currentPost.id)
                                                repository.recordEngagementSignal(postId = currentPost.id, category = currentPost.category, signalType = "REPORT", score = -20.0)
                                                snackbarHostState.showSnackbar(tr("Thank you. The post was sent to Salog for review."))
                                            } else {
                                                snackbarHostState.showSnackbar(tr("Could not send the report. Please try again."))
                                            }
                                        }
                                    }
                                )
                                DropdownMenuItem(
                                    text = { Text(tr("Copy text")) },
                                    leadingIcon = {
                                        Icon(Icons.Outlined.ContentCopy, contentDescription = null, modifier = Modifier.size(18.dp))
                                    },
                                    onClick = {
                                        showMenu = false
                                        clipboardManager.setText(AnnotatedString(currentPost.content.take(1000).ifBlank { tr("Post on Salog") }))
                                        coroutineScope.launch {
                                            snackbarHostState.showSnackbar(tr("Text copied."))
                                        }
                                    }
                                )
                                DropdownMenuItem(
                                    text = { Text(tr("Not interested")) },
                                    leadingIcon = {
                                        Icon(Icons.Outlined.VisibilityOff, contentDescription = null, modifier = Modifier.size(18.dp))
                                    },
                                    onClick = {
                                        showMenu = false
                                        // Same as "Hide Post" from the feed's own card menu: stop showing it, not just
                                        // nudge its future ranking down (which alone did not guarantee it would not
                                        // still be right there when this screen is left).
                                        repository.hidePost(currentPost.id)
                                        repository.recordEngagementSignal(postId = currentPost.id, category = currentPost.category, signalType = "NOT_INTERESTED", score = -10.0)
                                        onBack()
                                    }
                                )
                            }
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface)
            )
        },
        bottomBar = {
            // Comment input bar
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .imePadding(),
                color = MaterialTheme.colorScheme.surface,
                shadowElevation = 0.dp
            ) {
                CommentComposer(
                    ui = commentsUi,
                    text = commentText,
                    onTextChange = { commentText = it },
                    sending = isSendingComment,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    activePage = activePage,
                    onSend = {
                        val text = commentText.trim()
                        if (text.isNotBlank() && !isSendingComment) {
                            isSendingComment = true
                            coroutineScope.launch {
                                try {
                                    val sent = sendCommentFrom(repository, currentPost.id, text, commentsUi, screenContext)
                                    if (sent != null) {
                                        commentText = ""
                                        kotlinx.coroutines.delay(250)
                                        // Scroll to wherever the new comment/reply's thread actually
                                        // landed (threads sort by likes first, not purely newest-first -
                                        // see buildCommentThreads), not always item 1. +1 for this
                                        // screen's own header item at index 0.
                                        val rootId = sent.parentId.ifBlank { sent.id }
                                        val idx = latestCommentThreads.indexOfFirst { it.root.id == rootId }
                                        try { listState.animateScrollToItem(if (idx >= 0) idx + 1 else 1) } catch (_: Throwable) {}
                                    }
                                } finally { isSendingComment = false }
                            }
                        }
                    }
                )
            }
        }
    ) { paddingValues ->
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues),
            contentPadding = PaddingValues(bottom = 16.dp)
        ) {
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp)
                ) {
                    // Author Header
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        val avatarUrl = com.example.ui.components.rememberAuthorAvatar(currentPost.authorId, currentPost.authorAvatar, currentPost.isPagePost)
                        // Same live lookup as the avatar just above - the name/contentDescription
                        // were still reading the stale, post-time snapshot.
                        val authorNameLive = com.example.ui.components.rememberAuthorName(currentPost.authorId, currentPost.authorName, currentPost.isPagePost)
                        AsyncImage(
                            model = remember(avatarUrl) {
                                if (avatarUrl.isBlank()) com.example.R.drawable.default_avatar else Base64ImageHelper.resolveImageModel(avatarUrl, 200)
                            },
                            contentDescription = authorNameLive,
                            modifier = Modifier
                                .size(46.dp)
                                .clip(CircleShape),
                            contentScale = ContentScale.Crop
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(
                                    text = authorNameLive,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    color = MaterialTheme.colorScheme.onSurface
                                )
                                if (com.example.ui.components.rememberAuthorVerified(currentPost.authorId, currentPost.isPagePost)) Icon(
                                    imageVector = Icons.Default.CheckCircle,
                                    contentDescription = tr("Verified"),
                                    tint = SalogGreen,
                                    modifier = Modifier.size(14.dp)
                                )
                            }
                            Text(
                                text = "@${currentPost.authorUsername}",
                                fontSize = 12.5.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(14.dp))

                    // Content
                    Text(
                        text = remember(currentPost.content) { com.example.ui.components.linkedText(currentPost.content, SalogPurplePrimary) },
                        fontSize = 16.sp,
                        lineHeight = 24.sp,
                        color = MaterialTheme.colorScheme.onSurface
                    )

                    Spacer(modifier = Modifier.height(14.dp))

                    // Media (Video Player vs Photo Collage)
                    if (mediaUrls.isNotEmpty()) {
                        val isVideo = currentPost.mediaType.equals("VIDEO", ignoreCase = true) ||
                                mediaUrls.any { url ->
                                    url.endsWith(".mp4", ignoreCase = true) ||
                                            url.endsWith(".webm", ignoreCase = true) ||
                                            url.contains("video", ignoreCase = true) ||
                                            url.contains("stream", ignoreCase = true)
                                }

                        if (isVideo) {
                            HomeVideoPlayerContainer(
                                post = currentPost,
                                videoUrl = mediaUrls.first(),
                                onFullscreenClick = { fullscreenMediaUrl = mediaUrls.first() },
                                onVideoClick = { fullscreenMediaUrl = mediaUrls.first() }
                            )
                        } else {
                            AdaptiveMediaCollage(
                                photos = mediaUrls,
                                onPhotoClick = { tappedIndex -> galleryStartIndex = tappedIndex }
                            )
                        }
                        Spacer(modifier = Modifier.height(14.dp))
                    }

                    // Engagement Row
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                            IconButton(onClick = {
                                coroutineScope.launch { repository.toggleLikePost(currentPost) }
                            }) {
                                Icon(
                                    imageVector = if (currentPost.isLiked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                                    contentDescription = tr("Like"),
                                    tint = if (currentPost.isLiked) SalogRed else MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            Text(
                                text = tr("${currentPost.likesCount} likes"),
                                fontSize = 13.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }

                    }

                    HorizontalDivider(modifier = Modifier.padding(vertical = 12.dp))

                    Text(
                        text = tr("Comments ($visibleCommentCount)"),
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.sp,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                }
            }

            if (comments.isEmpty()) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(120.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = tr("No comments yet. Start the conversation!"),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 13.sp
                        )
                    }
                }
            } else {
                commentThreadItems(
                    threads = commentThreads,
                    ui = commentsUi,
                    likedIds = likedCommentIds,
                    myId = currentUserId,
                    isPostOwner = isAuthor,
                    onLike = { c -> coroutineScope.launch { repository.toggleCommentLike(c) } },
                    onShowLikers = { c -> likersFor = c },
                    horizontalPad = 16.dp,
                    verticalPad = 6.dp
                )
            }
        }
    }

    DeleteCommentDialog(commentsUi, replyCount = commentsUi.pendingDelete?.let { d -> comments.count { it.parentId == d.id } } ?: 0) { c ->
        coroutineScope.launch { repository.deleteComment(c) }
    }

    likersFor?.let { c ->
        com.example.ui.components.LikersSheet(
            repository = repository, postId = postId, commentId = c.id,
            onDismiss = { likersFor = null }
        )
    }

    // Photos: one swipeable gallery that starts at the tapped photo
    galleryStartIndex?.let { startIndex ->
        com.example.ui.components.FullscreenGalleryDialog(
            photos = mediaUrls,
            initialIndex = startIndex,
            onDismiss = { galleryStartIndex = null }
        )
    }

    // Fullscreen media (Video vs Photo)
    fullscreenMediaUrl?.let { url ->
        val isVideoUrl = currentPost.mediaType.equals("VIDEO", ignoreCase = true) ||
                url.endsWith(".mp4", ignoreCase = true) ||
                url.contains("video", ignoreCase = true)
        if (isVideoUrl) {
            FullscreenVideoPlayerDialog(
                post = currentPost,
                videoUrl = url,
                onDismiss = { fullscreenMediaUrl = null }
            )
        } else {
            FullscreenImageViewer(imageUrl = url, onDismiss = { fullscreenMediaUrl = null })
        }
    }

    // Author-Only Edit Dialog
    if (showEditDialog && isAuthor) {
        var editContent by remember(currentPost.id) { mutableStateOf(currentPost.content) }   // (at most 10,000 letters: see its field below)
        AlertDialog(
            onDismissRequest = { showEditDialog = false },
            title = { Text(tr("Edit Post")) },
            text = {
                OutlinedTextField(
                    value = editContent,
                    onValueChange = { editContent = it.take(10_000) },
                    label = { Text(tr("Content")) },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 100.dp)
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (!OwnershipUtils.isPostOwner(currentPost, currentUser, managedPageIds)) {
                            showEditDialog = false
                            coroutineScope.launch {
                                snackbarHostState.showSnackbar(tr("Security Alert: Unauthorized to edit this post."))
                            }
                            return@Button
                        }
                        coroutineScope.launch {
                            val success = repository.updatePost(currentPost.copy(content = editContent.trim()))
                            showEditDialog = false
                            if (success) {
                                snackbarHostState.showSnackbar(tr("Post updated successfully!"))
                            } else {
                                snackbarHostState.showSnackbar(tr("Unauthorized to update post."))
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                ) {
                    Text(tr("Save Changes"))
                }
            },
            dismissButton = {
                TextButton(onClick = { showEditDialog = false }) {
                    Text(tr("Cancel"))
                }
            }
        )
    }

    // Author-Only Delete Dialog
    if (showDeleteConfirmDialog && isAuthor) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirmDialog = false },
            title = { Text(tr("Delete Post?")) },
            text = { Text(tr("Are you sure you want to permanently delete this post? This action cannot be undone.")) },
            confirmButton = {
                Button(
                    onClick = {
                        showDeleteConfirmDialog = false
                        if (!OwnershipUtils.isPostOwner(currentPost, currentUser, managedPageIds)) {
                            coroutineScope.launch {
                                snackbarHostState.showSnackbar(tr("Security Alert: Unauthorized to delete this post."))
                            }
                            return@Button
                        }
                        coroutineScope.launch {
                            val success = repository.deletePost(currentPost.id)
                            if (success) {
                                onBack()
                            } else {
                                snackbarHostState.showSnackbar(tr("Unauthorized to delete post."))
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error)
                ) {
                    Text(tr("Delete"), color = Color.White)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirmDialog = false }) {
                    Text(tr("Cancel"))
                }
            }
        )
    }
}

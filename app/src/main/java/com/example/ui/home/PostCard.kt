package com.example.ui.home

import com.example.util.tr
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.example.data.model.Post
import com.example.ui.components.AdaptiveMediaCollage
import com.example.ui.components.FullscreenGalleryDialog
import com.example.ui.theme.*
import com.example.util.OwnershipUtils
import java.util.*

@Composable
fun PostCard(
    post: Post,
    modifier: Modifier = Modifier,
    currentUserId: String = "",
    onLikeClick: () -> Unit = {},
    onCommentClick: () -> Unit = {},
    onShareClick: () -> Unit = {},
    onImageClick: (String) -> Unit = {},
    onAuthorClick: () -> Unit = {},
    onEditClick: () -> Unit = {},
    onDeleteClick: () -> Unit = {},
    onReportClick: () -> Unit = {},
    onCopyLinkClick: () -> Unit = {},
    onHideClick: () -> Unit = {},
    onBlockClick: (() -> Unit)? = null,
    onVideoFullscreen: (String) -> Unit = {},
    isOwnerOverride: Boolean? = null,
    isSaved: Boolean = false,
    onSaveClick: () -> Unit = {},
    showLocalPlayer: Boolean = true,      // false when the caller opens the video itself (for example in the Videos tab)
    onShowLikers: () -> Unit = {}         // tapping the like COUNT (not the heart) opens "Liked by"
) {
    var isExpanded by remember { mutableStateOf(false) }
    var showGallery by remember { mutableStateOf(false) }
    var selectedPhotoIndex by remember { mutableIntStateOf(0) }
    var showFullscreenVideo by remember { mutableStateOf<String?>(null) }

    val mediaUrls = remember(post.mediaUrlsJson) { com.example.util.Base64ImageHelper.parseMediaUrls(post.mediaUrlsJson) }

    val firstVideoUrl = remember(mediaUrls) { mediaUrls.firstOrNull { isFeedVideoUrl(it) } }
    val isVideo = post.mediaType.equals("VIDEO", ignoreCase = true) || firstVideoUrl != null
    val playableUrl = firstVideoUrl ?: mediaUrls.firstOrNull().orEmpty()

    val hasMedia = remember(mediaUrls, isVideo, post.mediaType) {
        mediaUrls.isNotEmpty() || isVideo || (post.mediaType.isNotBlank() && !post.mediaType.equals("TEXT", ignoreCase = true))
    }
    val previewMaxLines = if (hasMedia) 3 else 5
    var hasOverflow by remember(post.content, previewMaxLines) {
        val lineCount = post.content.count { it == '\n' } + 1
        // Long text is recognised at once (so "See more" does not pop in later and push the post down); the real layout confirms it below.
        mutableStateOf(lineCount > previewMaxLines || post.content.length > previewMaxLines * 52)
    }

    // Edge-to-Edge flat card container (zero margins, 0.dp corners)
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .testTag("post_card_${post.id}"),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(0.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                // 5 + 3 (the header is 48dp tall now, for its options button; the picture in it is 42dp and
                // centred): the picture and everything under it sit exactly where they did
                .padding(top = 5.dp)
        ) {
            // 1. Author Header
            PostHeader(
                post = post,
                currentUserId = currentUserId,
                isOwnerOverride = isOwnerOverride,
                onAuthorClick = onAuthorClick,
                onEditClick = onEditClick,
                onDeleteClick = onDeleteClick,
                onReportClick = onReportClick,
                onCopyLinkClick = onCopyLinkClick,
                onHideClick = onHideClick,
                onBlockClick = onBlockClick
            )

            Spacer(modifier = Modifier.height(3.dp))

            // 2. Expandable Post Text Content (Highly readable 16.sp with generous 24.sp line height)
            if (post.content.isNotBlank()) {
                val textInteraction = remember { MutableInteractionSource() }
                // web addresses written in the post open with a tap
                val linked = remember(post.content) { com.example.ui.components.linkedText(post.content, SalogPurplePrimary) }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp)
                        .animateContentSize()
                        .clickable(
                            interactionSource = textInteraction,
                            indication = null
                        ) {
                            if (hasOverflow || isExpanded) {
                                isExpanded = !isExpanded
                            }
                        }
                ) {
                    if (!isExpanded) {
                        Text(
                            text = linked,
                            style = MaterialTheme.typography.bodyLarge.copy(
                                fontSize = 15.5.sp,
                                lineHeight = 22.sp,
                                letterSpacing = 0.15.sp,
                                color = MaterialTheme.colorScheme.onSurface
                            ),
                            maxLines = previewMaxLines,
                            overflow = TextOverflow.Ellipsis,
                            onTextLayout = { textLayoutResult ->
                                if (!isExpanded && textLayoutResult.hasVisualOverflow) {
                                    hasOverflow = true
                                }
                            }
                        )
                        if (hasOverflow) {
                            Text(
                                text = tr("See more"),
                                color = SalogPurplePrimary,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier
                                    .padding(top = 4.dp)
                                    .clickable(
                                        interactionSource = remember { MutableInteractionSource() },
                                        indication = null
                                    ) {
                                        isExpanded = true
                                    }
                            )
                        }
                    } else {
                        Text(
                            text = linked,
                            style = MaterialTheme.typography.bodyLarge.copy(
                                fontSize = 15.5.sp,
                                lineHeight = 22.sp,
                                letterSpacing = 0.15.sp,
                                color = MaterialTheme.colorScheme.onSurface
                            ),
                            maxLines = Int.MAX_VALUE
                        )
                        Text(
                            text = tr("Show less"),
                            color = SalogPurplePrimary.copy(alpha = 0.9f),
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .padding(top = 4.dp)
                                .clickable(
                                    interactionSource = remember { MutableInteractionSource() },
                                    indication = null
                                ) {
                                    isExpanded = false
                                }
                        )
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
            }

            // 3. Media Presentation (Video Player vs Photo Collage)
            if (mediaUrls.isNotEmpty()) {
                Box(
                    modifier = Modifier.fillMaxWidth()
                ) {
                    if (isVideo) {
                        // High-Fidelity Video Player Container
                        val openVideo = {
                            if (showLocalPlayer) showFullscreenVideo = playableUrl
                            onVideoFullscreen(playableUrl)
                        }
                        HomeVideoPlayerContainer(
                            post = post,
                            videoUrl = playableUrl,
                            onFullscreenClick = openVideo,
                            onVideoClick = openVideo
                        )
                    } else {
                        // High-Fidelity Multi-Photo Adaptive Collage
                        AdaptiveMediaCollage(
                            photos = mediaUrls,
                            modifier = Modifier.fillMaxWidth(),
                            onPhotoClick = { tappedIndex ->
                                selectedPhotoIndex = tappedIndex
                                showGallery = true
                                onImageClick(mediaUrls.getOrElse(tappedIndex) { "" })
                            }
                        )
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
            }

            // 4. Clean Engagement Action Row (Like, Comment, Gift Pi, Share, Bookmark)
            PostActionRow(
                post = post,
                isBookmarked = isSaved,
                onLikeClick = onLikeClick,
                onCommentClick = onCommentClick,
                onShareClick = onShareClick,
                onBookmarkClick = onSaveClick,
                onShowLikers = onShowLikers
            )
            // Clear gap between one post and the next
            Spacer(modifier = Modifier.height(4.dp))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(8.dp)
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f))
            )
        }
    }

    if (showGallery && mediaUrls.isNotEmpty()) {
        FullscreenGalleryDialog(
            photos = mediaUrls,
            initialIndex = selectedPhotoIndex,
            onDismiss = { showGallery = false }
        )
    }

    showFullscreenVideo?.let { url ->
        FullscreenVideoPlayerDialog(
            post = post,
            videoUrl = url,
            onDismiss = { showFullscreenVideo = null }
        )
    }
}

@Composable
private fun PostHeader(
    post: Post,
    currentUserId: String = "",
    isOwnerOverride: Boolean? = null,
    onAuthorClick: () -> Unit,
    onEditClick: () -> Unit = {},
    onDeleteClick: () -> Unit = {},
    onReportClick: () -> Unit = {},
    onCopyLinkClick: () -> Unit = {},
    onHideClick: () -> Unit = {},
    onBlockClick: (() -> Unit)? = null
) {
    val context = LocalContext.current
    var showMenu by remember { mutableStateOf(false) }
    val authorAvatarRaw = com.example.ui.components.rememberAuthorAvatar(post.authorId, post.authorAvatar, post.isPagePost)
    val avatarModel: Any? = rememberMediaModel(authorAvatarRaw, 400).let { if (authorAvatarRaw.isBlank()) com.example.R.drawable.default_avatar else it }

    // The clock on the post ('5m', '2h') refreshes itself every minute.
    var minuteTick by remember { mutableLongStateOf(System.currentTimeMillis() / 60_000L) }
    LaunchedEffect(Unit) { while (true) { kotlinx.coroutines.delay(60_000L); minuteTick = System.currentTimeMillis() / 60_000L } }
    val formattedTime = remember(post.timestamp, minuteTick, com.salog.store.T.lang) { com.example.util.shownAge(com.example.util.HomeFeedState.age(post.timestamp, System.currentTimeMillis())) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .clickable(onClickLabel = if (post.isPagePost) tr("open page") else tr("open profile"), onClick = onAuthorClick),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .clip(CircleShape)
                    .border(1.2.dp, SalogPurplePrimary.copy(alpha = 0.4f), CircleShape)
                    .background(ColorTheme.surfaceVariant)
            ) {
                AsyncImage(
                    model = ImageRequest.Builder(context)
                        .data(avatarModel)
                        .crossfade(true)
                        .build(),
                    contentDescription = null,   // the name is read right after it: "Avatar" before every name said nothing
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            }

            Spacer(modifier = Modifier.width(10.dp))

            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    // Avatar (286) and the verified badge (just below) are already live-looked-up;
                    // the name next to them was still the stale, post-time snapshot.
                    val authorNameLive = com.example.ui.components.rememberAuthorName(post.authorId, post.authorName, post.isPagePost)
                    Text(
                        text = authorNameLive,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 15.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        // a long name is the part that gives way: without this it took the whole row and
                        // pushed the verified tick and the PAGE label off the edge
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (com.example.ui.components.rememberAuthorVerified(post.authorId, post.isPagePost)) {
                        Spacer(modifier = Modifier.width(4.dp))
                        Icon(
                            imageVector = Icons.Default.CheckCircle,
                            contentDescription = tr("Verified Member"),
                            tint = SalogPurplePrimary,
                            modifier = Modifier.size(15.dp)
                        )
                    }

                    if (post.isPagePost) {
                        Spacer(modifier = Modifier.width(6.dp))
                        Surface(
                            color = SalogPurpleTint,
                            shape = RoundedCornerShape(4.dp)
                        ) {
                            Text(
                                text = tr("PAGE"),
                                color = SalogPurplePrimary,
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp)
                            )
                        }
                    }
                }

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    // no username: no lone "@" (and no dot after it)
                    if (post.authorUsername.isNotBlank()) {
                        Text(
                            text = "@${post.authorUsername}",
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            // a long one is cut short, so that the time after it is always shown, on one line
                            modifier = Modifier.weight(1f, fill = false)
                        )
                        Text(
                            text = "•",
                            fontSize = 11.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Text(
                        text = formattedTime,
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1
                    )
                    Text(
                        text = "•",
                        fontSize = 11.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Icon(
                        imageVector = Icons.Default.Public,
                        contentDescription = tr("Public post"),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(12.dp)
                    )
                }
            }
        }

        Box {
            // 48dp to touch (it was 32dp: the smallest thing on the card, and beside the author's name,
            // which opens a profile). Moved outwards so that the three dots are where they were.
            IconButton(
                onClick = { showMenu = true },
                modifier = Modifier.offset(x = 8.dp).size(48.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.MoreHoriz,
                    contentDescription = tr("Post options"),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(20.dp)
                )
            }

            val isAuthor = remember(post, currentUserId, isOwnerOverride) {
                isOwnerOverride ?: (
                    OwnershipUtils.isPostOwner(post) ||
                        (currentUserId.isNotBlank() && post.authorId == currentUserId)
                    )
            }

            DropdownMenu(
                expanded = showMenu,
                onDismissRequest = { showMenu = false }
            ) {
                if (isAuthor) {
                    DropdownMenuItem(
                        text = { Text(tr("Edit Post")) },
                        leadingIcon = {
                            Icon(Icons.Outlined.Edit, contentDescription = null, modifier = Modifier.size(18.dp))
                        },
                        onClick = {
                            showMenu = false
                            onEditClick()
                        }
                    )
                    DropdownMenuItem(
                        text = { Text(tr("Delete Post"), color = MaterialTheme.colorScheme.error) },
                        leadingIcon = {
                            Icon(Icons.Outlined.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp))
                        },
                        onClick = {
                            showMenu = false
                            onDeleteClick()
                        }
                    )
                } else {
                    DropdownMenuItem(
                        text = { Text(tr("Report Post")) },
                        leadingIcon = {
                            Icon(Icons.Outlined.Flag, contentDescription = null, modifier = Modifier.size(18.dp))
                        },
                        onClick = {
                            showMenu = false
                            onReportClick()
                        }
                    )
                    DropdownMenuItem(
                        text = { Text(tr("Copy Text")) },
                        leadingIcon = {
                            Icon(Icons.Outlined.ContentCopy, contentDescription = null, modifier = Modifier.size(18.dp))
                        },
                        onClick = {
                            showMenu = false
                            onCopyLinkClick()
                        }
                    )
                    DropdownMenuItem(
                        text = { Text(tr("Hide Post")) },
                        leadingIcon = {
                            Icon(Icons.Outlined.VisibilityOff, contentDescription = null, modifier = Modifier.size(18.dp))
                        },
                        onClick = {
                            showMenu = false
                            onHideClick()
                        }
                    )
                    if (onBlockClick != null && !post.isPagePost) {
                        DropdownMenuItem(
                            text = { Text(tr("Block ${post.authorName.ifBlank { "this person" }}"), color = MaterialTheme.colorScheme.error) },
                            leadingIcon = {
                                Icon(Icons.Outlined.Block, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp))
                            },
                            onClick = {
                                showMenu = false
                                onBlockClick()
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun HomeVideoPlayerContainer(
    post: Post,
    videoUrl: String,
    onFullscreenClick: () -> Unit,
    onVideoClick: () -> Unit
) {
    val thumb: android.graphics.Bitmap? = com.example.ui.components.rememberVideoThumbnail(videoUrl)
    // Real shape of the video (like X): tall videos get a tall frame, wide videos a wide one,
    // clamped from 9:16 (phone-tall) to 16:9, so normal phone and TV videos fill the frame with NO black bars.
    // Shape from the address (new videos) is known at once; older videos fall back to the first frame.
    val urlRatio = remember(videoUrl) { Regex("[?&]r=([0-9]+\\.?[0-9]*)").find(videoUrl)?.groupValues?.get(1)?.toFloatOrNull()?.takeIf { it > 0.1f && it < 10f } }
    val realRatio = urlRatio ?: thumb?.let { if (it.height > 0) it.width.toFloat() / it.height else null }
    val frameRatio = (realRatio ?: 1.7778f).coerceIn(0.5625f, 1.7778f)
    val isPortrait = realRatio != null && realRatio < 0.78f
    val thumbModel: Any? = thumb
    val fits = realRatio != null && kotlin.math.abs(realRatio - frameRatio) > 0.04f

    androidx.compose.foundation.layout.BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
    // Like X: a tall video never takes over the whole phone. It gets a rounded frame of limited height
    // (the width follows from the video's real shape) and sits at the start; wide videos use the full width.
    val containerModifier = if (isPortrait) {
        val maxH = 440.dp
        // While the screen is still sliding in, the available width can be 0 (or tiny): a negative size would crash the app.
        val h = minOf(maxH, (maxWidth - 24.dp) / frameRatio).coerceAtLeast(1.dp)
        Modifier
            .padding(start = 12.dp)
            .size(width = h * frameRatio, height = h)
            .clip(RoundedCornerShape(16.dp))
    } else {
        Modifier
            .fillMaxWidth()
            .aspectRatio(frameRatio)
    }

    Box(
        modifier = containerModifier
            .background(Color(0xFF0F0F14))
            .clickable { onVideoClick() }
            .testTag("video_player_${post.id}"),
        contentAlignment = Alignment.Center
    ) {
        AsyncImage(
            model = thumbModel,
            contentDescription = tr("Video preview"),
            contentScale = if (fits) ContentScale.Fit else ContentScale.Crop,
            modifier = Modifier.fillMaxSize()
        )

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            Color.Black.copy(alpha = 0.45f),
                            Color.Transparent,
                            Color.Black.copy(alpha = 0.65f)
                        )
                    )
                )
        )

        Surface(
            shape = CircleShape,
            color = Color.Black.copy(alpha = 0.6f),
            border = androidx.compose.foundation.BorderStroke(2.dp, Color.White),
            modifier = Modifier.size(56.dp)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = Icons.Default.PlayArrow,
                    contentDescription = tr("Play Video"),
                    tint = Color.White,
                    modifier = Modifier
                        .size(34.dp)
                        .padding(start = 3.dp)
                )
            }
        }

        Surface(
            color = Color.Black.copy(alpha = 0.65f),
            shape = RoundedCornerShape(8.dp),
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(10.dp)
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Videocam,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(14.dp)
                )
                Text(
                    text = if (isPortrait) tr("Reel") else tr("Video"),
                    color = Color.White,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        }

        IconButton(
            onClick = onFullscreenClick,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(8.dp)
                .size(36.dp)
        ) {
            Icon(
                imageVector = Icons.Default.Fullscreen,
                contentDescription = tr("Fullscreen"),
                tint = Color.White,
                modifier = Modifier.size(22.dp)
            )
        }
    }
    }
}

// Over the whole screen, the phone's bars hidden (storecore ui/ImageViewer.kt, WholeScreen): as a dialog, its window
// fell short of the screen's edges on some phones - the app showing above the video, its words under the buttons.
@Composable
fun FullscreenVideoPlayerDialog(
    post: Post,
    videoUrl: String,
    onDismiss: () -> Unit
) {
    com.salog.store.ui.WholeScreen(onClose = onDismiss) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black)
        ) {
            AndroidView(
                factory = { ctx -> createFeedVideoLayout(ctx, videoUrl) },
                modifier = Modifier.fillMaxSize(),
                onRelease = { root -> releaseFeedVideoLayout(root) }
            )

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier
                        .size(42.dp)
                        .background(Color.Black.copy(alpha = 0.6f), CircleShape)
                ) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = tr("Close"),
                        tint = Color.White
                    )
                }

                Surface(
                    color = SalogPurplePrimary.copy(alpha = 0.85f),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text(
                        text = tr("Salog Player"),
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                    )
                }
            }

            Column(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                    .fillMaxWidth()
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(Color.Transparent, Color.Black.copy(alpha = 0.9f))
                        )
                    )
                    .padding(16.dp)
            ) {
                Text(
                    text = "@${post.authorUsername}",
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp
                )
                if (post.content.isNotBlank()) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = post.content,
                        color = Color.White.copy(alpha = 0.9f),
                        fontSize = 14.sp
                    )
                }
            }
        }
    }
}



@Composable
private fun PostActionRow(
    post: Post,
    isBookmarked: Boolean,
    onLikeClick: () -> Unit,
    onCommentClick: () -> Unit,
    onShareClick: () -> Unit,
    onBookmarkClick: () -> Unit,
    onShowLikers: () -> Unit = {}
) {
    var likeScale by remember { mutableFloatStateOf(1f) }
    val animatedScale by animateFloatAsState(
        targetValue = likeScale,
        animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessLow),
        finishedListener = { likeScale = 1f },
        label = "like_scale"
    )

    HorizontalDivider(
        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.25f),
        thickness = 0.5.dp,
        modifier = Modifier.padding(top = 4.dp)
    )

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        // 1. Like Button
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                // a button, and what pressing it does now: it was announced as "Like" whether or not the
                // post was already liked, so there was no telling which a press would do
                .clickable(role = androidx.compose.ui.semantics.Role.Button, onClickLabel = if (post.isLiked) "unlike" else "like") {
                    likeScale = 1.35f
                    onLikeClick()
                }
                .minimumInteractiveComponentSize()
                .padding(vertical = 6.dp, horizontal = 8.dp)
                .testTag("btn_like_${post.id}")
        ) {
            Icon(
                imageVector = if (post.isLiked) Icons.Default.Favorite else Icons.Outlined.FavoriteBorder,
                contentDescription = if (post.isLiked) tr("Liked") else tr("Not liked"),
                tint = if (post.isLiked) Color(0xFFE11D48) else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .size(20.dp)
                    .scale(if (post.isLiked) animatedScale else 1f)
            )
            Spacer(modifier = Modifier.width(5.dp))
            Text(
                text = if (post.likesCount > 0) "${post.likesCount}" else tr("Like"),
                fontSize = 12.5.sp,
                fontWeight = if (post.isLiked) FontWeight.Bold else FontWeight.Medium,
                color = if (post.isLiked) Color(0xFFE11D48) else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = if (post.likesCount > 0) Modifier.clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null
                ) { onShowLikers() } else Modifier
            )
        }

        // 2. Comment Button
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .clickable(role = androidx.compose.ui.semantics.Role.Button, onClickLabel = "open comments", onClick = onCommentClick)
                .minimumInteractiveComponentSize()
                .padding(vertical = 6.dp, horizontal = 8.dp)
                .testTag("btn_comment_${post.id}")
        ) {
            Icon(
                imageVector = Icons.Outlined.ChatBubbleOutline,
                contentDescription = tr("Comment"),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(20.dp)
            )
            Spacer(modifier = Modifier.width(5.dp))
            Text(
                text = if (post.commentsCount > 0) "${post.commentsCount}" else tr("Comment"),
                fontSize = 12.5.sp,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        // 4. Share Button
        IconButton(
            onClick = onShareClick,
            modifier = Modifier
                .size(48.dp)   // the row is 48dp tall already (Like and Comment are): these two were 40dp inside it
                .testTag("btn_share_${post.id}")
        ) {
            Icon(
                imageVector = Icons.Outlined.Share,
                contentDescription = tr("Share"),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(20.dp)
            )
        }

        // 4. Save (bookmark) button
        IconButton(
            onClick = onBookmarkClick,
            modifier = Modifier
                .size(48.dp)
                .testTag("btn_save_${post.id}")
        ) {
            Icon(
                imageVector = if (isBookmarked) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder,
                contentDescription = if (isBookmarked) tr("Remove from saved") else tr("Save post"),
                tint = if (isBookmarked) SalogPurplePrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}

package com.example.ui.components

import com.example.util.tr
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.compose.AsyncImagePainter
import coil.compose.rememberAsyncImagePainter
import com.example.data.model.Post
import com.example.ui.theme.*

/**
 * Automatically optimizes web/Unsplash asset URLs for high-DPI Android screens
 * ensuring crisp, razor-sharp rendering without artificial compression or pixelation.
 */
fun optimizeDisplayUrl(url: String, targetWidth: Int = 1080): String {
    if (url.isBlank()) return url
    if (url.contains("unsplash.com")) {
        return url
            .replace(Regex("w=\\d+"), "w=$targetWidth")
            .replace(Regex("q=\\d+"), "q=90")
            .let { if (!it.contains("auto=format")) "$it&auto=format" else it }
    }
    return url
}

/**
 * Orientation classification for intelligent media presentation.
 */
enum class MediaOrientation {
    PORTRAIT,   // Vertical (e.g. 9:16, 3:4, 4:5)
    SQUARE,     // Balanced 1:1
    LANDSCAPE   // Horizontal (e.g. 16:9, 4:3, 21:9)
}


/**
 * Intelligent Media Display for Home Feed posts.
 * Automatically detects the aspect ratio and orientation of single photos,
 * portrait/landscape/square videos, and multi-photo grids.
 */
@Composable
fun ResponsivePostMedia(
    post: Post,
    onMediaClick: (String) -> Unit
) {
    val mediaUrls = remember(post.mediaUrlsJson) {
        com.example.util.Base64ImageHelper.parseMediaUrls(post.mediaUrlsJson)
    }

    if (mediaUrls.isEmpty()) return

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
    ) {
        when {
            // 1. Video Player Container with Automatic Aspect Ratio & Orientation Detection
            post.mediaType == "VIDEO" -> {
                ResponsiveVideoContainer(
                    post = post,
                    videoUrl = mediaUrls.first(),
                    onVideoClick = onMediaClick
                )
            }

            // 2. Multi-photo collages & grids
            mediaUrls.size == 2 -> {
                TwoPhotoCollage(
                    mediaUrls = mediaUrls,
                    onImageClick = onMediaClick
                )
            }

            mediaUrls.size == 3 -> {
                ThreePhotoCollage(
                    mediaUrls = mediaUrls,
                    onImageClick = onMediaClick
                )
            }

            mediaUrls.size >= 4 -> {
                FourPlusPhotoGrid(
                    mediaUrls = mediaUrls,
                    onImageClick = onMediaClick
                )
            }

            // 3. Single Photo with Dynamic Aspect Ratio Detection
            else -> {
                ResponsiveSinglePhoto(
                    url = mediaUrls.first(),
                    contentDescription = post.content.take(40),
                    onClick = { onMediaClick(mediaUrls.first()) }
                )
            }
        }
    }
}

/**
 * Responsive Video Container that detects Portrait, Square, and Landscape orientations.
 * - Portrait videos: tall, balanced container (height capped at ~440dp to prevent taking over feed).
 * - Landscape videos: wide widescreen container (16:9 or similar).
 * - Square videos: balanced 1:1 container.
 * - Features clear play/pause controls, silent autoplay simulation, volume toggle, and social overlays.
 */
@Composable
fun ResponsiveVideoContainer(
    post: Post,
    videoUrl: String,
    onVideoClick: (String) -> Unit
) {
    var detectedRatio by remember(videoUrl) {
        // Initial heuristic based on URL hints or content
        val initialRatio = when {
            videoUrl.contains("portrait", ignoreCase = true) ||
            videoUrl.contains("vertical", ignoreCase = true) ||
            videoUrl.contains("short", ignoreCase = true) ||
            post.content.contains("#shorts", ignoreCase = true) ||
            post.content.contains("#reel", ignoreCase = true) -> 0.72f // Portrait
            videoUrl.contains("square", ignoreCase = true) -> 1.0f    // Square
            else -> 1.65f // Standard Landscape
        }
        mutableStateOf<Float?>(initialRatio)
    }

    var isPlaying by remember { mutableStateOf(false) }
    var isMuted by remember { mutableStateOf(true) }

    // Smooth animated playback progress
    val infiniteTransition = rememberInfiniteTransition(label = "video_playback")
    val playbackProgress by infiniteTransition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 18000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "progress"
    )

    // Orientation classification
    val ratio = detectedRatio ?: 1.6f
    val orientation = when {
        ratio < 0.85f -> MediaOrientation.PORTRAIT
        ratio in 0.85f..1.18f -> MediaOrientation.SQUARE
        else -> MediaOrientation.LANDSCAPE
    }

    // Determine container aspect ratio and height constraints
    val containerModifier = when (orientation) {
        MediaOrientation.PORTRAIT -> {
            // Tall, balanced container with max height to fit naturally without dominating screen
            Modifier
                .fillMaxWidth()
                .heightIn(max = 440.dp)
                .aspectRatio(ratio.coerceIn(0.68f, 0.82f))
        }
        MediaOrientation.SQUARE -> {
            Modifier
                .fillMaxWidth()
                .aspectRatio(1f)
        }
        MediaOrientation.LANDSCAPE -> {
            Modifier
                .fillMaxWidth()
                .aspectRatio(ratio.coerceIn(1.35f, 1.85f))
        }
    }

    Box(
        modifier = containerModifier
            .clip(RoundedCornerShape(8.dp))
            .border(1.dp, ColorTheme.border, RoundedCornerShape(8.dp))
            .background(Color(0xFF0F0F14))
            .clickable {
                isPlaying = !isPlaying
                if (isPlaying) {
                    onVideoClick(videoUrl)
                }
            }
            .testTag("video_container_${post.id}"),
        contentAlignment = Alignment.Center
    ) {
        // High-Quality Video Thumbnail / Visual Surface
        AsyncImage(
            model = optimizeDisplayUrl(videoUrl, 1080),
            contentDescription = tr("Video preview"),
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
            onSuccess = { state ->
                val size = state.painter.intrinsicSize
                if (size.width > 0 && size.height > 0) {
                    detectedRatio = size.width / size.height
                }
            }
        )

        // Semi-transparent cinematic gradient overlay (dark at top and bottom for overlay legibility)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            Color.Black.copy(alpha = 0.5f),
                            Color.Transparent,
                            Color.Black.copy(alpha = 0.85f)
                        ),
                        startY = 0f,
                        endY = Float.POSITIVE_INFINITY
                    )
                )
        )

        // Center Play / Pause Button with glassmorphic styling
        if (!isPlaying) {
            Surface(
                shape = CircleShape,
                color = Color.Black.copy(alpha = 0.55f),
                border = androidx.compose.foundation.BorderStroke(1.5.dp, Color.White.copy(alpha = 0.9f)),
                modifier = Modifier.size(54.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Default.PlayArrow,
                        contentDescription = tr("Play Video"),
                        tint = Color.White,
                        modifier = Modifier
                            .size(32.dp)
                            .padding(start = 3.dp)
                    )
                }
            }
        }

        // Top Control Badges: Orientation/Duration on Top-Right, Mute Toggle on Top-Left (48dp touch target)
        Row(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .padding(8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Volume / Mute Toggle Button with 48dp minimum touch target
            Surface(
                shape = CircleShape,
                color = Color.Black.copy(alpha = 0.65f),
                modifier = Modifier
                    .size(48.dp)
                    .clickable { isMuted = !isMuted }
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = if (isMuted) Icons.AutoMirrored.Filled.VolumeOff else Icons.AutoMirrored.Filled.VolumeUp,
                        contentDescription = if (isMuted) tr("Unmute") else tr("Mute"),
                        tint = Color.White,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }

            // HD / Orientation Tag
            Surface(
                color = Color.Black.copy(alpha = 0.7f),
                shape = RoundedCornerShape(6.dp)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(
                        imageVector = if (orientation == MediaOrientation.PORTRAIT) Icons.Default.Smartphone else Icons.Default.Videocam,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(13.dp)
                    )
                    Text(
                        text = if (isPlaying) tr("Playing") else if (orientation == MediaOrientation.PORTRAIT) tr("Vertical • HD") else tr("0:45 • HD"),
                        color = Color.White,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                }
            }
        }

        // BOTTOM OVERLAY: Creator Username, Video Caption, and Scrolling Music Track Ticker
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp)
        ) {
            // 1. Creator's Username & Verified Badge
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                Text(
                    text = "@${post.authorUsername}",
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.5.sp
                )
                if (rememberAuthorVerified(post.authorId, post.isPagePost)) Icon(
                    imageVector = Icons.Default.CheckCircle,
                    contentDescription = tr("Verified"),
                    tint = SalogCyan,
                    modifier = Modifier.size(14.dp)
                )
                Surface(
                    shape = RoundedCornerShape(4.dp),
                    color = SalogPurplePrimary.copy(alpha = 0.85f)
                ) {
                    Text(
                        text = if (orientation == MediaOrientation.PORTRAIT) tr("Reel") else tr("Video"),
                        color = Color.White,
                        fontSize = 8.5.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(2.dp))

            // 2. Video Caption
            if (post.content.isNotBlank()) {
                Text(
                    text = post.content,
                    color = Color.White.copy(alpha = 0.95f),
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    maxLines = if (orientation == MediaOrientation.PORTRAIT) 3 else 2,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(modifier = Modifier.height(3.dp))
            }

            // 3. Music Track Ticker with animated marquee
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                modifier = Modifier.fillMaxWidth(0.92f)
            ) {
                Icon(
                    imageVector = Icons.Default.MusicNote,
                    contentDescription = tr("Music Track"),
                    tint = Color.White.copy(alpha = 0.9f),
                    modifier = Modifier.size(13.dp)
                )
                Box(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .basicMarquee(iterations = Int.MAX_VALUE)
                ) {
                    Text(
                        text = tr("Original audio - @${post.authorUsername}"),
                        color = Color.White.copy(alpha = 0.9f),
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1
                    )
                }
            }
        }

        // Bottom continuous playback progress bar when playing
        if (isPlaying) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .height(2.5.dp)
                    .background(Color.White.copy(alpha = 0.3f))
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxHeight()
                        .fillMaxWidth(playbackProgress)
                        .background(SalogPurple)
                )
            }
        }
    }
}

/**
 * Responsive Single Photo container that dynamically detects its intrinsic aspect ratio.
 * Preserves the photo's natural orientation:
 * - Portrait photos: 4:5 or 3:4 bounded ratio (max 440dp)
 * - Square photos: 1:1 balanced ratio
 * - Landscape photos: 16:9 or 4:3 widescreen ratio
 */
@Composable
fun ResponsiveSinglePhoto(
    url: String,
    contentDescription: String,
    onClick: () -> Unit
) {
    var detectedRatio by remember(url) {
        val initial = when {
            url.contains("portrait", ignoreCase = true) -> 0.8f
            url.contains("square", ignoreCase = true) -> 1.0f
            else -> 1.45f
        }
        mutableStateOf<Float?>(initial)
    }

    val currentRatio = detectedRatio ?: 1.45f

    // Bounded aspect ratio to prevent distorted or infinitely tall/wide layouts
    val boundedRatio = when {
        currentRatio < 0.85f -> currentRatio.coerceIn(0.72f, 0.88f) // Natural Portrait
        currentRatio in 0.85f..1.15f -> 1.0f                          // Balanced Square
        else -> currentRatio.coerceIn(1.25f, 1.85f)                  // Natural Landscape
    }

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 440.dp)
            .aspectRatio(boundedRatio)
            .clip(RoundedCornerShape(8.dp))
            .border(1.dp, ColorTheme.border, RoundedCornerShape(8.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
            .clickable { onClick() }
    ) {
        val imageModel = remember(url) {
            com.example.util.Base64ImageHelper.resolveImageModel(url, 1080)
        }
        AsyncImage(
            model = imageModel,
            contentDescription = contentDescription,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
            onSuccess = { state ->
                val size = state.painter.intrinsicSize
                if (size.width > 0 && size.height > 0) {
                    detectedRatio = size.width / size.height
                }
            }
        )
    }
}

/**
 * 2-Photo Collage:
 * Side-by-side balanced tiles with rounded corners and consistent gap.
 */
@Composable
fun TwoPhotoCollage(
    mediaUrls: List<String>,
    onImageClick: (String) -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(16f / 10.5f),
        horizontalArrangement = Arrangement.spacedBy(3.dp)
    ) {
        mediaUrls.take(2).forEach { url ->
            val imageModel = remember(url) {
                com.example.util.Base64ImageHelper.resolveImageModel(url, 800)
            }
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(8.dp))
                    .border(1.dp, ColorTheme.border, RoundedCornerShape(8.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                    .clickable { onImageClick(url) }
            ) {
                AsyncImage(
                    model = imageModel,
                    contentDescription = tr("Photo"),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
    }
}

/**
 * 3-Photo Collage:
 * Dynamic, attractive magazine/social collage:
 * - 1 large feature photo occupying the left side (60% width)
 * - 2 stacked photos occupying the right side (40% width)
 * Never tiny, perfectly balanced.
 */
@Composable
fun ThreePhotoCollage(
    mediaUrls: List<String>,
    onImageClick: (String) -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(16f / 11f),
        horizontalArrangement = Arrangement.spacedBy(3.dp)
    ) {
        // Large Left Feature Photo
        Box(
            modifier = Modifier
                .weight(1.2f)
                .fillMaxHeight()
                .clip(RoundedCornerShape(8.dp))
                .border(1.dp, ColorTheme.border, RoundedCornerShape(8.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                .clickable { onImageClick(mediaUrls[0]) }
        ) {
            AsyncImage(
                model = com.example.util.Base64ImageHelper.resolveImageModel(mediaUrls[0], 900),
                contentDescription = tr("Feature photo"),
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        }

        // Two Stacked Photos on the Right
        Column(
            modifier = Modifier
                .weight(0.85f)
                .fillMaxHeight(),
            verticalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .border(1.dp, ColorTheme.border, RoundedCornerShape(8.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                    .clickable { onImageClick(mediaUrls[1]) }
            ) {
                AsyncImage(
                    model = com.example.util.Base64ImageHelper.resolveImageModel(mediaUrls[1], 800),
                    contentDescription = tr("Photo 2"),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .border(1.dp, ColorTheme.border, RoundedCornerShape(8.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                    .clickable { onImageClick(mediaUrls[2]) }
            ) {
                AsyncImage(
                    model = com.example.util.Base64ImageHelper.resolveImageModel(mediaUrls[2], 800),
                    contentDescription = tr("Photo 3"),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
    }
}

/**
 * 4+ Photo Grid:
 * 2x2 symmetrical grid. If more than 4 photos are present, the 4th tile shows a
 * "+N more" glassmorphic counter overlay.
 */
@Composable
fun FourPlusPhotoGrid(
    mediaUrls: List<String>,
    onImageClick: (String) -> Unit
) {
    val remainingCount = mediaUrls.size - 4

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(1f) // Clean balanced square grid
            .clip(RoundedCornerShape(8.dp))
            .border(1.dp, ColorTheme.border, RoundedCornerShape(8.dp)),
        verticalArrangement = Arrangement.spacedBy(3.dp)
    ) {
        // Top Row (Photo 1 and Photo 2)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            horizontalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { onImageClick(mediaUrls[0]) }
            ) {
                AsyncImage(
                    model = com.example.util.Base64ImageHelper.resolveImageModel(mediaUrls[0], 800),
                    contentDescription = tr("Photo 1"),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { onImageClick(mediaUrls[1]) }
            ) {
                AsyncImage(
                    model = com.example.util.Base64ImageHelper.resolveImageModel(mediaUrls[1], 800),
                    contentDescription = tr("Photo 2"),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            }
        }

        // Bottom Row (Photo 3 and Photo 4 with optional +N overlay)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            horizontalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { onImageClick(mediaUrls[2]) }
            ) {
                AsyncImage(
                    model = com.example.util.Base64ImageHelper.resolveImageModel(mediaUrls[2], 800),
                    contentDescription = tr("Photo 3"),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { onImageClick(mediaUrls[3]) }
            ) {
                AsyncImage(
                    model = com.example.util.Base64ImageHelper.resolveImageModel(mediaUrls[3], 800),
                    contentDescription = tr("Photo 4"),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )

                // "+N" Overlay if 5 or more photos
                if (remainingCount > 0) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(Color.Black.copy(alpha = 0.65f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = "+$remainingCount",
                            color = Color.White,
                            fontSize = 22.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            }
        }
    }
}


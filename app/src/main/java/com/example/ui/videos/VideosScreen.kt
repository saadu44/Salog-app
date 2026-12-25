package com.example.ui.videos

import com.example.util.tr
import com.example.util.trIn
import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.viewinterop.AndroidView
import android.view.Gravity
import android.widget.FrameLayout
import coil.compose.AsyncImage
import com.example.data.model.Post
import com.example.data.repository.SalogRepository
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.home.CommentsSheet
import com.example.ui.theme.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/** A thin shadow behind the white text, so it stays readable on bright videos without darkening the picture. */
private val videoTextShadow = TextStyle(shadow = Shadow(color = Color.Black.copy(alpha = 0.6f), offset = Offset(0f, 1.5f), blurRadius = 5f))

/** "1.2K", "3.4M" - the short form every major video app shows a view count in, instead of the raw number. */
private fun formatViewCount(n: Int): String {
    val v = n.coerceAtLeast(0)
    fun trim(x: Double): String { val s = "%.1f".format(java.util.Locale.US, x); return if (s.endsWith(".0")) s.dropLast(2) else s }
    return when {
        v < 1000 -> v.toString()
        v < 1_000_000 -> trim(v / 1000.0) + "K"
        else -> trim(v / 1_000_000.0) + "M"
    }
}

private fun isOnlineNow(context: Context): Boolean = try {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
    val caps = cm.getNetworkCapabilities(cm.activeNetwork)
    caps != null && caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
} catch (_: Throwable) { true }

/**
 * Keeps the order of the videos the person is scrolling through: new videos are only ever added at the END,
 * never above the video being watched (like TikTok). A completely new list (app reopened after a while,
 * tab changed, pull of a fresh list) starts over from the top.
 */
class StableVideoOrder {
    private var key: String? = null
    private var tick = -1
    private var serverMode = false
    private val shown = ArrayList<String>()

    private fun occKeys(items: List<ShortVideoItem>): List<Pair<String, ShortVideoItem>> {
        val count = HashMap<String, Int>()
        return items.map { val n = count.getOrDefault(it.post.id, 0); count[it.post.id] = n + 1; "${it.post.id}#$n" to it }
    }

    fun apply(items: List<ShortVideoItem>, server: Boolean, firstServerId: String?, freshTick: Int): List<ShortVideoItem> {
        if (!server) { shown.clear(); serverMode = false; key = null; return items }
        val incoming = occKeys(items)
        val map = incoming.toMap()
        if (!serverMode || key != firstServerId || tick != freshTick || shown.isEmpty()) {
            shown.clear(); shown.addAll(incoming.map { it.first })
            serverMode = true; key = firstServerId; tick = freshTick
        } else {
            shown.retainAll(map.keys)
            val have = shown.toHashSet()
            incoming.forEach { if (it.first !in have) shown.add(it.first) }
        }
        return shown.mapNotNull { map[it] }
    }
}

/** A video that lives inside a group (not in the main feed). */
class GroupVideoSource(
    val post: Post,
    val group: com.example.data.groups.GroupInfo,
    val gpost: com.example.data.groups.GroupPost,
    val myUid: String,
    val author: com.example.data.groups.GroupAuthor?
)

/** Lets any screen open a video in the Videos tab (MainApp fills in [navigate]). */
object VideoLaunch {
    var navigate: ((String) -> Unit)? = null
    var group: GroupVideoSource? = null
    var opened: Post? = null          // the video tapped in Home
    /** A shared video link that was tapped (salog://video/<id>, see MainActivity): MainApp opens it once the person is signed in. */
    val pendingLink = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)
    /** The same for a shared post that is not a video (salog://post/<id>): MainApp opens the post itself. */
    val pendingPostLink = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)
}

/** "1:05" - a place in a video. */
private fun formatVideoTime(ms: Long): String { val s = (ms / 1000).coerceAtLeast(0); return "${s / 60}:${(s % 60).toString().padStart(2, '0')}" }

/** Remembers the list and the video being watched while the person visits other tabs, so coming back shows the same video. */
object VideoSession {
    val order = StableVideoOrder()
    var freshTick = 0
    var leftAt = 0L
    var tab = "For You"
    var currentId: String? = null
    /** Sound off, chosen with the button on a video: stays off for the next videos too, until turned on again. */
    var muted by mutableStateOf(false)
    const val KEEP_MS = 3 * 60_000L
    fun canResume(): Boolean = leftAt > 0L && currentId != null && System.currentTimeMillis() - leftAt < KEEP_MS
}

data class ShortVideoItem(
    val post: Post,
    val videoUrl: String,
    val musicTitle: String = "Original audio",
    val tagList: List<String> = emptyList()
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VideosScreen(
    repository: SalogRepository,
    initialPostId: String? = null,
    onInitialPostShown: () -> Unit = {},
    onNavigateToCreateVideo: () -> Unit = {},
    onNavigateToProfile: (String) -> Unit = {},
    onNavigateToPage: (String) -> Unit = {},
    onProductClick: (String) -> Unit = {}
) {
    val coroutineScope = rememberCoroutineScope()
    // A video's "buy" button only for a listing buyers may see (see SalogRepository.forBuyers).
    val allProducts by repository.productsForBuyers.collectAsState(initial = emptyList())
    LaunchedEffect(Unit) { repository.refreshMarketOrder(force = false) }
    val allPosts by repository.allPosts.collectAsState(initial = emptyList())
    val snackbarHostState = remember { SnackbarHostState() }

    val resumeSession = remember { VideoSession.canResume() && initialPostId == null && repository.videoFeedIds.value.isNotEmpty() }
    var selectedTab by remember { mutableStateOf(if (resumeSession) VideoSession.tab else "For You") } // "Following" | "For You"
    var resumeSkip by remember { mutableStateOf(resumeSession) }
    var pendingResumeId by remember { mutableStateOf(if (resumeSession) VideoSession.currentId else null) }
    var activeCommentPostId by remember { mutableStateOf<String?>(null) }

    // The server chooses and orders the videos for this person; the phone downloads the ones it is missing.
    val context = LocalContext.current
    val serverIds by repository.videoFeedIds.collectAsState()
    val followedIds by repository.followedIds.collectAsState()
    val serverPosts by remember(serverIds) { repository.postsByIds(serverIds) }.collectAsState(initial = emptyList())
    var loadedFor by remember { mutableStateOf<String?>(null) }
    val loadedOnce = loadedFor == selectedTab
    var lastTab by remember { mutableStateOf(selectedTab) }
    val stableOrder = VideoSession.order
    // The video that was tapped (in Home or in a group) stays first in the list for this visit
    // Known from the very first frame (the post is handed over by the screen that was tapped), so nothing else flashes first.
    var pinnedFirst by remember {
        mutableStateOf<Post?>(initialPostId?.let { id ->
            VideoLaunch.group?.post?.takeIf { it.id == id } ?: VideoLaunch.opened?.takeIf { it.id == id }
                ?: allPosts.firstOrNull { it.id == id && it.mediaType.equals("VIDEO", ignoreCase = true) }
        })
    }
    val currentUser by repository.currentUser.collectAsState(initial = null)
    val currentUserId = com.example.util.OwnershipUtils.resolveCurrentUid(currentUser)
    // A page's own video posts carry that Page's id as authorId, never the real poster's - without
    // this, isPostOwner() below can never recognize the page's own owner/admin/editor here, so the
    // Delete option silently vanished for the page's own video whenever it was watched here.
    val managedPageIds by produceState(emptySet<String>(), currentUserId) {
        value = if (currentUserId.isBlank()) emptySet()
            else try { com.example.data.pages.PageService.managedPageIds(currentUserId).toSet() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { emptySet() }
    }
    var hiddenIds by rememberSaveable { mutableStateOf<List<String>>(emptyList()) }      // videos hidden / reported / deleted this visit
    var confirmAction by remember { mutableStateOf<Pair<String, Post>?>(null) }          // "delete" | "block" waiting for a yes
    var groupLikeState by remember { mutableStateOf<Map<String, Pair<Boolean, Int>>>(emptyMap()) }
    var groupCommentsFor by remember { mutableStateOf<GroupVideoSource?>(null) }
    val groupBlocked by com.example.data.groups.BlockList.ids.collectAsState()
    var freshTick by remember { mutableIntStateOf(VideoSession.freshTick) }      // +1 each time a brand-new list has been loaded
    var refreshTick by remember { mutableIntStateOf(0) }    // +1 when the app comes back after a while: ask for a fresh list

    // Back in the app after being away for a few minutes: bring new videos the person has not watched yet
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        var stoppedAt = 0L
        val obs = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) stoppedAt = System.currentTimeMillis()
            if (event == androidx.lifecycle.Lifecycle.Event.ON_START && stoppedAt > 0L &&
                System.currentTimeMillis() - stoppedAt > 3 * 60_000L) { refreshTick++ }
        }
        lifecycleOwner.lifecycle.addObserver(obs)
        onDispose { lifecycleOwner.lifecycle.removeObserver(obs) }
    }

    // First open and every tab change: a fresh list from the server (Following = only the people I follow).
    LaunchedEffect(selectedTab, refreshTick) {
        if (resumeSkip && refreshTick == 0) {
            // Came back within a few minutes: keep the same list and the same video (no reshuffling in front of the person)
            resumeSkip = false; loadedFor = selectedTab; return@LaunchedEffect
        }
        resumeSkip = false
        loadedFor = null
        if (lastTab != selectedTab) { repository.clearVideoFeed(); lastTab = selectedTab }   // never show the other tab's list while this one loads
        // Switching tabs right when "near the end of the list" (further below) is also asking the server for
        // more can lose that race: the phone only lets one video-list request run at a time, so this call is
        // then silently skipped while the other tab's request is still in flight - which would otherwise leave
        // this tab stuck showing "no videos", forever, even though it was never actually asked. Try a few more
        // times, a moment apart, before accepting that the list really is empty.
        var attempt = 0
        var gotVideos = false
        while (!gotVideos && attempt < 4) {
            gotVideos = repository.refreshServerVideos(
                seen = VideoSeenStore.snapshot(context),
                followingIds = if (selectedTab == "Following") followedIds else null,
                reset = true
            ) || repository.videoFeedIds.value.isNotEmpty()
            attempt++
            if (!gotVideos && attempt < 4) delay(400)
        }
        loadedFor = selectedTab
        freshTick++
        VideoSession.freshTick = freshTick
    }

    // Order: the server's order. Until the server answers (or when offline), fall back to the videos already on the phone.
    val shortVideos = remember(allPosts, serverPosts, serverIds, selectedTab, initialPostId, freshTick, pinnedFirst, hiddenIds, groupBlocked) {
        val byId = serverPosts.associateBy { it.id }
        val ordered = serverIds.mapNotNull { byId[it] }
        // Only real videos belong on this tab (photo posts stay in the feed)
        val localVideos = allPosts.filter { it.mediaUrlsJson.isNotEmpty() && (it.mediaType.equals("VIDEO", ignoreCase = true) || com.example.util.Base64ImageHelper.parseMediaUrls(it.mediaUrlsJson).any { u -> com.example.ui.home.isFeedVideoUrl(u) }) }
        val repoVideoPosts = when {
            ordered.isNotEmpty() -> {
                // Opened from a video in Home or in a group: that video goes first, then the server's list.
                val first = pinnedFirst ?: initialPostId?.let { id -> VideoLaunch.group?.post?.takeIf { it.id == id } ?: VideoLaunch.opened?.takeIf { it.id == id } ?: localVideos.firstOrNull { it.id == id } }
                // The server keeps sending more (and starts over when everything was seen), so nothing else is mixed in.
                listOfNotNull(first) + ordered.filter { it.id != first?.id }
            }
            selectedTab == "Following" -> emptyList()      // never fill the Following tab with other people's videos
            else -> {
                val first = pinnedFirst ?: initialPostId?.let { id -> VideoLaunch.group?.post?.takeIf { it.id == id } ?: VideoLaunch.opened?.takeIf { it.id == id } ?: localVideos.firstOrNull { it.id == id } }
                listOfNotNull(first) + localVideos.filter { it.id != first?.id }
            }
        }
        val videoItems = mutableListOf<ShortVideoItem>()

        // Append any posts from repository with VIDEO mediaType
        repoVideoPosts.forEach { post ->
            // Same rule as the post card in Home: the video is the first video link of the post (a post can have photos before it)
            val firstUrl = com.example.util.Base64ImageHelper.parseMediaUrls(post.mediaUrlsJson).firstOrNull { com.example.ui.home.isFeedVideoUrl(it) }
            if (!firstUrl.isNullOrEmpty()) {
                videoItems.add(
                    ShortVideoItem(
                        post = post,
                        videoUrl = firstUrl,
                        musicTitle = "Original audio - @${post.authorUsername}",
                        tagList = com.example.util.ContentCategoryDetector.detect(post.content).tags.take(3)
                    )
                )
            }
        }

        stableOrder.apply(videoItems, server = ordered.isNotEmpty(), firstServerId = serverIds.firstOrNull(), freshTick = freshTick)
            .filter { it.post.id !in hiddenIds && (it.post.authorId.isBlank() || it.post.authorId !in groupBlocked) }
    }

    val pagerState = rememberPagerState(pageCount = { shortVideos.size })

    // Only ONE real player exists, and only after the person has stopped on a video. While flicking quickly through many
    // videos nothing is created or downloaded for the ones passed (before, each one started a player and a download).
    var activePage by remember { mutableIntStateOf(pagerState.currentPage) }
    LaunchedEffect(pagerState) {
        snapshotFlow { pagerState.currentPage }.collectLatest { p ->
            if (p != activePage) {
                activePage = -1                 // the video that was playing stops at once
                delay(140)
                activePage = p
            }
        }
    }

    // Remember where the person is, so leaving and coming back (within a few minutes) shows the same video
    val latestVideos by rememberUpdatedState(shortVideos)
    DisposableEffect(Unit) {
        onDispose {
            VideoSession.currentId = latestVideos.getOrNull(pagerState.currentPage)?.post?.id
            VideoSession.tab = selectedTab
            VideoSession.leftAt = System.currentTimeMillis()
        }
    }
    LaunchedEffect(pendingResumeId, shortVideos.size) {
        val id = pendingResumeId ?: return@LaunchedEffect
        if (shortVideos.isEmpty()) return@LaunchedEffect
        val index = shortVideos.indexOfFirst { it.post.id == id }
        if (index >= 0) { try { pagerState.scrollToPage(index) } catch (_: Throwable) {} }
        pendingResumeId = null
    }

    // Tab changed: start from the first video of the new list
    LaunchedEffect(selectedTab) { try { pagerState.scrollToPage(0) } catch (_: Throwable) {} }
    // A brand-new list arrived (app reopened after a while): start at its first video
    LaunchedEffect(freshTick) {
        if (initialPostId == null && pagerState.currentPage != 0) { try { pagerState.scrollToPage(0) } catch (_: Throwable) {} }
    }

    // Near the end of the list: ask the server for more (new videos first, favourites again once everything was watched)
    LaunchedEffect(pagerState.currentPage, shortVideos.size) {
        if (shortVideos.isNotEmpty() && serverIds.isNotEmpty() && pagerState.currentPage >= shortVideos.size - 3) {
            repository.refreshServerVideos(
                seen = VideoSeenStore.snapshot(context),
                followingIds = if (selectedTab == "Following") followedIds else null,
                reset = false
            )
        }
    }

    // Download the beginning of the next few videos before the person swipes to them (like TikTok / Facebook)
    val preloadContext = LocalContext.current
    LaunchedEffect(pagerState.currentPage, shortVideos.size) {
        // Let the video in front of the person start first (so they do not all fight for a weak network),
        // and do nothing while they are flicking quickly through videos.
        kotlinx.coroutines.delay(250)
        val urls = (1..4).mapNotNull { shortVideos.getOrNull(pagerState.currentPage + it)?.videoUrl }
        com.example.data.media.VideoCache.preloadNext(preloadContext, urls)
        // The first picture of the next videos too, so each one already shows its picture the moment it slides in (no black flash).
        for (u in urls.take(3)) com.example.ui.components.prefetchVideoThumbnail(preloadContext, u, 1080)
    }

    // Opened from a video in the Home feed: jump straight to that video
    LaunchedEffect(initialPostId, shortVideos.size) {
        val id = initialPostId ?: return@LaunchedEffect
        val index = shortVideos.indexOfFirst { it.post.id == id }
        if (index >= 0) {
            pagerState.scrollToPage(index)
            onInitialPostShown()
        } else if (shortVideos.isNotEmpty()) {
            onInitialPostShown()          // that video is not in this list: just open the tab normally
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .testTag("videos_screen")
    ) {
        if (shortVideos.isEmpty()) {
            Text(
                text = tr(when {
                    !loadedOnce -> "Loading videos…"
                    selectedTab == "Following" && followedIds.isEmpty() -> "Follow people to see their videos here"
                    selectedTab == "Following" -> "No videos from people you follow yet"
                    else -> "No videos yet"
                }),
                color = Color.White.copy(alpha = 0.7f),
                modifier = Modifier.align(Alignment.Center)
            )
        }
        // Vertical Short-Form Video Pager
        VerticalPager(
            state = pagerState,
            modifier = Modifier.fillMaxSize(),
            beyondViewportPageCount = 1,      // the next video's picture is ready before the swipe
            // Each page belongs to ITS video: when the list changes, the picture, player and state move with the video
            // instead of staying on the page number (that mixed two videos in one place).
            key = { page ->
                val id = shortVideos.getOrNull(page)?.post?.id ?: "page"
                val before = (0 until minOf(page, shortVideos.size)).count { shortVideos[it].post.id == id }   // the list can repeat a video: keys must stay unique
                "$id#$before"
            }
        ) { page ->
            val baseItem = shortVideos[page]
            val groupSrc = VideoLaunch.group?.takeIf { it.post.id == baseItem.post.id }
            val item = groupSrc?.let { groupLikeState[baseItem.post.id] }
                ?.let { (liked, count) -> baseItem.copy(post = baseItem.post.copy(isLiked = liked, likesCount = count)) } ?: baseItem
            SingleShortVideoPlayer(
                item = item,
                isActive = activePage == page,
                product = item.post.productId.takeIf { it.isNotBlank() }?.let { pid -> allProducts.firstOrNull { it.id == pid } },
                onProductClick = {
                    allProducts.firstOrNull { it.id == item.post.productId }?.let { repository.trackProductVideoBuy(it) }
                    onProductClick(item.post.productId)
                },
                canFollow = !item.post.isPagePost && item.post.authorId.isNotBlank() && item.post.authorId !in followedIds,
                onOpenProfile = {
                    // A page's video has no person to open - same tap-through the Home feed
                    // already gives its page posts (onAuthorClick -> onNavigateToPage).
                    if (item.post.isPagePost) { if (item.post.authorId.isNotBlank()) onNavigateToPage(item.post.authorId) }
                    else if (item.post.authorId.isNotBlank()) onNavigateToProfile(item.post.authorId)
                },
                isOwner = com.example.util.OwnershipUtils.isPostOwner(item.post, currentUser, managedPageIds),
                showMore = groupSrc == null,
                onNotInterested = {
                    hiddenIds = hiddenIds + item.post.id
                    repository.recordEngagementSignal(postId = item.post.id, category = item.post.category, signalType = "NOT_INTERESTED", score = -10.0)
                    coroutineScope.launch { snackbarHostState.showSnackbar(tr("We will show you fewer videos like this")) }
                },
                onReport = {
                    coroutineScope.launch {
                        val ok = try { repository.reportPost(item.post) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { false }
                        if (ok) {
                            hiddenIds = hiddenIds + item.post.id
                            repository.recordEngagementSignal(postId = item.post.id, category = item.post.category, signalType = "REPORT", score = -20.0)
                            snackbarHostState.showSnackbar(tr("Thank you. The video was reported for review."))
                        } else snackbarHostState.showSnackbar(tr("Could not send the report. Please try again."))
                    }
                },
                onBlock = { confirmAction = "block" to item.post },
                onDelete = { confirmAction = "delete" to item.post },
                onFollowClick = {
                    coroutineScope.launch {
                        val ok = repository.toggleFollowUser(item.post.authorId, true)
                        snackbarHostState.showSnackbar(com.example.util.tr(if (ok) "You are now following @${item.post.authorUsername}" else "Could not follow, try again"))
                    }
                },
                onWatched = { ms, dur ->
                    if (groupSrc == null) repository.trackVideoWatch(item.post, ms, dur)
                    if (ms >= 2_000L) {
                        VideoSeenStore.add(context, item.post.id)   // watched: next time the server sends new ones
                        if (groupSrc == null) repository.recordVideoView(item.post.id)   // counts once per person, on the server
                    }
                },
                onLikeClick = {
                    if (groupSrc != null) {
                        val nowLiked = !item.post.isLiked
                        groupLikeState = groupLikeState + (item.post.id to (nowLiked to (item.post.likesCount + if (nowLiked) 1 else -1).coerceAtLeast(0)))
                        coroutineScope.launch {
                            try { com.example.data.groups.GroupService.toggleLike(groupSrc.group.id, groupSrc.gpost.id, groupSrc.myUid) }
                            catch (e: kotlinx.coroutines.CancellationException) { throw e }
                            catch (e: Throwable) {
                                groupLikeState = groupLikeState + (item.post.id to (item.post.isLiked to item.post.likesCount))
                                snackbarHostState.showSnackbar(tr("Could not like, try again"))
                            }
                        }
                    } else coroutineScope.launch {
                        repository.toggleLikePost(item.post)
                    }
                },
                onCommentClick = {
                    if (groupSrc != null) groupCommentsFor = groupSrc else activeCommentPostId = item.post.id
                },
                onShareClick = {
                    if (groupSrc != null) {
                        // A group's video is for the group: there is no page for it outside the app. The caption is copied, and it says so.
                        try {
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                            cm.setPrimaryClip(android.content.ClipData.newPlainText("Video", item.post.content.ifBlank { tr("Video on Salog") }))
                        } catch (_: Throwable) {}
                        coroutineScope.launch { snackbarHostState.showSnackbar(tr("Caption copied")) }
                    } else {
                        // The video's own link (GET /v/<id> on the server): it plays in a browser and opens here in the app.
                        // (Until 28 November 2026 this copied the caption only - there was nothing to send anyone.)
                        val link = "${com.example.data.network.BackendConfig.BASE_URL}/v/${item.post.id}"
                        val text = (item.post.content.trim().take(200).takeIf { it.isNotEmpty() }?.let { "$it\n\n" } ?: "") + link
                        try {
                            context.startActivity(android.content.Intent.createChooser(
                                android.content.Intent(android.content.Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(android.content.Intent.EXTRA_TEXT, text) }, tr("Share video")))
                            repository.recordEngagementSignal(postId = item.post.id, category = item.post.category, signalType = "SHARE", score = 6.0)
                        } catch (_: Throwable) {
                            coroutineScope.launch { snackbarHostState.showSnackbar(tr("Could not open sharing on this phone")) }
                        }
                    }
                }
            )
        }

        // Top Navigation Overlay: Following | For You & Camera Shortcut
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Spacer(modifier = Modifier.size(36.dp))

            // Center: Following | For You Tabs
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.clickable { selectedTab = "Following" }
                ) {
                    Text(
                        text = trIn("feed", "Following"),
                    style = videoTextShadow,
                        color = if (selectedTab == "Following") Color.White else Color.White.copy(alpha = 0.6f),
                        fontSize = 16.sp,
                        fontWeight = if (selectedTab == "Following") FontWeight.Bold else FontWeight.Medium
                    )
                    if (selectedTab == "Following") {
                        Box(
                            modifier = Modifier
                                .padding(top = 4.dp)
                                .size(width = 24.dp, height = 2.5.dp)
                                .clip(CircleShape)
                                .background(Color.White)
                        )
                    }
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.clickable { selectedTab = "For You" }
                ) {
                    Text(
                        text = tr("For You"),
                    style = videoTextShadow,
                        color = if (selectedTab == "For You") Color.White else Color.White.copy(alpha = 0.6f),
                        fontSize = 16.sp,
                        fontWeight = if (selectedTab == "For You") FontWeight.Bold else FontWeight.Medium
                    )
                    if (selectedTab == "For You") {
                        Box(
                            modifier = Modifier
                                .padding(top = 4.dp)
                                .size(width = 24.dp, height = 2.5.dp)
                                .clip(CircleShape)
                                .background(SalogPurple)
                        )
                    }
                }
            }

            // Create Video / Camera Icon on right
            IconButton(
                onClick = onNavigateToCreateVideo,
                modifier = Modifier
                    .size(36.dp)
                    .background(Color.Black.copy(alpha = 0.4f), CircleShape)
                    .testTag("btn_create_short_video")
            ) {
                Icon(
                    imageVector = Icons.Default.Videocam,
                    contentDescription = tr("Create Video"),
                    tint = Color.White,
                    modifier = Modifier.size(20.dp)
                )
            }
        }

        // Feedback Snackbar Host
        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 76.dp)
        )
    }

    confirmAction?.let { (kind, post) ->
        AlertDialog(
            onDismissRequest = { confirmAction = null },
            title = { Text(if (kind == "delete") tr("Delete this video?") else tr("Block @${post.authorUsername}?")) },
            text = { Text(if (kind == "delete") tr("It will be removed for everyone. This cannot be undone.") else tr("You will no longer see videos from this person.")) },
            confirmButton = {
                TextButton(onClick = {
                    confirmAction = null
                    coroutineScope.launch {
                        if (kind == "delete") {
                            val ok = try { repository.deletePost(post.id) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { false }
                            if (ok) { hiddenIds = hiddenIds + post.id; snackbarHostState.showSnackbar(tr("Video deleted")) }
                            else snackbarHostState.showSnackbar(tr("Could not delete the video. Try again."))
                        } else {
                            try {
                                com.example.data.groups.BlockList.block(com.example.util.OwnershipUtils.resolveCurrentUid(currentUser), post.authorId)
                                snackbarHostState.showSnackbar(tr("Blocked. Their videos are hidden."))
                            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                            catch (_: Throwable) { snackbarHostState.showSnackbar(tr("Could not block. Check your connection.")) }
                        }
                    }
                }) { Text(if (kind == "delete") tr("Delete") else tr("Block"), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { confirmAction = null }) { Text(tr("Cancel")) } }
        )
    }

    groupCommentsFor?.let { g ->
        com.example.ui.groupspages.GroupCommentsDialog(
            group = g.group, post = g.gpost, myUid = g.myUid, author = g.author,
            // Same fix already applied to GroupDetailScreen's own Home-feed comments dialog: a
            // hard-coded false here meant a real group admin lost the ability to remove a bad
            // comment whenever they opened it from a video (instead of from inside the group).
            canWrite = true, isAdmin = g.group.isAdmin(g.myUid), blocked = groupBlocked,
            onDismiss = { groupCommentsFor = null }
        )
    }

    // Active Comments Sheet
    activeCommentPostId?.let { postId ->
        CommentsSheet(
            postId = postId,
            repository = repository,
            onDismiss = { activeCommentPostId = null }
        )
    }

}

/**
 * Individual Fullscreen Short-Video Card with gesture controls and overlays.
 */
@Composable
fun SingleShortVideoPlayer(
    item: ShortVideoItem,
    isActive: Boolean,
    canFollow: Boolean = false,
    product: com.example.data.model.Product? = null,
    onProductClick: () -> Unit = {},
    onFollowClick: () -> Unit = {},
    onOpenProfile: () -> Unit = {},
    isOwner: Boolean = false,
    showMore: Boolean = false,
    onNotInterested: () -> Unit = {},
    onReport: () -> Unit = {},
    onBlock: () -> Unit = {},
    onDelete: () -> Unit = {},
    onWatched: (watchedMs: Long, durationMs: Long) -> Unit = { _, _ -> },
    onLikeClick: () -> Unit,
    onCommentClick: () -> Unit,
    onShareClick: () -> Unit
) {
    var isPlaying by remember { mutableStateOf(true) }
    var buffering by remember { mutableStateOf(false) }

    // How long this video was really playing in front of the viewer: the strongest sign of interest.
    var watchedMs by remember { mutableStateOf(0L) }
    var durationMs by remember { mutableStateOf(0L) }
    val latestOnWatched by rememberUpdatedState(onWatched)
    // pointerInput(Unit) below starts its gesture-reading coroutine once and never restarts it (the
    // key never changes), so a value it closes over directly would stay frozen at whatever it was
    // the first time this video was shown. That breaks the double-tap-to-like guard specifically:
    // after the first double-tap likes the video, a second double-tap on the SAME video would still
    // see the pre-like "not liked yet" state and call onLikeClick() again, silently unliking it.
    // rememberUpdatedState (same fix already used above for onWatched) keeps both reads current.
    val latestItem by rememberUpdatedState(item)
    val latestOnLikeClick by rememberUpdatedState(onLikeClick)
    LaunchedEffect(isActive, isPlaying, buffering) {
        if (isActive && isPlaying && !buffering) {          // time spent waiting for data is not "watching"
            val start = android.os.SystemClock.elapsedRealtime()
            try { kotlinx.coroutines.awaitCancellation() } finally { watchedMs += android.os.SystemClock.elapsedRealtime() - start }
        }
    }
    LaunchedEffect(isActive) {
        if (!isActive && watchedMs > 0L) { latestOnWatched(watchedMs, durationMs); watchedMs = 0L }
    }
    DisposableEffect(Unit) {
        onDispose { if (watchedMs > 0L) { latestOnWatched(watchedMs, durationMs); watchedMs = 0L } }
    }
    val isMuted = VideoSession.muted
    var captionOpen by remember { mutableStateOf(false) }
    // Dragging along the bottom line moves through the video: where the finger is (0..1) while it is
    // down, and each finished drag as a new request for the player (seekTick counts them).
    var dragTo by remember { mutableStateOf<Float?>(null) }
    var seekFraction by remember { mutableStateOf(0f) }
    var seekTick by remember { mutableStateOf(0) }
    var showHeartAnimation by remember { mutableStateOf(false) }

    // Real playback position, reported by the player
    var playbackProgress by remember { mutableStateOf(0f) }
    var failed by remember { mutableStateOf(false) }
    var retryTick by remember { mutableStateOf(0) }
    val infiniteTransition = rememberInfiniteTransition(label = "disc_spin")

    // Disc rotation animation
    val discRotation by infiniteTransition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 6000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "disc"
    )

    val hapticFeedback = LocalHapticFeedback.current
    val context = LocalContext.current

    // Subtle tactile haptic trigger for double-tap video like
    val triggerLikeHaptics = remember(hapticFeedback, context) {
        {
            hapticFeedback.performHapticFeedback(HapticFeedbackType.LongPress)
            try {
                val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val vibratorManager = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                    vibratorManager?.defaultVibrator
                } else {
                    @Suppress("DEPRECATION")
                    context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator?.vibrate(
                        VibrationEffect.createOneShot(35, VibrationEffect.DEFAULT_AMPLITUDE)
                    )
                } else {
                    @Suppress("DEPRECATION")
                    vibrator?.vibrate(35)
                }
            } catch (_: Exception) {
                // Gracefully handled by Compose haptic feedback
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .pointerInput(Unit) {
                detectTapGestures(
                    onDoubleTap = {
                        triggerLikeHaptics()
                        if (!latestItem.post.isLiked) {
                            latestOnLikeClick()
                        }
                        showHeartAnimation = true
                    },
                    onTap = {
                        isPlaying = !isPlaying
                    }
                )
            }
    ) {
        // 1. Video surface: the first frame is shown at once, the real video plays on top while this page is active
        val poster = com.example.ui.components.rememberVideoThumbnail(item.videoUrl, 1080)
        // Real shape of the video: from the address (?r=) for new videos, else from the first frame.
        val urlRatio = remember(item.videoUrl) {
            Regex("[?&]r=([0-9]+\\.?[0-9]*)").find(item.videoUrl)?.groupValues?.get(1)?.toFloatOrNull()?.takeIf { it > 0.1f && it < 10f }
        }
        val videoRatio = urlRatio ?: poster?.let { if (it.height > 0) it.width.toFloat() / it.height else null }
        // Phone-shaped (tall) videos fill the whole screen, top to bottom, like TikTok. Wide or squarish videos are shown whole, centered.
        val fillScreen = videoRatio != null && videoRatio < 0.7f
        if (poster != null) {
            if (!fillScreen) {
                // Soft blurred copy of the video behind it instead of empty black bars
                androidx.compose.foundation.Image(
                    bitmap = poster.asImageBitmap(),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    alpha = 0.35f,
                    modifier = Modifier.fillMaxSize().blur(40.dp)
                )
            }
            androidx.compose.foundation.Image(
                bitmap = poster.asImageBitmap(),
                contentDescription = tr("Short video"),
                contentScale = if (fillScreen) ContentScale.Crop else ContentScale.Fit,   // same fit as the player, so nothing jumps when playback starts
                modifier = Modifier.fillMaxSize()
            )
        }
        if (isActive) {
            ShortVideoSurface(url = item.videoUrl, playing = isPlaying, muted = isMuted, fillScreen = fillScreen, retryTick = retryTick, seekTick = seekTick, seekFraction = seekFraction, onDuration = { durationMs = it },
                onProgress = { playbackProgress = it }, onBuffering = { buffering = it }, onFailed = { failed = it }, modifier = Modifier.fillMaxSize())
        }

        // No dark shading over the video: it is shown in its own full brightness (text gets a thin shadow instead)

        // Waiting for data / broken video
        if (isActive && failed) {
            Column(
                modifier = Modifier.align(Alignment.Center).clip(RoundedCornerShape(16.dp)).background(Color.Black.copy(alpha = 0.6f)).clickable { failed = false; retryTick++ }.padding(horizontal = 20.dp, vertical = 14.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                val noNet = remember(failed, retryTick) { !isOnlineNow(context) }
                Text(if (noNet) tr("No internet connection") else tr("Can't play this video"), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                Text(if (noNet) tr("Check your network, then tap to try again") else tr("Tap to try again, or swipe up"), color = Color.White.copy(alpha = 0.8f), fontSize = 12.sp)
            }
        }
        // No spinning wheel while a video starts: the first picture of the video stays on screen instead (like TikTok / Reels).

        // Paused Indicator Overlay
        if (!isPlaying) {
            Box(
                modifier = Modifier
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.6f))
                    .border(2.dp, Color.White.copy(alpha = 0.8f), CircleShape)
                    .align(Alignment.Center),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.PlayArrow,
                    contentDescription = tr("Play"),
                    tint = Color.White,
                    modifier = Modifier
                        .size(42.dp)
                        .padding(start = 3.dp)
                )
            }
        }

        // Double Tap Popping Heart Animation
        if (showHeartAnimation) {
            LaunchedEffect(showHeartAnimation) {
                delay(800)
                showHeartAnimation = false
            }
            Box(
                modifier = Modifier.align(Alignment.Center),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.Favorite,
                    contentDescription = null,
                    tint = SalogPink,
                    modifier = Modifier.size(100.dp)
                )
            }
        }

        // 3. Right-Side Social Action Column (Avatar, Like, Comment, Share, Disc)
        Column(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 12.dp, bottom = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // Creator Avatar with Follow Button
            Box(
                modifier = Modifier.size(52.dp),
                contentAlignment = Alignment.BottomCenter
            ) {
                Box(
                    modifier = Modifier
                        .size(46.dp)
                        .clip(CircleShape)
                        .border(1.5.dp, Color.White, CircleShape)
                        .clickable { onOpenProfile() }
                ) {
                    AsyncImage(
                        model = com.example.ui.components.rememberAuthorAvatar(item.post.authorId, item.post.authorAvatar, item.post.isPagePost)
                            .let { if (it.isBlank()) com.example.R.drawable.default_avatar else optimizeDisplayUrl(it, 400) },
                        contentDescription = item.post.authorName,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                }

                // Follow Plus Button
                if (canFollow) {
                    Surface(
                        shape = CircleShape,
                        color = SalogPurplePrimary,
                        modifier = Modifier
                            .size(20.dp)
                            .offset(y = 4.dp)
                            .clickable { onFollowClick() }
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = Icons.Default.Add,
                                contentDescription = tr("Follow"),
                                tint = Color.White,
                                modifier = Modifier.size(14.dp)
                            )
                        }
                    }
                }
            }

            // Like Action Button
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.clickable {
                    triggerLikeHaptics()
                    onLikeClick()
                }
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.35f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = if (item.post.isLiked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                        contentDescription = tr("Like"),
                        tint = if (item.post.isLiked) SalogPink else Color.White,
                        modifier = Modifier.size(28.dp)
                    )
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = "${item.post.likesCount}",
                    style = videoTextShadow,
                    color = Color.White,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold
                )
            }

            // Comment Action Button
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.clickable { onCommentClick() }
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.35f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Outlined.ChatBubbleOutline,
                        contentDescription = tr("Comments"),
                        tint = Color.White,
                        modifier = Modifier.size(26.dp)
                    )
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = "${item.post.commentsCount}",
                    style = videoTextShadow,
                    color = Color.White,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold
                )
            }

            // Share Action Button
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.clickable { onShareClick() }
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.35f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.Send,
                        contentDescription = tr("Share"),
                        tint = Color.White,
                        modifier = Modifier.size(24.dp)
                    )
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = tr("Share"),
                    style = videoTextShadow,
                    color = Color.White,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold
                )
            }

            if (showMore) {
                var moreOpen by remember { mutableStateOf(false) }
                Box {
                    Box(
                        modifier = Modifier.size(44.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.35f)).clickable { moreOpen = true },
                        contentAlignment = Alignment.Center
                    ) { Icon(Icons.Default.MoreVert, contentDescription = tr("More"), tint = Color.White, modifier = Modifier.size(24.dp)) }
                    DropdownMenu(expanded = moreOpen, onDismissRequest = { moreOpen = false }) {
                        if (isOwner) {
                            DropdownMenuItem(
                                text = { Text(tr("Delete video"), color = MaterialTheme.colorScheme.error) },
                                leadingIcon = { Icon(Icons.Default.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error) },
                                onClick = { moreOpen = false; onDelete() }
                            )
                        } else {
                            DropdownMenuItem(
                                text = { Text(tr("Not interested")) },
                                leadingIcon = { Icon(Icons.Default.VisibilityOff, contentDescription = null) },
                                onClick = { moreOpen = false; onNotInterested() }
                            )
                            DropdownMenuItem(
                                text = { Text(tr("Report")) },
                                leadingIcon = { Icon(Icons.Default.Flag, contentDescription = null) },
                                onClick = { moreOpen = false; onReport() }
                            )
                            DropdownMenuItem(
                                text = { Text(tr("Block this person")) },
                                leadingIcon = { Icon(Icons.Default.Block, contentDescription = null) },
                                onClick = { moreOpen = false; onBlock() }
                            )
                        }
                    }
                }
            }

            // Sound on / off (kept for the next videos too)
            Box(
                modifier = Modifier.size(44.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.35f)).clickable { VideoSession.muted = !VideoSession.muted },
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = if (isMuted) Icons.AutoMirrored.Filled.VolumeOff else Icons.AutoMirrored.Filled.VolumeUp,
                    contentDescription = if (isMuted) tr("Turn sound on") else tr("Turn sound off"),
                    tint = Color.White,
                    modifier = Modifier.size(24.dp)
                )
            }

            // Spinning Music Disc
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .clip(CircleShape)
                    .background(Color(0xFF1E1E24))
                    .border(1.dp, Color.White.copy(alpha = 0.6f), CircleShape)
                    .rotate(discRotation),
                contentAlignment = Alignment.Center
            ) {
                Box(
                    modifier = Modifier
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(SalogPurple)
                ) {
                    AsyncImage(
                        model = optimizeDisplayUrl(com.example.ui.components.rememberAuthorAvatar(item.post.authorId, item.post.authorAvatar, item.post.isPagePost), 200),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                }
            }
        }

        // 4. Bottom-Left Information Overlay (Creator name, Caption, Sound title)
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth(0.78f)
                .padding(start = 16.dp, bottom = 26.dp)
        ) {
            // Product advertised by this video: tap to open it and buy (Salog Buyer Protection applies)
            if (product != null && product.stock > 0) {
                val img = remember(product.imageUrlsJson) { com.example.util.Base64ImageHelper.parseMediaUrls(product.imageUrlsJson).firstOrNull() }
                Row(
                    modifier = Modifier
                        .padding(bottom = 10.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color.Black.copy(alpha = 0.55f))
                        .clickable { onProductClick() }
                        .padding(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    if (img != null) AsyncImage(
                        model = com.example.util.Base64ImageHelper.resolveImageModel(img, 200),
                        contentDescription = product.title,
                        contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                        modifier = Modifier.size(46.dp).clip(RoundedCornerShape(10.dp))
                    )
                    Column(modifier = Modifier.weight(1f, fill = false)) {
                        Text(product.title, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(com.example.util.CurrencyUtils.formatNgn(product.priceNgn), color = Color.White.copy(alpha = 0.9f), fontSize = 12.sp)
                    }
                    Box(
                        modifier = Modifier.clip(RoundedCornerShape(20.dp)).background(Color.White).padding(horizontal = 14.dp, vertical = 7.dp),
                        contentAlignment = Alignment.Center
                    ) { Text(tr("Buy"), color = Color.Black, fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                }
            }

            // Author Username & Verified Tag
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text(
                    text = "@${item.post.authorUsername}",
                    style = videoTextShadow,
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.5.sp,
                    modifier = Modifier.clickable { onOpenProfile() }
                )
                if (com.example.ui.components.rememberAuthorVerified(item.post.authorId, item.post.isPagePost)) Icon(
                    imageVector = Icons.Default.CheckCircle,
                    contentDescription = tr("Verified"),
                    tint = SalogCyan,
                    modifier = Modifier.size(15.dp)
                )

            }

            if (item.post.viewsCount > 0) {
                Spacer(modifier = Modifier.height(4.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Icon(
                        imageVector = Icons.Default.Visibility,
                        contentDescription = null,
                        tint = Color.White.copy(alpha = 0.85f),
                        modifier = Modifier.size(13.dp)
                    )
                    Text(
                        text = tr("${formatViewCount(item.post.viewsCount)} views"),
                        style = videoTextShadow,
                        color = Color.White.copy(alpha = 0.85f),
                        fontSize = 12.5.sp
                    )
                }
            }

            Spacer(modifier = Modifier.height(6.dp))

            // Caption / Description
            Text(
                text = item.post.content,
                    style = videoTextShadow,
                color = Color.White.copy(alpha = 0.95f),
                fontSize = 13.5.sp,
                lineHeight = 18.sp,
                // a long caption opens with a tap (it was cut at 3 lines with no way to read the rest)
                maxLines = if (captionOpen) 14 else 3,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.clickable { captionOpen = !captionOpen }
            )

            if (item.tagList.isNotEmpty()) {
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = item.tagList.joinToString(" ") { "#$it" },
                    style = videoTextShadow,
                    color = SalogCyan,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Music track ticker with animated marquee
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth(0.92f)
            ) {
                Icon(
                    imageVector = Icons.Default.MusicNote,
                    contentDescription = tr("Sound"),
                    tint = Color.White.copy(alpha = 0.9f),
                    modifier = Modifier.size(14.dp)
                )
                Box(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .basicMarquee(iterations = Int.MAX_VALUE)
                ) {
                    Text(
                        text = tr(item.musicTitle),
                    style = videoTextShadow,
                        color = Color.White.copy(alpha = 0.9f),
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1
                    )
                }
            }
        }

        // 5. Bottom playback line. Dragging a finger along it moves through the video (it only showed
        // the place before, and a long video could not be moved through at all).
        dragTo?.let { f ->
            if (durationMs > 0L) Text(
                text = "${formatVideoTime((f * durationMs).toLong())} / ${formatVideoTime(durationMs)}",
                style = videoTextShadow, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 18.sp,
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 34.dp)
            )
        }
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .height(22.dp)                       // a finger's worth to touch; the line itself stays thin
                .pointerInput(Unit) {
                    detectHorizontalDragGestures(
                        onDragStart = { o -> dragTo = (o.x / size.width).coerceIn(0f, 1f) },
                        onDragEnd = { dragTo?.let { seekFraction = it; seekTick++; playbackProgress = it }; dragTo = null },
                        onDragCancel = { dragTo = null },
                        onHorizontalDrag = { change, _ -> change.consume(); dragTo = (change.position.x / size.width).coerceIn(0f, 1f) }
                    )
                },
            contentAlignment = Alignment.BottomStart
        ) {
            Box(modifier = Modifier.fillMaxWidth().height(if (dragTo != null) 5.dp else 2.5.dp).background(Color.White.copy(alpha = 0.25f))) {
                Box(
                    modifier = Modifier
                        .fillMaxHeight()
                        .fillMaxWidth(dragTo ?: playbackProgress)
                        .background(SalogPurple)
                )
            }
        }
    }
}


/** Plays the real video (looping). Only the visible page creates one, so the phone never holds many players. */
@Composable
private fun ShortVideoSurface(url: String, playing: Boolean, muted: Boolean, fillScreen: Boolean = false, retryTick: Int = 0, seekTick: Int = 0, seekFraction: Float = 0f, onDuration: (Long) -> Unit = {}, onProgress: (Float) -> Unit = {}, onBuffering: (Boolean) -> Unit = {}, onFailed: (Boolean) -> Unit = {}, modifier: Modifier = Modifier) {
    val lastRetry = remember(url) { intArrayOf(retryTick) }
    val lastSeek = remember(url) { intArrayOf(seekTick) }
    androidx.compose.runtime.key(url) { AndroidView(
        factory = { ctx ->
            com.example.ui.components.CachedVideoView(ctx).also {
                it.fillScreen = fillScreen
                it.onDurationKnown = onDuration
                it.onProgress = onProgress
                it.onBuffering = onBuffering
                it.onFailed = onFailed
                it.load(url, playing, muted)
            }
        },
        update = { v ->
            v.fillScreen = fillScreen
            if (lastRetry[0] != retryTick) { lastRetry[0] = retryTick; v.retry() }
            if (lastSeek[0] != seekTick) { lastSeek[0] = seekTick; v.seekToFraction(seekFraction) }
            v.setPlaying(playing)
            v.setMuted(muted)
        },
        onRelease = { v -> v.release() },
        modifier = modifier
    ) }
}

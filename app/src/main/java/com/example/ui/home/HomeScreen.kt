package com.example.ui.home

import com.example.ui.components.rememberNavBarSafeBottom
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.util.Base64
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.animation.*
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.Spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import com.example.util.ContentCategoryDetector
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.zIndex
import coil.compose.AsyncImage
import com.example.data.model.LiveStream
import com.example.data.model.Post
import com.example.data.model.Product
import com.example.data.model.User
import com.example.data.repository.SalogRepository
import com.example.ui.components.*
import com.example.ui.discovery.CommunityHubSheet
import com.example.ui.discovery.DiscoverUsersSheet
import com.example.ui.theme.*
import com.example.util.HomeFeedState
import com.example.util.OwnershipUtils
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import java.nio.ByteBuffer

// How many fixed, always-present item(key = ...) slots the main feed's LazyColumn renders before the
// items(feedEntries, ...) block: "announcement_banner", "feed_filter_tabs", "browse_hub_row",
// "trending_topics", "quick_post_composer", "marketplace_feed_highlight" - each contributes exactly
// one slot regardless of whether its own content collapses to nothing, so this stays correct across
// tabs. Used only to convert a position within feedEntries into a real LazyColumn index when snapping
// back to a remembered scroll anchor (see anchorKey below); keep this in sync with that item(...) list.
private const val FEED_ITEMS_PREFIX_COUNT = 6
// the keys of the feed's rows that are not posts (see the LazyColumn below)
private val NOT_POST_KEYS = setOf("announcement_banner", "feed_filter_tabs", "browse_hub_row", "trending_topics", "quick_post_composer", "marketplace_feed_highlight", "empty_feed_view", "feed_end_card", "feed_pagination_loader")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    repository: SalogRepository,
    onNavigateToPage: (String) -> Unit,
    onNavigateToMarketplace: () -> Unit,
    onNavigateToCreatePost: () -> Unit = {},
    onNavigateToPostDetail: ((String) -> Unit)? = null,
    onNavigateToChat: ((String) -> Unit)? = null,
    onNavigateToProfile: ((String) -> Unit)? = null,
    onNavigateToVideos: ((String) -> Unit)? = null,
    onNavigateToGroup: ((String) -> Unit)? = null,
    onNavigateToProduct: ((String) -> Unit)? = null
) {
    val coroutineScope = rememberCoroutineScope()
    val allPosts by repository.allPosts.collectAsState(initial = emptyList())
    val currentUser by repository.currentUser.collectAsState(initial = null)
    val isPaginating by repository.isPaginating.collectAsState()
    val groups by repository.allGroups.collectAsState(initial = emptyList())
    val followedIds by repository.followedIds.collectAsState()
    val homeConfig by repository.homeConfig.collectAsState()
    // Starts from the last known shop items, so the "From real sellers" strip is there from the first frame and does not push posts down later.
    // Without the listings of sellers who may not sell, once the server's marketplace list is known.
    val marketplaceProducts by repository.productsForBuyers.collectAsState(initial = HomeShopMemory.products)
    LaunchedEffect(Unit) { repository.refreshMarketOrder(force = false) }
    LaunchedEffect(marketplaceProducts) { if (marketplaceProducts.isNotEmpty()) HomeShopMemory.products = marketplaceProducts }

    var isRefreshing by remember { mutableStateOf(false) }
    val snackbarHostState = remember { SnackbarHostState() }

    // A trending topic opens as one extra tab at the end ("#football"); tapping any normal tab leaves it.
    var openTopic by remember { mutableStateOf<com.example.data.model.TrendingTopic?>(null) }
    val tabs = remember(openTopic) { listOf("For You", "Following", "Groups", "Pages", "Popular", "Saved") + listOfNotNull(openTopic?.tabName) }
    var selectedTab by rememberSaveable { mutableStateOf("For You") }
    val trendingTopics by repository.trending.collectAsState()
    LaunchedEffect(Unit) { repository.refreshTrending() }
    // Which tab's own list is being asked for from the server right now, and which one could not be
    // had. While a tab is being asked for it shows placeholder cards, not "nothing here yet" (which it
    // showed at once, and replaced with posts a moment later); one that failed says so and offers to
    // try again, instead of calling itself empty. See HomeFeedState.
    var loadingTab by remember { mutableStateOf<String?>(null) }
    var failedTab by remember { mutableStateOf<String?>(null) }
    var tabRetry by remember { mutableStateOf(0) }
    suspend fun loadTab(name: String, load: suspend () -> Boolean) {
        loadingTab = name
        if (failedTab == name) failedTab = null
        try {
            val ok = try { load() } catch (e: CancellationException) { throw e } catch (_: Throwable) { false }
            failedTab = if (ok) null else name
        } finally { if (loadingTab == name) loadingTab = null }
    }
    LaunchedEffect(openTopic, tabRetry) { openTopic?.let { topic -> loadTab(topic.tabName) { repository.loadServerTopic(topic) } } }
    // After the app was closed and reopened the extra "#topic" tab no longer exists: go back to For You
    LaunchedEffect(selectedTab, openTopic) { if (selectedTab.startsWith("#") && openTopic == null) selectedTab = "For You" }

    var fullscreenMediaUrl by remember { mutableStateOf<String?>(null) }
    var fullscreenVideoUrl by remember { mutableStateOf<String?>(null) }
    var activeCommentPostId by remember { mutableStateOf<String?>(null) }
    var activeLikersPostId by remember { mutableStateOf<String?>(null) }
    var postToEdit by remember { mutableStateOf<Post?>(null) }
    var postToDelete by remember { mutableStateOf<Post?>(null) }
    val context = LocalContext.current
    // Hidden / reported posts stay hidden also after the app is closed and opened again, and also
    // when a post is hidden/reported from its own detail screen instead of from this feed's card menu
    // (see SalogRepository.hiddenPostIds).
    val hiddenPostIds by repository.hiddenPostIds.collectAsState()
    val blockedPeople by com.example.data.groups.BlockList.ids.collectAsState()
    var blockTarget by remember { mutableStateOf<Post?>(null) }

    var showDiscoverUsersSheet by remember { mutableStateOf(false) }
    var showCommunityHubSheet by remember { mutableStateOf(false) }
    var communityHubInitialTab by remember { mutableStateOf("Groups") }

    val user = currentUser ?: User()

    val userInterests by repository.userInterestsFlow.collectAsState()
    val feedListState = rememberLazyListState()
    val feedContext = androidx.compose.ui.platform.LocalContext.current.applicationContext

    // Remembers exactly which post (by its LazyColumn key) was at the top of the screen, and how many
    // pixels into it, at the moment this screen is left - so coming back (there is no NavHost here, see
    // MainApp's SaveableStateProvider("home"); this happens on every trip to view a post's comments,
    // since that opens its own screen) can put that SAME post back under the person's thumb even if
    // posts were inserted above it while they were away. LazyListState's own saved (index, offset)
    // cannot do this alone: an insertion shifts every index below it, and a plain (index, offset) has
    // no memory of WHICH post that index used to mean - only a remembered identity (the key) does.
    var anchorKey by rememberSaveable { mutableStateOf("") }
    var anchorOffset by rememberSaveable { mutableStateOf(0) }
    DisposableEffect(Unit) {
        onDispose {
            feedListState.layoutInfo.visibleItemsInfo.firstOrNull()?.let { info ->
                (info.key as? String)?.let { anchorKey = it }
                anchorOffset = feedListState.firstVisibleItemScrollOffset
            }
        }
    }

    val joinedGroupIds = remember(groups) { groups.filter { it.isJoined }.map { it.id }.toSet() }

    // Stable ordered list of post IDs: decoupled from live micro-mutations (likes, tips, comments)
    // to prevent feed jumping/re-sorting while user is viewing or scrolling. rememberSaveable (not
    // plain remember) because MainApp wraps this whole screen in a SaveableStateProvider: opening a
    // post's comments navigates to its own screen and back, and without saving this, that return used
    // to look exactly like a brand new launch and rebuild the list (see effect 1 below) from scratch.
    var rankedPostIds by rememberSaveable(stateSaver = listSaver<List<String>, String>(save = { it }, restore = { it })) { mutableStateOf<List<String>>(emptyList()) }
    // True only until effect 1 (below) has run once for THIS composition of HomeScreen. Returning from
    // another screen recomposes this whole function fresh, which otherwise looks identical to a cold
    // start to that effect; this flag lets it tell "just restored, nothing to do" apart from a real
    // first-ever launch, without affecting a genuine tab switch or pull-to-refresh (both already false
    // by the time they happen, since this only guards that very first run).
    var isFirstRankingRunThisMount by remember { mutableStateOf(true) }
    // Bumped whenever the feed should be re-shuffled (app re-opened after a break, fresh posts arrived at launch)
    var rankSeed by remember { mutableStateOf(0) }
    var leftAtMillis by remember { mutableStateOf(0L) }

    // Following / Popular / Pages: the server looks through the latest posts of everyone, not only what this phone has loaded.
    val tabFeedIds by repository.tabFeedIds.collectAsState()
    val savedPostIds by repository.savedIds.collectAsState()
    LaunchedEffect(Unit) { repository.loadSavedIds(); repository.purgeDeletedPosts() }
    val tabPosts by remember(tabFeedIds[selectedTab]) { repository.postsByIds(tabFeedIds[selectedTab].orEmpty()) }.collectAsState(initial = emptyList())
    LaunchedEffect(selectedTab, followedIds, tabRetry) {
        if (selectedTab == "Following" || selectedTab == "Popular" || selectedTab == "Pages" || selectedTab == "Saved") {
            val tab = selectedTab
            loadTab(tab) { repository.loadServerTab(tab, followedIds) }
        }
    }

    fun computeRankedIds(sourcePosts: List<Post>, tab: String): List<String> {
        val nonHidden = sourcePosts
            .filter { !hiddenPostIds.contains(it.id) }
            .distinctBy { it.id }
            .map { ContentCategoryDetector.enhancePost(it) }

        val sorted = when (tab) {
            "For You" -> {
                // Varied feed: base score + fresh random jitter each refresh + penalty for posts
                // already seen, then spread authors so the same person never appears back-to-back.
                val rnd = kotlin.random.Random(System.nanoTime())
                val seen = FeedSeenStore.snapshot(feedContext)
                val scored = nonHidden.map { post ->
                    val base = ContentCategoryDetector.calculateRecommendationScore(
                        post = post,
                        userInterests = userInterests,
                        consumedPostIds = repository.consumedPostIds,
                        authorAffinity = repository.authorAffinity
                    )
                    val serverBoost = (repository.serverFeedScores.value[post.id] ?: 0.0) * 0.6
                    val jitter = rnd.nextDouble() * 55.0
                    val seenPenalty = if (post.id in seen) 90.0 else 0.0
                    post to (base + serverBoost + jitter - seenPenalty)
                }.sortedByDescending { it.second }.map { it.first }.toMutableList()

                val result = ArrayList<Post>(scored.size)
                val recentAuthors = ArrayDeque<String>()
                while (scored.isNotEmpty()) {
                    var idx = scored.indexOfFirst { it.authorId !in recentAuthors }
                    if (idx < 0 || idx > 12) idx = 0
                    val pick = scored.removeAt(idx)
                    result.add(pick)
                    recentAuthors.addLast(pick.authorId)
                    if (recentAuthors.size > 2) recentAuthors.removeFirst()
                }
                result
            }
            "Following" -> {
                nonHidden
                    .filter { post ->
                        !OwnershipUtils.isPostOwner(post, user) &&
                            (post.authorId in followedIds || post.pageId?.let { it in followedIds } == true)
                    }
                    .sortedByDescending { it.timestamp }
            }
            "Pages" -> nonHidden.filter { it.isPagePost }.sortedByDescending { it.timestamp }
            "Groups" -> nonHidden.filter { post -> post.pageId?.let { it in joinedGroupIds } == true }.sortedByDescending { it.timestamp }
            "Popular" -> {
                // The server ranks what people liked and commented on lately; offline, fall back to the most liked posts on the phone.
                val rank = repository.tabFeedIds.value["Popular"].orEmpty().withIndex().associate { it.value to it.index }
                if (rank.isNotEmpty()) nonHidden.filter { it.id in rank }.sortedBy { rank[it.id] ?: Int.MAX_VALUE }
                else nonHidden.filter { it.likesCount > 0 }.sortedByDescending { it.likesCount }
            }
            else -> {
                // A trending topic: the server's order (best first). Nothing else is shown until the server has answered.
                val rank = repository.tabFeedIds.value[tab].orEmpty().withIndex().associate { it.value to it.index }
                nonHidden.filter { it.id in rank }.sortedBy { rank[it.id] ?: Int.MAX_VALUE }
            }
        }
        return sorted.map { it.id }
    }

    // 1. Recalculate ordering ONLY on tab switch or manual pull-to-refresh - never on a bare return from
    // another screen with nothing actually changed (see isFirstRankingRunThisMount's declaration above).
    LaunchedEffect(selectedTab, isRefreshing, rankSeed, if (selectedTab == "For You") 0 else tabPosts.size) {   // For You must not reshuffle by itself when side lists load
        val skipAsJustRestored = isFirstRankingRunThisMount && !isRefreshing && rankedPostIds.isNotEmpty()
        isFirstRankingRunThisMount = false
        if (!skipAsJustRestored && !isRefreshing && (allPosts.isNotEmpty() || tabPosts.isNotEmpty())) {
            rankedPostIds = computeRankedIds(if (selectedTab == "For You") allPosts else allPosts + tabPosts, selectedTab)
        }
    }

    // 2. Initial population or boundary insertions (new posts prepended, paginated posts appended)
    // without reshuffling currently displayed posts
    LaunchedEffect(allPosts) {
        if (rankedPostIds.isEmpty() && allPosts.isNotEmpty()) {
            rankedPostIds = computeRankedIds(allPosts, selectedTab)
        } else if (allPosts.isNotEmpty()) {
            val currentIdSet = rankedPostIds.toSet()
            val newPosts = allPosts.filter { it.id !in currentIdSet && !hiddenPostIds.contains(it.id) }
            if (newPosts.isNotEmpty()) {
                val currentPosts = allPosts.filter { it.id in currentIdSet }
                val newestTimestamp = currentPosts.maxOfOrNull { it.timestamp } ?: 0L

                val prependedPosts = newPosts.filter { it.timestamp >= newestTimestamp }.sortedByDescending { it.timestamp }
                val appendedPosts = newPosts.filter { it.timestamp < newestTimestamp }.sortedByDescending { it.timestamp }
                // My own new post shows at the top at once. Other people's new posts never push the feed: they are slipped in
                // a few posts BELOW what I am looking at, so I meet them as I keep scrolling (no button to press).
                val mine = prependedPosts.filter { it.authorId == user.id }
                // Only posts the server picked for me (or from people and pages I follow) may enter the For You feed while it is open.
                // Everything else waits: it can still appear after a refresh, where the server ranks it with all the others.
                val serverIds = repository.serverFeedScores.value.keys
                val others = if (selectedTab != "For You") emptyList() else prependedPosts.filter {
                    it.authorId != user.id && (it.id in serverIds || it.authorId in followedIds || it.pageId?.let { pg -> pg in followedIds } == true)
                }
                var list = mine.map { it.id } + rankedPostIds + appendedPosts.map { it.id }
                if (others.isNotEmpty()) {
                    val seen = try { feedListState.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String } } catch (_: Throwable) { emptyList() }
                    val lastSeenAt = seen.mapNotNull { k -> list.indexOf(k).takeIf { it >= 0 } }.maxOrNull() ?: 0
                    val at = (lastSeenAt + 4).coerceAtMost(list.size)
                    list = list.take(at) + others.map { it.id } + list.drop(at)
                }
                rankedPostIds = list
            }
        }
    }

    // 3. Map reactive allPosts by ID: updates like, comment, and tip counts live without reordering!
    val postMap = remember(allPosts, tabPosts) { if (tabPosts.isEmpty()) allPosts.associateBy { it.id } else (allPosts + tabPosts).associateBy { it.id } }

    // Instant cold-start emission: if rankedPostIds is initializing, fall back to allPosts immediately (<100ms)
    val displayedPosts = remember(rankedPostIds, allPosts, postMap, hiddenPostIds, joinedGroupIds, followedIds, user, selectedTab, blockedPeople) {
        val effectiveIds = if (rankedPostIds.isNotEmpty()) {
            rankedPostIds
        } else {
            allPosts.map { it.id }
        }
        effectiveIds.mapNotNull { id ->
            if (hiddenPostIds.contains(id)) return@mapNotNull null
            val rawPost = postMap[id] ?: return@mapNotNull null
            if (rawPost.authorId.isNotBlank() && rawPost.authorId in blockedPeople) return@mapNotNull null   // people I blocked
            val enhanced = ContentCategoryDetector.enhancePost(rawPost)

            when (selectedTab) {
                "Following" -> {
                    if (!OwnershipUtils.isPostOwner(enhanced, user) &&
                        (enhanced.authorId in followedIds || enhanced.pageId?.let { it in followedIds } == true)) {
                        enhanced
                    } else null
                }
                "Pages" -> if (enhanced.isPagePost) enhanced else null
                "Groups" -> if (enhanced.pageId?.let { it in joinedGroupIds } == true) enhanced else null
                "Popular" -> enhanced // membership fixed at ranking time; live counts must not drop cards
                else -> enhanced
            }
        }
    }

    // Posts written inside the groups this person belongs to (shown in the feed like Facebook)
    var groupRefresh by remember { mutableStateOf(0) }
    var groupFeed by remember { mutableStateOf<List<com.example.data.groups.GroupFeedItem>>(emptyList()) }
    var groupAuthor by remember { mutableStateOf<com.example.data.groups.GroupAuthor?>(null) }
    val myGroupUid = OwnershipUtils.resolveCurrentUid(currentUser)
    // A page's own posts carry that Page's id as authorId, never the real poster's uid - without
    // this, isPostOwner() below can never recognize this page's own owner/admin/editor on the Home
    // feed (Edit/Delete/Report all silently fell through to the "someone else's post" branch, even
    // for the page's own team - the page's own dedicated screen already worked around this itself).
    val managedPageIds by produceState(emptySet<String>(), myGroupUid) {
        value = if (myGroupUid.isBlank()) emptySet()
            else try { com.example.data.pages.PageService.managedPageIds(myGroupUid).toSet() } catch (e: CancellationException) { throw e } catch (_: Throwable) { emptySet() }
    }
    InterestPickerOnce(repository = repository, uid = myGroupUid)
    LaunchedEffect(myGroupUid) {
        if (myGroupUid.isNotBlank()) {
            com.example.data.groups.BlockList.load(myGroupUid)
            groupAuthor = try { repository.groupAuthor() } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
        }
    }
    // The Groups tab is filled from here, so it is "loading" while this runs (and "could not load" if it fails)
    var groupFeedLoading by remember { mutableStateOf(false) }
    var groupFeedFailed by remember { mutableStateOf(false) }
    LaunchedEffect(joinedGroupIds, rankSeed, groupRefresh, tabRetry) {
        if (joinedGroupIds.isEmpty()) { groupFeed = emptyList(); groupFeedFailed = false; return@LaunchedEffect }
        groupFeedLoading = true
        try {
            groupFeed = com.example.data.groups.GroupService.latestPosts(joinedGroupIds.toList(), perGroup = repository.homeConfig.value.groupFeedPerGroup)
            groupFeedFailed = false
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { groupFeedFailed = true }
        finally { groupFeedLoading = false }
    }
    var removedGroupPostIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    val groupInfoById = remember(groups) {
        groups.associate { it.id to com.example.data.groups.GroupInfo(id = it.id, name = it.name, avatarUrl = it.avatarUrl, category = it.category) }
    }
    val visibleGroupPosts = remember(groupFeed, blockedPeople, removedGroupPostIds, joinedGroupIds, hiddenPostIds) {
        groupFeed.filter { it.groupId in joinedGroupIds && it.post.senderId !in blockedPeople && it.post.id !in removedGroupPostIds }
    }
    // One list for the screen: normal posts, with a group post slipped in after every few posts
    val feedEntries = remember(displayedPosts, visibleGroupPosts, selectedTab) {
        val posts = displayedPosts.distinctBy { it.id }
        when (selectedTab) {
            "For You" -> {
                val out = ArrayList<HomeFeedEntry>()
                var g = 0
                posts.forEachIndexed { i, p ->
                    out.add(HomeFeedEntry(p, null))
                    if (i % 3 == 1 && g < visibleGroupPosts.size) out.add(HomeFeedEntry(null, visibleGroupPosts[g++]))
                }
                if (posts.size < 2) while (g < visibleGroupPosts.size && g < 5) out.add(HomeFeedEntry(null, visibleGroupPosts[g++]))
                out
            }
            "Groups" -> visibleGroupPosts.map { HomeFeedEntry(null, it) }
            else -> posts.map { HomeFeedEntry(it, null) }
        }
    }

    // For a few seconds after a fresh mount, if the anchor captured above is findable in the list
    // (which, right after returning, may have just been changed by effect 2 below inserting new posts)
    // but the list is not already sitting there, snap back to it. Reacting to feedEntries/rankedPostIds
    // means this also catches the list settling into its post-merge shape a moment later, and it stops
    // itself after the window (anchorRestoreDeadline) so it can never fight the person's own later
    // scrolling.
    val anchorRestoreDeadline = remember { System.currentTimeMillis() + 2500L }
    LaunchedEffect(feedEntries, rankedPostIds) {
        if (anchorKey.isBlank() || System.currentTimeMillis() > anchorRestoreDeadline) return@LaunchedEffect
        if (feedListState.isScrollInProgress) return@LaunchedEffect
        if ((feedListState.layoutInfo.visibleItemsInfo.firstOrNull()?.key as? String) == anchorKey) return@LaunchedEffect
        val distinctEntries = feedEntries.distinctBy { e -> e.post?.id ?: "grp_${e.group?.groupId}_${e.group?.post?.id}" }
        val pos = distinctEntries.indexOfFirst { e -> (e.post?.id ?: "grp_${e.group?.groupId}_${e.group?.post?.id}") == anchorKey }
        if (pos >= 0) {
            try { feedListState.scrollToItem(FEED_ITEMS_PREFIX_COUNT + pos, anchorOffset) } catch (_: Throwable) {}
        }
    }

    // 4. Network-first freshness: query fresh posts created since last session upon launch/resume
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                leftAtMillis = System.currentTimeMillis()
            }
            if (event == Lifecycle.Event.ON_RESUME) {
                // Coming back after a few minutes = a fresh, re-shuffled feed (like Facebook/X)
                val away = if (leftAtMillis > 0L) System.currentTimeMillis() - leftAtMillis else 0L
                coroutineScope.launch {
                    repository.syncFreshPostsSinceLastSession()
                    if (away > 3 * 60_000L) {
                        repository.refreshServerFeed(FeedSeenStore.snapshot(feedContext))
                        rankSeed++
                        try { feedListState.scrollToItem(0) } catch (_: Throwable) {}
                    }
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }
    // Has the first asking of the server since this screen opened ended? Until it has, a phone that
    // holds no post shows placeholder cards; once it has, it says what is so (nothing yet, or could not
    // load) - the placeholders used to stay for ever. `firstLoadWorked` is what the feed itself answered.
    var firstLoadDone by rememberSaveable { mutableStateOf(false) }
    var firstLoadWorked by rememberSaveable { mutableStateOf(true) }
    LaunchedEffect(Unit) {
        try {
            repository.syncFreshPostsSinceLastSession()
            firstLoadWorked = repository.refreshServerFeed(FeedSeenStore.snapshot(feedContext))
            delay(400)   // what was fetched reaches this screen through the phone's own store a moment later
        } finally { firstLoadDone = true }
        // Opened the app: new posts are added at the top by the rule above. The order the person already sees is
        // NOT shuffled again (it made the first post change right after opening). Build it only if nothing is shown yet.
        if (rankedPostIds.isEmpty() && feedListState.firstVisibleItemIndex <= 1) rankSeed++
    }

    // 5. Lazy pagination trigger when scrolling near the end (10 items per page cursor)
    val canLoadMore by repository.canLoadMore.collectAsState()
    val shouldLoadMore by remember {
        derivedStateOf {
            val lastVisibleIndex = feedListState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            val totalCount = feedListState.layoutInfo.totalItemsCount
            canLoadMore && !isRefreshing && !isPaginating && totalCount > 4 && lastVisibleIndex >= totalCount - 7
        }
    }
    // Mark posts the viewer has scrolled past, so the next refresh shows different ones first
    LaunchedEffect(feedListState) {
        snapshotFlow { feedListState.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String } }
            // posts only: the rows above them (the banner, the tabs, ...) and group posts have keys too, and
            // were being remembered as "seen posts" - and sent to the server in place of real ones.
            .collect { keys -> FeedSeenStore.add(feedContext, keys.filter { it !in NOT_POST_KEYS && !it.startsWith("grp_") }) }
    }
    // LOOK-AHEAD: while the person reads one post, quietly prepare the next few (video first frame, start of the video,
    // photo) so they are already there when scrolled to. Waits until scrolling stops and only the next few are touched (saves data).
    // Read through rememberUpdatedState, NOT as a restart key below - same reasoning as
    // latestDisplayedPosts/ForegroundEffect further down: feedEntries is rebuilt as a fresh list of
    // brand-new HomeFeedEntry objects (a plain class, no equals/hashCode of its own) on every live
    // tick to any visible post's likes/comments/tips, which is constant in an active feed. Keying
    // this effect on feedEntries directly meant it was cancelled and relaunched before its own
    // delay(150) could ever elapse in anything but a perfectly quiet feed, so the look-ahead
    // prefetch this whole effect exists for almost never actually ran.
    val latestFeedEntriesForPrefetch = rememberUpdatedState(feedEntries)
    LaunchedEffect(feedListState, selectedTab) {
        snapshotFlow { feedListState.firstVisibleItemIndex to feedListState.isScrollInProgress }
            .collect { (first, scrolling) ->
                if (scrolling) return@collect
                kotlinx.coroutines.delay(150)
                var videosWarmed = 0
                // `first` counts the rows above the posts too (the banner, the tabs, ... FEED_ITEMS_PREFIX_COUNT of
                // them): without taking them off, the posts made ready were the ones 6 further down, never the next ones.
                val upcoming = latestFeedEntriesForPrefetch.value.drop((first - FEED_ITEMS_PREFIX_COUNT + 1).coerceAtLeast(0)).take(6)
                for (entry in upcoming) {
                    val post = entry.post ?: continue
                    val urls = try { com.example.util.Base64ImageHelper.parseMediaUrls(post.mediaUrlsJson) } catch (_: Throwable) { emptyList() }
                    val video = urls.firstOrNull { isFeedVideoUrl(it) }
                    if (video != null && video.startsWith("http", ignoreCase = true)) {
                        com.example.ui.components.prefetchVideoThumbnail(feedContext, video)
                        if (videosWarmed < 3) { com.example.data.media.VideoCache.preload(feedContext, video); videosWarmed++ }
                    } else {
                        val img = urls.firstOrNull()
                        if (img != null && img.startsWith("http", ignoreCase = true)) {
                            try {
                                coil.Coil.imageLoader(feedContext).enqueue(
                                    coil.request.ImageRequest.Builder(feedContext).data(img).size(800).build()
                                )
                            } catch (_: Throwable) {}
                        }
                    }
                }
            }
    }
    // Keyed on list size + paginating flag so loading continues after each page arrives
    LaunchedEffect(shouldLoadMore, displayedPosts.size, isPaginating) {
        if (shouldLoadMore) {
            // For You keeps going in the server's order (best for me first); only when the server has nothing more do we fall back to "older posts"
            var served = false
            if (selectedTab == "For You") {
                val have = rankedPostIds.toSet()
                val ids = repository.loadMoreForYou(have + FeedSeenStore.snapshot(feedContext))
                val fresh = ids.filter { it !in have }
                if (fresh.isNotEmpty()) { rankedPostIds = rankedPostIds + fresh; served = true }
            }
            if (!served) repository.loadMorePosts(batchSize = 10)
            kotlinx.coroutines.delay(600) // avoid a tight retry loop when offline
        }
    }

    // TELEMETRY & ATTENTION SIGNAL TRACKER
    // Runs only while the app is on screen (stops when the phone is locked), and checks twice a second instead of four times.
    // displayedPosts is read through rememberUpdatedState, NOT passed as one of the restart keys below: a
    // post's own data (its likesCount, say) can change many times a minute as other people's activity syncs
    // in, and while it was a key, every such change restarted this whole effect - wiping
    // visiblePostEntryTimes/dwellDispatchedPostIds/skipDispatchedPostIds along with it, so a post someone was
    // actively looking at could have its 5-second dwell clock reset before it ever fired (undercounting
    // genuine interest), or, across several restarts spanning one long, continuous view, fire more than once
    // for that same single viewing (overcounting it). Keeping only selectedTab/feedListState as restart keys
    // means this now only restarts for what ForegroundEffect is meant to restart for: switching feed tabs, or
    // coming back to the app - while still reading each post's latest data every pass below.
    val latestDisplayedPosts = rememberUpdatedState(displayedPosts)
    com.example.ui.components.ForegroundEffect(selectedTab, feedListState) {
        if (selectedTab != "For You") return@ForegroundEffect

        val visiblePostEntryTimes = mutableMapOf<String, Long>()
        val dwellDispatchedPostIds = mutableSetOf<String>()
        val skipDispatchedPostIds = mutableSetOf<String>()

        while (true) {
            val now = System.currentTimeMillis()
            val postById = latestDisplayedPosts.value.associateBy { it.id }
            val layoutInfo = feedListState.layoutInfo
            val currentVisibleItems = layoutInfo.visibleItemsInfo

            val currentlyVisiblePostIds = currentVisibleItems.mapNotNull { itemInfo ->
                val key = itemInfo.key as? String ?: return@mapNotNull null
                postById[key]?.id
            }.toSet()

            for (postId in currentlyVisiblePostIds) {
                if (!visiblePostEntryTimes.containsKey(postId)) {
                    visiblePostEntryTimes[postId] = now
                }
            }

            for (postId in currentlyVisiblePostIds) {
                val entryTime = visiblePostEntryTimes[postId] ?: continue
                val visibleDuration = now - entryTime

                if (visibleDuration >= 5000L && postId !in dwellDispatchedPostIds) {
                    dwellDispatchedPostIds.add(postId)
                    val post = postById[postId]
                    if (post != null) {
                        repository.recordEngagementSignal(
                            postId = post.id,
                            category = post.category,
                            signalType = "DWELL",
                            score = 3.0
                        )
                    }
                }
            }

            val exitedPostIds = visiblePostEntryTimes.keys.filter { it !in currentlyVisiblePostIds }
            for (postId in exitedPostIds) {
                val entryTime = visiblePostEntryTimes.remove(postId) ?: continue
                val duration = now - entryTime

                if (duration < 1200L && postId !in dwellDispatchedPostIds && postId !in skipDispatchedPostIds) {
                    skipDispatchedPostIds.add(postId)
                    val post = postById[postId]
                    if (post != null) {
                        repository.recordEngagementSignal(
                            postId = post.id,
                            category = post.category,
                            signalType = "SKIP",
                            score = -2.0
                        )
                    }
                }
            }

            delay(500L)
        }
    }

    val isSyncing = isRefreshing
    val pullRefreshState = rememberPullToRefreshState()

    fun triggerRefresh() {
        if (isSyncing) return
        isRefreshing = true
        groupRefresh++
        // the tab in front of the person is refreshed too: pulling down on Following, Pages, Popular,
        // Saved or a topic used to refresh For You behind it and leave the list being looked at as it was
        tabRetry++
        coroutineScope.launch {
            val result = try {
                repository.syncFeed().also { firstLoadWorked = repository.refreshServerFeed(FeedSeenStore.snapshot(feedContext)) }
            } catch (e: CancellationException) {
                isRefreshing = false
                throw e
            } catch (e: Exception) {
                null
            }
            isRefreshing = false
            firstLoadDone = true
            val worked = result != null && result.isSuccess
            HomeFeedState.refreshMessage(worked, if (worked) result?.getOrDefault(0) ?: 0 else 0)?.let {
                snackbarHostState.showSnackbar(message = it, duration = SnackbarDuration.Short)
            }
        }
    }

    // Tapping Home in the bottom bar while already on Home goes back to the top of the feed - and, at
    // the top already, refreshes it. (It did nothing: deep in the feed, the only way back to the tabs
    // and the composer was to scroll all the way up by hand.)
    LaunchedEffect(Unit) {
        HomeSignals.reselected.collect {
            if (feedListState.firstVisibleItemIndex == 0 && feedListState.firstVisibleItemScrollOffset < 8) triggerRefresh()
            else try {
                // from far down, jump most of the way and glide the rest: animating past hundreds of posts takes seconds
                if (feedListState.firstVisibleItemIndex > 10) feedListState.scrollToItem(6)
                feedListState.animateScrollToItem(0)
            } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        PullToRefreshBox(
            isRefreshing = isSyncing,
            onRefresh = { triggerRefresh() },
            state = pullRefreshState,
            modifier = Modifier
                .fillMaxSize()
                .testTag("home_pull_to_refresh"),
            indicator = {
                PullToRefreshDefaults.Indicator(
                    state = pullRefreshState,
                    isRefreshing = isSyncing,
                    modifier = Modifier.align(Alignment.TopCenter),
                    containerColor = MaterialTheme.colorScheme.surface,
                    color = SalogPurplePrimary
                )
            }
        ) {
            LazyColumn(
                state = feedListState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = 110.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                // 0. Announcement Banner
                item(key = "announcement_banner") {
                    // Plain show / hide (no animation): animating a list item away while the list measures it can crash Compose.
                    homeConfig.bannerText?.takeIf { it.isNotBlank() }?.let { banner ->
                        ModernAnnouncementBanner(
                            bannerText = banner
                        )
                    }
                }

                // 2. Horizontal Filter Tabs
                item(key = "feed_filter_tabs") {
                    ModernFilterChipsRow(
                        tabs = tabs,
                        selectedTab = selectedTab,
                        onTabSelected = { tab: String ->
                            selectedTab = tab
                            if (!tab.startsWith("#")) openTopic = null
                        },
                        onPeopleClick = { showDiscoverUsersSheet = true }
                    )
                }

                // Groups / Pages tabs: one slim row to browse and join
                item(key = "browse_hub_row") {
                    if (selectedTab == "Groups" || selectedTab == "Pages") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    communityHubInitialTab = selectedTab
                                    showCommunityHubSheet = true
                                }
                                .heightIn(min = 48.dp)
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                if (selectedTab == "Groups") "Browse and join groups" else "Browse and follow pages",
                                fontWeight = FontWeight.SemiBold,
                                color = SalogPurplePrimary,
                                fontSize = 14.sp
                            )
                            Icon(Icons.AutoMirrored.Filled.ArrowForward, null, tint = SalogPurplePrimary, modifier = Modifier.size(18.dp))
                        }
                    }
                }

                // 2.5 Trending now (real: what several different people posted about lately)
                item(key = "trending_topics") {
                    if (selectedTab == "For You" && trendingTopics.isNotEmpty()) {
                        TrendingRow(topics = trendingTopics, onTopicClick = { topic ->
                            openTopic = topic
                            selectedTab = topic.tabName
                        })
                    }
                }

                // 3. Compact Create Post Composer
                item(key = "quick_post_composer") {
                    if (homeConfig.nunaCreatePost) {
                        ModernSocialPostComposer(
                            userAvatar = user.avatarUrl,
                            onComposeClick = onNavigateToCreatePost,
                            onPhotoClick = onNavigateToCreatePost,
                            onVideoClick = onNavigateToCreatePost,
                            onDiscoverPioneersClick = { showDiscoverUsersSheet = true },
                            onGroupsClick = {
                                communityHubInitialTab = "Groups"
                                showCommunityHubSheet = true
                            },
                            onPagesClick = {
                                communityHubInitialTab = "Pages"
                                showCommunityHubSheet = true
                            }
                        )
                    }
                }

                // 3.5. Featured Marketplace Highlights
                item(key = "marketplace_feed_highlight") {
                    if (homeConfig.nunaKasuwa && marketplaceProducts.isNotEmpty()) {
                        ModernMarketplaceFeedSection(
                            products = marketplaceProducts,
                            onProductClick = { p -> if (onNavigateToProduct != null) onNavigateToProduct(p.id) else onNavigateToMarketplace() },
                            onExploreAllClick = onNavigateToMarketplace
                        )
                    }
                }

                // 4. Feed Post Cards (Edge-to-Edge flat posts)
                if (feedEntries.isEmpty()) {
                    val thisTabLoading = loadingTab == selectedTab || (selectedTab == "Groups" && groupFeedLoading)
                    if (HomeFeedState.body(hasEntries = false, phoneHoldsPosts = allPosts.isNotEmpty(), firstLoadDone = firstLoadDone, tabLoading = thisTabLoading) == HomeFeedState.Body.LOADING) {
                        items(3) { PostCardShimmer() }
                    } else {
                        item(key = "empty_feed_view") {
                            // "could not load" only where that is what happened: this tab's own list failed, or
                            // (For You) the phone holds nothing and the server could not be asked
                            val failed = failedTab == selectedTab || (selectedTab == "Groups" && groupFeedFailed) ||
                                (selectedTab == "For You" && allPosts.isEmpty() && !firstLoadWorked)
                            ModernEmptyFeedPlaceholder(
                                empty = HomeFeedState.empty(selectedTab, failed = failed, canCreatePost = homeConfig.nunaCreatePost),
                                onAction = { action ->
                                    when (action) {
                                        HomeFeedState.Action.CREATE_POST -> onNavigateToCreatePost()
                                        HomeFeedState.Action.DISCOVER_PEOPLE -> showDiscoverUsersSheet = true
                                        HomeFeedState.Action.BROWSE_GROUPS -> { communityHubInitialTab = "Groups"; showCommunityHubSheet = true }
                                        HomeFeedState.Action.BROWSE_PAGES -> { communityHubInitialTab = "Pages"; showCommunityHubSheet = true }
                                        HomeFeedState.Action.TRY_AGAIN -> triggerRefresh()
                                        HomeFeedState.Action.NONE -> Unit
                                    }
                                }
                            )
                        }
                    }
                } else {
                    items(feedEntries.distinctBy { e -> e.post?.id ?: "grp_${e.group?.groupId}_${e.group?.post?.id}" }, key = { e -> e.post?.id ?: "grp_${e.group?.groupId}_${e.group?.post?.id}" }) { entry ->
                      val gi = entry.group
                      val post = entry.post
                      if (gi != null) {
                        val info = groupInfoById[gi.groupId]
                        if (info != null) {
                            Box {
                                com.example.ui.groupspages.GroupFeedPost(
                                    repository = repository, group = info, initial = gi.post, myUid = myGroupUid, author = groupAuthor,
                                    onOpenGroup = { id -> onNavigateToGroup?.invoke(id) },
                                    onDeleted = { id -> removedGroupPostIds = removedGroupPostIds + id }
                                )
                            }
                        }
                      } else if (post != null) {
                        PostCard(
                            post = post,
                            currentUserId = OwnershipUtils.resolveCurrentUid(currentUser),
                            onLikeClick = {
                                coroutineScope.launch { repository.toggleLikePost(post) }
                            },
                            onShowLikers = { activeLikersPostId = post.id },
                            onCommentClick = {
                                if (onNavigateToPostDetail != null) {
                                    onNavigateToPostDetail(post.id)
                                } else {
                                    activeCommentPostId = post.id
                                }
                            },
                            onShareClick = {
                                repository.recordEngagementSignal(postId = post.id, category = post.category, signalType = "SHARE", score = 6.0)
                                sharePost(context, post)
                            },
                            onImageClick = { url: String ->
                                repository.recordEngagementSignal(
                                    postId = post.id,
                                    category = post.category,
                                    signalType = "MEDIA_EXPAND",
                                    score = 4.0
                                )
                                // The post card opens its own swipeable gallery; opening a second viewer here
                                // put two galleries on top of each other and blocked swiping.
                            },
                            onVideoFullscreen = { url: String ->
                                repository.recordEngagementSignal(
                                    postId = post.id,
                                    category = post.category,
                                    signalType = "MEDIA_EXPAND",
                                    score = 4.0
                                )
                                // Like the big apps: a tapped video opens in the Videos tab, starting at this video
                                if (onNavigateToVideos != null && url.startsWith("http", ignoreCase = true)) {
                                    com.example.ui.videos.VideoLaunch.group = null
                                    com.example.ui.videos.VideoLaunch.opened = post
                                    onNavigateToVideos(post.id)
                                } else {
                                    fullscreenVideoUrl = url
                                }
                            },
                            onAuthorClick = {
                                val pageId = post.pageId
                                if (post.isPagePost && pageId != null) {
                                    onNavigateToPage(pageId)
                                } else if (post.authorId.isNotBlank()) {
                                    onNavigateToProfile?.invoke(post.authorId)
                                }
                            },
                            onEditClick = {
                                if (OwnershipUtils.isPostOwner(post, currentUser, managedPageIds)) {
                                    postToEdit = post
                                } else {
                                    coroutineScope.launch {
                                        snackbarHostState.showSnackbar("You can only edit your own posts.")
                                    }
                                }
                            },
                            onDeleteClick = {
                                if (OwnershipUtils.isPostOwner(post, currentUser, managedPageIds)) {
                                    postToDelete = post
                                } else {
                                    coroutineScope.launch {
                                        snackbarHostState.showSnackbar("You can only delete your own posts.")
                                    }
                                }
                            },
                            onReportClick = {
                                if (OwnershipUtils.isPostOwner(post, currentUser, managedPageIds)) {
                                    coroutineScope.launch {
                                        snackbarHostState.showSnackbar("You cannot report your own post.")
                                    }
                                } else {
                                    coroutineScope.launch {
                                        val ok = try {
                                            repository.reportPost(post)
                                        } catch (e: kotlinx.coroutines.CancellationException) {
                                            throw e
                                        } catch (e: Exception) {
                                            false
                                        }
                                        if (ok) {
                                            repository.hidePost(post.id)
                                            repository.recordEngagementSignal(postId = post.id, category = post.category, signalType = "REPORT", score = -20.0)
                                            snackbarHostState.showSnackbar("Post reported for review. Thank you.")
                                        } else {
                                            snackbarHostState.showSnackbar("Could not send the report. Please try again.")
                                        }
                                    }
                                }
                            },
                            onCopyLinkClick = {
                                copyTextToClipboard(context, "Post", post.content.take(1000).ifBlank { "Post on Salog" })
                                coroutineScope.launch {
                                    snackbarHostState.showSnackbar("Post text copied")
                                }
                            },
                            onHideClick = {
                                repository.hidePost(post.id)
                                repository.recordEngagementSignal(postId = post.id, category = post.category, signalType = "NOT_INTERESTED", score = -10.0)
                                coroutineScope.launch {
                                    snackbarHostState.showSnackbar("Post hidden from your feed.")
                                }
                            },
                            onBlockClick = if (!OwnershipUtils.isPostOwner(post, currentUser, managedPageIds) && post.authorId.isNotBlank() && !post.isPagePost) ({ blockTarget = post }) else null,
                            isOwnerOverride = OwnershipUtils.isPostOwner(post, currentUser, managedPageIds),
                            showLocalPlayer = onNavigateToVideos == null,
                            isSaved = post.id in savedPostIds,
                            onSaveClick = {
                                val nowSaved = post.id !in savedPostIds
                                coroutineScope.launch {
                                    val ok = repository.setPostSaved(post.id, nowSaved)
                                    snackbarHostState.showSnackbar(
                                        if (!ok) "Could not save. Check your internet and try again."
                                        else if (nowSaved) "Saved. Find it in the Saved tab." else "Removed from saved."
                                    )
                                }
                            }
                        )
                      }
                    }
                }

                if (!canLoadMore && !isPaginating && displayedPosts.isNotEmpty()) {
                    item(key = "feed_end_card") {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp, horizontal = 24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text("You're all caught up", fontWeight = FontWeight.SemiBold,
                                color = com.example.ui.theme.ColorTheme.textPrimary)
                            Spacer(Modifier.height(4.dp))
                            Text("Pull down to refresh and see more", fontSize = 13.sp,
                                color = com.example.ui.theme.ColorTheme.textMuted)
                        }
                    }
                }

                // Minimal loading spinner at the bottom ONLY when fetching additional pages
                if (isPaginating) {
                    item(key = "feed_pagination_loader") {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 16.dp)
                                .testTag("feed_pagination_loader"),
                            contentAlignment = Alignment.Center
                        ) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(28.dp),
                                color = SalogPurplePrimary,
                                strokeWidth = 2.5.dp
                            )
                        }
                    }
                }
            }
        }

        // 5. FAB dynamically controlled by nuna_create_post
        AnimatedVisibility(
            visible = homeConfig.nunaCreatePost,
            enter = scaleIn() + fadeIn(),
            exit = scaleOut() + fadeOut(),
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 18.dp, bottom = 86.dp)
                .zIndex(15f)
        ) {
            FloatingActionButton(
                onClick = { onNavigateToCreatePost() },
                containerColor = com.example.ui.theme.ColorTheme.primary,
                contentColor = com.example.ui.theme.ColorTheme.onPrimary,
                shape = CircleShape,
                elevation = FloatingActionButtonDefaults.elevation(defaultElevation = 6.dp),
                modifier = Modifier
                    .size(54.dp)
                    .testTag("fab_create_post")
            ) {
                Icon(
                    imageVector = Icons.Default.Edit,
                    contentDescription = "New Post",
                    modifier = Modifier.size(22.dp)
                )
            }
        }

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                // beside the "new post" button, not under it: they sat at the same height, and the button
                // (drawn on top) covered the end of every message
                .padding(bottom = 76.dp, start = 16.dp, end = if (homeConfig.nunaCreatePost) 84.dp else 16.dp)
                .testTag("feed_refresh_snackbar")
        )
    }

    HomeScreenOverlays(
        fullscreenMediaUrl = fullscreenMediaUrl,
        fullscreenVideoUrl = fullscreenVideoUrl,
        blockTarget = blockTarget,
        activeCommentPostId = activeCommentPostId,
        activeLikersPostId = activeLikersPostId,
        postToDelete = postToDelete,
        postToEdit = postToEdit,
        showDiscoverUsersSheet = showDiscoverUsersSheet,
        showCommunityHubSheet = showCommunityHubSheet,
        communityHubInitialTab = communityHubInitialTab,
        repository = repository,
        currentUser = currentUser,
        managedPageIds = managedPageIds,
        coroutineScope = coroutineScope,
        snackbarHostState = snackbarHostState,
        nunaChat = homeConfig.nunaChat,
        nunaKasuwa = homeConfig.nunaKasuwa,
        onNavigateToChat = onNavigateToChat,
        onNavigateToProfile = onNavigateToProfile,
        onNavigateToPage = onNavigateToPage,
        onNavigateToMarketplace = onNavigateToMarketplace,
        onNavigateToGroup = onNavigateToGroup,
        onDismissFullscreenMedia = { fullscreenMediaUrl = null },
        onDismissFullscreenVideo = { fullscreenVideoUrl = null },
        onDismissBlockTarget = { blockTarget = null },
        onDismissActiveComment = { activeCommentPostId = null },
        onDismissActiveLikers = { activeLikersPostId = null },
        onDismissPostToDelete = { postToDelete = null },
        onDismissPostToEdit = { postToEdit = null },
        onDismissDiscoverUsersSheet = { showDiscoverUsersSheet = false },
        onDismissCommunityHubSheet = { showCommunityHubSheet = false }
    )
}

@Composable
private fun HomeScreenOverlays(
    fullscreenMediaUrl: String?,
    fullscreenVideoUrl: String?,
    blockTarget: Post?,
    activeCommentPostId: String?,
    activeLikersPostId: String?,
    postToDelete: Post?,
    postToEdit: Post?,
    showDiscoverUsersSheet: Boolean,
    showCommunityHubSheet: Boolean,
    communityHubInitialTab: String,
    repository: SalogRepository,
    currentUser: User?,
    managedPageIds: Set<String>,
    coroutineScope: CoroutineScope,
    snackbarHostState: SnackbarHostState,
    nunaChat: Boolean,
    nunaKasuwa: Boolean,
    onNavigateToChat: ((String) -> Unit)?,
    onNavigateToProfile: ((String) -> Unit)?,
    onNavigateToPage: (String) -> Unit,
    onNavigateToMarketplace: () -> Unit,
    onNavigateToGroup: ((String) -> Unit)?,
    onDismissFullscreenMedia: () -> Unit,
    onDismissFullscreenVideo: () -> Unit,
    onDismissBlockTarget: () -> Unit,
    onDismissActiveComment: () -> Unit,
    onDismissActiveLikers: () -> Unit,
    onDismissPostToDelete: () -> Unit,
    onDismissPostToEdit: () -> Unit,
    onDismissDiscoverUsersSheet: () -> Unit,
    onDismissCommunityHubSheet: () -> Unit
) {
    fullscreenMediaUrl?.let { url ->
        FullscreenImageViewerDialog(
            mediaUrl = url,
            onDismiss = onDismissFullscreenMedia
        )
    }

    fullscreenVideoUrl?.let { url ->
        FullscreenVideoPlayerDialog(
            videoUrl = url,
            onDismiss = onDismissFullscreenVideo
        )
    }

    blockTarget?.let { target ->
        AlertDialog(
            onDismissRequest = onDismissBlockTarget,
            title = { Text("Block ${target.authorName.ifBlank { "this person" }}?") },
            text = { Text("You will no longer see their posts, and you will not get their chat messages. You can unblock them later.") },
            confirmButton = {
                TextButton(onClick = {
                    onDismissBlockTarget()
                    coroutineScope.launch {
                        val me = OwnershipUtils.resolveCurrentUid(currentUser)
                        val ok = me.isNotBlank() && try { com.example.data.groups.BlockList.block(me, target.authorId); true } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { false }
                        snackbarHostState.showSnackbar(if (ok) "Blocked. Their posts are hidden." else "Could not block. Check your internet and try again.")
                    }
                }) { Text("Block", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = onDismissBlockTarget) { Text("Cancel") } }
        )
    }

    activeCommentPostId?.let { postId: String ->
        CommentsSheet(
            postId = postId,
            repository = repository,
            onDismiss = onDismissActiveComment
        )
    }

    activeLikersPostId?.let { postId: String ->
        com.example.ui.components.LikersSheet(
            repository = repository,
            postId = postId,
            onDismiss = onDismissActiveLikers
        )
    }

    postToDelete?.let { post ->
        AlertDialog(
            onDismissRequest = onDismissPostToDelete,
            title = { Text("Delete this post?") },
            text = { Text("It will be removed for everyone. This cannot be undone.") },
            confirmButton = {
                Button(
                    onClick = {
                        val id = post.id
                        onDismissPostToDelete()
                        if (!OwnershipUtils.isPostOwner(post, currentUser, managedPageIds)) {
                            coroutineScope.launch {
                                snackbarHostState.showSnackbar("You can only delete your own posts.")
                            }
                            return@Button
                        }
                        coroutineScope.launch {
                            val success = repository.deletePost(id)
                            if (success) {
                                snackbarHostState.showSnackbar("Post deleted.")
                            } else {
                                snackbarHostState.showSnackbar("This post could not be deleted.")
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error)
                ) {
                    Text("Delete", color = Color.White)
                }
            },
            dismissButton = {
                TextButton(onClick = onDismissPostToDelete) {
                    Text("Cancel")
                }
            }
        )
    }

    postToEdit?.let { post ->
        var editContent by remember(post.id) { mutableStateOf(post.content) }
        AlertDialog(
            onDismissRequest = onDismissPostToEdit,
            title = { Text("Edit Post") },
            text = {
                Column(modifier = Modifier.fillMaxWidth()) {
                    OutlinedTextField(
                        value = editContent,
                        // a post is at most 10,000 letters - what a new post may be, and what the rules allow an edit
                        onValueChange = { editContent = it.take(10_000) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 120.dp),
                        label = { Text("Post Content") },
                        maxLines = 6
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (!OwnershipUtils.isPostOwner(post, currentUser, managedPageIds)) {
                            onDismissPostToEdit()
                            coroutineScope.launch {
                                snackbarHostState.showSnackbar("You can only edit your own posts.")
                            }
                            return@Button
                        }
                        val updated = post.copy(content = editContent.trim())
                        onDismissPostToEdit()
                        coroutineScope.launch {
                            val success = repository.updatePost(updated)
                            if (success) {
                                snackbarHostState.showSnackbar("Post updated.")
                            } else {
                                snackbarHostState.showSnackbar("This post could not be updated.")
                            }
                        }
                    },
                    enabled = editContent.isNotBlank(),
                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                ) {
                    Text("Save Changes")
                }
            },
            dismissButton = {
                TextButton(onClick = onDismissPostToEdit) {
                    Text("Cancel")
                }
            }
        )
    }

    if (showDiscoverUsersSheet) {
        DiscoverUsersSheet(
            repository = repository,
            onDismiss = onDismissDiscoverUsersSheet,
            onNavigateToChat = { convId ->
                onDismissDiscoverUsersSheet()
                if (nunaChat) {
                    onNavigateToChat?.invoke(convId)
                }
            },
            onNavigateToProfile = { userId ->
                onDismissDiscoverUsersSheet()
                onNavigateToProfile?.invoke(userId)
            },
            showChat = nunaChat
        )
    }

    if (showCommunityHubSheet) {
        CommunityHubSheet(
            repository = repository,
            initialTab = communityHubInitialTab,
            onDismiss = onDismissCommunityHubSheet,
            onNavigateToPageDetail = { pageId ->
                onDismissCommunityHubSheet()
                onNavigateToPage(pageId)
            },
            onNavigateToShop = { _ ->
                onDismissCommunityHubSheet()
                if (nunaKasuwa) {
                    onNavigateToMarketplace()
                }
            },
            onOpenGroup = { groupId ->
                onDismissCommunityHubSheet()
                onNavigateToGroup?.invoke(groupId)
            }
        )
    }
}

@Composable
fun ModernAnnouncementBanner(
    bannerText: String,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 4.dp),
        shape = RoundedCornerShape(12.dp),
        color = SalogPurplePrimary.copy(alpha = 0.10f),
        border = androidx.compose.foundation.BorderStroke(1.dp, SalogPurplePrimary.copy(alpha = 0.35f)),
        tonalElevation = 1.dp
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(SalogPurplePrimary.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.Notifications,
                    contentDescription = "Announcement",
                    tint = SalogPurplePrimary,
                    modifier = Modifier.size(18.dp)
                )
            }

            Text(
                text = bannerText,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
fun ModernMarketplaceFeedSection(
    products: List<Product>,
    onProductClick: (Product) -> Unit,
    onExploreAllClick: () -> Unit
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 2.dp),
        colors = CardDefaults.cardColors(containerColor = Color.Transparent),
        shape = RoundedCornerShape(0.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 4.dp)
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(AccentGold.copy(alpha = 0.2f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.ShoppingBag,
                            contentDescription = null,
                            tint = AccentGold,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                    Column {
                        Text(
                            text = "From real sellers",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }

                TextButton(
                    onClick = onExploreAllClick,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)
                ) {
                    Text(
                        text = "Explore",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Bold,
                        color = SalogPurplePrimary
                    )
                    Spacer(modifier = Modifier.width(2.dp))
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                        contentDescription = null,
                        tint = SalogPurplePrimary,
                        modifier = Modifier.size(14.dp)
                    )
                }
            }

            LazyRow(
                modifier = Modifier.fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                items(products.take(6).distinctBy { it.id }, key = { it.id }) { product ->
                    Card(
                        modifier = Modifier
                            .width(120.dp)
                            .clickable { onProductClick(product) },
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = androidx.compose.foundation.BorderStroke(
                            0.8.dp,
                            MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)
                        )
                    ) {
                        Column {
                            val imgUrl = remember(product.imageUrlsJson) {
                                com.example.util.Base64ImageHelper.parseMediaUrls(product.imageUrlsJson).firstOrNull()
                                    ?.takeIf { it.isNotBlank() }
                                    ?: ""
                            }
                            val imgModel = remember(imgUrl) { if (imgUrl.isBlank()) "" else com.example.util.Base64ImageHelper.resolveImageModel(imgUrl, 300) }
                            Box {
                                AsyncImage(
                                    model = imgModel,
                                    contentDescription = product.title,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(80.dp),
                                    contentScale = ContentScale.Crop
                                )
                                if (product.stock <= 0) {
                                    Text(
                                        "Sold out", color = Color.White, fontSize = 10.sp,
                                        modifier = Modifier.align(Alignment.TopStart).padding(6.dp)
                                            .background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(6.dp))
                                            .padding(horizontal = 6.dp, vertical = 2.dp)
                                    )
                                } else if (product.videoUrl.isNotBlank()) {
                                    Icon(
                                        Icons.Outlined.Videocam, null, tint = Color.White,
                                        modifier = Modifier.align(Alignment.TopEnd).padding(6.dp).size(16.dp)
                                            .background(Color.Black.copy(alpha = 0.5f), CircleShape).padding(2.dp)
                                    )
                                }
                            }
                            Column(modifier = Modifier.padding(8.dp)) {
                                // two lines, so a name like "Tecno Spark 20 Pro" reads whole; every card keeps the same height
                                Text(
                                    text = product.title,
                                    minLines = 2,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    fontSize = 11.5.sp,
                                    lineHeight = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.onSurface
                                )
                                Spacer(modifier = Modifier.height(2.dp))
                                Text(
                                    text = com.example.util.CurrencyUtils.formatNgn(product.priceNgn),
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = AccentGold
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

// ==============================================================================
// BASE64 & MEDIA RESOLVER ENGINE
// ==============================================================================
/** True only when the URL really points at a video file (query string ignored). */
fun isFeedVideoUrl(url: String): Boolean {
    val t = url.trim()
    if (t.startsWith("data:video", ignoreCase = true)) return true
    val path = t.substringBefore('?').substringBefore('#').lowercase()
    return path.endsWith(".mp4") || path.endsWith(".webm") || path.endsWith(".mov") ||
        path.endsWith(".m3u8") || path.endsWith(".3gp") || path.endsWith(".mkv") ||
        path.contains("sample_video")
}

/** Cached ExoPlayer view: the whole video is shown centered (used for the full-screen player). */
fun createFeedVideoLayout(ctx: Context, url: String): FrameLayout {
    val view = com.example.ui.components.CachedVideoView(ctx)
    view.fillScreen = false
    view.load(url, playWhenReady = true, muted = false)
    return view
}

fun releaseFeedVideoLayout(root: FrameLayout) {
    try { (root as? com.example.ui.components.CachedVideoView)?.release() } catch (_: Throwable) {}
}

fun resolveMediaModel(rawUrlOrBase64: String, targetWidth: Int = 1080): Any {
    val trimmed = rawUrlOrBase64.trim()
    if (trimmed.isEmpty()) return ""

    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
        return try {
            optimizeDisplayUrl(trimmed, targetWidth)
        } catch (e: Throwable) {
            trimmed
        }
    }

    if (trimmed.startsWith("content://") || trimmed.startsWith("file://") || trimmed.startsWith("android.resource://")) {
        return trimmed
    }

    if (trimmed.startsWith("data:image") || trimmed.length > 80) {
        try {
            val base64Clean = if (trimmed.contains(",")) {
                trimmed.substringAfter(",")
            } else {
                trimmed
            }
            val decodedBytes = Base64.decode(base64Clean.trim(), Base64.DEFAULT)
            val bitmap = decodeSampledBitmap(decodedBytes, targetWidth)
            if (bitmap != null) {
                return bitmap
            }
            return ByteBuffer.wrap(decodedBytes)
        } catch (e: Throwable) {
            android.util.Log.w("HomeScreen", "Error decoding base64 image: ${e.message}")
        }
    }

    return trimmed
}

private fun decodeSampledBitmap(bytes: ByteArray, targetWidth: Int): android.graphics.Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    if (bounds.outWidth > 0 && targetWidth > 0) {
        while (bounds.outWidth / (sample * 2) >= targetWidth) sample *= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
}

private fun copyTextToClipboard(context: Context, label: String, text: String) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cm.setPrimaryClip(ClipData.newPlainText(label, text))
}

/** The address a post is shared by: a page that shows it in a browser and opens it in the app (GET /post/<id>, /v/<id> for a video, on the server). */
fun postShareLink(post: Post): String =
    com.example.data.network.BackendConfig.BASE_URL + (if (post.mediaType.equals("VIDEO", ignoreCase = true)) "/v/" else "/post/") + post.id

fun sharePost(context: Context, post: Post) {
    // The post's own link goes with its words. (Until 28 November 2026 only the words were sent, with
    // "Shared from Salog": whoever received them had nothing to open.)
    val body = buildString {
        if (post.content.isNotBlank()) {
            append(post.content.take(280))
            append("\n\n")
        }
        append(postShareLink(post))
    }
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, body)
    }
    val chooser = Intent.createChooser(send, "Share post").apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    try {
        context.startActivity(chooser)
    } catch (e: Exception) {
        android.util.Log.w("HomeScreen", "Share failed: ${e.message}")
    }
}

// ==============================================================================
// 2. HORIZONTAL FILTER TABS
// ==============================================================================
@Composable
fun ModernFilterChipsRow(
    tabs: List<String>,
    selectedTab: String,
    onTabSelected: (String) -> Unit,
    onPeopleClick: (() -> Unit)? = null
) {
    // Clean two-tab switcher (For You / Following) with an underline indicator, plus a compact
    // filter icon that opens the remaining feeds (Groups, Pages, Popular, Saved, any open topic)
    // in a dropdown. Keeps the top of the feed uncluttered while every existing feed stays reachable.
    var showMore by remember { mutableStateOf(false) }
    val overflowTabs = remember(tabs) { tabs.filter { it != "For You" && it != "Following" } }
    val isOverflowActive = selectedTab != "For You" && selectedTab != "Following"

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        FeedSwitcherTab(
            label = "For You",
            isSelected = selectedTab == "For You",
            modifier = Modifier.weight(1f),
            onClick = { onTabSelected("For You") }
        )
        FeedSwitcherTab(
            label = "Following",
            isSelected = selectedTab == "Following",
            modifier = Modifier.weight(1f),
            onClick = { onTabSelected("Following") }
        )

        Box {
            IconButton(
                onClick = { showMore = true },
                modifier = Modifier
                    .size(48.dp)
                    .testTag("feed_more_filters")
            ) {
                Icon(
                    Icons.Default.FilterList,
                    contentDescription = if (isOverflowActive) "More feeds. Showing $selectedTab" else "More feeds",
                    tint = if (isOverflowActive) SalogPurplePrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(20.dp)
                )
            }
            if (isOverflowActive) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(top = 7.dp, end = 7.dp)
                        .size(7.dp)
                        .background(SalogPurplePrimary, CircleShape)
                )
            }
            DropdownMenu(expanded = showMore, onDismissRequest = { showMore = false }) {
                overflowTabs.forEach { tab ->
                    DropdownMenuItem(
                        text = {
                            Text(
                                tab,
                                fontWeight = if (selectedTab == tab) FontWeight.Bold else FontWeight.Normal,
                                color = if (selectedTab == tab) SalogPurplePrimary else com.example.ui.theme.ColorTheme.textPrimary
                            )
                        },
                        onClick = {
                            onTabSelected(tab)
                            showMore = false
                        },
                        leadingIcon = if (selectedTab == tab) {
                            { Icon(Icons.Default.Check, null, tint = SalogPurplePrimary, modifier = Modifier.size(18.dp)) }
                        } else null,
                        modifier = Modifier.testTag("feed_tab_${tab.lowercase().replace(" ", "_")}")
                    )
                }
                if (onPeopleClick != null) {
                    HorizontalDivider()
                    DropdownMenuItem(
                        text = { Text("Discover people") },
                        leadingIcon = { Icon(Icons.Outlined.PersonAdd, null, tint = SalogPurplePrimary, modifier = Modifier.size(18.dp)) },
                        onClick = {
                            showMore = false
                            onPeopleClick()
                        }
                    )
                }
            }
        }
    }
}

@Composable
private fun FeedSwitcherTab(
    label: String,
    isSelected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val textColor by animateColorAsState(
        targetValue = if (isSelected) com.example.ui.theme.ColorTheme.textPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
        label = "tab_text"
    )
    val indicatorColor by animateColorAsState(
        targetValue = if (isSelected) SalogPurplePrimary else Color.Transparent,
        label = "tab_indicator"
    )
    Column(
        modifier = modifier
            // a tab, and whether it is the chosen one - a screen reader was told only "For You", "Following"
            .selectable(selected = isSelected, role = androidx.compose.ui.semantics.Role.Tab, onClick = onClick)
            .padding(vertical = 11.dp)
            .testTag("feed_tab_${label.lowercase().replace(" ", "_")}"),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = label,
            color = textColor,
            fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
            fontSize = 15.sp,
            letterSpacing = (-0.1).sp
        )
        Spacer(Modifier.height(8.dp))
        Box(
            modifier = Modifier
                .height(2.5.dp)
                .fillMaxWidth(0.65f)
                .clip(RoundedCornerShape(2.dp))
                .background(indicatorColor)
        )
    }
}

// ==============================================================================
// 3. COMPACT CREATE POST COMPOSER
// ==============================================================================
@Composable
fun ModernSocialPostComposer(
    userAvatar: String,
    onComposeClick: () -> Unit,
    onPhotoClick: () -> Unit,
    onVideoClick: () -> Unit,
    onDiscoverPioneersClick: () -> Unit,
    onGroupsClick: () -> Unit,
    onPagesClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = androidx.compose.foundation.BorderStroke(
            0.8.dp,
            MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.3f)
        ),
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 2.dp)
            .clickable { onComposeClick() }
            .testTag("post_composer_box")
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Box(
                    modifier = Modifier
                        .size(38.dp)
                        .clip(CircleShape)
                        .border(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f), CircleShape)
                ) {
                    val avatarModel: Any? = rememberMediaModel(userAvatar, 400).let { if (userAvatar.isBlank()) com.example.R.drawable.default_avatar else it }
                    AsyncImage(
                        model = avatarModel,
                        contentDescription = null,   // my own picture beside "What's on your mind?": nothing to announce
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                }

                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                    modifier = Modifier
                        .weight(1f)
                        .height(38.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = "What's on your mind?",
                            // full strength and a readable size: at 70% and 12.5sp the grey on grey was about
                            // 2.6:1, well under the 4.5:1 that small text needs
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 14.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
                Icon(Icons.Outlined.Image, "Photo", tint = SalogPurplePrimary,
                    modifier = Modifier.size(24.dp).clickable { onPhotoClick() })
                Icon(Icons.Outlined.Videocam, "Video", tint = SalogPurplePrimary,
                    modifier = Modifier.size(24.dp).clickable { onVideoClick() })
            }

        }
    }
}

// ==============================================================================
// 6. VIDEO PLAYER & FULLSCREEN IMAGE DIALOG
// ==============================================================================
// Both over the whole screen, the phone's bars hidden (storecore ui/ImageViewer.kt, WholeScreen): as dialogs, their
// windows fell short of the screen's edges on some phones - the app showing above, the bottom under the buttons.
@Composable
fun FullscreenImageViewerDialog(
    mediaUrl: String,
    onDismiss: () -> Unit
) {
    com.salog.store.ui.WholeScreen(onClose = onDismiss) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black)
        ) {
            val model = rememberMediaModel(mediaUrl, 1920)
            AsyncImage(
                model = model,
                contentDescription = "Fullscreen Media",
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize()
            )

            IconButton(
                onClick = onDismiss,
                modifier = Modifier
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Start))
                    .padding(16.dp)
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.6f))
            ) {
                Icon(
                    imageVector = Icons.Default.Close,
                    contentDescription = "Close",
                    tint = Color.White
                )
            }
        }
    }
}


@Composable
fun FullscreenVideoPlayerDialog(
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

            IconButton(
                onClick = onDismiss,
                modifier = Modifier
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Start))
                    .padding(16.dp)
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.6f))
            ) {
                Icon(
                    imageVector = Icons.Default.Close,
                    contentDescription = "Close",
                    tint = Color.White
                )
            }
        }
    }
}

// ==============================================================================
// 7. PUBLIC COMPOSABLES
// ==============================================================================
// ==============================================================================
// 8. EMPTY FEED PLACEHOLDER
// ==============================================================================
@Composable
fun ModernEmptyFeedPlaceholder(
    empty: HomeFeedState.Empty,
    onAction: (HomeFeedState.Action) -> Unit
) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 20.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(
                imageVector = if (empty.action == HomeFeedState.Action.TRY_AGAIN) Icons.Outlined.CloudOff else Icons.Outlined.DynamicFeed,
                contentDescription = null,
                tint = SalogPurplePrimary.copy(alpha = 0.6f),
                modifier = Modifier.size(46.dp)
            )
            Text(
                text = empty.title,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
                textAlign = TextAlign.Center
            )
            Text(
                text = empty.text,
                fontSize = 14.sp,
                lineHeight = 20.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center
            )
            if (empty.action != HomeFeedState.Action.NONE) {
                Button(
                    onClick = { onAction(empty.action) },
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                    modifier = Modifier.heightIn(min = 48.dp).testTag("empty_feed_action")
                ) {
                    Text(empty.actionLabel, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

fun formatRelativeFeedTime(timestamp: Long): String {
    val diff = System.currentTimeMillis() - timestamp
    val seconds = diff / 1000
    val minutes = seconds / 60
    val hours = minutes / 60
    val days = hours / 24

    return when {
        seconds < 60 -> "Just now"
        minutes < 60 -> "${minutes}m"
        hours < 24 -> "${hours}h"
        days < 7 -> "${days}d"
        else -> "${days / 7}w"
    }
}


/** Remembers which post ids the viewer already scrolled past (persisted, capped) so feeds vary. */
object FeedSeenStore {
    private const val PREF = "feed_seen"
    private const val KEY = "ids"
    private const val MAX = 400
    private val mem = LinkedHashSet<String>()
    private var loaded = false

    @Synchronized
    private fun load(ctx: android.content.Context) {
        if (loaded) return
        loaded = true
        try {
            val raw = ctx.getSharedPreferences(PREF, android.content.Context.MODE_PRIVATE).getString(KEY, "") ?: ""
            raw.split(",").filter { it.isNotBlank() }.forEach { mem.add(it) }
        } catch (_: Throwable) {}
    }

    @Synchronized
    fun snapshot(ctx: android.content.Context): Set<String> { load(ctx); return HashSet(mem) }

    /** On signing out: the next person on this phone has seen none of them (they were kept, and that person was then not shown those posts). */
    @Synchronized
    fun clearAll(ctx: android.content.Context) {
        mem.clear(); loaded = true
        try { ctx.getSharedPreferences(PREF, android.content.Context.MODE_PRIVATE).edit().remove(KEY).apply() } catch (_: Throwable) {}
    }

    @Synchronized
    fun add(ctx: android.content.Context, ids: List<String>) {
        load(ctx)
        var changed = false
        for (id in ids) if (id.isNotBlank() && !id.startsWith("feed_") && mem.add(id)) changed = true
        if (!changed) return
        while (mem.size > MAX) mem.remove(mem.first())
        try {
            ctx.getSharedPreferences(PREF, android.content.Context.MODE_PRIVATE)
                .edit().putString(KEY, mem.joinToString(",")).apply()
        } catch (_: Throwable) {}
    }
}


/** Resolves a post/avatar image off the main thread (base64 decoding is heavy). Null while loading. */
@Composable
fun rememberMediaModel(raw: String, targetWidth: Int = 1080): Any? {
    val trimmed = raw.trim()
    if (trimmed.startsWith("http") || trimmed.startsWith("content://") || trimmed.startsWith("file://")) {
        return remember(trimmed, targetWidth) { resolveMediaModel(trimmed, targetWidth) }
    }
    // Pictures stored inside the profile (base64) are decoded once and kept, so an avatar never goes blank again
    // when its row is rebuilt (scrolling, the feed refreshing, coming back to the screen).
    val cacheKey = raw.hashCode().toString() + ":" + raw.length + ":" + targetWidth
    return produceState<Any?>(initialValue = DecodedMediaCache.get(cacheKey), raw, targetWidth) {
        DecodedMediaCache.get(cacheKey)?.let { value = it; return@produceState }
        val out = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) { resolveMediaModel(raw, targetWidth) }
        if (out is android.graphics.Bitmap) DecodedMediaCache.put(cacheKey, out)
        value = out
    }.value
}

private object DecodedMediaCache {
    private val cache = object : android.util.LruCache<String, Any>(24) {}
    fun get(k: String): Any? = cache.get(k)
    fun put(k: String, v: Any) { cache.put(k, v) }
}

/** One row of the Home feed: either a normal post or a post from one of my groups. */
private class HomeFeedEntry(val post: Post?, val group: com.example.data.groups.GroupFeedItem?)


/** "Trending now": a row of topics/hashtags people are posting about. Tap one to see its posts. */
@Composable
fun TrendingRow(topics: List<com.example.data.model.TrendingTopic>, onTopicClick: (com.example.data.model.TrendingTopic) -> Unit) {
    Column(modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
        Text(
            "Trending now",
            modifier = Modifier.padding(horizontal = 16.dp),
            fontWeight = FontWeight.Bold, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurface
        )
        LazyRow(
            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
            contentPadding = PaddingValues(horizontal = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(topics, key = { "${it.kind}:${it.key}" }) { topic ->
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                    border = androidx.compose.foundation.BorderStroke(0.8.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f)),
                    modifier = Modifier.clickable { onTopicClick(topic) }
                ) {
                    Row(modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(if (topic.kind == "tag") "#${topic.label}" else topic.label, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
                        Spacer(Modifier.width(6.dp))
                        Text("${topic.posts} posts", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

/** What the rest of the app tells the Home screen. */
object HomeSignals {
    /** Home was tapped in the bottom bar while Home was already showing (MainApp.selectTab). */
    val reselected = kotlinx.coroutines.flow.MutableSharedFlow<Unit>(extraBufferCapacity = 1)
}

/** Sign-out: forget the last shop items seen on Home (they are kept while the app is open). */
fun clearHomeMemory() { HomeShopMemory.products = emptyList() }

private object HomeShopMemory {
    var products: List<Product> = emptyList()
}

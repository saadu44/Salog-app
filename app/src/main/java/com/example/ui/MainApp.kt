package com.example.ui

import com.example.util.tr
import com.example.ui.components.textHeight
import androidx.activity.compose.BackHandler
import androidx.compose.animation.*
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.HomeConfig
import com.example.data.model.PageConversation
import com.example.data.model.SalogPage
import com.example.data.model.UserProfile
import com.example.data.repository.SalogRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import com.example.ui.chat.ChatScreen
import com.example.ui.components.SalogTopBar
import com.example.ui.groupspages.GroupsPagesScreen
import com.example.ui.home.HomeScreen
import com.example.ui.marketplace.MarketplaceScreen
import com.example.ui.marketplace.ProductDetailScreen
import com.example.ui.marketplace.SellerDashboardScreen
import com.example.ui.notifications.NotificationsScreen
import com.example.ui.orders.OrderCenterScreen
import com.example.ui.profile.ProfileScreen
import com.example.ui.theme.*
import com.example.ui.videos.VideosScreen
import com.google.firebase.auth.FirebaseUser

enum class SalogScreen {
    HOME,
    VIDEOS,
    MARKETPLACE,
    PROFILE,
    CHAT,
    NOTIFICATIONS,
    PRODUCT_DETAIL,
    ORDER_CENTER,
    SELLER_DASHBOARD,
    WALLET,
    GROUPS_PAGES,
    CREATE_POST,
    POST_DETAIL,
    POST_SEARCH,
    ADMIN_DASHBOARD
}

@Composable
fun MainApp(
    repository: SalogRepository,
    isDarkMode: Boolean = false,
    initialScreen: SalogScreen? = null,
    initialOrderId: String? = null,
    initialChatConversationId: String? = null,
    initialProductId: String? = null,
    initialPageId: String? = null,
    onToggleTheme: () -> Unit = {},
    currentUser: FirebaseUser? = null,
    userProfile: UserProfile? = null,
    onSignOut: () -> Unit = {}
) {
    // Remote "minimum version": a phone that is too old is asked to update before anything else
    val gateConfig by repository.homeConfig.collectAsState()
    val gateContext = androidx.compose.ui.platform.LocalContext.current
    val installedVersion = remember { installedVersionCode(gateContext) }
    if (gateConfig.minVersionCode > installedVersion) {
        UpdateRequiredScreen(message = gateConfig.updateMessage, updateUrl = gateConfig.updateUrl)
        return
    }
    // The whole app closed by an admin (app controls): nothing but the closing screen until it opens again
    if (gateConfig.appClosed) {
        AppClosedScreen(message = gateConfig.closedMessage)
        return
    }

    val startingScreen = initialScreen ?: SalogScreen.HOME
    var currentScreen by remember(initialScreen) { mutableStateOf(startingScreen) }
    var videosStartPostId by remember { mutableStateOf<String?>(null) }

    val screenStack = remember(initialScreen) {
        mutableStateListOf<SalogScreen>().apply {
            add(SalogScreen.HOME)
            if (startingScreen != SalogScreen.HOME) {
                add(startingScreen)
            }
        }
    }

    var selectedProductId by remember(initialProductId) { mutableStateOf<String?>(initialProductId) }
    var selectedPostId by remember { mutableStateOf<String?>(null) }
    var selectedPageId by remember(initialPageId) { mutableStateOf<String?>(initialPageId) }
    var selectedGroupId by remember { mutableStateOf<String?>(null) }
    var activeChatConversationId by remember(initialChatConversationId) { mutableStateOf<String?>(initialChatConversationId) }
    var selectedProfileUserId by remember { mutableStateOf<String?>(null) }

    // A tapped Page-DM push notification only carries a conversation id ("pgconv_<pageId>_<visitorId>"),
    // not which identity to view it from - without this, the Chat tab below decided what to show from
    // whatever identity the switcher already happened to be on: the right Page only by coincidence,
    // nothing useful otherwise (a different Page's inbox, or Personal, where this id matches nothing).
    // Switching to the specific Page this one conversation belongs to mirrors exactly what tapping it
    // in the Profile switcher already does, so the existing resolveActivePage() ownership/team check
    // (not this effect) decides whether that switch actually takes - an id for a Page this phone's
    // signed-in user cannot act as simply fails to resolve, the same as any other stale identity, and
    // falls back to the personal Chat screen below.
    LaunchedEffect(initialChatConversationId) {
        val notifPageId = initialChatConversationId?.takeIf { it.startsWith("pgconv_") }
            ?.removePrefix("pgconv_")?.substringBeforeLast("_")?.takeIf { it.isNotBlank() }
        if (notifPageId != null && com.example.data.identity.ActiveIdentityStore.activePageId() != notifPageId) {
            repository.setActiveIdentity(notifPageId)
        }
    }


    val homeConfig by repository.homeConfig.collectAsState()

    // Whichever Page (if any) this phone is currently "acting as" - see ActiveIdentityStore and
    // the switcher on Profile. Re-validated against real ownership/team membership on every change
    // (repository.resolveActivePage), so a stale or no-longer-authorized id never shows here.
    val identityVersion = com.example.data.identity.ActiveIdentityStore.version.intValue
    val allPagesForIdentity by repository.allPages.collectAsState(initial = emptyList())
    val activeIdentityPage by produceState<SalogPage?>(null, identityVersion, allPagesForIdentity) {
        value = try { repository.resolveActivePage() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { null }
    }
    // Wallet/orders/selling are the real person's money, not the Page's - resolveActivePage()
    // already lets owner, admin AND editor act as a Page, but how much of that they may be shown
    // while doing so depends on their actual team role (see PersonalOnlyBlock below): the owner
    // may see everything; an admin may run Sell/Orders for the Page (so a trusted team member can
    // genuinely do that work without borrowing the owner's own login) but never the Wallet itself
    // - balance, bank details and withdrawals stay the owner's alone; a plain editor gets neither.
    val activePageRole by produceState("", activeIdentityPage) {
        val page = activeIdentityPage
        value = if (page == null) "" else try {
            val uid = repository.getCurrentUserId()
            var role = ""
            if (uid.isNotBlank()) {
                // A plain network blip on this one read must not look like "not on the team":
                // activeIdentityPage (from resolveActivePage()) already confirmed real membership
                // moments ago via its own separate read, so coming back empty on the first try
                // almost always means THIS read failed, not that access actually changed - and
                // since this key (activeIdentityPage) won't change again on its own, a one-shot
                // failure here would otherwise wrongly stick until the person switches identity
                // away and back. A few quick retries clear that up; this never widens access,
                // only avoids narrowing it over a blip.
                for (attempt in 1..3) {
                    role = com.example.data.pages.PageService.roleOf(page.id, uid)
                    if (role.isNotEmpty()) break
                    if (attempt < 3) kotlinx.coroutines.delay(500)
                }
            }
            role
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { "" }
    }
    val actingAsOwnPage = com.example.data.pages.PageService.isOwnerRole(activePageRole)
    val canManagePageBusiness = com.example.data.pages.PageService.canManageBusiness(activePageRole)

    val notifications by repository.allNotifications.collectAsState(initial = emptyList())
    val unreadNotifsCount = remember(notifications) { notifications.count { !it.isRead } }

    val conversations by repository.conversations.collectAsState(initial = emptyList())
    val myChatUid = com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid.orEmpty()
    val chatReadVersion = com.example.ui.chat.ChatReadStore.version.intValue
    // My own threads with Pages I've messaged (now merged into ChatScreen's own list too - see
    // SalogRepository.observeMyPageConversations) - counted here so this bottom-nav badge agrees
    // with the "All"/"Chats" badges shown inside that screen.
    val myPageConvsFlow: kotlinx.coroutines.flow.Flow<List<PageConversation>> = remember(myChatUid) {
        if (myChatUid.isBlank()) kotlinx.coroutines.flow.flowOf(emptyList()) else repository.observeMyPageConversations(myChatUid)
    }
    val myPageConvs: List<PageConversation> by myPageConvsFlow.collectAsState(initial = emptyList())
    val unreadChatCount = remember(conversations, chatReadVersion, myChatUid, myPageConvs) {
        conversations.count { com.example.ui.chat.ChatReadStore.isUnread(it, myChatUid) } + myPageConvs.count { it.unreadForVisitor > 0 }
    }

    // While "acting as" a Page, the Chat tab shows that Page's own shared inbox instead of your
    // personal chats (see PageInboxScreen) - so its unread badge follows the Page's inbox too.
    val pageInboxConvsFlow: kotlinx.coroutines.flow.Flow<List<PageConversation>> = remember(activeIdentityPage?.id) {
        activeIdentityPage?.let { repository.observePageInbox(it.id) } ?: kotlinx.coroutines.flow.flowOf(emptyList())
    }
    val pageInboxConvs: List<PageConversation> by pageInboxConvsFlow.collectAsState(initial = emptyList())
    val chatTabBadge = if (activeIdentityPage != null) pageInboxConvs.count { it.unreadForPage > 0 } else unreadChatCount

    fun navigateTo(screen: SalogScreen) {
        if (currentScreen != screen) {
            screenStack.add(screen)
            currentScreen = screen
        }
    }

    // Switching bottom-nav tabs resets the stack (unlike navigateTo, which drills down) - shared
    // by SalogBottomBar's onSelectTab and by PageHomeScreen's "open inbox" quick action, so both
    // land on the Chat tab the same way a real tab tap would.
    fun selectTab(tab: SalogScreen) {
        // Home tapped while Home is showing: the feed goes back to its top (see HomeSignals)
        if (tab == SalogScreen.HOME && currentScreen == SalogScreen.HOME) com.example.ui.home.HomeSignals.reselected.tryEmit(Unit)
        screenStack.clear()
        screenStack.add(tab)
        currentScreen = tab
        if (tab == SalogScreen.CHAT) {
            activeChatConversationId = null
        }
        if (tab == SalogScreen.PROFILE) {
            selectedProfileUserId = null
        }
    }

    // A shared video link that was tapped (salog://video/<id>): the video is fetched if the phone does
    // not hold it, then shown first in the Videos tab - as a video tapped in Home is. One that cannot
    // be had (deleted, or no network) opens the Videos tab as usual and says so.
    val videoLinkContext = androidx.compose.ui.platform.LocalContext.current
    LaunchedEffect(Unit) {
        com.example.ui.videos.VideoLaunch.pendingLink.collect { id ->
            if (id == null) return@collect
            com.example.ui.videos.VideoLaunch.pendingLink.value = null
            val post = repository.fetchVideoPost(id)
            if (post != null) { com.example.ui.videos.VideoLaunch.opened = post; videosStartPostId = id }
            else android.widget.Toast.makeText(videoLinkContext, tr("That video is not available"), android.widget.Toast.LENGTH_SHORT).show()
            navigateTo(SalogScreen.VIDEOS)
        }
    }

    // A shared post link (salog://post/<id>): the post is fetched if the phone does not hold it, then opened.
    LaunchedEffect(Unit) {
        com.example.ui.videos.VideoLaunch.pendingPostLink.collect { id ->
            if (id == null) return@collect
            com.example.ui.videos.VideoLaunch.pendingPostLink.value = null
            if (repository.fetchPost(id) != null) { selectedPostId = id; navigateTo(SalogScreen.POST_DETAIL) }
            else android.widget.Toast.makeText(videoLinkContext, tr("That post is not available"), android.widget.Toast.LENGTH_SHORT).show()
        }
    }

    DisposableEffect(Unit) {
        // lets other screens (for example group posts) open a video in the Videos tab
        com.example.ui.videos.VideoLaunch.navigate = { postId -> videosStartPostId = postId; navigateTo(SalogScreen.VIDEOS) }
        onDispose { com.example.ui.videos.VideoLaunch.navigate = null }
    }

    fun goHome() {
        screenStack.clear()
        screenStack.add(SalogScreen.HOME)
        currentScreen = SalogScreen.HOME
    }

    fun navigateBack() {
        if (screenStack.size > 1) {
            screenStack.removeAt(screenStack.lastIndex)
            currentScreen = screenStack.last()
        } else {
            goHome()
        }
    }

    // Automatically redirect away from disabled features in real-time
    LaunchedEffect(homeConfig.nunaVideos, homeConfig.nunaKasuwa, homeConfig.nunaChat, homeConfig.nunaProfile) {
        if (!homeConfig.nunaVideos && currentScreen == SalogScreen.VIDEOS) {
            goHome()
        }
        if (!homeConfig.nunaKasuwa && currentScreen in listOf(SalogScreen.MARKETPLACE, SalogScreen.PRODUCT_DETAIL, SalogScreen.SELLER_DASHBOARD, SalogScreen.WALLET)) {
            goHome()
        }
        if (!homeConfig.nunaChat && currentScreen == SalogScreen.CHAT) {
            goHome()
        }
        if (!homeConfig.nunaProfile && currentScreen == SalogScreen.PROFILE) {
            goHome()
        }
    }

    // Handle back button on secondary screens
    if (currentScreen != SalogScreen.HOME) {
        BackHandler { navigateBack() }
    }

    var chatFullScreen by remember { mutableStateOf(false) }
    val inOpenChat = currentScreen == SalogScreen.CHAT && chatFullScreen

    val showMainTopBar = !inOpenChat && currentScreen in listOf(
        SalogScreen.HOME,
        SalogScreen.MARKETPLACE,
        SalogScreen.CHAT,
        SalogScreen.NOTIFICATIONS,
        SalogScreen.PROFILE
    )

    val showBottomBar = !inOpenChat && currentScreen in listOf(
        SalogScreen.HOME,
        SalogScreen.VIDEOS,
        SalogScreen.MARKETPLACE,
        SalogScreen.CHAT,
        SalogScreen.PROFILE
    )

    // The OS's own status bar (clock/signal/battery strip up top) and navigation bar (the
    // gesture/button strip down at the very bottom, below our own bottom bar) are outside
    // Compose's layout - fillMaxSize() can't paint under them. On most phones the video feed
    // draws edge-to-edge and nothing shows through, but not every phone allows that, so both
    // strips are set dark explicitly while on the Videos tab - otherwise either one can show as
    // a bright white break at the top or bottom of an otherwise dark, full-screen video. They're
    // set to the exact same pure black as the app's own bottom bar on that tab (not just "a dark
    // colour"), so all three strips read as one solid black instead of visibly different shades.
    // Leaving the tab restores them to whatever the app's own light/dark setting already uses
    // elsewhere.
    // The phone's own strips (clock and battery up top, its buttons below) match what is next to them: black on Videos,
    // the white (dark at night) of the bars everywhere else.
    val systemBarsView = LocalView.current
    val bandOnTop = false
    LaunchedEffect(currentScreen, isDarkMode, bandOnTop) {
        try {
            var ctx: android.content.Context? = systemBarsView.context
            while (ctx is android.content.ContextWrapper && ctx !is android.app.Activity) ctx = ctx.baseContext
            val window = (ctx as? android.app.Activity)?.window ?: return@LaunchedEffect
            val isVideos = currentScreen == SalogScreen.VIDEOS
            val statusColor = when {
                isVideos -> Color.Black
                bandOnTop -> ColorTheme.band
                else -> ColorTheme.surface
            }
            val navColor = if (isVideos) Color.Black else ColorTheme.surface
            window.statusBarColor = statusColor.toArgb()
            window.navigationBarColor = navColor.toArgb()
            val insetsController = androidx.core.view.WindowCompat.getInsetsController(window, systemBarsView)
            insetsController.isAppearanceLightStatusBars = !(isVideos || bandOnTop || isDarkMode)
            insetsController.isAppearanceLightNavigationBars = !(isVideos || isDarkMode)
        } catch (_: Throwable) {}
    }

    // Scroll-away header, like X: scrolling down the feed slides it out of view to give the
    // content more room; scrolling back up brings it straight back. 1f = fully shown, 0f = fully
    // hidden. We shrink the header's actual measured height (not just its paint position) so
    // Scaffold reclaims the space for the content underneath as it collapses. The bottom nav bar
    // stays fixed and does not move — people who aren't used to a moving nav bar found it made
    // the app harder to use, so only the top header collapses now.
    val density = LocalDensity.current
    val barsAnimScope = rememberCoroutineScope()
    var topBarFullHeightPx by remember { mutableStateOf(0f) }
    // Plain, directly-written state — not an Animatable — so the finger's own motion updates it
    // with zero coroutine latency. Routing every single drag delta through a launched coroutine
    // (the previous approach) could leave the very first delta of a fresh gesture waiting a frame
    // to actually be picked up, which is what looked like the header "about to move, then
    // catching/sticking" for a moment right as a scroll starts. A real animation (a coroutine) is
    // only used for the settle step below, which is a one-off per gesture, not a per-frame cost.
    var barsShownFraction by remember { mutableStateOf(1f) }
    var settleJob by remember { mutableStateOf<Job?>(null) }

    val barsNestedScrollConnection = remember {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                // Only react to the user's own finger here. A fling keeps dispatching scroll for
                // a little while after the finger lifts, and tracking every one of those frames
                // 1:1 on top of the list's own fling deceleration was what made the bar visibly
                // tremble once the scroll "stopped" — onPostFling below is what actually settles
                // it, in one smooth move, once the fling is done.
                if (source != NestedScrollSource.Drag) return Offset.Zero
                // The finger has taken back control — stop any settle animation still finishing
                // from the previous gesture so it can't fight with this one.
                settleJob?.cancel()
                val hidePx = topBarFullHeightPx
                if (hidePx <= 0f) return Offset.Zero
                barsShownFraction = (barsShownFraction + available.y / hidePx).coerceIn(0f, 1f)
                return Offset.Zero
            }

            override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
                // Scrolling has now actually stopped. Settle the header the rest of the way to
                // whichever end it's closer to (or the direction being flung), instead of
                // leaving it parked at some in-between height that's prone to jitter.
                val flingVelocity = consumed.y + available.y
                val target = when {
                    flingVelocity > 200f -> 1f
                    flingVelocity < -200f -> 0f
                    else -> if (barsShownFraction >= 0.5f) 1f else 0f
                }
                settleJob = barsAnimScope.launch {
                    animate(
                        initialValue = barsShownFraction,
                        targetValue = target,
                        animationSpec = tween(220)
                    ) { value, _ -> barsShownFraction = value }
                }
                return Velocity.Zero
            }
        }
    }
    // A fresh screen (or tab) always starts with the header fully visible.
    LaunchedEffect(currentScreen) {
        settleJob?.cancel()
        barsShownFraction = 1f
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0.dp),
        topBar = {
            if (showMainTopBar) {
                val heightModifier = if (topBarFullHeightPx > 0f) {
                    Modifier.height(with(density) { (topBarFullHeightPx * barsShownFraction).toDp() })
                } else Modifier
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(heightModifier)
                        .clipToBounds()
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .align(Alignment.BottomStart)
                            // The outer Box's shrinking height() is a tight constraint that would
                            // otherwise propagate down and force SalogTopBar to compress/overlap its
                            // own content as it runs out of room. wrapContentHeight(unbounded = true)
                            // makes this Box ignore that constraint and always measure SalogTopBar at
                            // its real, full height; only the outer clipToBounds() hides the part that
                            // no longer fits, which is what actually produces a clean slide instead of
                            // a squished/overlapping bar.
                            .wrapContentHeight(unbounded = true, align = Alignment.Bottom)
                            .onSizeChanged { topBarFullHeightPx = it.height.toFloat() }
                    ) {
                        SalogTopBar(
                            title = "Salog",
                            unreadNotifsCount = unreadNotifsCount,
                            // Opens post search - a core social feature of its own, so unlike the
                            // Marketplace shortcut this used to be, it is never gated behind
                            // homeConfig.nunaKasuwa (see SalogTopBar's own "if (onSearchClick != null)"
                            // for why null, not a no-op lambda, is how this button would be hidden if it
                            // ever needed to be).
                            onSearchClick = { navigateTo(SalogScreen.POST_SEARCH) },
                            onNotificationsClick = {
                                navigateTo(SalogScreen.NOTIFICATIONS)
                            }
                        )
                    }
                }
            }
        },
        bottomBar = {
            // Fixed in place — doesn't hide or move on scroll (see the comment above the
            // nested-scroll connection for why).
            if (showBottomBar) {
                SalogBottomBar(
                    currentScreen = currentScreen,
                    homeConfig = homeConfig,
                    unreadChatCount = chatTabBadge,
                    onSelectTab = ::selectTab
                )
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .nestedScroll(barsNestedScrollConnection)
        ) {
            com.example.ui.components.OfflineBanner()
            // Non-intrusive alert banner when maintenance_mode is active
            AnimatedVisibility(
                visible = homeConfig.maintenanceMode,
                enter = fadeIn() + expandVertically(),
                exit = fadeOut() + shrinkVertically()
            ) {
                MaintenanceBanner()
            }
            // Chat messages and/or new comments paused by an admin (app controls): said once, at the top, so a message
            // or a comment that will not go is never a surprise. The rules and the server refuse them meanwhile.
            val pausedWords = listOfNotNull(if (homeConfig.chatPaused) "chat messages" else null, if (homeConfig.commentsPaused) "new comments" else null)
            AnimatedVisibility(
                visible = pausedWords.isNotEmpty(),
                enter = fadeIn() + expandVertically(),
                exit = fadeOut() + shrinkVertically()
            ) {
                MaintenanceBanner(text = pausedWords.joinToString(" and ").replaceFirstChar { it.uppercase() } + " are paused for a short while. Everything else works as usual.")   // said in the language by MaintenanceBanner (whole sentences in i18n)
            }
            // Always visible while a Page is active, on every tab, so identity is never ambiguous.
            AnimatedVisibility(
                visible = activeIdentityPage != null,
                enter = fadeIn() + expandVertically(),
                exit = fadeOut() + shrinkVertically()
            ) {
                activeIdentityPage?.let { page ->
                    ActingAsPageBanner(page = page, onSwitchBack = { repository.setActiveIdentity(null) })
                }
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) {
                // Home keeps its own rememberSaveable state (scroll position, feed order, selected tab)
                // even while another screen is showing. There is no NavHost/back-stack here, only this
                // Crossfade+when, so without this HomeScreen's whole composition - and every remember in
                // it - gets torn down and rebuilt from scratch every time you navigate away and back,
                // e.g. opening a post's comments and returning used to reset Home's feed order
                // (including re-rolling "For You"'s random jitter) and scroll position. Scoped to just
                // Home (a fixed key, not `screen`) rather than every destination, since several other
                // screens are parameterized by a changing id (which chat, whose profile, which product)
                // that a blanket same-key wrap could otherwise mix up between two different visits.
                val screenState = rememberSaveableStateHolder()
                Crossfade(targetState = currentScreen, label = "screen_transition") { screen ->
                    when (screen) {
                        SalogScreen.HOME -> {
                            // Home always stays the everyone-you-follow feed, whether "acting as" a
                            // Page or not - see the PROFILE branch below for where that identity
                            // actually changes what's shown, same as real Facebook/Instagram.
                            screenState.SaveableStateProvider("home") {
                            HomeScreen(
                                repository = repository,
                                onNavigateToPage = { pageId ->
                                    selectedPageId = pageId
                                    selectedGroupId = null
                                    navigateTo(SalogScreen.GROUPS_PAGES)
                                },
                                onNavigateToGroup = { groupId ->
                                    selectedPageId = null
                                    selectedGroupId = groupId
                                    navigateTo(SalogScreen.GROUPS_PAGES)
                                },
                                onNavigateToProduct = { prodId ->
                                    if (homeConfig.nunaKasuwa) {
                                        selectedProductId = prodId
                                        navigateTo(SalogScreen.PRODUCT_DETAIL)
                                    }
                                },
                                onNavigateToMarketplace = {
                                    if (homeConfig.nunaKasuwa) {
                                        navigateTo(SalogScreen.MARKETPLACE)
                                    }
                                },
                                onNavigateToCreatePost = {
                                    navigateTo(SalogScreen.CREATE_POST)
                                },
                                onNavigateToPostDetail = { postId ->
                                    selectedPostId = postId
                                    navigateTo(SalogScreen.POST_DETAIL)
                                },
                                onNavigateToChat = { convId ->
                                    if (homeConfig.nunaChat) {
                                        activeChatConversationId = convId
                                        navigateTo(SalogScreen.CHAT)
                                    }
                                },
                                onNavigateToProfile = { userId ->
                                    if (homeConfig.nunaProfile) {
                                        selectedProfileUserId = userId
                                        navigateTo(SalogScreen.PROFILE)
                                    }
                                },
                                onNavigateToVideos = { postId ->
                                    videosStartPostId = postId
                                    navigateTo(SalogScreen.VIDEOS)
                                }
                            )
                            }
                        }

                        SalogScreen.VIDEOS -> {
                            VideosScreen(
                                repository = repository,
                                initialPostId = videosStartPostId,
                                onInitialPostShown = { videosStartPostId = null },
                                onNavigateToCreateVideo = { navigateTo(SalogScreen.CREATE_POST) },
                                onProductClick = { prodId ->
                                    selectedProductId = prodId
                                    navigateTo(SalogScreen.PRODUCT_DETAIL)
                                },
                                onNavigateToProfile = { userId ->
                                    if (homeConfig.nunaProfile) {
                                        selectedProfileUserId = userId
                                        navigateTo(SalogScreen.PROFILE)
                                    }
                                },
                                onNavigateToPage = { pageId ->
                                    selectedPageId = pageId
                                    selectedGroupId = null
                                    navigateTo(SalogScreen.GROUPS_PAGES)
                                }
                            )
                        }

                        SalogScreen.MARKETPLACE -> {
                            MarketplaceScreen(
                                repository = repository,
                                onProductClick = { prodId ->
                                    selectedProductId = prodId
                                    navigateTo(SalogScreen.PRODUCT_DETAIL)
                                },
                                onOpenSellerDashboard = {
                                    navigateTo(SalogScreen.SELLER_DASHBOARD)
                                },
                                onOpenWallet = {
                                    navigateTo(SalogScreen.WALLET)
                                },
                                onOpenOrderCenter = {
                                    navigateTo(SalogScreen.ORDER_CENTER)
                                }
                            )
                        }

                        SalogScreen.CHAT -> {
                            val actingPage = activeIdentityPage
                            if (actingPage != null) {
                                com.example.ui.chat.PageInboxScreen(
                                    repository = repository,
                                    page = actingPage,
                                    // Only meaningful when it is actually this Page's own conversation
                                    // (see the identity-switch effect above) - otherwise just opens the inbox list.
                                    initialConversationId = activeChatConversationId
                                        ?.takeIf { it.startsWith("pgconv_${actingPage.id}_") },
                                    onConversationOpenChanged = { chatFullScreen = it }
                                )
                            } else {
                                ChatScreen(
                                    repository = repository,
                                    initialConversationId = activeChatConversationId,
                                    onConversationOpenChanged = { chatFullScreen = it },
                                    onNavigateToCheckout = { prodId, _ ->
                                        if (prodId.isNotBlank()) {
                                            selectedProductId = prodId
                                            navigateTo(SalogScreen.PRODUCT_DETAIL)
                                        }
                                    }
                                )
                            }
                        }

                        SalogScreen.NOTIFICATIONS -> {
                            NotificationsScreen(
                                repository = repository,
                                onNavigateToOrder = {
                                    // The owner's Personal identity is the one view that always shows
                                    // every order, personal or any Page's, unscoped (canManagePageBusiness/
                                    // pageOrders above only ever narrow a Page's own view down from that).
                                    // So switching back to Personal before opening Order Center is still
                                    // the surest way to make sure whichever order this notification is
                                    // about is actually there to find, whatever identity was active when
                                    // it arrived - tapping one while "acting as" a Page used to dead-end
                                    // on PersonalOnlyBlock instead of opening the order; this way the tap
                                    // just works, the same as it would if you were already in Personal.
                                    if (activeIdentityPage != null) repository.setActiveIdentity(null)
                                    navigateTo(SalogScreen.ORDER_CENTER)
                                },
                                // "price dropped / back in stock" and "your listing was approved" open the listing
                                onOpenProduct = { prodId ->
                                    selectedProductId = prodId
                                    navigateTo(SalogScreen.PRODUCT_DETAIL)
                                },
                                // a like, comment or reply opens its post (fetched if this phone does not hold it)
                                onOpenPost = { postId -> com.example.ui.videos.VideoLaunch.pendingPostLink.value = postId },
                                onOpenProfile = { userId ->
                                    if (homeConfig.nunaProfile) { selectedProfileUserId = userId; navigateTo(SalogScreen.PROFILE) }
                                }
                            )
                        }

                        SalogScreen.PROFILE -> {
                            val actingPage = activeIdentityPage
                            if (actingPage != null && selectedProfileUserId == null) {
                                // Your own Profile tab becomes this Page's dashboard while "acting
                                // as" it - your personal profile/settings are not reachable from
                                // here; switch back to Personal first (same switcher, now inside
                                // PageHomeScreen). A profile you navigated to on purpose
                                // (selectedProfileUserId set, e.g. tapping someone's name) is never
                                // hijacked by this - it always opens the real ProfileScreen below.
                                com.example.ui.home.PageHomeScreen(
                                    repository = repository,
                                    page = actingPage,
                                    unreadInboxCount = chatTabBadge,
                                    onOpenInbox = { selectTab(SalogScreen.CHAT) },
                                    onViewPublicPage = {
                                        selectedPageId = actingPage.id
                                        selectedGroupId = null
                                        navigateTo(SalogScreen.GROUPS_PAGES)
                                    },
                                    onNavigateToCreatePost = {
                                        navigateTo(SalogScreen.CREATE_POST)
                                    },
                                    onNavigateToPostDetail = { postId ->
                                        selectedPostId = postId
                                        navigateTo(SalogScreen.POST_DETAIL)
                                    }
                                )
                            } else {
                                ProfileScreen(
                                    repository = repository,
                                    onNavigateToProduct = { prodId ->
                                        selectedProductId = prodId
                                        navigateTo(SalogScreen.PRODUCT_DETAIL)
                                    },
                                    onNavigateToSellerDashboard = {
                                        navigateTo(SalogScreen.SELLER_DASHBOARD)
                                    },
                                    onNavigateToOrderCenter = {
                                        navigateTo(SalogScreen.ORDER_CENTER)
                                    },
                                    onNavigateToChat = { convId ->
                                        if (homeConfig.nunaChat) {
                                            activeChatConversationId = convId
                                            navigateTo(SalogScreen.CHAT)
                                        }
                                    },
                                    onNavigateToNotifications = {
                                        navigateTo(SalogScreen.NOTIFICATIONS)
                                    },
                                    onNavigateToAdminDashboard = {
                                        navigateTo(SalogScreen.ADMIN_DASHBOARD)
                                    },
                                    targetUserId = selectedProfileUserId,
                                    userProfile = userProfile,
                                    onSignOut = onSignOut
                                )
                            }
                        }

                        SalogScreen.PRODUCT_DETAIL -> {
                            val pid = selectedProductId ?: ""
                            ProductDetailScreen(
                                productId = pid,
                                repository = repository,
                                onBack = { navigateBack() },
                                onVisitShop = { isPage, id ->
                                    if (isPage) {
                                        selectedPageId = id
                                        selectedGroupId = null
                                        navigateTo(SalogScreen.GROUPS_PAGES)
                                    } else {
                                        selectedProfileUserId = id
                                        navigateTo(SalogScreen.PROFILE)
                                    }
                                },
                                onOrderSuccess = {
                                    navigateTo(SalogScreen.ORDER_CENTER)
                                },
                                onNavigateToChat = { convId ->
                                    if (homeConfig.nunaChat) {
                                        activeChatConversationId = convId
                                        navigateTo(SalogScreen.CHAT)
                                    }
                                },
                                onOpenProduct = { selectedProductId = it }
                            )
                        }

                        SalogScreen.ORDER_CENTER -> {
                            if (activeIdentityPage != null && !canManagePageBusiness) {
                                PersonalOnlyBlock(walletOnly = false, onBack = { navigateBack() })
                            } else {
                                OrderCenterScreen(
                                    repository = repository,
                                    initialOrderId = initialOrderId,
                                    onBack = { navigateBack() },
                                    onNavigateToChat = { convId ->
                                        if (homeConfig.nunaChat) {
                                            activeChatConversationId = convId
                                            navigateTo(SalogScreen.CHAT)
                                        }
                                    }
                                )
                            }
                        }

                        SalogScreen.SELLER_DASHBOARD -> {
                            if (activeIdentityPage != null && !canManagePageBusiness) {
                                PersonalOnlyBlock(walletOnly = false, onBack = { navigateBack() })
                            } else {
                                SellerDashboardScreen(
                                    repository = repository,
                                    onBack = { navigateBack() },
                                    onOpenOrderDetails = {
                                        navigateTo(SalogScreen.ORDER_CENTER)
                                    }
                                )
                            }
                        }

                        SalogScreen.WALLET -> {
                            if (activeIdentityPage != null && !actingAsOwnPage) {
                                PersonalOnlyBlock(walletOnly = true, onBack = { navigateBack() })
                            } else {
                                SellerDashboardScreen(
                                    repository = repository,
                                    walletMode = true,
                                    onBack = { navigateBack() },
                                    onOpenOrderDetails = {
                                        navigateTo(SalogScreen.ORDER_CENTER)
                                    }
                                )
                            }
                        }

                        SalogScreen.GROUPS_PAGES -> {
                            if (!homeConfig.nunaGroups) {
                                // Admin emergency switch (app_settings/home_config -> nuna_groups): hides this
                                // whole screen for everyone within seconds, no app update needed. Gated once
                                // here rather than at every button that opens GROUPS_PAGES, so no entry point
                                // can be missed - same approach as PersonalOnlyBlock below.
                                FeatureTemporarilyUnavailableBlock(onBack = { selectedGroupId = null; navigateBack() })
                            } else {
                                GroupsPagesScreen(
                                    repository = repository,
                                    selectedPageIdToOpen = selectedPageId,
                                    groupIdToOpen = selectedGroupId,
                                    onNavigateToProduct = { prodId ->
                                        selectedProductId = prodId
                                        navigateTo(SalogScreen.PRODUCT_DETAIL)
                                    },
                                    onBack = { selectedGroupId = null; navigateBack() },
                                    onOpenPost = { postId ->
                                        selectedPostId = postId
                                        navigateTo(SalogScreen.POST_DETAIL)
                                    },
                                    onCreatePost = { navigateTo(SalogScreen.CREATE_POST) },
                                    onNavigateToChat = { convId ->
                                        if (homeConfig.nunaChat) {
                                            activeChatConversationId = convId
                                            navigateTo(SalogScreen.CHAT)
                                        }
                                    }
                                )
                            }
                        }

                        SalogScreen.CREATE_POST -> {
                            com.example.ui.home.CreatePostScreen(
                                repository = repository,
                                onBack = { navigateBack() },
                                onPostPublished = { navigateBack() }
                            )
                        }

                        SalogScreen.POST_DETAIL -> {
                            val pid = selectedPostId ?: ""
                            com.example.ui.home.PostDetailScreen(
                                postId = pid,
                                repository = repository,
                                onBack = { navigateBack() }
                            )
                        }

                        SalogScreen.POST_SEARCH -> {
                            com.example.ui.home.PostSearchScreen(
                                repository = repository,
                                onBack = { navigateBack() },
                                onOpenPost = { postId ->
                                    selectedPostId = postId
                                    navigateTo(SalogScreen.POST_DETAIL)
                                }
                            )
                        }

                        SalogScreen.ADMIN_DASHBOARD -> {
                            // Admin lives in the secure web page (/admin), never inside the public app.
                            LaunchedEffect(Unit) { navigateBack() }
                        }
                    }
                }
            }
        }
    }
}

// How tall the bar's own content is, not counting the phone's gesture/button strip added below
// it. Material3's ready-made NavigationBar reserves a fixed 80dp regardless of what's inside it -
// this bar is built from a plain Row instead so it can actually be this much shorter, taking up
// noticeably less of the screen.
private val BOTTOM_BAR_CONTENT_HEIGHT = 58.dp

@Composable
fun SalogBottomBar(
    currentScreen: SalogScreen,
    homeConfig: HomeConfig = HomeConfig(),
    unreadChatCount: Int = 0,
    onSelectTab: (SalogScreen) -> Unit
) {
    // Videos is a full-screen, edge-to-edge video feed (like the screenshot people are used to
    // elsewhere) - the bar below it, and the phone's own strip right under it, switch to pure
    // black there only (matched exactly, not just "a dark color"), so the two disappear into the
    // video as one solid strip instead of two different-looking dark shades. Every other tab
    // keeps the normal light bar.
    val isVideosTab = currentScreen == SalogScreen.VIDEOS
    val barContainerColor = if (isVideosTab) Color.Black else MaterialTheme.colorScheme.surface
    val barBorderColor = if (isVideosTab) Color.Black else MaterialTheme.colorScheme.outlineVariant
    val barUnselectedColor = if (isVideosTab) ColorTheme.darkTextSecondary else MaterialTheme.colorScheme.onSurfaceVariant

    val navItems = buildList {
        add(NavEntry("Home", SalogScreen.HOME, Icons.Default.Home, Icons.Outlined.Home))
        if (homeConfig.nunaVideos) {
            add(NavEntry("Videos", SalogScreen.VIDEOS, Icons.Default.PlayCircle, Icons.Outlined.PlayCircleOutline))
        }
        if (homeConfig.nunaKasuwa) {
            add(NavEntry("Market", SalogScreen.MARKETPLACE, Icons.Default.ShoppingBag, Icons.Outlined.ShoppingBag))
        }
        if (homeConfig.nunaChat) {
            add(NavEntry("Chat", SalogScreen.CHAT, Icons.Default.ChatBubble, Icons.Outlined.ChatBubbleOutline, unreadChatCount))
        }
        if (homeConfig.nunaProfile) {
            add(NavEntry("Profile", SalogScreen.PROFILE, Icons.Default.Person, Icons.Outlined.Person))
        }
    }

    Surface(
        color = barContainerColor,
        modifier = Modifier
            .fillMaxWidth()
            .animateContentSize()
            .windowInsetsPadding(WindowInsets.navigationBars)
            .border(
                androidx.compose.foundation.BorderStroke(0.8.dp, barBorderColor)
            )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(BOTTOM_BAR_CONTENT_HEIGHT)
                .padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.SpaceAround,
            verticalAlignment = Alignment.CenterVertically
        ) {
            navItems.forEach { item ->
                val isSelected = currentScreen == item.screen
                val itemColor = if (isSelected) ColorTheme.brand else barUnselectedColor
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                    modifier = Modifier
                        .fillMaxHeight()
                        .weight(1f)
                        .clip(androidx.compose.foundation.shape.RoundedCornerShape(10.dp))
                        .clickable(onClick = { onSelectTab(item.screen) })
                        .testTag("nav_item_${item.label.lowercase()}")
                ) {
                    Box {
                        Icon(
                            imageVector = if (isSelected) item.selectedIcon else item.unselectedIcon,
                            contentDescription = tr(item.label),
                            tint = itemColor,
                            modifier = Modifier.size(22.dp)
                        )
                        if (item.badgeCount > 0) {
                            Surface(
                                shape = CircleShape,
                                color = ColorTheme.brand,
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .offset(x = 6.dp, y = (-4).dp)
                            ) {
                                Text(
                                    text = if (item.badgeCount > 9) "9+" else "${item.badgeCount}",
                                    color = Color.White,
                                    fontSize = 9.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp)
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = tr(item.label),
                        color = itemColor,
                        fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
                        fontSize = 10.sp
                    )
                }
            }
        }
    }
}

data class NavEntry(
    val label: String,
    val screen: SalogScreen,
    val selectedIcon: ImageVector,
    val unselectedIcon: ImageVector,
    val badgeCount: Int = 0
)

/** Slim reminder shown on every tab while this phone is "acting as" a Page: says which one, and
 *  gives a one-tap way back to the person's own account. See ActiveIdentityStore. */
@Composable
private fun ActingAsPageBanner(page: SalogPage, onSwitchBack: () -> Unit) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = ColorTheme.primaryTint,
        contentColor = ColorTheme.primary
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(Icons.Default.Storefront, contentDescription = null, tint = ColorTheme.primary, modifier = Modifier.size(16.dp))
            Text(
                tr("Acting as ${page.name}"),
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.SemiBold,
                color = ColorTheme.primary,
                maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            TextButton(onClick = onSwitchBack, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp)) {
                Text(tr("Switch back"), fontWeight = FontWeight.Bold, fontSize = 12.sp, color = ColorTheme.primary)
            }
        }
    }
}

/**
 * Shown instead of a feature's real screen when an admin has switched it off from the web admin
 * panel (app_settings/home_config, e.g. nuna_groups) - a fast, no-app-update way to pull a feature
 * from view during a moderation or security issue. Mirrors PersonalOnlyBlock's style below.
 */
@Composable
private fun FeatureTemporarilyUnavailableBlock(onBack: () -> Unit) {
    Box(Modifier.fillMaxSize().background(ColorTheme.background), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
            Text(
                tr("Temporarily unavailable"),
                color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp, textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(6.dp))
            Text(
                tr("This part of Salog is briefly turned off. Please check back soon."),
                color = ColorTheme.textSecondary, fontSize = 13.5.sp, textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(16.dp))
            OutlinedButton(onClick = onBack) { Text(tr("Go back")) }
        }
    }
}

/**
 * Shown instead of Wallet (always, for anyone but the owner), or Seller Dashboard/Order Center
 * (only for a plain editor - see canManagePageBusiness above), to someone "acting as" a Page they
 * are on the team of but may not fully manage. Wallet is real money that belongs to the Page's
 * actual owner, so nobody else may reach it just by switching identity, even though the owner
 * themselves now can. Sell/Orders, though, also open for an admin of the team, so this same block
 * reached from there (walletOnly = false) tells a blocked editor who they can ask instead of just
 * "owner only" - an admin colleague can help too, not only the owner. One guard here covers every
 * way in (the Marketplace screen's own buttons, deep links between these screens, etc.) rather
 * than hiding each entry point separately.
 */
@Composable
private fun PersonalOnlyBlock(walletOnly: Boolean, onBack: () -> Unit) {
    Box(Modifier.fillMaxSize().background(ColorTheme.background), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
            Text(
                tr(if (walletOnly) "This is for the Page's owner only" else "This needs the Page's owner or an admin"),
                color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp, textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(6.dp))
            Text(
                tr(if (walletOnly)
                    "Wallet shows the owner's own balance and bank details, so only they can open it while acting as the Page. Switch back to Personal (from the account switcher on Profile) to see your own account."
                else
                    "Selling and managing orders for this Page needs the owner or an admin on its team. Ask one of them, or ask the owner to make you an admin from the Page's Manage Team screen. Switch back to Personal (from the account switcher on Profile) to see your own account."),
                color = ColorTheme.textSecondary, fontSize = 13.5.sp, textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(16.dp))
            OutlinedButton(onClick = onBack) { Text(tr("Go back")) }
        }
    }
}

/**
 * Non-intrusive alert banner displayed at the top when maintenance_mode is active in Firestore "app_settings/home_config".
 */
@Composable
fun MaintenanceBanner(
    modifier: Modifier = Modifier,
    text: String = "System Maintenance in Progress: Some platform services may be temporarily limited."
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = Color(0xFFFFF3CD),
        contentColor = Color(0xFF856404),
        border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFFFEEBA)),
        tonalElevation = 2.dp
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(
                imageVector = Icons.Default.Warning,
                contentDescription = tr("Maintenance Warning"),
                tint = Color(0xFFD39E00),
                modifier = Modifier.size(18.dp)
            )
            Text(
                text = tr(text),
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Medium,
                color = Color(0xFF856404),
                modifier = Modifier.weight(1f)
            )
        }
    }
}


/** The version number of this installed build (CI numbers each build higher than the last). Not
 *  private: AuthWrapper reuses this to gate the Login/SignUp screens with the same check below. */
fun installedVersionCode(context: android.content.Context): Long = try {
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    if (android.os.Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
} catch (_: Throwable) { Long.MAX_VALUE }   // if we cannot tell, never block the person

// Not private: AuthWrapper shows this same screen for the signed-out Login/SignUp screens too.
/** Shown on every screen while an admin has closed the app (app_settings/home_config: app_closed). It goes away by
 *  itself the moment the app is opened again - the config is listened to live. */
@Composable
fun AppClosedScreen(message: String) {
    Surface(modifier = Modifier.fillMaxSize(), color = Color.White) {
        Column(
            modifier = Modifier.fillMaxSize().padding(32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Box(
                modifier = Modifier.size(84.dp).clip(androidx.compose.foundation.shape.CircleShape)
                    .background(com.example.ui.theme.ColorTheme.brand.copy(alpha = 0.10f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Default.Schedule, null, tint = com.example.ui.theme.ColorTheme.brand, modifier = Modifier.size(42.dp))
            }
            Spacer(Modifier.height(22.dp))
            Text(tr("Salog is closed for now"), fontSize = 22.sp, fontWeight = FontWeight.Bold, color = com.example.ui.theme.ColorTheme.textPrimary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            Spacer(Modifier.height(10.dp))
            Text(
                tr(message.ifBlank { "We will be back soon. Your account, your money and your messages are safe. This screen goes away by itself when Salog opens again." }),
                fontSize = 14.sp, lineHeight = 21.sp, color = com.example.ui.theme.ColorTheme.textSecondary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )
        }
    }
}

@Composable
fun UpdateRequiredScreen(message: String, updateUrl: String) {
    val context = androidx.compose.ui.platform.LocalContext.current
    Surface(modifier = Modifier.fillMaxSize(), color = Color.White) {
        Column(
            modifier = Modifier.fillMaxSize().padding(32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Box(
                modifier = Modifier.size(84.dp).clip(androidx.compose.foundation.shape.CircleShape)
                    .background(com.example.ui.theme.ColorTheme.brand.copy(alpha = 0.10f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Default.SystemUpdate, null, tint = com.example.ui.theme.ColorTheme.brand, modifier = Modifier.size(42.dp))
            }
            Spacer(Modifier.height(22.dp))
            Text(tr("Update required"), fontSize = 22.sp, fontWeight = FontWeight.Bold, color = com.example.ui.theme.ColorTheme.textPrimary)
            Spacer(Modifier.height(10.dp))
            Text(
                tr(message.ifBlank { "This version of Salog is too old. Please install the latest version to keep buying, selling and chatting safely." }),
                fontSize = 14.sp, lineHeight = 21.sp, color = com.example.ui.theme.ColorTheme.textSecondary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )
            if (updateUrl.isNotBlank()) {
                Spacer(Modifier.height(26.dp))
                Button(
                    onClick = {
                        try {
                            context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(updateUrl)).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
                        } catch (_: Throwable) {}
                    },
                    modifier = Modifier.fillMaxWidth().textHeight(52.dp),
                    shape = androidx.compose.foundation.shape.RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.brand, contentColor = Color.White)
                ) { Text(tr("Update now"), fontWeight = FontWeight.Bold, fontSize = 15.sp) }
            }
        }
    }
}

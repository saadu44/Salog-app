package com.example.ui.profile

import com.example.ui.components.textHeight
import com.example.util.safeFlow
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.util.Base64
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.filled.AccountBox
import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AddAPhoto
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Create
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Storefront
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DynamicFeed
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.PlayCircleOutline
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.ShoppingBag
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.TabRow
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.model.Post
import com.example.data.model.Product
import com.example.data.model.User
import com.example.data.model.UserProfile
import com.example.data.repository.SalogRepository
import com.example.ui.home.CommentsSheet
import com.example.ui.home.resolveMediaModel
import com.example.ui.home.sharePost
import com.example.ui.components.ProductCard
import com.example.ui.components.ReauthPasswordDialog
import com.example.ui.components.rememberNavBarSafeBottom
import com.example.ui.marketplace.ProductUploadDialog
import com.example.ui.theme.ColorTheme
import com.example.ui.theme.AccentGold
import com.example.ui.theme.AccentGoldBg
import com.example.ui.theme.SalogGreen
import com.example.ui.theme.SalogPurplePrimary
import com.example.ui.theme.SalogPurpleTint
import com.example.util.OwnershipUtils
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import java.nio.ByteBuffer

@Composable
fun ProfileScreen(
    repository: SalogRepository,
    onNavigateToProduct: (String) -> Unit,
    onNavigateToSellerDashboard: () -> Unit,
    onNavigateToOrderCenter: () -> Unit,
    onNavigateToChat: (conversationId: String?) -> Unit = {},
    onNavigateToNotifications: () -> Unit = {},
    onNavigateToAdminDashboard: () -> Unit = {},
    targetUserId: String? = null,
    userProfile: UserProfile? = null,
    onSignOut: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    val user by repository.currentUser.collectAsState(initial = null)
    val homeConfig by repository.homeConfig.collectAsState()
    val u = remember(user, userProfile) {
        if (userProfile != null) {
            (user ?: User()).copy(
                id = userProfile.userId.ifEmpty { (user ?: User()).id },
                displayName = userProfile.fullName.ifEmpty { (user ?: User()).displayName },
                username = userProfile.username.ifEmpty { (user ?: User()).username },
                email = userProfile.email.ifEmpty { (user ?: User()).email },
                avatarUrl = (user ?: User()).avatarUrl.ifEmpty { userProfile.profilePicUrl }
            )
        } else {
            user ?: User()
        }
    }
    val activeUid = remember(u) {
        OwnershipUtils.resolveCurrentUid(u).ifBlank { u.id }
    }

    // Pages this person can switch into (owns, or is on the team of) - and whichever one (if any)
    // this phone is currently "acting as". See ActiveIdentityStore / the switcher pill below.
    // allPages only has rows once ensurePagesSync() has run at least once this app
    // session (GroupsPagesScreen/CreatePostScreen/CommunityHubSheet already call it on
    // their own entry) - without also starting it here, a person who opens Profile
    // before ever visiting one of those stays on an empty local list, so myPages below
    // comes back empty and the switcher pill never shows, even though myTeamPageIds
    // correctly resolves. Calling it is safe to repeat; it no-ops if already running.
    LaunchedEffect(Unit) { repository.ensurePagesSync() }
    val allPagesList by repository.allPages.collectAsState(initial = emptyList())
    val myTeamPageIds by produceState(emptyList<String>(), activeUid) {
        value = if (activeUid.isBlank()) emptyList() else com.example.data.pages.PageService.teamPageIds(activeUid)
    }
    val myPages = remember(allPagesList, activeUid, myTeamPageIds) {
        allPagesList.filter { activeUid.isNotBlank() && (it.ownerId == activeUid || it.id in myTeamPageIds) }
    }
    val identityVersion = com.example.data.identity.ActiveIdentityStore.version.intValue
    val activePage = remember(myPages, identityVersion) {
        @Suppress("UNUSED_EXPRESSION") identityVersion
        com.example.data.identity.ActiveIdentityStore.activePageId()?.let { id -> myPages.find { it.id == id } }
    }

    var otherUser by remember(targetUserId) { mutableStateOf<User?>(null) }
    var otherBanned by remember(targetUserId) { mutableStateOf(false) }
    // Was I following this person when their numbers were read? (the Followers number shown follows my own tap from there)
    var followedWhenLoaded by remember(targetUserId) { mutableStateOf(false) }
    val isViewingOther = !targetUserId.isNullOrBlank() && targetUserId != activeUid

    LaunchedEffect(targetUserId, activeUid) {
        if (isViewingOther && targetUserId != null) {
            try {
                run {
                    val fs = com.google.firebase.firestore.FirebaseFirestore.getInstance()
                    val doc = fs.collection("users").document(targetUserId).get().await()
                    // An account Salog banned is not shown: not its name, its picture, its posts or its shop.
                    otherBanned = doc.exists() && doc.get("banned") == true
                    otherUser = if (doc.exists() && !otherBanned) {
                        val verified = doc.get("isVerified") == true
                        // The name the person shows everywhere else (displayName first, as search, chat and
                        // notifications read it), and never a reserved one ("Salog Support") on an account
                        // Salog did not verify - this screen read fullName first and checked nothing.
                        val shown = listOf(doc.getString("displayName"), doc.getString("fullName"))
                            .firstOrNull { !it.isNullOrBlank() && (verified || !com.example.util.ReservedNames.hasReservedWord(it)) }
                        User(
                            id = targetUserId,
                            displayName = shown ?: "Salog Member",
                            username = doc.getString("username").orEmpty(),   // none yet: nothing is shown, not "@member"
                            avatarUrl = doc.getString("avatarUrl")?.takeIf { it.isNotBlank() } ?: doc.getString("profilePicUrl") ?: "",
                            bio = (doc.getString("bio") ?: "").take(500),
                            coverUrl = doc.getString("coverUrl") ?: "",
                            isVerified = verified,
                            isSeller = doc.getBoolean("isSeller") ?: false,
                            // (both were left out, so every other person's profile said "0 Followers, 0 Following")
                            followersCount = ((doc.get("followersCount") as? Number)?.toInt() ?: 0).coerceAtLeast(0),
                            followingCount = ((doc.get("followingCount") as? Number)?.toInt() ?: 0).coerceAtLeast(0)
                        )
                    } else {
                        User(id = targetUserId, displayName = if (otherBanned) "Account not available" else "Salog Member")
                    }
                    followedWhenLoaded = targetUserId in repository.followedIds.value
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                otherUser = User(id = targetUserId, displayName = "Salog Member")
            }
        }
    }

    val effectiveUser: User = when {
        !isViewingOther -> u
        else -> otherUser ?: User(id = targetUserId.orEmpty(), displayName = "Loading...", username = "...")
    }
    val effectiveUid = effectiveUser.id.ifBlank { activeUid }

    // FIX: remember the flows so they are not re-created on every recomposition
    val postsFlow = remember(repository, effectiveUid) { repository.postDao.getPostsByAuthor(effectiveUid).safeFlow() }
    // Someone else's shop is shown as buyers may see it (not at all, if they may not sell); my own,
    // whole - it is where I manage my listings.
    val shopFlow = remember(repository, effectiveUid, isViewingOther) {
        repository.getProductsByPersonalShop(effectiveUid).let { if (isViewingOther) repository.forBuyers(it) else it }
    }
    LaunchedEffect(isViewingOther) { if (isViewingOther) repository.refreshMarketOrder(force = false) }
    // the whole shop, however old its listings (the phone otherwise holds only the newest few hundred)
    LaunchedEffect(effectiveUid) { if (effectiveUid.isNotBlank()) repository.refreshShopListings(effectiveUid, null) }
    val heldPosts by postsFlow.collectAsState(initial = emptyList())
    val heldShop by shopFlow.collectAsState(initial = emptyList())
    // Nothing of a banned account, nor of someone I blocked, is listed.
    val blockedByMe by com.example.data.groups.BlockList.ids.collectAsState()
    LaunchedEffect(activeUid) { if (activeUid.isNotBlank()) com.example.data.groups.BlockList.load(activeUid) }
    val iBlockedThem = isViewingOther && effectiveUid in blockedByMe
    val hideContent = isViewingOther && (otherBanned || iBlockedThem)
    val userPosts = if (hideContent) emptyList() else heldPosts
    val shopProducts = if (hideContent) emptyList() else heldShop
    // This person's posts are brought onto the phone (it otherwise holds only the newest few of everybody
    // together), and the number shown is how many they have, not how many happen to be held.
    var postsTotal by remember(effectiveUid) { mutableStateOf<Int?>(null) }
    LaunchedEffect(effectiveUid, hideContent) {
        if (effectiveUid.isNotBlank() && !hideContent) postsTotal = repository.refreshAuthorPosts(effectiveUid)
    }
    var confirmBlock by remember { mutableStateOf(false) }

    // Seller's reputation across their WHOLE shop (not just whichever products happen to be
    // cached on this phone), so it is reliable whether this is my own profile or someone else's.
    var sellerStats by remember { mutableStateOf<com.example.data.reviews.SellerStats?>(null) }
    LaunchedEffect(effectiveUid, effectiveUser.isSeller) {
        sellerStats = if (effectiveUser.isSeller) com.example.data.reviews.ReviewService.sellerStats(effectiveUid) else null
    }

    // IMPORTANT: computed here (composable scope), NOT inside LazyColumn's content block.
    val mediaList = remember(userPosts) {
        userPosts.filter { it.mediaType != "VIDEO" }.flatMap { post -> com.example.util.Base64ImageHelper.parseMediaUrls(post.mediaUrlsJson) }
    }

    val followedIds by repository.followedIds.collectAsState()
    val isFollowingOther = isViewingOther && effectiveUid in followedIds
    var commentPostId by remember { mutableStateOf<String?>(null) }

    // Saved posts are private: only the owner sees that tab
    val tabs = remember(isViewingOther) { listOf("Posts", "Videos", "Shop", "Media") + if (!isViewingOther) listOf("Saved") else emptyList() }
    var selectedTabIndex by remember { mutableIntStateOf(0) }
    val selectedTabName = tabs.getOrNull(selectedTabIndex) ?: "Posts"
    val savedTabIds by repository.tabFeedIds.collectAsState()
    val savedPostIds by repository.savedIds.collectAsState()
    val savedPosts by remember(savedTabIds["Saved"]) { repository.postsByIds(savedTabIds["Saved"].orEmpty()) }.collectAsState(initial = emptyList())
    LaunchedEffect(selectedTabName) { if (selectedTabName == "Saved") repository.refreshServerTab("Saved", emptySet()) }
    val videoPosts = remember(userPosts) {
        userPosts.filter { p -> p.mediaUrlsJson.isNotEmpty() && com.example.util.Base64ImageHelper.parseMediaUrls(p.mediaUrlsJson).any { com.example.ui.home.isFeedVideoUrl(it) } }
    }
    var postToEdit by remember { mutableStateOf<Post?>(null) }
    var postToDelete by remember { mutableStateOf<Post?>(null) }
    var hiddenPostIds by remember { mutableStateOf(setOf<String>()) }
    val feedSnackbar = remember { SnackbarHostState() }
    // The SAME post card as the Home feed, so a post looks and behaves identically everywhere
    val renderPost: @Composable (Post) -> Unit = { post ->
      if (post.id !in hiddenPostIds) com.example.ui.home.PostCard(
        post = post,
        currentUserId = com.example.util.OwnershipUtils.resolveCurrentUid(user),
        onLikeClick = { coroutineScope.launch { repository.toggleLikePost(post) } },
        onCommentClick = { commentPostId = post.id },
        onShareClick = { sharePost(context, post) },
        onEditClick = { if (com.example.util.OwnershipUtils.isPostOwner(post, user)) postToEdit = post },
        onDeleteClick = { if (com.example.util.OwnershipUtils.isPostOwner(post, user)) postToDelete = post },
        onReportClick = {
            if (com.example.util.OwnershipUtils.isPostOwner(post, user)) {
                coroutineScope.launch { feedSnackbar.showSnackbar("You cannot report your own post.") }
            } else coroutineScope.launch {
                val ok = try { repository.reportPost(post) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { false }
                if (ok) hiddenPostIds = hiddenPostIds + post.id
                feedSnackbar.showSnackbar(if (ok) "Post reported for moderation." else "Could not send the report. Please try again.")
            }
        },
        onCopyLinkClick = {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("Post", post.content.take(1000).ifBlank { "Post on Salog" }))
            coroutineScope.launch { feedSnackbar.showSnackbar("Post text copied") }
        },
        onHideClick = { hiddenPostIds = hiddenPostIds + post.id },
        onVideoFullscreen = { _ ->
            com.example.ui.videos.VideoLaunch.group = null
            com.example.ui.videos.VideoLaunch.opened = post
            com.example.ui.videos.VideoLaunch.navigate?.invoke(post.id)
        },
        isOwnerOverride = com.example.util.OwnershipUtils.isPostOwner(post, user),
        showLocalPlayer = com.example.ui.videos.VideoLaunch.navigate == null,
        isSaved = post.id in savedPostIds,
        onSaveClick = {
            val nowSaved = post.id !in savedPostIds
            coroutineScope.launch {
                val ok = repository.setPostSaved(post.id, nowSaved)
                feedSnackbar.showSnackbar(if (!ok) "Could not save. Check your internet and try again." else if (nowSaved) "Saved. Find it in the Saved tab." else "Removed from saved.")
            }
        }
      )
    }
    var showEditProfileDialog by remember { mutableStateOf(false) }
    var showIdentitySwitcher by remember { mutableStateOf(false) }
    var showProductUploadDialog by remember { mutableStateOf(false) }
    var fullscreenMediaUrl by remember { mutableStateOf<String?>(null) }
    var profileGallery by remember { mutableStateOf<Pair<List<String>, Int>?>(null) }
    var showSignOutDialog by remember { mutableStateOf(false) }
    var showBlockedDialog by remember { mutableStateOf(false) }
    var showSupportCenter by remember { mutableStateOf(false) }
    var showVerification by remember { mutableStateOf(false) }
    var showDeleteAccountDialog by remember { mutableStateOf(false) }
    val snackbarHostState = remember { SnackbarHostState() }

    if (confirmBlock) AlertDialog(
        onDismissRequest = { confirmBlock = false },
        title = { Text("Block ${effectiveUser.displayName.ifBlank { "this person" }}?", fontWeight = FontWeight.Bold) },
        text = { Text("They will not be able to message you, follow you or comment on your posts, and you will not see their posts. They are not told. You can unblock them from your profile.") },
        confirmButton = {
            TextButton(onClick = {
                confirmBlock = false
                coroutineScope.launch {
                    try {
                        com.example.data.groups.BlockList.block(activeUid, effectiveUid)
                        // (and I stop following them: a block that left their posts in my Following tab was half a block)
                        if (isFollowingOther) try { repository.toggleFollowUser(effectiveUid, false) } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
                    } catch (e: CancellationException) { throw e }
                    catch (_: Throwable) { snackbarHostState.showSnackbar("Could not block. Check your connection.") }
                }
            }) { Text("Block", color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClick = { confirmBlock = false }) { Text("Cancel") } }
    )

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = 110.dp)
        ) {
            // 1. Cover banner & avatar
            item(key = "profile_clean_cover") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(205.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(155.dp)
                            .background(ColorTheme.surfaceVariant)
                    ) {
                        if (effectiveUser.coverUrl.isNotBlank()) {
                            val coverModel = rememberProfileMediaModel(effectiveUser.coverUrl, 1080)
                            AsyncImage(
                                model = coverModel,
                                contentDescription = "Cover photo",
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize()
                            )
                        }

                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(
                                    Brush.verticalGradient(
                                        listOf(Color.Black.copy(alpha = 0.35f), Color.Transparent)
                                    )
                                )
                        )

                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .statusBarsPadding()
                                .padding(top = 8.dp, end = 12.dp)
                        ) {
                            if (!isViewingOther) {
                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Surface(
                                        onClick = { showSupportCenter = true },
                                        shape = CircleShape,
                                        color = Color.Black.copy(alpha = 0.45f),
                                        modifier = Modifier.size(34.dp)
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            Icon(
                                                imageVector = Icons.Default.SupportAgent,
                                                contentDescription = "Help and support",
                                                tint = Color.White,
                                                modifier = Modifier.size(18.dp)
                                            )
                                        }
                                    }
                                    Surface(
                                        onClick = { showVerification = true },
                                        shape = CircleShape,
                                        color = Color.Black.copy(alpha = 0.45f),
                                        modifier = Modifier.size(34.dp)
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            Icon(
                                                imageVector = Icons.Default.Verified,
                                                contentDescription = "Blue tick",
                                                tint = Color.White,
                                                modifier = Modifier.size(18.dp)
                                            )
                                        }
                                    }
                                    Surface(
                                        onClick = { showBlockedDialog = true },
                                        shape = CircleShape,
                                        color = Color.Black.copy(alpha = 0.45f),
                                        modifier = Modifier.size(34.dp)
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            Icon(
                                                imageVector = Icons.Default.Block,
                                                contentDescription = "Blocked people",
                                                tint = Color.White,
                                                modifier = Modifier.size(17.dp)
                                            )
                                        }
                                    }
                                    Surface(
                                        onClick = { showSignOutDialog = true },
                                        shape = CircleShape,
                                        color = Color.Black.copy(alpha = 0.45f),
                                        modifier = Modifier.size(34.dp)
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            Icon(
                                                imageVector = Icons.AutoMirrored.Filled.ExitToApp,
                                                contentDescription = "Sign Out",
                                                tint = Color.White,
                                                modifier = Modifier.size(17.dp)
                                            )
                                        }
                                    }
                                }
                            } else Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                // Block this person, from their profile. (It could only be done from inside a chat
                                // with them - so someone who had never written to me could not be blocked at all.)
                                if (otherUser != null && !otherBanned && !iBlockedThem && activeUid.isNotBlank()) Surface(
                                    onClick = { confirmBlock = true },
                                    shape = CircleShape,
                                    color = Color.Black.copy(alpha = 0.45f),
                                    modifier = Modifier.size(34.dp)
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Icon(imageVector = Icons.Default.Block, contentDescription = "Block this person", tint = Color.White, modifier = Modifier.size(17.dp))
                                    }
                                }
                                Surface(
                                    onClick = {
                                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                        clipboard.setPrimaryClip(
                                            ClipData.newPlainText(
                                                "Salog Profile",
                                                // (by name when there is no username: it read "Find @ on Salog")
                                                if (effectiveUser.username.isNotBlank()) "Find @${effectiveUser.username.removePrefix("@")} on Salog" else "Find ${effectiveUser.displayName} on Salog"
                                            )
                                        )
                                        Toast.makeText(context, "Profile copied", Toast.LENGTH_SHORT).show()
                                    },
                                    shape = CircleShape,
                                    color = Color.Black.copy(alpha = 0.45f),
                                    modifier = Modifier.size(34.dp)
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Icon(
                                            imageVector = Icons.Outlined.Share,
                                            contentDescription = "Share Profile",
                                            tint = Color.White,
                                            modifier = Modifier.size(17.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // Avatar overlapping the banner
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .padding(start = 20.dp)
                            .size(96.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .shadow(6.dp, CircleShape)
                                .clip(CircleShape)
                                .background(MaterialTheme.colorScheme.surface)
                                .padding(3.dp)
                                .clip(CircleShape)
                                .border(
                                    2.5.dp,
                                    Brush.sweepGradient(listOf(SalogPurplePrimary, AccentGold, SalogPurplePrimary)),
                                    CircleShape
                                ),
                            contentAlignment = Alignment.Center
                        ) {
                            // No picture: a plain figure, drawn here. (This used to hand the image loader the
                            // address of a stock photograph as the "no picture" value. The loader swaps that one
                            // address for the default silhouette - see newImageLoader in SalogApplication - so
                            // what was shown was a silhouette too; it just depended on that swap staying in place.)
                            if (effectiveUser.avatarUrl.isBlank()) {
                                Icon(Icons.Default.Person, contentDescription = effectiveUser.displayName, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(48.dp))
                            }
                            val avatarModel = rememberProfileMediaModel(effectiveUser.avatarUrl, 400)
                            if (effectiveUser.avatarUrl.isNotBlank()) AsyncImage(
                                model = avatarModel,
                                contentDescription = effectiveUser.displayName,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clickable {
                                        if (effectiveUser.avatarUrl.isNotBlank()) {
                                            fullscreenMediaUrl = effectiveUser.avatarUrl
                                        }
                                    }
                            )
                        }

                        // The green dot means "here now". It was drawn on every profile, always - also on one
                        // of a person who last opened the app a year ago. On somebody else's profile it now
                        // follows the same "last seen" a chat with them shows; on my own I am here.
                        val seenAt by remember(effectiveUid, isViewingOther) {
                            if (isViewingOther && effectiveUid.isNotBlank()) com.example.data.sync.ChatPresence.lastSeenFlow(effectiveUid) else kotlinx.coroutines.flow.flowOf(0L)
                        }.collectAsState(initial = 0L)
                        val nowTick by produceState(System.currentTimeMillis()) { while (true) { kotlinx.coroutines.delay(30_000L); value = System.currentTimeMillis() } }
                        val hereNow = !isViewingOther || (!hideContent && seenAt > 0L && nowTick - seenAt < 120_000L)
                        if (hereNow) Box(
                            modifier = Modifier
                                .size(15.dp)
                                .clip(CircleShape)
                                .background(Color(0xFF10B981))
                                .border(2.5.dp, MaterialTheme.colorScheme.surface, CircleShape)
                                .align(Alignment.BottomEnd)
                                .offset(x = (-3).dp, y = (-3).dp)
                        )
                    }
                }
            }

            // 2. Identity & bio
            item(key = "profile_identity") {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 4.dp)
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = effectiveUser.displayName.ifEmpty { "Salog Member" },
                            color = MaterialTheme.colorScheme.onSurface,
                            fontWeight = FontWeight.ExtraBold,
                            fontSize = 20.sp
                        )
                        if (com.example.ui.components.rememberAuthorVerified(effectiveUser.id)) {
                            Icon(
                                imageVector = Icons.Default.Verified,
                                contentDescription = "Verified",
                                tint = Color(0xFF0284C7),
                                modifier = Modifier.size(19.dp)
                            )
                        }
                    }

                    // (someone with no username yet shows none - not a bare "@", nor "@member")
                    val handle = effectiveUser.username.removePrefix("@").takeIf { it.isNotBlank() && !(isViewingOther && it == "...") }
                    if (handle != null) Text(
                        text = "@$handle",
                        color = SalogPurplePrimary,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold
                    )

                    // Facebook/Instagram-style account switcher: only shown to the signed-in person,
                    // on their own profile, and only once they actually have a Page to switch into.
                    if (!isViewingOther && myPages.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Surface(
                            onClick = { showIdentitySwitcher = true },
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.testTag("identity_switcher_pill")
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                            ) {
                                Icon(
                                    imageVector = if (activePage != null) Icons.Default.Storefront else Icons.Default.Person,
                                    contentDescription = null,
                                    tint = SalogPurplePrimary,
                                    modifier = Modifier.size(14.dp)
                                )
                                Text(
                                    text = if (activePage != null) "Acting as ${activePage.name}" else "Personal account",
                                    color = MaterialTheme.colorScheme.onSurface,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Icon(
                                    imageVector = Icons.Default.ArrowDropDown,
                                    contentDescription = "Switch account",
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(16.dp)
                                )
                            }
                        }
                    }

                    if (effectiveUser.bio.isNotBlank() && !hideContent) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Text(
                            // a web address in a bio opens with a tap
                            text = com.example.ui.components.linkedText(effectiveUser.bio, SalogPurplePrimary),
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.9f),
                            fontSize = 13.5.sp,
                            lineHeight = 19.sp
                        )
                    }

                }
            }

            // 3. Stats row
            item(key = "profile_stats_bar") {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 8.dp),
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f),
                    border = BorderStroke(0.7.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.3f))
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceEvenly,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        ProfileStatItem(count = profileCount(if (hideContent) 0 else maxOf(postsTotal ?: 0, userPosts.size)), label = "Posts")
                        StatDivider()
                        // (on someone else's profile the number moves with my own Follow / Unfollow tap)
                        val followersShown = if (!isViewingOther) effectiveUser.followersCount
                            else (effectiveUser.followersCount + (if (isFollowingOther) 1 else 0) - (if (followedWhenLoaded) 1 else 0)).coerceAtLeast(0)
                        ProfileStatItem(count = profileCount(followersShown), label = "Followers")
                        StatDivider()
                        ProfileStatItem(count = profileCount(effectiveUser.followingCount), label = "Following")
                    }
                }
            }

            // 3.5 Seller reputation badge (only for sellers who have at least one sale or review)
            item(key = "seller_rating_badge") {
                val stats = sellerStats
                if (effectiveUser.isSeller && stats != null && (stats.reviewsCount > 0 || stats.totalSales > 0)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (stats.reviewsCount > 0) {
                            com.example.ui.marketplace.Stars(stats.rating, size = 15)
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = "%.1f".format(stats.rating),
                                color = MaterialTheme.colorScheme.onSurface,
                                fontWeight = FontWeight.Bold,
                                fontSize = 13.sp
                            )
                            Text(
                                text = "  ·  ${stats.totalSales} sold",
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                fontSize = 12.5.sp
                            )
                        } else {
                            Text(
                                text = "New seller  ·  ${stats.totalSales} sold",
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                fontSize = 12.5.sp
                            )
                        }
                    }
                }
            }

            // 4. Action buttons
            item(key = "profile_actions") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    if (isViewingOther && otherBanned) {
                        Text("This account is not available.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, modifier = Modifier.padding(vertical = 10.dp))
                    } else if (iBlockedThem) {
                        // Someone I blocked: nothing of theirs is listed, and the one thing to do here is to undo it.
                        OutlinedButton(
                            onClick = {
                                coroutineScope.launch {
                                    try { com.example.data.groups.BlockList.unblock(activeUid, effectiveUid) }
                                    catch (e: CancellationException) { throw e }
                                    catch (_: Throwable) { snackbarHostState.showSnackbar("Could not unblock. Check your connection.") }
                                }
                            },
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.weight(1f).textHeight(44.dp)
                        ) { Text("You blocked this person  ·  Unblock", fontWeight = FontWeight.Bold, fontSize = 13.sp) }
                    } else if (isViewingOther) {
                        OutlinedButton(
                            onClick = {
                                if (otherUser == null) return@OutlinedButton
                                coroutineScope.launch {
                                    val willFollow = !isFollowingOther
                                    val ok = try {
                                        repository.toggleFollowUser(effectiveUid, willFollow)
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        false
                                    }
                                    if (!ok) snackbarHostState.showSnackbar("Could not update follow. Please try again.")
                                }
                            },
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .weight(1f)
                                .textHeight(44.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp),
                            border = BorderStroke(
                                1.dp,
                                if (isFollowingOther) SalogGreen else MaterialTheme.colorScheme.outlineVariant
                            ),
                            colors = ButtonDefaults.outlinedButtonColors(
                                contentColor = if (isFollowingOther) SalogGreen else MaterialTheme.colorScheme.onSurface
                            )
                        ) {
                            Icon(
                                if (isFollowingOther) Icons.Default.Check else Icons.Default.PersonAdd,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                if (isFollowingOther) "Following" else "Follow",
                                fontWeight = FontWeight.Bold,
                                fontSize = 13.sp
                            )
                        }

                        if (homeConfig.nunaChat) {
                            Button(
                                onClick = {
                                    if (otherUser == null) return@Button
                                    coroutineScope.launch {
                                        try {
                                            val conv = repository.getOrCreateDirectConversation(effectiveUser)
                                            onNavigateToChat(conv.id)
                                        } catch (e: CancellationException) {
                                            throw e
                                        } catch (e: Exception) {
                                            snackbarHostState.showSnackbar("Could not open the chat. Please try again.")
                                        }
                                    }
                                },
                                shape = RoundedCornerShape(12.dp),
                                modifier = Modifier
                                    .weight(1f)
                                    .textHeight(44.dp)
                                    .testTag("btn_message_user"),
                                contentPadding = PaddingValues(horizontal = 10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                            ) {
                                Icon(Icons.Outlined.ChatBubbleOutline, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Message", fontWeight = FontWeight.Bold, fontSize = 13.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                            }
                        }
                    } else {
                        OutlinedButton(
                            onClick = { showEditProfileDialog = true },
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .weight(1f)
                                .textHeight(44.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                        ) {
                            Icon(Icons.Outlined.Edit, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Edit Profile", fontWeight = FontWeight.Bold, fontSize = 13.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                        }

                        Button(
                            onClick = onNavigateToSellerDashboard,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .weight(1f)
                                .textHeight(44.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                        ) {
                            Icon(Icons.Default.Storefront, contentDescription = null, modifier = Modifier.size(17.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Seller Hub", fontWeight = FontWeight.Bold, fontSize = 13.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                        }
                    }
                }
            }

            // 5. Tab row
            item(key = "profile_tabs") {
                Spacer(modifier = Modifier.height(6.dp))
                ScrollableTabRow(
                    selectedTabIndex = selectedTabIndex,
                    edgePadding = 4.dp,
                    containerColor = MaterialTheme.colorScheme.surface,
                    contentColor = SalogPurplePrimary,
                    divider = {
                        HorizontalDivider(
                            thickness = 0.8.dp,
                            color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.25f)
                        )
                    },
                    indicator = { tabPositions ->
                        if (selectedTabIndex in tabPositions.indices) {
                            TabRowDefaults.SecondaryIndicator(
                                modifier = Modifier.tabIndicatorOffset(tabPositions[selectedTabIndex]),
                                height = 2.5.dp,
                                color = SalogPurplePrimary
                            )
                        }
                    }
                ) {
                    tabs.forEachIndexed { index, tabTitle ->
                        val isSelected = selectedTabIndex == index
                        val icon = when (tabTitle) {
                            "Posts" -> Icons.Outlined.DynamicFeed
                            "Videos" -> Icons.Outlined.PlayCircleOutline
                            "Shop" -> Icons.Outlined.ShoppingBag
                            "Saved" -> Icons.Outlined.BookmarkBorder
                            else -> Icons.Outlined.Image
                        }

                        Tab(
                            selected = isSelected,
                            onClick = { selectedTabIndex = index },
                            text = {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp)
                                ) {
                                    Icon(
                                        imageVector = icon,
                                        contentDescription = tabTitle,
                                        modifier = Modifier.size(15.dp),
                                        tint = if (isSelected) SalogPurplePrimary else MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                    Text(
                                        text = tabTitle,
                                        fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
                                        fontSize = 13.5.sp,
                                        color = if (isSelected) SalogPurplePrimary else MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        )
                    }
                }
                Spacer(modifier = Modifier.height(4.dp))
            }

            // 6. Tab content (each tab's layout lives in its own function below,
            // so it can be found and changed without scrolling through this whole screen)
            when (selectedTabName) {
                "Posts" -> profilePostsTab(userPosts, renderPost)
                "Shop" -> profileShopTab(
                    shopProducts = shopProducts,
                    isViewingOther = isViewingOther,
                    onAddItemClick = { showProductUploadDialog = true },
                    onNavigateToProduct = onNavigateToProduct
                )
                "Media" -> profileMediaTab(
                    mediaList = mediaList,
                    onTileClick = { tapped -> profileGallery = mediaList to mediaList.indexOf(tapped).coerceAtLeast(0) }
                )
                "Videos" -> profileVideosTab(
                    videoPosts = videoPosts,
                    onVideoClick = { post ->
                        com.example.ui.videos.VideoLaunch.group = null
                        com.example.ui.videos.VideoLaunch.opened = post
                        com.example.ui.videos.VideoLaunch.navigate?.invoke(post.id)
                    }
                )
                "Saved" -> profileSavedTab(savedPosts, savedPostIds, renderPost)
                else -> Unit
            }
        }

        SnackbarHost(
            hostState = feedSnackbar,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 88.dp)
        )
        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 88.dp)
        )
    }

    // All of this screen's dialogs/overlays are rendered by a handful of grouped
    // functions below (post actions, account actions, media overlays, edit dialogs),
    // instead of 11+ separate blocks all written out here.
    ProfilePostActionDialogs(
        postToDelete = postToDelete,
        postToEdit = postToEdit,
        repository = repository,
        coroutineScope = coroutineScope,
        feedSnackbar = feedSnackbar,
        onDismissDelete = { postToDelete = null },
        onDismissEdit = { postToEdit = null }
    )

    ProfileAccountDialogs(
        showVerification = showVerification,
        onDismissVerification = { showVerification = false },
        showSupportCenter = showSupportCenter,
        onDismissSupportCenter = { showSupportCenter = false },
        showBlockedDialog = showBlockedDialog,
        onDismissBlockedDialog = { showBlockedDialog = false },
        showSignOutDialog = showSignOutDialog,
        onDismissSignOut = { showSignOutDialog = false },
        onRequestDeleteAccount = { showSignOutDialog = false; showDeleteAccountDialog = true },
        showDeleteAccountDialog = showDeleteAccountDialog,
        onDismissDeleteAccount = { showDeleteAccountDialog = false },
        repository = repository,
        coroutineScope = coroutineScope,
        snackbarHostState = snackbarHostState,
        effectiveUserDisplayName = effectiveUser.displayName,
        myUid = com.example.util.OwnershipUtils.resolveCurrentUid(user),
        onSignOut = onSignOut
    )

    ProfileMediaOverlays(
        profileGallery = profileGallery,
        onDismissGallery = { profileGallery = null },
        fullscreenMediaUrl = fullscreenMediaUrl,
        onDismissFullscreenMedia = { fullscreenMediaUrl = null },
        commentPostId = commentPostId,
        onDismissComments = { commentPostId = null },
        repository = repository
    )

    ProfileEditDialogs(
        showEditProfileDialog = showEditProfileDialog,
        onDismissEditProfile = { showEditProfileDialog = false },
        showProductUploadDialog = showProductUploadDialog,
        onDismissProductUpload = { showProductUploadDialog = false },
        currentUser = u,
        repository = repository,
        coroutineScope = coroutineScope,
        snackbarHostState = snackbarHostState
    )

    if (showIdentitySwitcher) {
        IdentitySwitcherDialog(
            currentUser = u,
            pages = myPages,
            activePage = activePage,
            repository = repository,
            onSelectPersonal = { repository.setActiveIdentity(null); showIdentitySwitcher = false },
            onSelectPage = { page -> repository.setActiveIdentity(page.id); showIdentitySwitcher = false },
            onDismiss = { showIdentitySwitcher = false }
        )
    }
}

/** Facebook/Instagram-style switcher: "Personal account" plus every Page this person runs, with a
 *  check on whichever one is currently active. Selecting just flips ActiveIdentityStore - it does
 *  not touch any Page data, so it is always safe and instant. Not private: PageHomeScreen (the
 *  Profile tab's content while already acting as a Page) shows this same dialog so switching to a
 *  *different* Page, or back to Personal, never requires detouring through the personal profile. */
@Composable
fun IdentitySwitcherDialog(
    currentUser: User,
    pages: List<com.example.data.model.SalogPage>,
    activePage: com.example.data.model.SalogPage?,
    repository: com.example.data.repository.SalogRepository,
    onSelectPersonal: () -> Unit,
    onSelectPage: (com.example.data.model.SalogPage) -> Unit,
    onDismiss: () -> Unit
) {
    // Unread DM count per page, keyed by page id - without this, a page with a customer message
    // waiting looks identical to one with nothing going on, and the only way to notice it is to
    // switch into that page and open its inbox "just in case", which nobody reliably remembers
    // to do. One live listener per page (bounded: MAX_PAGES_PER_PERSON plus however many you
    // help run), all cancelled together when this dialog closes.
    val unreadByPage = remember { mutableStateMapOf<String, Int>() }
    LaunchedEffect(pages.map { it.id }) {
        coroutineScope {
            pages.forEach { pg ->
                launch {
                    repository.observePageInbox(pg.id).collect { convs ->
                        unreadByPage[pg.id] = convs.count { it.unreadForPage > 0 }
                    }
                }
            }
        }
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Switch account", fontWeight = FontWeight.Bold) },
        text = {
            Column {
                IdentitySwitcherRow(
                    name = currentUser.displayName.ifBlank { currentUser.username },
                    sub = "Personal account",
                    avatarUrl = currentUser.avatarUrl,
                    checked = activePage == null,
                    onClick = onSelectPersonal
                )
                if (pages.isNotEmpty()) HorizontalDivider(color = ColorTheme.border)
                pages.forEach { page ->
                    IdentitySwitcherRow(
                        name = page.name,
                        sub = "Page · ${page.category}",
                        avatarUrl = page.avatarUrl,
                        checked = activePage?.id == page.id,
                        unreadCount = unreadByPage[page.id] ?: 0,
                        onClick = { onSelectPage(page) }
                    )
                }
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    "New posts and chat messages go out as whichever one is active, until you switch back.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 11.5.sp
                )
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("Close") } }
    )
}

@Composable
private fun IdentitySwitcherRow(name: String, sub: String, avatarUrl: String, checked: Boolean, unreadCount: Int = 0, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Box(modifier = Modifier.size(40.dp).clip(CircleShape).background(ColorTheme.primaryTint)) {
            if (avatarUrl.isNotBlank()) {
                AsyncImage(model = avatarUrl, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(name.ifBlank { "Salog Member" }, color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.Bold, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(sub, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
        }
        if (unreadCount > 0) {
            Surface(shape = CircleShape, color = SalogPurplePrimary) {
                Text(
                    if (unreadCount > 9) "9+" else unreadCount.toString(),
                    color = Color.White,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp)
                )
            }
        }
        if (checked) Icon(Icons.Default.Check, contentDescription = "Active", tint = SalogPurplePrimary, modifier = Modifier.size(20.dp))
    }
}


// ==============================================================================
// PROFILE DIALOGS & OVERLAYS
// Split out of ProfileScreen, grouped by what they're about, so a given dialog
// can be found and changed on its own.
// ==============================================================================

@Composable
private fun ProfilePostActionDialogs(
    postToDelete: Post?,
    postToEdit: Post?,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    feedSnackbar: SnackbarHostState,
    onDismissDelete: () -> Unit,
    onDismissEdit: () -> Unit
) {
    postToDelete?.let { post ->
        AlertDialog(
            onDismissRequest = onDismissDelete,
            title = { Text("Delete Post?") },
            text = { Text("Are you sure you want to permanently delete this post? This cannot be undone.") },
            confirmButton = {
                Button(
                    onClick = {
                        onDismissDelete()
                        coroutineScope.launch {
                            val ok = repository.deletePost(post.id)
                            feedSnackbar.showSnackbar(if (ok) "Post deleted successfully." else "Could not delete the post.")
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error)
                ) { Text("Delete", color = Color.White) }
            },
            dismissButton = { TextButton(onClick = onDismissDelete) { Text("Cancel") } }
        )
    }

    postToEdit?.let { post ->
        var editContent by remember(post.id) { mutableStateOf(post.content) }
        AlertDialog(
            onDismissRequest = onDismissEdit,
            title = { Text("Edit Post") },
            text = {
                OutlinedTextField(
                    value = editContent,
                    onValueChange = { editContent = it },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp),
                    label = { Text("Post Content") },
                    maxLines = 6
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        val updated = post.copy(content = editContent.trim())
                        onDismissEdit()
                        coroutineScope.launch {
                            val ok = repository.updatePost(updated)
                            feedSnackbar.showSnackbar(if (ok) "Post updated successfully!" else "Could not update the post.")
                        }
                    },
                    enabled = editContent.isNotBlank()
                ) { Text("Save Changes") }
            },
            dismissButton = { TextButton(onClick = onDismissEdit) { Text("Cancel") } }
        )
    }
}

@Composable
private fun ProfileAccountDialogs(
    showVerification: Boolean,
    onDismissVerification: () -> Unit,
    showSupportCenter: Boolean,
    onDismissSupportCenter: () -> Unit,
    showBlockedDialog: Boolean,
    onDismissBlockedDialog: () -> Unit,
    showSignOutDialog: Boolean,
    onDismissSignOut: () -> Unit,
    onRequestDeleteAccount: () -> Unit,
    showDeleteAccountDialog: Boolean,
    onDismissDeleteAccount: () -> Unit,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    snackbarHostState: SnackbarHostState,
    effectiveUserDisplayName: String,
    myUid: String,
    onSignOut: () -> Unit
) {
    if (showVerification) {
        com.example.ui.verification.VerificationDialog(repository = repository, kind = "USER", subjectName = effectiveUserDisplayName, onDismiss = onDismissVerification)
    }

    if (showSupportCenter) {
        com.example.ui.support.SupportCenterDialog(repository = repository, onDismiss = onDismissSupportCenter)
    }

    if (showBlockedDialog) {
        val blockedIds by com.example.data.groups.BlockList.ids.collectAsState()
        LaunchedEffect(myUid) { if (myUid.isNotBlank()) com.example.data.groups.BlockList.load(myUid) }
        LaunchedEffect(blockedIds) { blockedIds.forEach { id -> launch { com.example.ui.components.AuthorAvatarCache.load(id) } } }
        AlertDialog(
            onDismissRequest = onDismissBlockedDialog,
            title = { Text("Blocked people", fontWeight = FontWeight.Bold) },
            text = {
                if (blockedIds.isEmpty()) {
                    Text("You have not blocked anyone.")
                } else {
                    LazyColumn(modifier = Modifier.heightIn(max = 360.dp)) {
                        items(blockedIds.toList(), key = { it }) { id ->
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = com.example.ui.components.AuthorAvatarCache.names[id]?.takeIf { it.isNotBlank() } ?: "Salog Member",
                                    modifier = Modifier.weight(1f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                TextButton(onClick = {
                                    coroutineScope.launch {
                                        try { com.example.data.groups.BlockList.unblock(myUid, id) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {}
                                    }
                                }) { Text("Unblock") }
                            }
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = onDismissBlockedDialog) { Text("Close") } }
        )
    }

    // Sign out confirmation (prevents accidental sign-out)
    if (showSignOutDialog) {
        AlertDialog(
            onDismissRequest = onDismissSignOut,
            title = { Text("Sign out?", fontWeight = FontWeight.Bold) },
            text = {
                Column {
                    Text("You will need to log in again to access your account.")
                    Spacer(Modifier.height(14.dp))
                    Text(
                        "Delete my account",
                        color = MaterialTheme.colorScheme.error,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.clickable { onRequestDeleteAccount() }.padding(vertical = 4.dp)
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        onDismissSignOut()
                        onSignOut()
                    }
                ) {
                    Text("Sign Out", color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = onDismissSignOut) { Text("Cancel") }
            }
        )
    }

    if (showDeleteAccountDialog) {
        var deletingAccount by remember { mutableStateOf(false) }
        var deletePassword by remember { mutableStateOf("") }
        var deletePasswordError by remember { mutableStateOf<String?>(null) }
        AlertDialog(
            onDismissRequest = { if (!deletingAccount) onDismissDeleteAccount() },
            title = { Text("Delete your account?", fontWeight = FontWeight.Bold) },
            text = {
                Column {
                    Text(
                        "This permanently removes your profile, posts and listings. Order and payment records are kept as required by law. " +
                            "You cannot delete the account while you have an open order or money in your wallet."
                    )
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "Enter your password to confirm - this protects your account if your phone is ever lost or left unlocked.",
                        fontSize = 13.sp,
                        color = ColorTheme.textSecondary
                    )
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = deletePassword,
                        onValueChange = { deletePassword = it; deletePasswordError = null },
                        label = { Text("Password") },
                        singleLine = true,
                        enabled = !deletingAccount,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        isError = deletePasswordError != null,
                        supportingText = {
                            if (deletePasswordError != null) Text(deletePasswordError!!, color = MaterialTheme.colorScheme.error, fontSize = 12.sp)
                        },
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !deletingAccount && deletePassword.isNotBlank(),
                    onClick = {
                        deletingAccount = true
                        deletePasswordError = null
                        coroutineScope.launch {
                            val reauth = repository.reauthenticateWithPassword(deletePassword)
                            if (reauth.isFailure) {
                                deletingAccount = false
                                deletePasswordError = reauth.exceptionOrNull()?.message?.takeIf { it.isNotBlank() } ?: "Incorrect password. Please try again."
                                return@launch
                            }
                            val r = repository.callRenderBackend("/api/account/delete", "POST", org.json.JSONObject())
                            deletingAccount = false
                            if (r.isSuccess) {
                                onDismissDeleteAccount()
                                onSignOut()
                            } else {
                                onDismissDeleteAccount()
                                snackbarHostState.showSnackbar(r.exceptionOrNull()?.message?.takeIf { it.isNotBlank() } ?: "Could not delete the account. Please try again.")
                            }
                        }
                    }
                ) {
                    Text(if (deletingAccount) "Deleting…" else "Delete forever", color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(enabled = !deletingAccount, onClick = onDismissDeleteAccount) { Text("Cancel") }
            }
        )
    }
}

@Composable
private fun ProfileMediaOverlays(
    profileGallery: Pair<List<String>, Int>?,
    onDismissGallery: () -> Unit,
    fullscreenMediaUrl: String?,
    onDismissFullscreenMedia: () -> Unit,
    commentPostId: String?,
    onDismissComments: () -> Unit,
    repository: SalogRepository
) {
    profileGallery?.let { (urls, startIndex) ->
        com.example.ui.components.FullscreenGalleryDialog(
            photos = urls,
            initialIndex = startIndex,
            onDismiss = onDismissGallery
        )
    }

    // Fullscreen media lightbox
    fullscreenMediaUrl?.let { mediaUrl ->
        Dialog(
            onDismissRequest = onDismissFullscreenMedia,
            properties = DialogProperties(usePlatformDefaultWidth = false)
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black)
            ) {
                val viewerModel = rememberProfileMediaModel(mediaUrl, 1920)
                AsyncImage(
                    model = viewerModel,
                    contentDescription = "Fullscreen Media",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize()
                )

                IconButton(
                    onClick = onDismissFullscreenMedia,
                    modifier = Modifier
                        .statusBarsPadding()
                        .padding(16.dp)
                        .size(42.dp)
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

    commentPostId?.let { id ->
        CommentsSheet(
            postId = id,
            repository = repository,
            onDismiss = onDismissComments
        )
    }
}

@Composable
private fun ProfileEditDialogs(
    showEditProfileDialog: Boolean,
    onDismissEditProfile: () -> Unit,
    showProductUploadDialog: Boolean,
    onDismissProductUpload: () -> Unit,
    currentUser: User,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    snackbarHostState: SnackbarHostState
) {
    // Holds the edited profile while the password-confirm dialog below is up, ONLY when this edit
    // actually changes the bank account number; null the rest of the time (the ordinary case -
    // editing your name/bio/photo never asks for the password). A stolen-but-unlocked phone must
    // not be able to redirect a seller's future payouts through this same screen that was never
    // protected when only the name/bio/photo were editable here. Found by an account-takeover audit.
    var pendingBankAccountSave by remember { mutableStateOf<User?>(null) }

    suspend fun performProfileSave(saved: User) {
        // A NEW name may not be a reserved one ("Salog Support", "Admin" - in any spelling
        // ReservedNames can read: look-alike letters, an invisible character inside the word, the
        // word typed as separate words). SalogRepository.updateCurrentUser() below already leaves
        // such a name out of its own sync, but the second, direct write further down never looked at
        // the name at all, and firestore.rules can only see a reserved word when it is in one piece
        // and in plain Latin letters - so a look-alike spelling typed into Edit Profile went straight
        // through to the person's public profile. Checked before anything is saved, so the person is
        // told why instead of the name quietly changing on this phone only. Security audit 2026-11-25.
        if (!profileNameAllowed(currentUser.displayName, saved.displayName)) {
            snackbarHostState.showSnackbar("This name is reserved. Please choose another one.")
            return
        }
        var updated = saved
        // A changed @username must be reserved on the server first: one name per person.
        if (saved.username.isNotBlank() && !saved.username.equals(currentUser.username, ignoreCase = true)) {
            val claim = repository.claimUsername(saved.username, auto = false)
            if (claim.isFailure) {
                snackbarHostState.showSnackbar(claim.exceptionOrNull()?.message ?: "Could not save the username. Please try again.")
                return
            }
            updated = saved.copy(username = claim.getOrDefault(saved.username))
        }
        try {
            repository.updateCurrentUser(updated)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            snackbarHostState.showSnackbar("Could not save your profile. Please try again.")
            return
        }
        // Saved locally: close the dialog right away, then sync online
        onDismissEditProfile()
        var message = "Profile updated successfully"
        if (updated.id.isNotBlank()) {
            try {
                val fs = com.google.firebase.firestore.FirebaseFirestore.getInstance()
                val profileMap = buildProfileSyncMap(updated, com.google.firebase.firestore.FieldValue.delete())
                val done = withTimeoutOrNull(8000L) {
                    fs.collection("users").document(updated.id)
                        .set(profileMap, com.google.firebase.firestore.SetOptions.merge())
                        .await()
                    true
                }
                if (done == null) message = "Profile saved. It will sync when you are back online."
                // A new name or picture goes onto my listings too: the seller's name on orders and in
                // the marketplace's search is read from them.
                if (done == true && (updated.displayName != currentUser.displayName || updated.avatarUrl != currentUser.avatarUrl)) repository.restampMyListingsLater()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.w("ProfileScreen", "Firestore profile update failed: ${e.message}")
                message = "Saved on this device, but online sync failed."
            }
        }
        snackbarHostState.showSnackbar(message)
    }

    // Edit profile dialog
    if (showEditProfileDialog) {
        EditProfileDialog(
            user = currentUser,
            repository = repository,
            onDismiss = onDismissEditProfile,
            onSave = { saved ->
                val bankChanged = saved.accountNumber.trim().isNotBlank() &&
                    saved.accountNumber.trim() != currentUser.accountNumber.trim()
                if (bankChanged) {
                    pendingBankAccountSave = saved
                } else {
                    coroutineScope.launch { performProfileSave(saved) }
                }
            }
        )
    }

    pendingBankAccountSave?.let { saved ->
        ReauthPasswordDialog(
            title = "Confirm bank account change",
            message = "Enter your password to confirm this bank account change - this protects your payouts if your phone is ever lost or left unlocked.",
            repository = repository,
            coroutineScope = coroutineScope,
            onDismiss = { pendingBankAccountSave = null },
            onConfirmed = {
                pendingBankAccountSave = null
                coroutineScope.launch { performProfileSave(saved) }
            }
        )
    }

    // Add product dialog
    if (showProductUploadDialog) {
        ProductUploadDialog(
            currentUser = currentUser,
            repository = repository,
            onDismissRequest = onDismissProductUpload,
            onProductUploaded = { newProduct ->
                coroutineScope.launch {
                    val ok = repository.addProduct(newProduct)
                    if (ok) {
                        onDismissProductUpload()
                        snackbarHostState.showSnackbar(if (repository.lastSaveReviewState == "pending") "Product '${newProduct.title}' saved. Salog will look at it before buyers can see it."
                            else "Product '${newProduct.title}' published to Shop!")
                    } else {
                        snackbarHostState.showSnackbar("Could not publish the product. " + repository.lastActionError.ifBlank { "Check your connection and try again." })
                    }
                }
            }
        )
    }
}

// ==============================================================================
// PROFILE TAB CONTENT (Posts / Shop / Media / Videos / Saved)
// Split out of ProfileScreen so each tab's layout can be found and changed on its
// own, instead of scrolling through one very long function.
// ==============================================================================

private fun LazyListScope.profilePostsTab(
    userPosts: List<Post>,
    renderPost: @Composable (Post) -> Unit
) {
    if (userPosts.isEmpty()) {
        item(key = "empty_posts_view") {
            EmptyProfileSection(
                icon = Icons.Outlined.DynamicFeed,
                title = "No Posts Yet",
                subtitle = "Updates and media shared by this member will show up here."
            )
        }
    } else {
        items(userPosts.distinctBy { it.id }, key = { it.id }) { post ->
            renderPost(post)
        }
    }
}

private fun LazyListScope.profileShopTab(
    shopProducts: List<Product>,
    isViewingOther: Boolean,
    onAddItemClick: () -> Unit,
    onNavigateToProduct: (String) -> Unit
) {
    item(key = "shop_listings_header") {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 18.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = "Personal Shop Listings",
                color = MaterialTheme.colorScheme.onSurface,
                fontWeight = FontWeight.Bold,
                fontSize = 14.5.sp
            )
            if (!isViewingOther) {
                Button(
                    onClick = onAddItemClick,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 5.dp)
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(15.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(text = "Add Item", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
    }

    if (shopProducts.isEmpty()) {
        item(key = "empty_shop_view") {
            EmptyProfileSection(
                icon = Icons.Outlined.Storefront,
                title = "No Items in Shop",
                subtitle = "Products listed for sale directly by this Member will appear here."
            )
        }
    } else {
        items(shopProducts.chunked(2)) { pair ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                pair.forEach { prod ->
                    Box(modifier = Modifier.weight(1f)) {
                        ProductCard(product = prod, onClick = { onNavigateToProduct(prod.id) })
                    }
                }
                if (pair.size == 1) {
                    Spacer(modifier = Modifier.weight(1f))
                }
            }
        }
    }
}

private fun LazyListScope.profileMediaTab(
    mediaList: List<String>,
    onTileClick: (String) -> Unit
) {
    if (mediaList.isEmpty()) {
        item(key = "empty_media_view") {
            EmptyProfileSection(
                icon = Icons.Outlined.Image,
                title = "No Media Shared",
                subtitle = "Photos and video snapshots published by this member will appear here."
            )
        }
    } else {
        items(mediaList.chunked(3)) { rowImages ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 3.dp, vertical = 1.5.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp)
            ) {
                rowImages.forEach { url ->
                    MediaTile(
                        url = url,
                        width = 400,
                        modifier = Modifier
                            .weight(1f)
                            .aspectRatio(1f)
                            .clip(RoundedCornerShape(4.dp))
                            .background(MaterialTheme.colorScheme.surfaceVariant),
                        onClick = onTileClick
                    )
                }
                repeat(3 - rowImages.size) {
                    Spacer(modifier = Modifier.weight(1f))
                }
            }
        }
    }
}

private fun LazyListScope.profileVideosTab(
    videoPosts: List<Post>,
    onVideoClick: (Post) -> Unit
) {
    if (videoPosts.isEmpty()) {
        item(key = "empty_videos_view") {
            EmptyProfileSection(
                icon = Icons.Outlined.PlayCircleOutline,
                title = "No Videos Yet",
                subtitle = "Videos shared by this member will appear here."
            )
        }
    } else {
        items(videoPosts.distinctBy { it.id }.chunked(3), key = { row -> "vrow_" + row.first().id }) { row ->
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 3.dp, vertical = 1.5.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp)
            ) {
                row.forEach { post ->
                    ProfileVideoTile(
                        post = post,
                        modifier = Modifier.weight(1f),
                        onClick = { onVideoClick(post) }
                    )
                }
                repeat(3 - row.size) { Spacer(modifier = Modifier.weight(1f)) }
            }
        }
    }
}

private fun LazyListScope.profileSavedTab(
    savedPosts: List<Post>,
    savedPostIds: Set<String>,
    renderPost: @Composable (Post) -> Unit
) {
    if (savedPosts.isEmpty()) {
        item(key = "empty_saved_view") {
            EmptyProfileSection(
                icon = Icons.Outlined.BookmarkBorder,
                title = "Nothing Saved Yet",
                subtitle = "Tap the bookmark on any post to keep it here. Only you can see this."
            )
        }
    } else {
        items(savedPosts.filter { it.id in savedPostIds }.distinctBy { it.id }, key = { "saved_" + it.id }) { post ->
            renderPost(post)
        }
    }
}

// ==============================================================================
// MEDIA MOSAIC + TILE
// ==============================================================================

@Composable
private fun MediaTile(
    url: String,
    width: Int,
    modifier: Modifier = Modifier,
    onClick: (String) -> Unit,
    overlay: (@Composable BoxScope.() -> Unit)? = null
) {
    val model = rememberProfileMediaModel(url, width)
    Box(modifier = modifier.clickable { onClick(url) }) {
        AsyncImage(
            model = model,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize()
        )
        overlay?.invoke(this)
    }
}

@Composable
private fun PostMediaMosaic(
    mediaUrls: List<String>,
    onImageClick: (String) -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f))
    ) {
        when (mediaUrls.size) {
            0 -> Unit

            1 -> {
                MediaTile(
                    url = mediaUrls[0],
                    width = 1080,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 180.dp, max = 380.dp),
                    onClick = onImageClick
                )
            }

            2 -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(220.dp),
                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                ) {
                    mediaUrls.take(2).forEach { url ->
                        MediaTile(
                            url = url,
                            width = 800,
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            onClick = onImageClick
                        )
                    }
                }
            }

            3 -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(260.dp),
                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                ) {
                    MediaTile(
                        url = mediaUrls[0],
                        width = 1080,
                        modifier = Modifier
                            .weight(1.2f)
                            .fillMaxHeight(),
                        onClick = onImageClick
                    )
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight(),
                        verticalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        mediaUrls.drop(1).take(2).forEach { url ->
                            MediaTile(
                                url = url,
                                width = 600,
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxWidth(),
                                onClick = onImageClick
                            )
                        }
                    }
                }
            }

            else -> {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(260.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        MediaTile(
                            url = mediaUrls[0],
                            width = 800,
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            onClick = onImageClick
                        )
                        MediaTile(
                            url = mediaUrls[1],
                            width = 800,
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            onClick = onImageClick
                        )
                    }
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        MediaTile(
                            url = mediaUrls[2],
                            width = 800,
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            onClick = onImageClick
                        )
                        MediaTile(
                            url = mediaUrls[3],
                            width = 800,
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            onClick = onImageClick,
                            overlay = if (mediaUrls.size > 4) {
                                {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .background(Color.Black.copy(alpha = 0.5f)),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Text(
                                            text = "+${mediaUrls.size - 4}",
                                            color = Color.White,
                                            fontWeight = FontWeight.ExtraBold,
                                            fontSize = 18.sp
                                        )
                                    }
                                }
                            } else null
                        )
                    }
                }
            }
        }
    }
}

// ==============================================================================
// BASE64 & MEDIA RESOLVER (pure Kotlin - no composable calls)
// ==============================================================================


/** True for inline base64 images: these must be decoded off the main thread. */
private fun isHeavyProfileMedia(raw: String): Boolean {
    val t = raw.trim()
    if (t.isEmpty()) return false
    if (t.startsWith("http://") || t.startsWith("https://") ||
        t.startsWith("content://") || t.startsWith("file://") || t.startsWith("android.resource://")
    ) return false
    return t.startsWith("data:image") || t.length > 80
}

/** Like resolveMediaModel, but base64 images are decoded on a background thread (no UI jank / ANR). */
@Composable
private fun rememberProfileMediaModel(raw: String, targetWidth: Int = 800): Any? {
    val heavy = isHeavyProfileMedia(raw)
    val decoded by produceState<Any?>(initialValue = null, raw, targetWidth) {
        value = if (heavy) {
            withContext(Dispatchers.Default) { resolveMediaModel(raw, targetWidth) }
        } else {
            null
        }
    }
    return if (heavy) decoded else resolveMediaModel(raw, targetWidth)
}

// ==============================================================================
// SUBCOMPONENTS
// ==============================================================================

@Composable
private fun ProfileVideoTile(post: Post, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val url = remember(post.mediaUrlsJson) {
        com.example.util.Base64ImageHelper.parseMediaUrls(post.mediaUrlsJson).firstOrNull { com.example.ui.home.isFeedVideoUrl(it) }.orEmpty()
    }
    val thumb = com.example.ui.components.rememberVideoThumbnail(url, 400)
    Box(
        modifier = modifier
            .aspectRatio(0.62f)
            .clip(RoundedCornerShape(4.dp))
            .background(Color.Black)
            .clickable { onClick() }
    ) {
        if (thumb != null) {
            Image(bitmap = thumb.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Icon(
            imageVector = Icons.Default.PlayArrow,
            contentDescription = "Play",
            tint = Color.White,
            modifier = Modifier.align(Alignment.Center).size(34.dp)
        )
        Row(
            modifier = Modifier.align(Alignment.BottomStart).padding(6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            Icon(Icons.Default.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(12.dp))
            Text("${post.likesCount}", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun StatDivider() {
    Box(
        modifier = Modifier
            .width(1.dp)
            .height(22.dp)
            .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))
    )
}

@Composable
private fun ProfileStatItem(count: String, label: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = count,
            fontWeight = FontWeight.ExtraBold,
            fontSize = 17.sp,
            color = MaterialTheme.colorScheme.onSurface
        )
        Text(
            text = label,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun EmptyProfileSection(
    icon: ImageVector,
    title: String,
    subtitle: String
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 40.dp, horizontal = 24.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Surface(
                shape = CircleShape,
                color = SalogPurpleTint,
                modifier = Modifier.size(54.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = icon,
                        contentDescription = null,
                        tint = SalogPurplePrimary,
                        modifier = Modifier.size(26.dp)
                    )
                }
            }
            Text(
                text = title,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface
            )
            Text(
                text = subtitle,
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center
            )
        }
    }
}


@Composable
fun EditProfileDialog(
    user: User,
    repository: SalogRepository? = null,
    onDismiss: () -> Unit,
    onSave: (User) -> Unit
) {
    var displayName by remember { mutableStateOf(user.displayName) }
    var username by remember { mutableStateOf(user.username) }
    var bio by remember { mutableStateOf(user.bio) }
    var walletAddress by remember { mutableStateOf(user.accountNumber) }
    var avatarUrl by remember { mutableStateOf(user.avatarUrl) }
    var coverUrl by remember { mutableStateOf(user.coverUrl) }

    // This full-screen-style Dialog's own window doesn't reliably report the real navigation-bar
    // inset (same issue already fixed on ReviewOrderDialog/GroupDetailScreen's comments dialog),
    // and this bottom Save/Cancel row had NO nav-bar handling at all - it would always be drawn
    // right against (or partly behind) the phone's on-screen nav bar. rememberNavBarSafeBottom()
    // measures the real height itself instead of trusting the dialog window's inset report.
    val (navMeasure, navBottom) = rememberNavBarSafeBottom()
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.94f)
                .fillMaxHeight(0.92f)
                .then(navMeasure)
                .testTag("edit_profile_dialog"),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 0.dp,
            shadowElevation = 16.dp
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                // Header
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 20.dp, end = 8.dp, top = 12.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = "Edit profile",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    IconButton(onClick = onDismiss) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = "Close",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }

                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

                // Scrollable form
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .verticalScroll(rememberScrollState())
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(18.dp)
                ) {
                    // Photos: tap the cover or the round photo to change it (your own pictures only)
                    val pickCtx = androidx.compose.ui.platform.LocalContext.current
                    val pickScope = rememberCoroutineScope()
                    var photoBusy by remember { mutableStateOf(false) }
                    var photoError by remember { mutableStateOf<String?>(null) }
                    fun importPhoto(uri: android.net.Uri?, isAvatar: Boolean) {
                        if (uri == null) return
                        photoBusy = true
                        photoError = null
                        pickScope.launch {
                            // Photos go to our own storage (Cloudflare R2) - the same path every other
                            // screen in the app uses - and the profile keeps only the short link. No
                            // base64 fallback: a failed upload is reported honestly instead of being
                            // saved as a giant embedded copy stuck in this account forever.
                            var failMsg: String? = null
                            val data = if (repository == null) null else try {
                                com.example.data.media.ImageUploader.upload(pickCtx, repository, uri)
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                failMsg = com.example.util.friendlyError(e, "Could not upload this picture. Please try again.")
                                null
                            }
                            if (data.isNullOrBlank()) photoError = failMsg?.takeIf { it.isNotBlank() } ?: "Could not upload this picture. Please try again."
                            else if (isAvatar) avatarUrl = data else coverUrl = data
                            photoBusy = false
                        }
                    }
                    val avatarPicker = androidx.activity.compose.rememberLauncherForActivityResult(
                        androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()
                    ) { importPhoto(it, true) }
                    val coverPicker = androidx.activity.compose.rememberLauncherForActivityResult(
                        androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()
                    ) { importPhoto(it, false) }
                    val imageOnly = androidx.activity.result.PickVisualMediaRequest(
                        androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly
                    )
                    val brand = com.example.ui.theme.ColorTheme.brand

                    Column {
                        Box(modifier = Modifier.fillMaxWidth().height(170.dp)) {
                            // Cover
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(130.dp)
                                    .clip(RoundedCornerShape(16.dp))
                                    .background(MaterialTheme.colorScheme.surfaceVariant)
                                    .clickable(enabled = !photoBusy) { coverPicker.launch(imageOnly) },
                                contentAlignment = Alignment.Center
                            ) {
                                if (coverUrl.isBlank()) {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        Icon(Icons.Default.AddAPhoto, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                        Spacer(Modifier.height(4.dp))
                                        Text("Add cover photo", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                } else {
                                    AsyncImage(
                                        model = rememberProfileMediaModel(coverUrl, 1080),
                                        contentDescription = "Cover photo",
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.fillMaxSize()
                                    )
                                    Surface(
                                        shape = CircleShape,
                                        color = Color.Black.copy(alpha = 0.55f),
                                        modifier = Modifier.align(Alignment.TopEnd).padding(8.dp).size(32.dp)
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            Icon(Icons.Default.Edit, contentDescription = "Change cover", tint = Color.White, modifier = Modifier.size(16.dp))
                                        }
                                    }
                                }
                            }
                            // Profile photo
                            Box(
                                modifier = Modifier
                                    .align(Alignment.BottomStart)
                                    .padding(start = 16.dp)
                                    .size(92.dp)
                            ) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .clip(CircleShape)
                                        .background(MaterialTheme.colorScheme.surface)
                                        .border(4.dp, MaterialTheme.colorScheme.surface, CircleShape)
                                        .clickable(enabled = !photoBusy) { avatarPicker.launch(imageOnly) },
                                    contentAlignment = Alignment.Center
                                ) {
                                    AsyncImage(
                                        model = rememberProfileMediaModel(
                                            avatarUrl.ifEmpty { "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=400&q=85" },
                                            400
                                        ),
                                        contentDescription = "Profile photo",
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.fillMaxSize().clip(CircleShape)
                                    )
                                    if (photoBusy) {
                                        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.35f)), contentAlignment = Alignment.Center) {
                                            CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp, color = Color.White)
                                        }
                                    }
                                }
                                Surface(
                                    shape = CircleShape,
                                    color = brand,
                                    modifier = Modifier.align(Alignment.BottomEnd).size(30.dp).border(2.dp, MaterialTheme.colorScheme.surface, CircleShape)
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Icon(Icons.Default.CameraAlt, contentDescription = "Change profile photo", tint = Color.White, modifier = Modifier.size(15.dp))
                                    }
                                }
                            }
                        }
                        if (avatarUrl.isNotBlank() || coverUrl.isNotBlank()) {
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 4.dp)) {
                                if (avatarUrl.isNotBlank()) TextButton(onClick = { avatarUrl = "" }) {
                                    Text("Remove photo", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                if (coverUrl.isNotBlank()) TextButton(onClick = { coverUrl = "" }) {
                                    Text("Remove cover", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                        }
                        photoError?.let { Text(it, fontSize = 12.sp, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 4.dp)) }
                    }

                    val fieldColors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = brand,
                        focusedLabelColor = brand,
                        cursorColor = brand
                    )

                    OutlinedTextField(
                        value = displayName,
                        onValueChange = { displayName = it.take(50) },
                        label = { Text("Name") },
                        shape = RoundedCornerShape(14.dp),
                        singleLine = true,
                        colors = fieldColors,
                        modifier = Modifier.fillMaxWidth()
                    )

                    OutlinedTextField(
                        value = username,
                        onValueChange = { input ->
                            username = input.removePrefix("@").filter { c -> c.isLetterOrDigit() || c == '_' || c == '.' }
                        },
                        label = { Text("Username") },
                        prefix = { Text("@", color = brand, fontWeight = FontWeight.Bold) },
                        shape = RoundedCornerShape(14.dp),
                        singleLine = true,
                        colors = fieldColors,
                        modifier = Modifier.fillMaxWidth()
                    )

                    OutlinedTextField(
                        value = bio,
                        onValueChange = { bio = it.take(200) },
                        label = { Text("Bio") },
                        placeholder = { Text("Tell people about yourself or your shop") },
                        supportingText = {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                Text("${bio.length} / 200", fontSize = 11.5.sp)
                            }
                        },
                        shape = RoundedCornerShape(14.dp),
                        minLines = 3,
                        maxLines = 4,
                        colors = fieldColors,
                        modifier = Modifier.fillMaxWidth()
                    )

                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Payouts", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
                        OutlinedTextField(
                            value = walletAddress,
                            onValueChange = { input -> walletAddress = input.filter { c -> c in '0'..'9' }.take(10) },
                            label = { Text("Bank account number") },
                            placeholder = { Text("10 digits") },
                            isError = walletAddress.isNotEmpty() && walletAddress.length != 10,
                            supportingText = {
                                Text(
                                    if (walletAddress.isNotEmpty() && walletAddress.length != 10) "Account number must be exactly 10 digits"
                                    else "Optional. Used to send your earnings."
                                )
                            },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            shape = RoundedCornerShape(14.dp),
                            singleLine = true,
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                }

                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

                // Bottom buttons
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = navBottom)
                        .padding(horizontal = 20.dp, vertical = 14.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedButton(
                        onClick = onDismiss,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .weight(1f)
                            .textHeight(48.dp)
                    ) {
                        Text(
                            text = "Cancel",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontWeight = FontWeight.Medium
                        )
                    }

                    Button(
                        onClick = {
                            val cleanName = displayName.trim().ifEmpty { user.displayName }
                            val cleanUser = username.trim().removePrefix("@").ifEmpty { user.username }
                            onSave(
                                user.copy(
                                    displayName = cleanName,
                                    username = cleanUser,
                                    bio = bio.trim(),
                                    accountNumber = walletAddress.trim(),
                                    avatarUrl = avatarUrl.trim(),
                                    coverUrl = coverUrl.trim()
                                )
                            )
                        },
                        enabled = walletAddress.isEmpty() || walletAddress.length == 10,
                        modifier = Modifier
                            .weight(1.3f)
                            .textHeight(48.dp),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Check,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                            tint = com.example.ui.theme.ColorTheme.onPrimary
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = "Save Changes",
                            color = com.example.ui.theme.ColorTheme.onPrimary,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            }
        }
    }
}

/** A profile count the way people read it (24 Dec 2026): 1284 -> "1,284", 12500 -> "12.5K", 1200000 -> "1.2M". */
internal fun profileCount(n: Int): String {
    val v = n.coerceAtLeast(0)
    fun short(x: Double): String {
        val t = String.format(java.util.Locale.US, "%.1f", x)
        return if (t.endsWith(".0")) t.dropLast(2) else t
    }
    return when {
        v < 10_000 -> String.format(java.util.Locale.US, "%,d", v)
        v < 999_950 -> short(v / 1000.0) + "K"
        else -> short(v / 1_000_000.0) + "M"
    }
}

fun formatProfileTime(timestamp: Long): String {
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

// --- Pure helper (security/correctness audit, 2026-11-25) ---
/** The fields performProfileSave() syncs to users/{uid} in Firestore - deliberately never
 *  "username". The claim transaction (claimUsername(), called just above in performProfileSave
 *  whenever the username actually changed) is the only place allowed to set that field in
 *  Firestore, exactly like SalogRepository.updateCurrentUser() already treats it. Before this fix,
 *  this second, separate write re-sent whatever username was already sitting in [updated] -
 *  including a leftover "member" placeholder from a failed claim that was never the person's own
 *  doing (see SalogRepository.kt's resolveSyncedUsername()/resolveFallbackUsername()) - straight
 *  back to Firestore on every ordinary profile edit (bio, photo, name). firestore.rules'
 *  ownsUsername() check (from the earlier username-ownership fix) already refuses that specific
 *  write, since nobody has actually claimed "member" - but because it shared ONE Firestore call
 *  with every other field here, that refusal silently failed the person's entire save, including
 *  edits that had nothing to do with their username.
 *  [deleteSentinel] is passed in (rather than this function calling FieldValue.delete() itself) so
 *  a plain unit test can call it with an ordinary placeholder value instead of needing a working
 *  Firebase SDK/Robolectric environment just to check which keys come out of a Map.
 */
fun buildProfileSyncMap(updated: User, deleteSentinel: Any): MutableMap<String, Any> {
    val profileMap = mutableMapOf<String, Any>(
        "fullName" to updated.displayName,
        "displayName" to updated.displayName,
        "bio" to updated.bio,
        // users/{uid} is world-readable: bank details live ONLY in users/{uid}/private/profile
        // (written by repository.updateCurrentUser). Scrub any legacy public copy.
        "accountNumber" to deleteSentinel,
        "bankName" to deleteSentinel,
        "accountName" to deleteSentinel
    )
    // Firestore documents are limited to ~1 MB: never push huge base64 images.
    if (!(updated.avatarUrl.startsWith("data:") && updated.avatarUrl.length > 500_000)) {
        profileMap["profilePicUrl"] = updated.avatarUrl
        profileMap["avatarUrl"] = updated.avatarUrl
    }
    if (!(updated.coverUrl.startsWith("data:") && updated.coverUrl.length > 500_000)) {
        profileMap["coverUrl"] = updated.coverUrl
    }
    return profileMap
}

/** Whether Edit Profile may save [newName] as the person's name: not when it is a reserved name
 *  (see ReservedNames) - unless it is the name they already have. An account whose name was accepted
 *  before these checks existed must still be able to edit its bio and photo, and firestore.rules
 *  treats an unchanged name the same way. Pure, so that it can be unit-tested (see
 *  ProfileScreenSyncMapTest) - performProfileSave() itself cannot be. */
fun profileNameAllowed(currentName: String, newName: String): Boolean =
    newName.trim() == currentName.trim() || !com.example.util.ReservedNames.hasReservedWord(newName)

package com.example.ui.home

import com.example.util.tr
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.SalogPage
import com.example.data.model.User
import com.example.data.pages.PageService
import com.example.data.repository.SalogRepository
import com.example.ui.groupspages.GroupAvatar
import com.example.ui.groupspages.ManagePageDialog
import com.example.ui.profile.IdentitySwitcherDialog
import com.example.ui.theme.ColorTheme
import com.example.ui.verification.VerificationDialog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * The Profile tab's content while "acting as" a Page (see ActiveIdentityStore) - a dashboard for
 * running the Page, the same way Facebook/Instagram swap your own Profile for a Page-centric one
 * once you switch into that identity. Home stays the everyone-you-follow feed either way; this is
 * what actually changes, same idea as SalogScreen.CHAT swapping in PageInboxScreen. Your personal
 * profile/settings are not reachable from here - switching back to Personal (via the account
 * switcher below, or ActingAsPageBanner) is what gets you back to the real ProfileScreen.
 *
 * The public-facing view a visitor (or you, checking how it looks to them) sees is still
 * PageDetailScreen - reachable here via "View page". Only ever shown for a page ActiveIdentityStore
 * has already re-validated you own or are on the team of, so posting/managing here needs no extra
 * role check, same as PageInboxScreen's amPageTeam = true.
 */
@Composable
fun PageHomeScreen(
    repository: SalogRepository,
    page: SalogPage,
    unreadInboxCount: Int,
    onOpenInbox: () -> Unit,
    onViewPublicPage: () -> Unit,
    onNavigateToCreatePost: () -> Unit,
    onNavigateToPostDetail: (String) -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    val myUid by produceState("") {
        value = try { repository.getCurrentUserId() } catch (e: CancellationException) { throw e } catch (_: Throwable) { "" }
    }
    val isOwner = myUid.isNotBlank() && myUid == page.ownerId
    var myRole by remember(page.id) { mutableStateOf("") }
    // A direct Firestore read (PageService.roleOf), not the Render server's team API - this is
    // just "which tier am I" for gating this screen's own buttons, so it should resolve quickly
    // and correctly even on a weak connection or while the escrow server is asleep.
    LaunchedEffect(page.id, myUid) {
        if (myUid.isNotBlank()) myRole = PageService.roleOf(page.id, myUid)
    }

    // For the "Switch account" dialog below - same data ProfileScreen's own switcher pill uses.
    val currentUserObj by repository.currentUser.collectAsState(initial = null)
    val allPagesList by repository.allPages.collectAsState(initial = emptyList())
    val myTeamPageIds by produceState(emptyList<String>(), myUid) {
        value = if (myUid.isBlank()) emptyList() else PageService.teamPageIds(myUid)
    }
    val myPages = remember(allPagesList, myUid, myTeamPageIds) {
        allPagesList.filter { myUid.isNotBlank() && (it.ownerId == myUid || it.id in myTeamPageIds) }
    }
    var showIdentitySwitcher by remember { mutableStateOf(false) }

    var followers by remember(page.id) { mutableIntStateOf(-1) }
    var contact by remember(page.id) { mutableStateOf<PageService.PageContact?>(null) }
    var contactTick by remember { mutableIntStateOf(0) }
    LaunchedEffect(page.id) { followers = PageService.followersCount(page.id) }
    LaunchedEffect(page.id, contactTick) { contact = PageService.contact(page.id) }
    LaunchedEffect(page.id) { repository.loadPagePosts(page.id) }

    // remember-keyed on page.id - see the identical fix on PagesUi.kt's own copy of this same call
    // for why: without it, opening the identity switcher/manage dialogs below (which toggle state
    // read in this same composable) would tear this Flow down and restart it, briefly resetting
    // the posts list to empty.
    val posts by remember(page.id) { repository.postDao.getPostsByPage(page.id) }.collectAsState(initial = emptyList())
    var showManage by remember { mutableStateOf(false) }
    var showTick by remember { mutableStateOf(false) }

    LazyColumn(Modifier.fillMaxSize().background(ColorTheme.backgroundSubtle), contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Column(Modifier.fillMaxWidth().background(ColorTheme.surface).padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    GroupAvatar(url = page.avatarUrl, name = page.name, size = 48.dp)
                    Column(Modifier.weight(1f)) {
                        Text(page.name, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(tr("Running this Page"), color = ColorTheme.textMuted, fontSize = 12.5.sp)
                    }
                    TextButton(onClick = onViewPublicPage) { Text(tr("View page")) }
                }
                Spacer(Modifier.height(8.dp))
                Surface(
                    onClick = { showIdentitySwitcher = true },
                    shape = RoundedCornerShape(10.dp),
                    color = ColorTheme.backgroundSubtle,
                    border = BorderStroke(1.dp, ColorTheme.border)
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                    ) {
                        Text(tr("Switch account"), color = ColorTheme.textPrimary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        Icon(Icons.Default.ArrowDropDown, contentDescription = tr("Switch account"), tint = ColorTheme.textMuted, modifier = Modifier.size(16.dp))
                    }
                }
                Spacer(Modifier.height(14.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    DashboardStat(label = "Followers", value = if (followers < 0) "-" else followers.toString(), modifier = Modifier.weight(1f))
                    DashboardStat(
                        label = "Messages", value = unreadInboxCount.toString(), highlighted = unreadInboxCount > 0,
                        modifier = Modifier.weight(1f).clickable(onClick = onOpenInbox)
                    )
                    DashboardStat(label = "Posts", value = posts.size.toString(), modifier = Modifier.weight(1f))
                }
                Spacer(Modifier.height(14.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(
                        onClick = onNavigateToCreatePost, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary)
                    ) { Text(tr("Write a post"), fontWeight = FontWeight.Bold) }
                    // Everything inside Manage page (edit, pause, team, delete, give away) is
                    // owner/admin-only server-side (/api/pages/:id/update and the rest) - a plain
                    // editor tapping in would just hit a dead end, same as PageDetailScreen's own
                    // "Manage page" button already correctly restricts it (see canManage there).
                    if (isOwner || PageService.canManageBusiness(myRole)) {
                        OutlinedButton(onClick = { showManage = true }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp)) { Text(tr("Manage page")) }
                    }
                }
            }
        }
        item {
            Text(
                tr("Posts"), color = ColorTheme.textSecondary, fontWeight = FontWeight.Bold, fontSize = 13.sp,
                modifier = Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp)
            )
        }
        if (posts.isEmpty()) {
            item {
                Box(Modifier.fillMaxWidth().height(140.dp), contentAlignment = Alignment.Center) {
                    Text(tr("You have not posted as this page yet."), color = ColorTheme.textSecondary, fontSize = 13.5.sp)
                }
            }
        } else {
            items(posts.distinctBy { it.id }.sortedByDescending { it.timestamp }, key = { it.id }) { post ->
                PostCard(
                    post = post,
                    currentUserId = myUid,
                    isOwnerOverride = true,
                    onLikeClick = { scope.launch { repository.toggleLikePost(post) } },
                    onCommentClick = { onNavigateToPostDetail(post.id) },
                    onShareClick = { sharePost(context, post) },
                    onDeleteClick = {
                        scope.launch {
                            if (!repository.deletePost(post.id)) Toast.makeText(context, tr("The post could not be deleted. Try again."), Toast.LENGTH_SHORT).show()
                        }
                    }
                )
            }
        }
    }

    if (showManage) {
        ManagePageDialog(
            repository = repository, page = page, role = if (isOwner) "OWNER" else myRole, paused = contact?.isHidden == true,
            followers = followers, posts = posts.size, likes = posts.sumOf { it.likesCount }, comments = posts.sumOf { it.commentsCount },
            onDismiss = { showManage = false; contactTick++ },
            onDeleted = { showManage = false },
            onOpenTick = { showManage = false; showTick = true }
        )
    }

    if (showTick) {
        VerificationDialog(repository = repository, kind = "PAGE", subjectId = page.id, subjectName = page.name, onDismiss = { showTick = false })
    }

    if (showIdentitySwitcher) {
        IdentitySwitcherDialog(
            currentUser = currentUserObj ?: User(),
            pages = myPages,
            activePage = page,
            repository = repository,
            onSelectPersonal = { repository.setActiveIdentity(null); showIdentitySwitcher = false },
            onSelectPage = { p -> repository.setActiveIdentity(p.id); showIdentitySwitcher = false },
            onDismiss = { showIdentitySwitcher = false }
        )
    }
}

@Composable
private fun DashboardStat(label: String, value: String, modifier: Modifier = Modifier, highlighted: Boolean = false) {
    Card(
        modifier = modifier,
        colors = CardDefaults.cardColors(containerColor = if (highlighted) ColorTheme.primaryTint else ColorTheme.surface),
        border = BorderStroke(1.dp, ColorTheme.border)
    ) {
        Column(Modifier.padding(10.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(value, color = if (highlighted) ColorTheme.primary else ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Text(tr(label), color = ColorTheme.textSecondary, fontSize = 11.sp)
        }
    }
}

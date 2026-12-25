package com.example.ui.groupspages

import com.example.util.tr
import com.example.ui.components.textHeight
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.model.Product
import com.example.data.model.SalogPage
import com.example.data.model.hasVariants
import com.example.data.model.parseProductVariants
import com.example.data.pages.PageService
import com.example.data.repository.SalogRepository
import com.example.ui.home.PostCard
import com.example.ui.components.ProductCard
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.components.rememberNavBarSafeBottom
import com.example.ui.home.sharePost
import com.example.ui.marketplace.AddVariantToCartSheet
import com.example.ui.marketplace.CartLine
import com.example.ui.theme.ColorTheme
import com.example.util.friendlyError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch

// ------------------------------------------------------------------ list card

@Composable
fun PageCard(page: SalogPage, onClick: () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth().clickable { onClick() },
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = ColorTheme.surface),
        border = BorderStroke(1.dp, ColorTheme.border)
    ) {
        Column(Modifier.fillMaxWidth()) {
            Box(Modifier.fillMaxWidth().height(90.dp).background(ColorTheme.primaryTint)) {
                if (page.coverUrl.isNotBlank()) {
                    AsyncImage(
                        model = optimizeDisplayUrl(page.coverUrl, 800), contentDescription = null,
                        contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize()
                    )
                }
            }
            Row(
                Modifier.fillMaxWidth().padding(14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                GroupAvatar(url = if (page.avatarUrl.isBlank()) "" else optimizeDisplayUrl(page.avatarUrl, 400), name = page.name, size = 52.dp)
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(page.name, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        if (page.isVerified) Icon(Icons.Default.CheckCircle, contentDescription = tr("Verified page"), tint = ColorTheme.info, modifier = Modifier.size(15.dp))
                    }
                    Text("@${page.handle} · ${tr(page.category)}", color = ColorTheme.primary, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (page.bio.isNotBlank()) Text(page.bio, color = ColorTheme.textSecondary, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

// ------------------------------------------------------------------ one page

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun PageDetailScreen(
    page: SalogPage,
    repository: SalogRepository,
    onBack: () -> Unit,
    onNavigateToProduct: (String) -> Unit,
    onOpenPost: (String) -> Unit = {},
    onCreatePost: () -> Unit = {},
    onNavigateToChat: (String) -> Unit = {}
) {
    BackHandler { onBack() }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    // the newest copy of this page (so a change made in the edit form shows at once)
    val pages by repository.allPages.collectAsState(initial = emptyList())
    val live = pages.firstOrNull { it.id == page.id } ?: page
    val gone = pages.isNotEmpty() && pages.none { it.id == page.id }
    // Left only when the page is really gone (deleted). "Not among the pages this phone holds" is not
    // that: the phone holds the newest pages, and an older one that was open was closed after a second
    // and a half, every time.
    LaunchedEffect(gone) {
        if (gone) {
            delay(1500)
            if (repository.allPages.firstOrNull()?.none { it.id == page.id } == true && PageService.existsOnline(page.id) == false) onBack()
        }
    }

    val myUid by produceState("") { value = try { repository.getCurrentUserId() } catch (e: CancellationException) { throw e } catch (_: Throwable) { "" } }
    val isOwner = myUid.isNotBlank() && myUid == live.ownerId
    val followed by repository.followedIds.collectAsState()
    val following = live.id in followed

    var followers by remember { mutableIntStateOf(-1) }
    var recount by remember { mutableIntStateOf(0) }
    LaunchedEffect(live.id, recount) { followers = PageService.followersCount(live.id) }
    var postsTotal by remember(live.id) { mutableStateOf<Int?>(null) }
    LaunchedEffect(live.id) { postsTotal = repository.loadPagePosts(live.id) }

    // remember-keyed on live.id: both of these open a fresh Flow on every call (a Firestore-backed
    // one for products, a Room query for posts), so calling them inline here would tear down and
    // restart on every unrelated recomposition of this screen (e.g. the cart +/- buttons below,
    // which read `cart` in this same function) - same bug class as the Page-chat listener fix
    // earlier, and the same fix.
    // As buyers may see them: a Page whose owner is banned shows none (its team manages its listings
    // from the seller dashboard, which shows them all).
    val products by remember(live.id) { repository.forBuyers(repository.getProductsByPageShop(live.id)) }.collectAsState(initial = emptyList())
    LaunchedEffect(live.id) { repository.refreshMarketOrder(force = false); repository.refreshShopListings(null, live.id) }
    val posts by remember(live.id) { repository.postDao.getPostsByPage(live.id) }.collectAsState(initial = emptyList())
    var tab by remember { mutableStateOf("Posts") }
    var busyFollow by remember { mutableStateOf(false) }
    var busyChat by remember { mutableStateOf(false) }
    var showReport by remember { mutableStateOf(false) }
    var showTick by remember { mutableStateOf(false) }
    var contact by remember { mutableStateOf<PageService.PageContact?>(null) }
    var contactTick by remember { mutableIntStateOf(0) }
    // Keyed "productId|variant" (variant "" for a plain product), not just productId - two different
    // Size/Color combinations of the SAME product are two separate cart lines (CartLine.key, matching).
    val cart = remember(live.id) { mutableStateMapOf<String, Int>() }
    var showCart by remember { mutableStateOf(false) }
    var variantPickerProduct by remember { mutableStateOf<Product?>(null) }
    val cartLines = remember(cart.toMap(), products) {
        cart.entries.filter { it.value > 0 }.mapNotNull { (key, qty) ->
            val sep = key.indexOf('|')
            val pid = if (sep >= 0) key.substring(0, sep) else key
            val variant = if (sep >= 0) key.substring(sep + 1) else ""
            products.firstOrNull { it.id == pid }?.let { CartLine(it, qty, variant) }
        }
    }
    var showManage by remember { mutableStateOf(false) }
    // The visitor's own thread with this Page (see PageConversationDetailScreen) - any
    // owner/editor/admin of the page sees it too, from the Page's own inbox, not just you.
    var openPageConvId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(live.id, showManage, contactTick) { if (!showManage) contact = PageService.contact(live.id) }
    var myRole by remember { mutableStateOf("") }
    var confirmLeave by remember { mutableStateOf(false) }
    // A direct Firestore read (PageService.roleOf), not the Render server's team API - this is
    // just "which tier am I" for gating this screen's own buttons, so it should resolve quickly
    // and correctly even on a weak connection or while the escrow server is asleep; the full team
    // roster (ManageTeam, below) still goes through pageTeam() since it needs names, not roleOf().
    LaunchedEffect(live.id, myUid, showManage) { if (myUid.isNotBlank()) myRole = PageService.roleOf(live.id, myUid) }
    val canPost = isOwner || PageService.isOnTeamRole(myRole)
    val canManage = isOwner || PageService.canManageBusiness(myRole)
    val paused = contact?.isHidden == true
    val pinnedId = contact?.pinnedPostId.orEmpty()

    if (paused && !canManage) {
        Box(Modifier.fillMaxSize().background(ColorTheme.backgroundSubtle), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
                Text(tr("This page is not available right now."), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(12.dp))
                OutlinedButton(onClick = onBack) { Text(tr("Go back")) }
            }
        }
        return
    }

    if (confirmLeave) AlertDialog(
        onDismissRequest = { confirmLeave = false },
        title = { Text(tr("Leave ${live.name}'s team?"), fontWeight = FontWeight.Bold) },
        text = { Text(tr("You will no longer be able to post as this page, answer its messages or manage it. Its owner can add you again.")) },
        confirmButton = {
            TextButton(onClick = {
                confirmLeave = false
                scope.launch {
                    val res = repository.pageTeamRemove(live.id, myUid)
                    if (res.isSuccess) {
                        // (and this phone stops "acting as" the page it has just left)
                        if (com.example.data.identity.ActiveIdentityStore.activePageId() == live.id) repository.setActiveIdentity(null)
                        myRole = ""
                        Toast.makeText(context, tr("You left the team."), Toast.LENGTH_SHORT).show()
                    } else Toast.makeText(context, com.example.util.tr(friendlyError(res.exceptionOrNull(), "Could not leave the team. Try again.")), Toast.LENGTH_SHORT).show()
                }
            }) { Text(tr("Leave"), color = ColorTheme.error, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClick = { confirmLeave = false }) { Text(tr("Cancel")) } }
    )

    val myPageConv = openPageConvId
    if (myPageConv != null) {
        com.example.ui.chat.PageConversationDetailScreen(
            repository = repository,
            pgConvId = myPageConv,
            amPageTeam = false,
            onBack = { openPageConvId = null }
        )
        return
    }

    Box(Modifier.fillMaxSize().background(ColorTheme.backgroundSubtle)) {
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 90.dp)) {
            item {
                Box(Modifier.fillMaxWidth().height(170.dp).background(ColorTheme.primaryTint)) {
                    if (live.coverUrl.isNotBlank()) {
                        AsyncImage(model = optimizeDisplayUrl(live.coverUrl, 1080), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    }
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier.statusBarsPadding().padding(8.dp).clip(CircleShape).background(androidx.compose.ui.graphics.Color.Black.copy(alpha = 0.5f))
                    ) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = androidx.compose.ui.graphics.Color.White) }
                }
            }
            item {
                Column(Modifier.fillMaxWidth().background(ColorTheme.surface).padding(horizontal = 16.dp, vertical = 12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Box(Modifier.size(68.dp).clip(CircleShape).border(2.dp, ColorTheme.surface, CircleShape)) {
                            GroupAvatar(url = if (live.avatarUrl.isBlank()) "" else optimizeDisplayUrl(live.avatarUrl, 400), name = live.name, size = 68.dp)
                        }
                        Column(Modifier.weight(1f)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(live.name, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 19.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                if (live.isVerified) Icon(Icons.Default.CheckCircle, contentDescription = tr("Verified page"), tint = ColorTheme.info, modifier = Modifier.size(18.dp))
                            }
                            Text("@${live.handle} · ${tr(live.category)}", color = ColorTheme.primary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                            // the count, once it is known ("1,284 followers"); until then nothing - a bare "Followers" read
                            // like a number gone missing
                            if (followers >= 0) Text(
                                String.format(java.util.Locale.US, "%,d", followers) + " follower" + (if (followers == 1) "" else "s"),
                                color = ColorTheme.textMuted, fontSize = 12.sp
                            )
                        }
                    }
                    if (live.bio.isNotBlank()) {
                        Spacer(Modifier.height(10.dp))
                        // a web address in a page's bio opens with a tap
                        Text(com.example.ui.components.linkedText(live.bio, ColorTheme.primary), color = ColorTheme.textSecondary, fontSize = 13.5.sp, lineHeight = 19.sp)
                    }
                    val c = contact
                    if (c != null && !c.isEmpty) {
                        Spacer(Modifier.height(10.dp))
                        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(ColorTheme.backgroundSubtle).padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (c.city.isNotBlank()) Text(tr("Location: ${c.city}"), color = ColorTheme.textSecondary, fontSize = 13.sp)
                            if (c.hours.isNotBlank()) Text(tr("Open: ${c.hours}"), color = ColorTheme.textSecondary, fontSize = 13.sp)
                            if (c.whatsapp.isNotBlank()) {
                                Text(
                                    tr("WhatsApp: +${c.whatsapp}"), color = ColorTheme.primary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.clickable {
                                        try {
                                            context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, Uri.parse("https://wa.me/${c.whatsapp}")))
                                        } catch (_: Throwable) { Toast.makeText(context, tr("Could not open WhatsApp."), Toast.LENGTH_SHORT).show() }
                                    }
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    if (canPost) {
                        if (paused) Text(tr("This page is paused. Only you can see it."), color = ColorTheme.warningText, fontSize = 12.5.sp, modifier = Modifier.padding(bottom = 8.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Button(
                                onClick = onCreatePost, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary)
                            ) { Text(tr("Write a post"), fontWeight = FontWeight.Bold) }
                            if (canManage) OutlinedButton(onClick = { showManage = true }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp)) { Text(tr("Manage page")) }
                        }
                        Text(tr("To post as this page, first switch to it from the account switcher on your Profile, then tap \"Write a post\"."), color = ColorTheme.textMuted, fontSize = 11.5.sp, modifier = Modifier.padding(top = 6.dp))
                        // Someone on the team who is not the owner may leave it. (They are added by their
                        // @username without being asked, and there was no way out but to ask the owner.)
                        if (!isOwner && PageService.isOnTeamRole(myRole)) TextButton(onClick = { confirmLeave = true }) {
                            Text(tr("Leave this page's team"), color = ColorTheme.textMuted, fontSize = 12.sp)
                        }
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Button(
                                enabled = !busyFollow && myUid.isNotBlank(),
                                onClick = {
                                    busyFollow = true
                                    scope.launch {
                                        repository.toggleFollowPage(live, !following)
                                        recount++
                                        busyFollow = false
                                    }
                                },
                                modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp),
                                colors = if (following) ButtonDefaults.buttonColors(containerColor = ColorTheme.surfaceVariant, contentColor = ColorTheme.textPrimary)
                                else ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary)
                            ) { Text(if (following) tr("Following") else tr("Follow"), fontWeight = FontWeight.Bold) }
                            OutlinedButton(
                                enabled = !busyChat && myUid.isNotBlank(),
                                onClick = {
                                    busyChat = true
                                    scope.launch {
                                        try { openPageConvId = repository.startPageChat(live).id }
                                        catch (e: CancellationException) { throw e }
                                        catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendlyError(e, "Could not open the chat. Try again.")), Toast.LENGTH_SHORT).show() }
                                        finally { busyChat = false }
                                    }
                                },
                                modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp)
                            ) { Text(tr("Message")) }
                        }
                        Row {
                            TextButton(onClick = { sharePage(context, live) }) { Text(tr("Share page"), fontSize = 12.sp) }
                            TextButton(onClick = { showReport = true }) { Text(tr("Report this page"), color = ColorTheme.textMuted, fontSize = 12.sp) }
                        }
                    }
                }
            }
            item {
                val tabs = listOf("Posts", "Shop")
                TabRow(selectedTabIndex = tabs.indexOf(tab).coerceAtLeast(0), containerColor = ColorTheme.surface, contentColor = ColorTheme.primary) {
                    tabs.forEach { t ->
                        Tab(selected = tab == t, onClick = { tab = t }, text = {
                            Text(
                                // (how many the page has, not how many of them the phone holds)
                                if (t == "Posts") tr("Posts (${maxOf(postsTotal ?: 0, posts.size)})") else tr("Shop (${products.size})"),
                                color = if (tab == t) ColorTheme.primary else ColorTheme.textSecondary,
                                fontWeight = if (tab == t) FontWeight.Bold else FontWeight.Medium, fontSize = 13.5.sp
                            )
                        })
                    }
                }
            }
            if (tab == "Shop") {
                if (products.isEmpty()) item {
                    Box(Modifier.fillMaxWidth().height(160.dp), contentAlignment = Alignment.Center) {
                        Text(tr("No products in this page's shop yet."), color = ColorTheme.textSecondary, fontSize = 13.5.sp)
                    }
                } else items(products.distinctBy { it.id }.chunked(2)) { pair ->
                    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        pair.forEach { prod ->
                            Box(Modifier.weight(1f)) {
                                Column {
                                    ProductCard(product = prod, onClick = { onNavigateToProduct(prod.id) })
                                    if (myUid.isNotBlank() && myUid != prod.sellerId && prod.stock != 0) {
                                        if (prod.hasVariants) {
                                            // No room for a Size/Color picker on this small card - "Add to
                                            // cart" opens one in a sheet instead (see variantPickerProduct).
                                            val inCartTotal = cart.entries.filter { it.key.startsWith("${prod.id}|") }.sumOf { it.value }
                                            OutlinedButton(
                                                onClick = { variantPickerProduct = prod },
                                                modifier = Modifier.fillMaxWidth().padding(top = 6.dp), shape = RoundedCornerShape(10.dp),
                                                contentPadding = PaddingValues(vertical = 6.dp)
                                            ) { Text(if (inCartTotal > 0) tr("$inCartTotal in cart · Add more") else tr("Add to cart"), fontSize = 12.sp) }
                                        } else {
                                            val cartKey = "${prod.id}|"
                                            val inCart = cart[cartKey] ?: 0
                                            if (inCart == 0) {
                                                OutlinedButton(
                                                    onClick = { cart[cartKey] = 1 },
                                                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp), shape = RoundedCornerShape(10.dp),
                                                    contentPadding = PaddingValues(vertical = 6.dp)
                                                ) { Text(tr("Add to cart"), fontSize = 12.sp) }
                                            } else {
                                                Row(
                                                    Modifier.fillMaxWidth().padding(top = 6.dp).clip(RoundedCornerShape(10.dp)).background(ColorTheme.primaryTint).padding(horizontal = 6.dp, vertical = 4.dp),
                                                    horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically
                                                ) {
                                                    IconButton(onClick = { if (inCart <= 1) cart.remove(cartKey) else cart[cartKey] = inCart - 1 }, modifier = Modifier.size(26.dp)) {
                                                        Icon(Icons.Default.Remove, contentDescription = tr("Less"), modifier = Modifier.size(15.dp))
                                                    }
                                                    Text(tr("$inCart in cart"), color = ColorTheme.primary, fontWeight = FontWeight.Bold, fontSize = 11.5.sp)
                                                    IconButton(
                                                        // (100 at most in one order line: the server refuses more)
                                                    onClick = { val max = (prod.stock.takeIf { it > 0 } ?: 99).coerceAtMost(100); if (inCart < max) cart[cartKey] = inCart + 1 },
                                                        modifier = Modifier.size(26.dp)
                                                    ) { Icon(Icons.Default.Add, contentDescription = tr("More"), modifier = Modifier.size(15.dp)) }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        if (pair.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
            } else {
                if (posts.isEmpty()) item {
                    Box(Modifier.fillMaxWidth().height(160.dp), contentAlignment = Alignment.Center) {
                        Text(if (isOwner) tr("You have not posted as this page yet.") else tr("No posts from this page yet."), color = ColorTheme.textSecondary, fontSize = 13.5.sp)
                    }
                } else items(posts.distinctBy { it.id }.sortedByDescending { if (it.id == pinnedId) Long.MAX_VALUE else it.timestamp }, key = { it.id }) { post ->
                    Column {
                        if (post.id == pinnedId) Text(tr("Pinned post"), color = ColorTheme.primary, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 16.dp, top = 8.dp))
                        PostCard(
                            post = post,
                            currentUserId = myUid,
                            isOwnerOverride = canPost,
                            onLikeClick = { scope.launch { repository.toggleLikePost(post) } },
                            onCommentClick = { onOpenPost(post.id) },
                            onShareClick = { sharePost(context, post) },
                            onImageClick = {},
                            onDeleteClick = { scope.launch { if (!repository.deletePost(post.id)) Toast.makeText(context, tr("The post could not be deleted. Try again."), Toast.LENGTH_SHORT).show() } }
                        )
                        // canManage (owner/admin), not canPost (which also includes editors) - the
                        // server only ever accepts pinnedPostId from owner/admin (see /api/pages/:id/
                        // update), so an editor seeing this button before only got a failed-looking
                        // "Could not pin" toast every time, never a real pin. A per-post busy flag
                        // guards against a double-tap firing two overlapping /update calls.
                        if (canManage) {
                            var pinBusy by remember(post.id) { mutableStateOf(false) }
                            TextButton(
                                enabled = !pinBusy,
                                onClick = {
                                    pinBusy = true
                                    scope.launch {
                                        try { repository.pageSetPinned(live.id, if (post.id == pinnedId) "" else post.id).getOrThrow(); contactTick++ }
                                        catch (e: CancellationException) { throw e }
                                        catch (e: Throwable) { Toast.makeText(context, com.example.util.tr(friendlyError(e, "Could not pin. Try again.")), Toast.LENGTH_SHORT).show() }
                                        finally { pinBusy = false }
                                    }
                                },
                                modifier = Modifier.padding(start = 8.dp)
                            ) { Text(if (post.id == pinnedId) tr("Unpin from top") else tr("Pin to top"), fontSize = 12.sp) }
                        }
                    }
                }
            }
        }
        if (cartLines.isNotEmpty() && tab == "Shop") {
            val cartCount = cartLines.sumOf { it.quantity }
            val cartTotal = cartLines.sumOf { it.product.priceNgn * it.quantity }
            Surface(
                onClick = { showCart = true },
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(14.dp),
                shape = RoundedCornerShape(16.dp), color = ColorTheme.primary, shadowElevation = 8.dp
            ) {
                Row(Modifier.padding(horizontal = 18.dp, vertical = 14.dp).fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(tr(if (cartCount == 1) "1 item" else "$cartCount items") + " \u00b7 " + com.example.util.CurrencyUtils.formatNgn(cartTotal), color = ColorTheme.onPrimary, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                    Text(tr("View cart"), color = ColorTheme.onPrimary, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                }
            }
        }
    }

    if (showCart) {
        com.example.ui.marketplace.PageCartSheet(
            items = cartLines, repository = repository,
            onDismiss = { showCart = false },
            onQtyChange = { id, qty -> cart[id] = qty },
            onRemove = { id -> cart.remove(id) },
            onSuccess = {
                cart.clear(); showCart = false
                Toast.makeText(context, tr("Order placed. Track it in Order Center."), Toast.LENGTH_LONG).show()
            }
        )
    }

    // "Add to cart" on a Size/Color product - see variantPickerProduct above.
    val pickFor = variantPickerProduct
    if (pickFor != null) {
        val v = parseProductVariants(pickFor.variantsJson)
        if (v == null) {
            variantPickerProduct = null // the listing changed under us; nothing sensible to show
        } else {
            AddVariantToCartSheet(
                product = pickFor,
                variants = v,
                onDismiss = { variantPickerProduct = null },
                onAdd = { variant, qty -> cart["${pickFor.id}|$variant"] = qty; variantPickerProduct = null }
            )
        }
    }

    if (showManage) {
        ManagePageDialog(
            repository = repository, page = live, role = if (isOwner) "OWNER" else myRole, paused = paused,
            followers = followers, posts = posts.size, likes = posts.sumOf { it.likesCount }, comments = posts.sumOf { it.commentsCount },
            onDismiss = { showManage = false; contactTick++ },
            onDeleted = { showManage = false; onBack() },
            onOpenTick = { showManage = false; showTick = true }
        )
    }

    if (showTick) {
        com.example.ui.verification.VerificationDialog(repository = repository, kind = "PAGE", subjectId = live.id, subjectName = live.name, onDismiss = { showTick = false })
    }

    if (showReport) {
        val reasons = listOf("Fake or scam", "Selling illegal items", "Pretending to be someone else", "Offensive content", "Spam")
        AlertDialog(
            onDismissRequest = { showReport = false },
            title = { Text(tr("Report this page")) },
            text = {
                Column {
                    Text(tr("Why are you reporting it?"), color = ColorTheme.textSecondary, fontSize = 13.sp)
                    Spacer(Modifier.height(8.dp))
                    reasons.forEach { r ->
                        Text(
                            tr(r), color = ColorTheme.textPrimary, fontSize = 14.sp,
                            modifier = Modifier.fillMaxWidth().clickable {
                                showReport = false
                                scope.launch {
                                    val ok = repository.reportPage(live, r)
                                    Toast.makeText(context, if (ok) tr("Thank you. Salog will review this page.") else tr("Could not send the report. Try again."), Toast.LENGTH_SHORT).show()
                                }
                            }.padding(vertical = 10.dp)
                        )
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { showReport = false }) { Text(tr("Cancel")) } }
        )
    }

}

// ------------------------------------------------------------------ create / edit form

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PageFormDialog(
    repository: SalogRepository,
    existing: SalogPage?,
    onDismiss: () -> Unit,
    onDone: (String) -> Unit,
    onDeleted: () -> Unit = {}
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val editing = existing != null

    var name by remember { mutableStateOf(existing?.name.orEmpty()) }
    var handle by remember { mutableStateOf(existing?.handle.orEmpty()) }
    var category by remember { mutableStateOf(existing?.category ?: PageService.CATEGORIES.first()) }
    var bio by remember { mutableStateOf(existing?.bio.orEmpty()) }
    var whatsapp by remember { mutableStateOf("") }
    var city by remember { mutableStateOf("") }
    var hours by remember { mutableStateOf("") }
    var contactLoaded by remember { mutableStateOf(existing == null) }
    LaunchedEffect(existing?.id) {
        if (existing != null) {
            val c = PageService.contact(existing.id)
            if (c != null) { whatsapp = c.whatsapp; city = c.city; hours = c.hours; contactLoaded = true }
        }
    }
    var avatarUri by remember { mutableStateOf<Uri?>(null) }
    var coverUri by remember { mutableStateOf<Uri?>(null) }
    var avatarRemoved by remember { mutableStateOf(false) }
    var coverRemoved by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var touched by remember { mutableStateOf(false) }
    var handleState by remember { mutableStateOf("") }   // "", "checking", "free", "taken", "bad"

    val avatarPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { u -> if (u != null) { avatarUri = u; avatarRemoved = false } }
    val coverPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { u -> if (u != null) { coverUri = u; coverRemoved = false } }

    val cleanedHandle = PageService.cleanHandle(handle)
    LaunchedEffect(cleanedHandle) {
        if (editing) return@LaunchedEffect
        handleState = when {
            cleanedHandle.isEmpty() -> ""
            !PageService.handleOk(cleanedHandle) -> "bad"
            else -> "checking"
        }
        if (handleState != "checking") return@LaunchedEffect
        delay(500)
        handleState = try { if (PageService.handleTaken(cleanedHandle)) "taken" else "free" } catch (e: CancellationException) { throw e } catch (_: Throwable) { "" }
    }

    val nameOk = name.trim().length >= 2
    val handleOk = editing || handleState == "free" || handleState == ""   // "" = could not check; the server decides
    val canSave = !busy && contactLoaded && nameOk && (editing || (PageService.handleOk(cleanedHandle) && handleState != "taken"))

    BackHandler(enabled = !busy) { onDismiss() }
    Dialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = true)
    ) {
        val (safeModifier, navBottom) = rememberNavBarSafeBottom()
        Surface(color = ColorTheme.background, modifier = Modifier.fillMaxSize().then(safeModifier)) {
            Column(Modifier.fillMaxSize().padding(bottom = navBottom).imePadding()) {
                Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(enabled = !busy, onClick = onDismiss) { Icon(Icons.Default.Close, contentDescription = tr("Close"), tint = ColorTheme.textPrimary) }
                    Text(if (editing) tr("Edit page") else tr("New page"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                }
                HorizontalDivider(color = ColorTheme.border)

                Column(
                    Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    // cover + photo
                    Box(Modifier.fillMaxWidth().height(150.dp)) {
                        Box(
                            Modifier.fillMaxWidth().height(120.dp).clip(RoundedCornerShape(14.dp)).background(ColorTheme.primaryTint)
                                .clickable(enabled = !busy) { coverPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                            contentAlignment = Alignment.Center
                        ) {
                            val coverModel: Any? = coverUri ?: existing?.coverUrl?.takeIf { it.isNotBlank() && !coverRemoved }
                            if (coverModel != null) AsyncImage(model = coverModel, contentDescription = tr("Cover photo"), contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                            else Text(tr("Add a cover photo (optional)"), color = ColorTheme.primary, fontSize = 13.sp)
                        }
                        Box(Modifier.align(Alignment.BottomStart).padding(start = 14.dp).size(70.dp).clickable(enabled = !busy) {
                            avatarPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        }) {
                            val avatarModel: Any? = avatarUri ?: existing?.avatarUrl?.takeIf { it.isNotBlank() && !avatarRemoved }
                            Box(Modifier.fillMaxSize().clip(CircleShape).border(3.dp, ColorTheme.background, CircleShape).background(ColorTheme.surface)) {
                                if (avatarModel != null) AsyncImage(model = avatarModel, contentDescription = tr("Page photo"), contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                                else GroupAvatar(url = "", name = name.ifBlank { "P" }, size = 70.dp)
                            }
                            Surface(shape = CircleShape, color = ColorTheme.primary, border = BorderStroke(2.dp, ColorTheme.background), modifier = Modifier.align(Alignment.BottomEnd).size(26.dp)) {
                                Box(contentAlignment = Alignment.Center) { Icon(Icons.Default.CameraAlt, contentDescription = null, tint = ColorTheme.onPrimary, modifier = Modifier.size(14.dp)) }
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (avatarUri != null || (existing?.avatarUrl?.isNotBlank() == true && !avatarRemoved))
                            TextButton(enabled = !busy, onClick = { avatarUri = null; avatarRemoved = true }) { Text(tr("Remove page photo"), color = ColorTheme.error, fontSize = 12.5.sp) }
                        if (coverUri != null || (existing?.coverUrl?.isNotBlank() == true && !coverRemoved))
                            TextButton(enabled = !busy, onClick = { coverUri = null; coverRemoved = true }) { Text(tr("Remove cover"), color = ColorTheme.error, fontSize = 12.5.sp) }
                    }

                    OutlinedTextField(
                        value = name, onValueChange = { name = it.take(60) }, label = { Text(tr("Page name")) }, singleLine = true, enabled = !busy,
                        isError = touched && !nameOk,
                        supportingText = { Text(if (touched && !nameOk) tr("Write at least 2 letters") else tr("The name of your shop or brand")) },
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                        shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                    )

                    OutlinedTextField(
                        value = if (editing) "@" + existing!!.handle else handle,
                        onValueChange = { handle = it.filter { c -> c.isLetterOrDigit() || c == '_' || c == '.' || c == '@' }.take(31) },
                        label = { Text(tr("Handle")) }, singleLine = true, enabled = !busy && !editing,
                        isError = !editing && (handleState == "taken" || handleState == "bad"),
                        supportingText = {
                            Text(
                                tr(when {
                                    editing -> "The handle cannot be changed"
                                    handleState == "bad" -> "3 to 30 letters, numbers, dots or underscores"
                                    handleState == "taken" -> "This handle is already used"
                                    handleState == "checking" -> "Checking…"
                                    handleState == "free" -> "Available"
                                    else -> "People find your page with this, for example @mamas_kitchen"
                                })
                            )
                        },
                        shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                    )

                    Column {
                        Text(tr("What is your page about?"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        Spacer(Modifier.height(8.dp))
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            PageService.CATEGORIES.forEach { c ->
                                FilterChip(selected = category == c, enabled = !busy, onClick = { category = c }, label = { Text(tr(c), fontSize = 13.sp) })
                            }
                        }
                    }

                    OutlinedTextField(
                        value = bio, onValueChange = { bio = it.take(500) }, label = { Text(tr("About the page (optional)")) }, enabled = !busy,
                        supportingText = { Text("${bio.length}/500") },
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                        shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().heightIn(min = 110.dp)
                    )

                    Text(tr("How customers reach you (optional)"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    OutlinedTextField(
                        value = whatsapp, onValueChange = { whatsapp = it.filter { c -> c.isDigit() }.take(15) }, label = { Text(tr("WhatsApp number")) },
                        singleLine = true, enabled = !busy && contactLoaded,
                        supportingText = { Text(tr("With country code, no plus sign. Example: 2348012345678")) },
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Phone),
                        shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = city, onValueChange = { city = it.take(60) }, label = { Text(tr("City or area")) }, singleLine = true, enabled = !busy && contactLoaded,
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                        shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = hours, onValueChange = { hours = it.take(80) }, label = { Text(tr("Opening hours")) }, singleLine = true, enabled = !busy && contactLoaded,
                        supportingText = { Text(tr("Example: Mon to Sat, 9am to 6pm")) },
                        shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                    )

                    if (error != null) Text(tr(error!!), color = ColorTheme.error, fontSize = 13.sp)

                }

                HorizontalDivider(color = ColorTheme.border)
                Button(
                    enabled = canSave,
                    onClick = {
                        touched = true
                        if (nameOk) {
                        busy = true; error = null
                        scope.launch {
                            try {
                                val avatar = when {
                                    avatarUri != null -> com.example.data.media.ImageUploader.upload(context, repository, avatarUri!!)
                                    avatarRemoved -> ""
                                    else -> existing?.avatarUrl.orEmpty()
                                }
                                val cover = when {
                                    coverUri != null -> com.example.data.media.ImageUploader.upload(context, repository, coverUri!!)
                                    coverRemoved -> ""
                                    else -> existing?.coverUrl.orEmpty()
                                }
                                if (existing != null) {
                                    val lost = repository.updatePage(existing, name, category, bio, avatar, cover, whatsapp, city, hours)
                                    if (lost) Toast.makeText(context, tr("Saved. The blue tick is paused until Salog checks the new name."), Toast.LENGTH_LONG).show()
                                    onDone(existing.id)
                                } else {
                                    onDone(repository.createPage(name, cleanedHandle, category, bio, avatar, cover, whatsapp, city, hours))
                                }
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: PageService.PageException) {
                                error = e.message
                            } catch (e: Throwable) {
                                error = friendlyError(e, "Could not save the page. Check your internet and try again.")
                            } finally { busy = false }
                        }
                        }
                    },
                    modifier = Modifier.fillMaxWidth().padding(14.dp).textHeight(50.dp), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary)
                ) {
                    if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = ColorTheme.onPrimary)
                    else Text(if (editing) tr("Save changes") else tr("Create page"), fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}


fun sharePage(context: android.content.Context, page: SalogPage) {
    val link = "${com.example.data.network.BackendConfig.BASE_URL}/pg/${page.id}"
    val text = tr("Visit ${page.name} (@${page.handle}) on Salog.") + "\n$link"   // in the language of the one sending it
    try {
        context.startActivity(android.content.Intent.createChooser(
            android.content.Intent(android.content.Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(android.content.Intent.EXTRA_TEXT, text) }, tr("Share page")))
    } catch (_: Throwable) { Toast.makeText(context, tr("Could not share."), Toast.LENGTH_SHORT).show() }
}


// ------------------------------------------------------------------ manage page

private fun ago(ms: Long): String {
    val m = (System.currentTimeMillis() - ms) / 60000
    return when {
        m < 1 -> tr("just now"); m < 60 -> tr("$m min ago"); m < 1440 -> tr("${m / 60} h ago"); else -> tr("${m / 1440} d ago")
    }
}

private fun actionLabel(a: String) = when (a) {
    "UPDATE" -> tr("Changed the page"); "TEAM_ADD" -> tr("Added to the team"); "TEAM_REMOVE" -> tr("Removed from the team")
    "TEAM_ROLE" -> tr("Changed a role")
    "TRANSFER_REQUEST" -> tr("Asked someone to take the page"); "TRANSFER_CANCEL" -> tr("Cancelled a transfer request")
    "TRANSFER_ACCEPT" -> tr("Accepted the page"); "TRANSFER_DECLINE" -> tr("Declined the page")
    "DELETE" -> tr("Deleted the page"); else -> a
}

/** One place where the owner (and admins) run the page: numbers, team, settings and a record of changes. */
@Composable
fun ManagePageDialog(
    repository: SalogRepository, page: SalogPage, role: String, paused: Boolean,
    followers: Int, posts: Int, likes: Int, comments: Int,
    onDismiss: () -> Unit, onDeleted: () -> Unit, onOpenTick: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val isOwner = role == "OWNER"
    val tabs = listOf("Overview", "Team", "Settings", "Activity")
    var tab by remember { mutableStateOf("Overview") }
    var busy by remember { mutableStateOf(false) }
    var isPaused by remember { mutableStateOf(paused) }
    var showEdit by remember { mutableStateOf(false) }
    var showDelete by remember { mutableStateOf(false) }
    var showTransfer by remember { mutableStateOf(false) }
    var showCancelTransfer by remember { mutableStateOf(false) }
    // @username this page is currently waiting to be accepted/declined by, or null when none is
    // pending. Checked once when the dialog opens so "Give page to someone" can be replaced by
    // "Transfer pending" instead of letting the owner start a second request on top of one already
    // sitting with someone else.
    var pendingTo by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(page.id, isOwner) {
        if (!isOwner) return@LaunchedEffect
        val j = repository.pageTransferStatus(page.id).getOrNull()
        pendingTo = if (j != null && j.optBoolean("pending")) j.optString("toUsername").ifBlank { "someone" } else null
    }
    fun toast(m: String) = Toast.makeText(context, com.example.util.tr(m), Toast.LENGTH_LONG).show()

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = ColorTheme.background) {
            Column(Modifier.fillMaxSize().statusBarsPadding()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, contentDescription = tr("Close"), tint = ColorTheme.textPrimary) }
                    Column(Modifier.weight(1f)) {
                        Text(tr("Manage page"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                        Text(page.name + "  ·  " + (if (isOwner) tr("Owner") else if (role == "ADMIN") tr("Admin") else tr("Editor")), color = ColorTheme.textSecondary, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                ScrollableTabRow(selectedTabIndex = tabs.indexOf(tab), containerColor = ColorTheme.background, edgePadding = 8.dp) {
                    tabs.forEach { t -> Tab(selected = tab == t, onClick = { tab = t }, text = { Text(tr(t)) }) }
                }
                HorizontalDivider(color = ColorTheme.border)
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    when (tab) {
                        "Overview" -> {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                listOf("Followers" to (if (followers < 0) "-" else followers.toString()), "Posts" to posts.toString(), "Likes" to likes.toString(), "Comments" to comments.toString()).forEach { (l, v) ->
                                    Card(Modifier.weight(1f), colors = CardDefaults.cardColors(containerColor = ColorTheme.surface), border = BorderStroke(1.dp, ColorTheme.border)) {
                                        Column(Modifier.padding(10.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                                            Text(v, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                                            Text(tr(l), color = ColorTheme.textSecondary, fontSize = 11.sp)
                                        }
                                    }
                                }
                            }
                            ManageRow("Blue tick", if (page.isVerified) "This page is verified." else "Get a tick so customers trust the page.", if (page.isVerified) "View" else "Get tick") { onOpenTick() }
                            ManageRow("Share page", "Send the page to your customers.", "Share") { sharePage(context, page) }
                            ManageRow(
                                if (isPaused) "Page is paused" else "Pause page",
                                if (isPaused) "Hidden from the Pages list. Followers cannot open it." else "Hide the page for a while. You can resume any time.",
                                if (isPaused) "Resume" else "Pause", enabled = !busy
                            ) {
                                busy = true
                                scope.launch {
                                    val r = repository.pageSetHidden(page.id, !isPaused)
                                    busy = false
                                    if (r.isSuccess) isPaused = !isPaused else toast(friendlyError(r.exceptionOrNull(), "Could not change this. Try again."))
                                }
                            }
                        }
                        "Team" -> ManageTeam(repository, page.id, role)
                        "Settings" -> {
                            ManageRow("Edit page", "Name, photo, cover, bio and contact details. A new name pauses the blue tick until Salog checks it.", "Edit") { showEdit = true }
                            if (isOwner) {
                                val waitingFor = pendingTo
                                if (waitingFor != null) {
                                    ManageRow("Transfer pending", "Waiting for @$waitingFor to accept or decline. The page is still yours until they do.", "Cancel", enabled = !busy) { showCancelTransfer = true }
                                } else {
                                    ManageRow("Give page to someone", "Ask another person to take over. They must accept before anything changes.", "Give") { showTransfer = true }
                                }
                                ManageRow("Delete page", "Removes the page and its followers for good.", "Delete", danger = true) { showDelete = true }
                            } else Text(tr("Only the owner can give away or delete the page."), color = ColorTheme.textSecondary, fontSize = 13.sp)
                        }
                        else -> ManageActivity(repository, page.id)
                    }
                }
            }
        }
    }

    if (showEdit) PageFormDialog(repository = repository, existing = page, onDismiss = { showEdit = false }, onDone = { showEdit = false })

    if (showDelete) ConfirmHandleDialog(
        title = "Delete this page?", body = "The page and its followers list will be removed for everyone. Products go back to your own shop. This cannot be undone.",
        handle = page.handle, withUsername = false, confirmLabel = "Delete", onDismiss = { showDelete = false }
    ) { _ ->
        try { repository.deletePage(page, page.handle); showDelete = false; onDeleted(); null }
        catch (e: CancellationException) { throw e }
        catch (e: Throwable) { friendlyError(e, "The page could not be deleted. Try again.") }
    }

    if (showTransfer) ConfirmHandleDialog(
        title = "Give this page away?", body = "They will get a request and must accept it first. Only once they do does the new owner take full control, with the team removed - until then the page is still yours.",
        handle = page.handle, withUsername = true, confirmLabel = "Send request", onDismiss = { showTransfer = false }
    ) { username ->
        val r = repository.pageTransfer(page.id, username, page.handle)
        if (r.isSuccess) {
            val uname = username.removePrefix("@")
            showTransfer = false; pendingTo = uname; toast("Request sent to @$uname. They need to accept it before anything changes.")
            null
        } else friendlyError(r.exceptionOrNull(), "Could not send the request. Try again.")
    }

    if (showCancelTransfer) AlertDialog(
        onDismissRequest = { showCancelTransfer = false },
        title = { Text(tr("Cancel this transfer?")) },
        text = { Text(tr("The request to @${pendingTo.orEmpty()} will be withdrawn. You keep the page and its team exactly as it is.")) },
        confirmButton = {
            TextButton(enabled = !busy, onClick = {
                showCancelTransfer = false
                scope.launch {
                    busy = true
                    val r = repository.pageTransferCancel(page.id)
                    busy = false
                    if (r.isSuccess) { pendingTo = null; toast("Transfer request cancelled.") }
                    else toast(friendlyError(r.exceptionOrNull(), "Could not cancel. Try again."))
                }
            }) { Text(tr("Cancel transfer"), color = ColorTheme.error) }
        },
        dismissButton = { TextButton(onClick = { showCancelTransfer = false }) { Text(tr("Keep waiting")) } }
    )
}

@Composable
private fun ManageRow(title: String, sub: String, action: String, enabled: Boolean = true, danger: Boolean = false, onClick: () -> Unit) {
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = ColorTheme.surface), border = BorderStroke(1.dp, ColorTheme.border), shape = RoundedCornerShape(14.dp)) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(tr(title), color = if (danger) ColorTheme.error else ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                Text(tr(sub), color = ColorTheme.textSecondary, fontSize = 12.sp)
            }
            Spacer(Modifier.width(8.dp))
            TextButton(enabled = enabled, onClick = onClick) { Text(tr(action), color = if (danger) ColorTheme.error else ColorTheme.primary, fontWeight = FontWeight.Bold) }
        }
    }
}

/** Pages someone else currently wants to give to the signed-in person. Shown at the top of the Pages
 *  list so it's seen without hunting for it - nothing here changes anything until Accept or Decline
 *  is actually tapped. Renders nothing when there is no pending request. */
@Composable
fun IncomingPageTransfers(repository: SalogRepository, myUid: String) {
    if (myUid.isBlank()) return
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<org.json.JSONObject>>(emptyList()) }
    var busyId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(myUid) {
        val j = repository.incomingPageTransfers().getOrNull()
        val arr = j?.optJSONArray("items")
        items = (0 until (arr?.length() ?: 0)).mapNotNull { arr?.optJSONObject(it) }
    }
    if (items.isEmpty()) return

    fun respond(pageId: String, accept: Boolean) {
        busyId = pageId
        scope.launch {
            val r = if (accept) repository.pageTransferAccept(pageId) else repository.pageTransferDecline(pageId)
            busyId = null
            if (r.isSuccess) {
                items = items.filter { it.optString("pageId") != pageId }
                if (accept) Toast.makeText(context, tr("You now own this page."), Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(context, friendlyError(r.exceptionOrNull(), if (accept) tr("Could not accept. Try again.") else tr("Could not decline. Try again.")), Toast.LENGTH_SHORT).show()
            }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(tr("Page transfer requests"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
        items.forEach { t ->
            val pageId = t.optString("pageId")
            val busy = busyId == pageId
            Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = ColorTheme.warningBg), shape = RoundedCornerShape(14.dp)) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(t.optString("pageName").ifBlank { "A page" }, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    Text(tr("${t.optString("fromName").ifBlank { "Someone" }} wants to give you this page. Its team is cleared if you accept."), color = ColorTheme.textSecondary, fontSize = 12.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(enabled = !busy, onClick = { respond(pageId, accept = false) }) { Text(tr("Decline"), color = ColorTheme.error) }
                        Button(enabled = !busy, onClick = { respond(pageId, accept = true) }) { Text(tr("Accept")) }
                    }
                }
            }
        }
    }
}

/** Asks the owner to type the page handle (and optionally a @username) before a risky action. [run] returns an error text, or null when done. */
@Composable
private fun ConfirmHandleDialog(
    title: String, body: String, handle: String, withUsername: Boolean, confirmLabel: String,
    onDismiss: () -> Unit, run: suspend (String) -> String?
) {
    val scope = rememberCoroutineScope()
    var typed by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val ok = typed.trim().removePrefix("@").equals(handle, ignoreCase = true) && (!withUsername || username.trim().removePrefix("@").length >= 3)
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(tr(title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(tr(body), color = ColorTheme.textSecondary, fontSize = 13.sp)
                if (withUsername) OutlinedTextField(
                    value = username, onValueChange = { username = it.filter { c -> c.isLetterOrDigit() || c == '_' || c == '.' || c == '@' }.take(31) },
                    label = { Text(tr("New owner @username")) }, singleLine = true, enabled = !busy, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = typed, onValueChange = { typed = it.take(40) }, label = { Text(tr("Type @$handle to confirm")) },
                    singleLine = true, enabled = !busy, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()
                )
                if (error != null) Text(tr(error!!), color = ColorTheme.error, fontSize = 13.sp)
            }
        },
        confirmButton = {
            TextButton(enabled = ok && !busy, onClick = {
                busy = true; error = null
                scope.launch { error = run(username.trim().removePrefix("@")); busy = false }
            }) { if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text(tr(confirmLabel), color = ColorTheme.error) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onDismiss) { Text(tr("Cancel")) } }
    )
}

@Composable
private fun ManageTeam(repository: SalogRepository, pageId: String, role: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val isOwner = role == "OWNER"
    // The server only ever returns the roster to the owner or an admin (GET /api/pages/:id/team) and
    // only lets them change it (POST ...) - a plain editor gets back an empty list either way, so
    // showing them the member list/add-box here would just be a misleading "No one else is on the
    // team yet." plus buttons that always fail server-side. Tell them the truth instead.
    if (role != "OWNER" && role != "ADMIN") {
        Text(tr("Only the owner or an admin can see and manage the team."), color = ColorTheme.textSecondary, fontSize = 13.sp)
        return
    }
    var members by remember { mutableStateOf<List<org.json.JSONObject>?>(null) }
    var username by remember { mutableStateOf("") }
    var newRole by remember { mutableStateOf("EDITOR") }
    var busy by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    fun toast(m: String) = Toast.makeText(context, com.example.util.tr(m), Toast.LENGTH_LONG).show()
    LaunchedEffect(reload) {
        val arr = repository.pageTeam(pageId).getOrNull()?.optJSONArray("members")
        members = (0 until (arr?.length() ?: 0)).map { arr!!.getJSONObject(it) }
    }
    Text(tr("Admin: can edit the page, manage editors, post and pin. Editor: can post, and edit or delete any of this page's posts. Only the owner can add admins, give the page away or delete it."), color = ColorTheme.textSecondary, fontSize = 12.sp)
    if (members == null) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
    else if (members!!.isEmpty()) Text(tr("No one else is on the team yet."), color = ColorTheme.textSecondary, fontSize = 14.sp)
    // Both actions below only ever set which member is pending confirmation - the real network
    // call happens from the AlertDialogs just after this loop, same "are you sure" step the rest
    // of this screen already uses for Delete/Transfer, so a stray tap can't change someone else's
    // access with no way to back out.
    var confirmRole by remember { mutableStateOf<org.json.JSONObject?>(null) }
    var confirmRemove by remember { mutableStateOf<org.json.JSONObject?>(null) }
    members?.forEach { m ->
        val uid = m.optString("uid"); val r = m.optString("role"); val n = m.optString("name"); val un = m.optString("username")
        Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = ColorTheme.surface), border = BorderStroke(1.dp, ColorTheme.border), shape = RoundedCornerShape(14.dp)) {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(n.ifBlank { "@$un" }, color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    Text((if (un.isNotBlank()) "@$un  ·  " else "") + if (r == "ADMIN") tr("Admin") else tr("Editor"), color = ColorTheme.textSecondary, fontSize = 12.sp)
                }
                if (isOwner) TextButton(enabled = !busy, onClick = { confirmRole = m }) { Text(if (r == "ADMIN") tr("Make editor") else tr("Make admin")) }
                if (isOwner || r == "EDITOR") TextButton(enabled = !busy, onClick = { confirmRemove = m }) { Text(tr("Remove"), color = ColorTheme.error) }
            }
        }
    }
    confirmRole?.let { m ->
        val uid = m.optString("uid"); val r = m.optString("role")
        val label = m.optString("name").ifBlank { "@${m.optString("username")}" }
        val newRole = if (r == "ADMIN") "EDITOR" else "ADMIN"
        AlertDialog(
            onDismissRequest = { confirmRole = null },
            title = { Text(if (newRole == "ADMIN") tr("Make $label an admin?") else tr("Make $label an editor?")) },
            text = { Text(if (newRole == "ADMIN") tr("They will be able to edit the page, manage editors, post and pin.") else tr("They will only be able to post, and edit or delete the page's posts.")) },
            confirmButton = {
                TextButton(onClick = {
                    confirmRole = null; busy = true
                    scope.launch {
                        val res = repository.pageTeamSetRole(pageId, uid, newRole); busy = false
                        if (res.isSuccess) reload++ else toast(friendlyError(res.exceptionOrNull(), "Could not change the role."))
                    }
                }) { Text(tr("Confirm")) }
            },
            dismissButton = { TextButton(onClick = { confirmRole = null }) { Text(tr("Cancel")) } }
        )
    }
    confirmRemove?.let { m ->
        val uid = m.optString("uid")
        val label = m.optString("name").ifBlank { "@${m.optString("username")}" }
        AlertDialog(
            onDismissRequest = { confirmRemove = null },
            title = { Text(tr("Remove $label from the team?")) },
            text = { Text(tr("They will lose all access to manage this page.")) },
            confirmButton = {
                TextButton(onClick = {
                    confirmRemove = null; busy = true
                    scope.launch {
                        val res = repository.pageTeamRemove(pageId, uid); busy = false
                        if (res.isSuccess) reload++ else toast(friendlyError(res.exceptionOrNull(), "Could not remove."))
                    }
                }) { Text(tr("Remove"), color = ColorTheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmRemove = null }) { Text(tr("Cancel")) } }
        )
    }
    OutlinedTextField(
        value = username, onValueChange = { username = it.filter { c -> c.isLetterOrDigit() || c == '_' || c == '.' || c == '@' }.take(31) },
        label = { Text(tr("Add by @username")) }, singleLine = true, enabled = !busy, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()
    )
    if (isOwner) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(selected = newRole == "EDITOR", onClick = { newRole = "EDITOR" }, label = { Text(tr("Editor")) })
        FilterChip(selected = newRole == "ADMIN", onClick = { newRole = "ADMIN" }, label = { Text(tr("Admin")) })
    }
    Button(
        enabled = !busy && username.trim().removePrefix("@").length >= 3, modifier = Modifier.fillMaxWidth().textHeight(48.dp), shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary),
        onClick = {
            busy = true
            scope.launch {
                val res = repository.pageTeamAdd(pageId, username.trim(), if (isOwner) newRole else "EDITOR"); busy = false
                if (res.isSuccess) { username = ""; reload++ } else toast(friendlyError(res.exceptionOrNull(), "Could not add this person."))
            }
        }
    ) { Text(tr("Add to team"), fontWeight = FontWeight.Bold) }
}

@Composable
private fun ManageActivity(repository: SalogRepository, pageId: String) {
    var items by remember { mutableStateOf<List<org.json.JSONObject>?>(null) }
    LaunchedEffect(pageId) {
        val arr = repository.pageActivity(pageId).getOrNull()?.optJSONArray("items")
        items = (0 until (arr?.length() ?: 0)).map { arr!!.getJSONObject(it) }
    }
    Text(tr("Every change to this page is recorded here."), color = ColorTheme.textSecondary, fontSize = 12.sp)
    if (items == null) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
    else if (items!!.isEmpty()) Text(tr("Nothing has changed yet."), color = ColorTheme.textSecondary, fontSize = 14.sp)
    items?.forEach { it ->
        Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
            Text(it.optString("who") + "  ·  " + actionLabel(it.optString("action")), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            val d = it.optString("detail")
            if (d.isNotBlank()) Text(d, color = ColorTheme.textSecondary, fontSize = 12.sp)
            Text(ago(it.optLong("at")), color = ColorTheme.textSecondary, fontSize = 11.sp)
        }
        HorizontalDivider(color = ColorTheme.border)
    }
}

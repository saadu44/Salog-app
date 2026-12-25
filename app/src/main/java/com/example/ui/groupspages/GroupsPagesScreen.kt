package com.example.ui.groupspages

import com.example.util.tr
import com.example.ui.components.textHeight
import com.example.util.safeFlow
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import coil.compose.AsyncImage
import com.example.data.groups.GroupInfo
import com.example.data.groups.GroupService
import com.example.data.model.SalogPage
import com.example.data.repository.SalogRepository
import com.example.ui.components.ProductCard
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.theme.*
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch

@Composable
fun GroupsPagesScreen(
    repository: SalogRepository,
    selectedPageIdToOpen: String? = null,
    groupIdToOpen: String? = null,
    onNavigateToProduct: (String) -> Unit,
    onBack: () -> Unit,
    onOpenPost: (String) -> Unit = {},
    onCreatePost: () -> Unit = {},
    onNavigateToChat: (String) -> Unit = {}
) {
    BackHandler { onBack() }
    var pageQuery by remember { mutableStateOf("") }
    var groupQuery by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { repository.ensurePagesSync() }

    val coroutineScope = rememberCoroutineScope()
    val allPages by repository.allPages.collectAsState(initial = emptyList())
    val context = androidx.compose.ui.platform.LocalContext.current
    val myUid by produceState("") { value = try { repository.getCurrentUserId() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { "" } }
    // Keyed on myUid so the listener is rebuilt with the real uid once sign-in resolves it -
    // GroupService.groupsFlow needs it up front now to resolve isMember(myUid) (a group's
    // memberIds no longer lives on the group document at all; see GroupService).
    val allGroups by remember(myUid) { GroupService.groupsFlow(repository.homeConfig.value.groupsListLimit.toLong(), myUid) }.collectAsState(initial = emptyList())
    var activeGroupId by remember(groupIdToOpen) { mutableStateOf<String?>(groupIdToOpen) }
    // Two separate flags, not one shared "onlyMine" - a shared flag meant switching tabs carried
    // along whichever filter you'd picked on the OTHER tab (tap "My pages", switch to Groups, and
    // "My groups" would already be on even though you never touched that chip here).
    var onlyMinePages by remember { mutableStateOf(false) }
    var onlyMineGroups by remember { mutableStateOf(false) }
    // Pages where this person is on the team (admin/editor) but not the literal owner - without
    // this, "My pages" only ever matched page.ownerId, so someone who can otherwise act for a page
    // (post as it, manage its orders) wouldn't find it under "My pages" at all.
    val teamPageIds by produceState<Set<String>>(emptySet(), myUid) {
        value = if (myUid.isBlank()) emptySet()
        else try { com.example.data.pages.PageService.teamPageIds(myUid).toSet() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { emptySet() }
    }

    var activePage by remember { mutableStateOf<SalogPage?>(null) }
    var selectedTab by remember { mutableStateOf("Pages") } // "Pages" or "Groups"
    var showCreatePageDialog by remember { mutableStateOf(false) }
    var showCreateGroupDialog by remember { mutableStateOf(false) }

    LaunchedEffect(selectedPageIdToOpen, allPages) {
        if (selectedPageIdToOpen != null && activePage == null) {
            // (a page that is not among the newest the phone holds is fetched: a shared link to it opened nothing)
            activePage = allPages.find { it.id == selectedPageIdToOpen } ?: repository.pageById(selectedPageIdToOpen)
        }
    }

    if (activeGroupId != null) {
        GroupDetailScreen(
            repository = repository, groupId = activeGroupId!!,
            onBack = {
                // Same bookkeeping ChatScreen does when a group opened from the Chat tab is closed -
                // without it, a group read from here (the Groups tab, or a "View group" tap from a
                // Home post) never clears its unread badge, even though it was just read in full.
                com.example.ui.chat.ChatReadStore.markOpened("grp_${activeGroupId}")
                if (groupIdToOpen != null && activeGroupId == groupIdToOpen) onBack() else activeGroupId = null
            }
        )
    } else if (activePage != null) {
        PageDetailScreen(
            page = activePage!!,
            repository = repository,
            onBack = { activePage = null },
            onNavigateToProduct = onNavigateToProduct,
            onOpenPost = onOpenPost,
            onCreatePost = onCreatePost,
            onNavigateToChat = onNavigateToChat
        )
    } else {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(SalogBackground)
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                // Header
                Surface(
                    color = ColorTheme.surface,
                    border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
                    modifier = Modifier.fillMaxWidth().statusBarsPadding()
                ) {
                    // The title gives way to the button, never the other way round (on a 320dp phone the button was
                    // squeezed into a strip one letter wide: "N / e / w / P / a / g / e").
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.weight(1f)
                        ) {
                            IconButton(onClick = onBack) {
                                Icon(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = ColorTheme.textPrimary)
                            }
                            Column {
                                Text(text = tr("Pages & Communities"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp,
                                    maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                                Text(text = tr("Brand Shops & Creator Groups"), color = ColorTheme.primary, fontSize = 11.5.sp, fontWeight = FontWeight.Medium,
                                    maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                            }
                        }

                        Button(
                            onClick = {
                                if (selectedTab == "Pages") showCreatePageDialog = true
                                else showCreateGroupDialog = true
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                            shape = RoundedCornerShape(10.dp),
                            contentPadding = PaddingValues(horizontal = 12.dp)
                        ) {
                            Icon(imageVector = Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (selectedTab == "Pages") tr("New Page") else tr("New Group"), fontSize = 12.sp, fontWeight = FontWeight.Bold, maxLines = 1, softWrap = false)
                        }
                    }
                }

                // Tab Switcher
                TabRow(
                    selectedTabIndex = if (selectedTab == "Pages") 0 else 1,
                    containerColor = ColorTheme.surface,
                    contentColor = ColorTheme.primary
                ) {
                    Tab(
                        selected = selectedTab == "Pages",
                        onClick = { selectedTab = "Pages" },
                        text = {
                            Text(
                                text = tr("Brand Pages (${allPages.size})"),
                                color = if (selectedTab == "Pages") ColorTheme.primary else ColorTheme.textSecondary,
                                fontWeight = if (selectedTab == "Pages") FontWeight.Bold else FontWeight.Medium,
                                fontSize = 13.5.sp
                            )
                        }
                    )
                    Tab(
                        selected = selectedTab == "Groups",
                        onClick = { selectedTab = "Groups" },
                        text = {
                            Text(
                                text = tr("Groups (${allGroups.size})"),
                                color = if (selectedTab == "Groups") ColorTheme.primary else ColorTheme.textSecondary,
                                fontWeight = if (selectedTab == "Groups") FontWeight.Bold else FontWeight.Medium,
                                fontSize = 13.5.sp
                            )
                        }
                    )
                }

                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(14.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    if (selectedTab == "Pages") {
                        item(key = "page_transfer_requests") { IncomingPageTransfers(repository, myUid) }
                        item(key = "page_filter") {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilterChip(selected = !onlyMinePages, onClick = { onlyMinePages = false }, label = { Text(tr("All pages")) })
                                FilterChip(selected = onlyMinePages, onClick = { onlyMinePages = true }, label = { Text(tr("My pages")) })
                            }
                        }
                        item(key = "page_search") {
                            OutlinedTextField(
                                value = pageQuery, onValueChange = { pageQuery = it.take(40) }, singleLine = true,
                                placeholder = { Text(tr("Search pages by name, @handle or type"), maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) },
                                shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                            )
                        }
                        val q = pageQuery.trim().removePrefix("@")
                        val shownPages = allPages.distinctBy { it.id }
                            .filter { !onlyMinePages || (myUid.isNotBlank() && (it.ownerId == myUid || it.id in teamPageIds)) }
                            .filter { q.isEmpty() || it.name.contains(q, true) || it.handle.contains(q, true) || it.category.contains(q, true) }
                        if (shownPages.isEmpty()) {
                            item(key = "page_empty") {
                                Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                                    Text(
                                        tr(if (pageQuery.isNotBlank()) "No page matches your search." else if (onlyMinePages) "You have no page yet. Tap \"New Page\" to open your brand's page." else "No pages yet. Tap \"New Page\" to open the first one."),
                                        color = ColorTheme.textSecondary, fontSize = 13.sp
                                    )
                                }
                            }
                        }
                        items(shownPages, key = { it.id }) { page ->
                            PageCard(
                                page = page,
                                onClick = { activePage = page }
                            )
                        }
                    } else {
                        item(key = "group_filter") {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilterChip(selected = !onlyMineGroups, onClick = { onlyMineGroups = false }, label = { Text(tr("All groups")) })
                                FilterChip(selected = onlyMineGroups, onClick = { onlyMineGroups = true }, label = { Text(tr("My groups")) })
                            }
                        }
                        // The Pages tab right above already had this search box; Groups never did, so
                        // with enough groups there was simply no way to find a specific one by name here.
                        item(key = "group_search") {
                            OutlinedTextField(
                                value = groupQuery, onValueChange = { groupQuery = it.take(40) }, singleLine = true,
                                placeholder = { Text(tr("Search groups by name or category")) },
                                shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                            )
                        }
                        val gq = groupQuery.trim()
                        val shownGroups = allGroups.distinctBy { it.id }
                            .filter { !onlyMineGroups || it.isMember(myUid) }
                            .filter { gq.isEmpty() || it.name.contains(gq, true) || it.description.contains(gq, true) || it.category.contains(gq, true) }
                        if (shownGroups.isEmpty()) {
                            item(key = "group_empty") {
                                Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                                    Text(
                                        tr(if (groupQuery.isNotBlank()) "No group matches your search." else if (onlyMineGroups) "You have not joined any group yet." else "No groups yet. Tap \"New Group\" to start the first one."),
                                        color = ColorTheme.textSecondary, fontSize = 13.sp
                                    )
                                }
                            }
                        }
                        items(shownGroups.distinctBy { it.id }, key = { it.id }) { group ->
                            GroupCard(
                                group = group, isMember = group.isMember(myUid),
                                onClick = {
                                    com.example.ui.chat.ChatReadStore.markOpened("grp_${group.id}")
                                    activeGroupId = group.id
                                }
                            )
                        }
                    }
                }
            }
        }
    }

    if (showCreatePageDialog) {
        PageFormDialog(
            repository = repository, existing = null,
            onDismiss = { showCreatePageDialog = false },
            onDone = { id ->
                showCreatePageDialog = false
                coroutineScope.launch {
                    // open the new page as soon as it has arrived on this phone
                    repeat(20) {
                        val p = repository.allPages.firstOrNull()?.firstOrNull { it.id == id }
                        if (p != null) { activePage = p; return@launch }
                        kotlinx.coroutines.delay(250)
                    }
                }
            }
        )
    }

    if (showCreateGroupDialog) {
        CreateGroupFlow(
            repository = repository,
            onDismiss = { showCreateGroupDialog = false },
            onCreated = { id -> showCreateGroupDialog = false; activeGroupId = id }
        )
    }
}

/** The "create a group" form together with what happens when it is submitted (photo upload, saving, errors). */
@Composable
fun CreateGroupFlow(repository: SalogRepository, onDismiss: () -> Unit, onCreated: (groupId: String) -> Unit) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    CreateGroupDialog(
        busy = busy,
        status = status,
        onDismiss = { if (!busy) onDismiss() },
        onCreate = { name, desc, category, isPrivate, photo ->
            scope.launch {
                busy = true
                try {
                    val avatar = if (photo != null) com.example.data.media.ImageUploader.upload(context, repository, photo) { status = it } else ""
                    status = "Creating group…"
                    val id = repository.createGroup(name, desc, category, isPrivate, avatar)
                    onCreated(id)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    val msg = when (e) {
                        is GroupService.GroupException -> e.message
                        is com.example.data.media.VideoUploadException -> e.message
                        else -> "Could not create the group. Check your internet and try again."
                    }
                    android.widget.Toast.makeText(context, com.example.util.tr(msg ?: "Could not create the group."), android.widget.Toast.LENGTH_LONG).show()
                }
                status = ""
                busy = false
            }
        }
    )
}

/** Groups for the Chat tab: the ones I belong to, a way to find others, and a button to start a new one. */
@Composable
fun GroupsDirectory(repository: SalogRepository, onOpenGroup: (String) -> Unit, modifier: Modifier = Modifier) {
    val myUid by produceState("") { value = try { repository.getCurrentUserId() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { "" } }
    // Keyed on myUid - see the same comment in GroupsPagesScreen above.
    val groups by remember(myUid) { GroupService.groupsFlow(repository.homeConfig.value.groupsListLimit.toLong(), myUid) }.collectAsState(initial = emptyList())
    var onlyMine by remember { mutableStateOf(true) }
    var showCreate by remember { mutableStateOf(false) }
    val shown = groups.distinctBy { it.id }.filter { !onlyMine || it.isMember(myUid) }

    LazyColumn(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item(key = "create") {
            Button(
                onClick = { showCreate = true },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary)
            ) {
                Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(tr("Create a new group"), fontWeight = FontWeight.Bold)
            }
        }
        item(key = "filter") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = onlyMine, onClick = { onlyMine = true }, label = { Text(tr("My groups")) })
                FilterChip(selected = !onlyMine, onClick = { onlyMine = false }, label = { Text(tr("Find groups")) })
            }
        }
        if (shown.isEmpty()) {
            item(key = "empty") {
                Box(Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) {
                    Text(
                        tr(if (onlyMine) "You are not in any group yet.\nTap \"Find groups\" to join one, or create your own."
                        else "No groups yet. Be the first to create one!"),
                        color = ColorTheme.textSecondary, fontSize = 13.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center
                    )
                }
            }
        }
        items(shown.distinctBy { it.id }, key = { it.id }) { g ->
            GroupCard(group = g, isMember = g.isMember(myUid), onClick = { onOpenGroup(g.id) })
        }
    }

    if (showCreate) {
        CreateGroupFlow(repository = repository, onDismiss = { showCreate = false }, onCreated = { id -> showCreate = false; onOpenGroup(id) })
    }
}

@Composable
fun GroupCard(
    group: GroupInfo,
    isMember: Boolean,
    onClick: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth().clickable { onClick() },
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = ColorTheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            GroupAvatar(url = group.avatarUrl, name = group.name, size = 52.dp, shape = RoundedCornerShape(12.dp))

            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(text = group.name, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.5.sp, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (group.isPrivate) {
                        Spacer(modifier = Modifier.width(5.dp))
                        Icon(Icons.Default.Lock, contentDescription = tr("Private group"), tint = ColorTheme.textSecondary, modifier = Modifier.size(14.dp))
                    }
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(text = tr(if (group.membersCount == 1) "1 member" else "${group.membersCount} members") + " • " + tr(group.category), color = ColorTheme.infoText, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
                if (group.description.isNotBlank()) {
                    Spacer(modifier = Modifier.height(3.dp))
                    Text(text = group.description, color = ColorTheme.textSecondary, fontSize = 12.sp, maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                }
            }

            if (isMember) {
                Surface(shape = RoundedCornerShape(8.dp), color = ColorTheme.primaryTint) {
                    Text(tr("Member"), color = ColorTheme.primary, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp))
                }
            }
        }
    }
}

private val GROUP_CATEGORIES = listOf(
    "General", "Buying & Selling", "Business", "Friends & Family", "Education", "Technology",
    "Faith", "Sports", "Entertainment", "Community", "Jobs & Skills", "Farming"
)

/** A full-screen, simple form to start a group: photo, name, kind of group, description, and who can join. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CreateGroupDialog(
    busy: Boolean,
    status: String,
    onDismiss: () -> Unit,
    onCreate: (name: String, description: String, category: String, isPrivate: Boolean, photo: android.net.Uri?) -> Unit
) {
    var name by remember { mutableStateOf("") }
    var desc by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("General") }
    var isPrivate by remember { mutableStateOf(false) }
    var photo by remember { mutableStateOf<android.net.Uri?>(null) }
    var touched by remember { mutableStateOf(false) }
    val picker = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) photo = uri }
    val nameOk = name.trim().length >= 3
    BackHandler(enabled = !busy) { onDismiss() }

    Dialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = true)
    ) {
        // the same page layout as Product upload, Support and Dispute: clear of the phone's own buttons and the keyboard
        val (safeModifier, navBottom) = com.example.ui.components.rememberNavBarSafeBottom()
        Surface(color = ColorTheme.background, modifier = Modifier.fillMaxSize().then(safeModifier)) {
            Column(modifier = Modifier.fillMaxSize().padding(bottom = navBottom).imePadding()) {
                // top bar
                Row(modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(enabled = !busy, onClick = onDismiss) { Icon(Icons.Default.Close, contentDescription = tr("Close"), tint = ColorTheme.textPrimary) }
                    Text(tr("New group"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                }
                HorizontalDivider(color = ColorTheme.border)

                Column(
                    modifier = Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(18.dp)
                ) {
                    // photo
                    Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(
                            modifier = Modifier.size(96.dp).clickable(enabled = !busy) {
                                picker.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly))
                            }
                        ) {
                            if (photo != null) AsyncImage(model = photo, contentDescription = tr("Group photo"), contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(24.dp)))
                            else GroupAvatar(url = "", name = name.ifBlank { "G" }, size = 96.dp, shape = RoundedCornerShape(24.dp))
                            Surface(
                                shape = CircleShape, color = ColorTheme.primary, border = androidx.compose.foundation.BorderStroke(2.dp, ColorTheme.background),
                                modifier = Modifier.align(Alignment.BottomEnd).size(32.dp)
                            ) { Box(contentAlignment = Alignment.Center) { Icon(Icons.Default.CameraAlt, contentDescription = null, tint = ColorTheme.onPrimary, modifier = Modifier.size(17.dp)) } }
                        }
                        Spacer(Modifier.height(6.dp))
                        if (photo == null) Text(tr("Add a group photo (optional)"), color = ColorTheme.textSecondary, fontSize = 12.5.sp)
                        else TextButton(enabled = !busy, onClick = { photo = null }) { Text(tr("Remove photo"), color = ColorTheme.error, fontSize = 12.5.sp) }
                    }

                    // name
                    Column {
                        OutlinedTextField(
                            value = name, onValueChange = { name = it.take(60) },
                            label = { Text(tr("Group name")) }, singleLine = true, enabled = !busy,
                            isError = touched && !nameOk,
                            supportingText = {
                                Row(Modifier.fillMaxWidth()) {
                                    Text(if (touched && !nameOk) tr("Write at least 3 letters") else tr("Choose a clear name people will recognise"), modifier = Modifier.weight(1f))
                                    Text("${name.length}/60")
                                }
                            },
                            shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                        )
                    }

                    // category
                    Column {
                        Text(tr("What is this group about?"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        Spacer(Modifier.height(8.dp))
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            GROUP_CATEGORIES.forEach { c ->
                                FilterChip(
                                    selected = category == c, enabled = !busy, onClick = { category = c },
                                    label = { Text(tr(c), fontSize = 13.sp) },
                                    colors = FilterChipDefaults.filterChipColors(selectedContainerColor = ColorTheme.primary, selectedLabelColor = ColorTheme.onPrimary)
                                )
                            }
                        }
                    }

                    // description
                    OutlinedTextField(
                        value = desc, onValueChange = { desc = it.take(500) },
                        label = { Text(tr("Description & rules (optional)")) }, enabled = !busy,
                        minLines = 3, maxLines = 6,
                        supportingText = { Row(Modifier.fillMaxWidth()) { Text(tr("Say what the group is for and how to behave"), modifier = Modifier.weight(1f)); Text("${desc.length}/500") } },
                        shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                    )

                    // who can join
                    Column {
                        Text(tr("Who can join?"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        Spacer(Modifier.height(8.dp))
                        @Composable
                        fun Choice(selected: Boolean, icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, text: String, onClick: () -> Unit) {
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = if (selected) ColorTheme.primaryTint else ColorTheme.surface,
                                border = androidx.compose.foundation.BorderStroke(if (selected) 2.dp else 1.dp, if (selected) ColorTheme.primary else ColorTheme.border),
                                modifier = Modifier.fillMaxWidth().clickable(enabled = !busy, onClick = onClick)
                            ) {
                                Row(modifier = Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Icon(icon, contentDescription = null, tint = ColorTheme.primary, modifier = Modifier.size(24.dp))
                                    Spacer(Modifier.width(12.dp))
                                    Column(Modifier.weight(1f)) {
                                        Text(tr(title), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                        Text(tr(text), color = ColorTheme.textSecondary, fontSize = 12.sp)
                                    }
                                    RadioButton(selected = selected, onClick = null, enabled = !busy)
                                }
                            }
                        }
                        Choice(!isPrivate, Icons.Default.Public, "Public", "Anyone can join and read the chat and posts.") { isPrivate = false }
                        Spacer(Modifier.height(8.dp))
                        Choice(isPrivate, Icons.Default.Lock, "Private", "Only members see the chat and posts. People ask to join and you accept them.") { isPrivate = true }
                    }
                    Text(tr("You will be the admin. You can change the photo, rules and members later in the group settings."), color = ColorTheme.textMuted, fontSize = 12.sp)
                }

                // bottom action
                HorizontalDivider(color = ColorTheme.border)
                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp)) {
                    if (status.isNotBlank()) Text(status, color = ColorTheme.textSecondary, fontSize = 12.sp, modifier = Modifier.padding(bottom = 6.dp))
                    Button(
                        enabled = !busy,
                        onClick = {
                            touched = true
                            if (nameOk) onCreate(name.trim(), desc.trim(), category.trim(), isPrivate, photo)
                        },
                        modifier = Modifier.fillMaxWidth().textHeight(50.dp),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary)
                    ) {
                        if (busy) {
                            CircularProgressIndicator(strokeWidth = 2.dp, color = ColorTheme.onPrimary, modifier = Modifier.size(20.dp))
                            Spacer(Modifier.width(10.dp))
                            Text(tr("Please wait…"), color = ColorTheme.onPrimary, fontWeight = FontWeight.Bold)
                        } else Text(tr("Create group"), color = ColorTheme.onPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    }
                }
            }
        }
    }
}

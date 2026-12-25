package com.example.ui.chat

import com.example.util.tr
import androidx.compose.ui.draw.alpha
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.onEach
import androidx.activity.compose.BackHandler
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import com.example.data.media.ImageUploader
import com.example.data.sync.ChatPresence
import com.example.data.media.AudioUploader
import com.example.data.media.VideoUploader
import com.example.data.media.VoiceRecorder
import com.example.ui.components.rememberVideoThumbnail
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.viewinterop.AndroidView
import com.example.ui.components.CachedVideoView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Reply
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import coil.compose.AsyncImage
import com.example.data.model.ChatMessage
import com.example.data.model.Conversation
import com.example.data.model.MessageType
import com.example.data.model.NegotiationStatus
import com.example.data.model.PageConversation
import com.example.data.model.User
import com.example.data.repository.SalogRepository
import com.example.ui.components.FullscreenImageViewer
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.theme.*
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.SetOptions
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val ChatBrand: Color get() = com.example.ui.theme.ColorTheme.brand

enum class ChatFilterTab {
    ALL,
    CHATS,
    NEGOTIATIONS,
    GROUPS
}

@Composable
fun ChatScreen(
    repository: SalogRepository,
    modifier: Modifier = Modifier,
    initialConversationId: String? = null,
    onNavigateToCheckout: ((productId: String, negotiatedPrice: Double?) -> Unit)? = null,
    onConversationOpenChanged: ((Boolean) -> Unit)? = null
) {
    val coroutineScope = rememberCoroutineScope()
    val conversations by repository.conversations.collectAsState(initial = emptyList())
    val isRealtimeActive by repository.isChatRealtimeActive.collectAsState(initial = false)
    var activeConversation by remember { mutableStateOf<Conversation?>(null) }
    // A chat takes the whole screen (the app's top and bottom bars step aside), like WhatsApp / Messenger
    var showNewConversationDialog by remember { mutableStateOf(false) }
    var openGroupId by remember { mutableStateOf<String?>(null) }
    // My own thread with a Page, opened from the merged list below (see PageConv in ListEntry) -
    // same full-screen treatment as a group or personal chat.
    var openPageConvId by remember { mutableStateOf<String?>(null) }
    // Full-screen "find or create a group" screen, reached from the Groups tab (see showGroupsDirectory below)
    var showGroupsDirectory by remember { mutableStateOf(false) }
    // A group chat is full screen too (no app bars above and below it, so there is room to read and type)
    val chatIsOpen = activeConversation != null || openGroupId != null || openPageConvId != null || showGroupsDirectory
    LaunchedEffect(chatIsOpen) { onConversationOpenChanged?.invoke(chatIsOpen) }
    DisposableEffect(Unit) { onDispose { onConversationOpenChanged?.invoke(false) } }
    var selectedFilter by remember { mutableStateOf(ChatFilterTab.ALL) }
    var searchQuery by remember { mutableStateOf("") }
    val currentUser by repository.currentUser.collectAsState(initial = null)
    val auth = remember { FirebaseAuth.getInstance() }

    // Resolve genuine authenticated UID without falling back to shared dummy IDs
    val myAuthUid = remember(auth.currentUser, currentUser) {
        val fbUid = auth.currentUser?.uid?.takeIf { it.isNotBlank() }
        val roomUid = currentUser?.id?.takeIf { it.isNotBlank() }
        val resolved = com.example.util.OwnershipUtils.resolveCurrentUid(currentUser)
        fbUid ?: roomUid ?: resolved
    }

    LaunchedEffect(myAuthUid) {
        if (myAuthUid.isNotBlank()) {
            repository.startListeningToConversations(myAuthUid)
            com.example.data.groups.BlockList.load(myAuthUid)
        }
    }
    val blockedIds by com.example.data.groups.BlockList.ids.collectAsState()
    var rowMenuFor by remember { mutableStateOf<Conversation?>(null) }

    LaunchedEffect(initialConversationId) {
        if (initialConversationId?.startsWith("grp_") == true) openGroupId = initialConversationId.removePrefix("grp_")
        // A tapped "this Page replied to you" push lands here (not in the Page team's own inbox -
        // see MainApp.kt's identity-switch effect, which only fires for a Page this phone can act
        // as; a visitor reading their own thread back never can). Opens the same screen this id
        // already opens from the merged chat list below (see PageConv in ListEntry), just skipping
        // straight to it instead of making them find the row themselves.
        else if (initialConversationId?.startsWith("pgconv_") == true) openPageConvId = initialConversationId
    }

    // Open the requested chat ONCE. (Before, every change in the chat list opened it again after the person had pressed Back.)
    var openedInitialId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(initialConversationId, conversations) {
        if (!initialConversationId.isNullOrBlank() && !initialConversationId.startsWith("grp_") && !initialConversationId.startsWith("pgconv_") && openedInitialId != initialConversationId) {
            val target = conversations.find { it.id == initialConversationId }
                ?: repository.getConversationById(initialConversationId)
            if (target != null) {
                activeConversation = target
                openedInitialId = initialConversationId
            }
        }
    }

    rowMenuFor?.let { c ->
        val cName = c.getPeerDisplayName(myAuthUid).ifBlank { c.title }.ifBlank { tr("This chat") }
        val peer = c.getPeerUserId(myAuthUid)
        val muted = ChatPrefsStore.isMuted(c.id)
        val scope = rememberCoroutineScope()
        val ctx2 = androidx.compose.ui.platform.LocalContext.current
        AlertDialog(
            onDismissRequest = { rowMenuFor = null },
            title = { Text(cName, maxLines = 1, overflow = TextOverflow.Ellipsis) },
            text = {
                Column {
                    TextButton(onClick = { ChatPrefsStore.setMuted(c.id, !muted); rowMenuFor = null }) {
                        Text(if (muted) tr("Turn notifications on") else tr("Mute notifications"))
                    }
                    if (peer.isNotBlank() && peer != myAuthUid) TextButton(onClick = {
                        rowMenuFor = null
                        scope.launch {
                            try { com.example.data.groups.BlockList.block(myAuthUid, peer); Toast.makeText(ctx2, com.example.util.tr("Blocked"), Toast.LENGTH_SHORT).show() }
                            catch (e: kotlinx.coroutines.CancellationException) { throw e }
                            catch (_: Throwable) { Toast.makeText(ctx2, com.example.util.tr("Could not block. Check your connection."), Toast.LENGTH_SHORT).show() }
                        }
                    }) { Text(tr("Block this person"), color = MaterialTheme.colorScheme.error) }
                }
            },
            confirmButton = {
                TextButton(onClick = { ChatPrefsStore.deleteChat(c.id, c.lastMessageTimestamp); rowMenuFor = null }) {
                    Text(tr("Delete chat"), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = { TextButton(onClick = { rowMenuFor = null }) { Text(tr("Cancel")) } }
        )
    }

    if (openGroupId != null) {
        com.example.ui.groupspages.GroupDetailScreen(
            repository = repository,
            groupId = openGroupId!!,
            onBack = { ChatReadStore.markOpened("grp_${openGroupId}"); openGroupId = null }
        )
    } else if (activeConversation != null) {
        ConversationDetailScreen(
            conversation = activeConversation!!,
            repository = repository,
            myUserId = myAuthUid,
            onBack = { activeConversation = null },
            onNavigateToCheckout = onNavigateToCheckout
        )
    } else if (openPageConvId != null) {
        PageConversationDetailScreen(
            repository = repository,
            pgConvId = openPageConvId!!,
            amPageTeam = false,
            onBack = { openPageConvId = null }
        )
    } else if (showGroupsDirectory) {
        BackHandler { showGroupsDirectory = false }
        Column(modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
            Row(
                modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 4.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(onClick = { showGroupsDirectory = false }) {
                    Icon(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = MaterialTheme.colorScheme.onSurface)
                }
                Text(tr("Find or create a group"), color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.Bold, fontSize = 17.sp)
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
            com.example.ui.groupspages.GroupsDirectory(
                repository = repository,
                onOpenGroup = { showGroupsDirectory = false; openGroupId = it },
                modifier = Modifier.weight(1f)
            )
        }
    } else {
        val ctx = androidx.compose.ui.platform.LocalContext.current
        LaunchedEffect(Unit) { ChatReadStore.init(ctx) }
        Box(
            modifier = modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background)
        ) {
            val prefsVersion = ChatPrefsStore.version.intValue
            val mine = remember(conversations, myAuthUid, blockedIds, prefsVersion) {
                conversations.filter { conv ->
                    // Strict isolation: only show conversations that include the logged-in user
                    val participants = conv.participantIdsJson.split(",").map { it.trim() }
                    // chats I deleted (until something new arrives) and chats with people I blocked are not listed
                    !ChatPrefsStore.isDeleted(conv.id, conv.lastMessageTimestamp) &&
                        conv.getPeerUserId(myAuthUid).let { it.isBlank() || it !in blockedIds } &&
                        (myAuthUid.isBlank() || participants.contains(myAuthUid)) && conv.negotiationStatus != NegotiationStatus.CLOSED
                        // a deal chat nobody has written in yet stays out of the lists (for the seller and the buyer)
                        && !(conv.lastMessage.isBlank() && conv.id.startsWith("deal_"))
                }.distinctBy { it.id }
            }
            val closedDeals = remember(conversations, myAuthUid) {
                conversations.filter { conv ->
                    conv.negotiationStatus == NegotiationStatus.CLOSED && conv.id.startsWith("deal_") &&
                        conv.participantIdsJson.split(",").map { it.trim() }.contains(myAuthUid)
                }.distinctBy { it.id }.sortedByDescending { it.lastMessageTimestamp }
            }
            var showClosedDeals by remember { mutableStateOf(false) }
            val readVersion = ChatReadStore.version.intValue
            // Groups I belong to appear in the same list, with their newest message
            var groupsEmitted by remember { mutableStateOf(ChatListMemory.settled) }
            // Keyed on myAuthUid (like mine/closedDeals above) so the listener is rebuilt with the
            // real uid once sign-in resolves it, not stuck with whatever it was on first composition -
            // GroupService.groupsFlow needs it up front now to resolve isMember(myAuthUid) just below
            // (a group's memberIds no longer lives on the group document at all; see GroupService).
            val allGroups by remember(myAuthUid) { com.example.data.groups.GroupService.groupsFlow(repository.homeConfig.value.groupsListLimit.toLong(), myAuthUid).onEach { groupsEmitted = true } }.collectAsState(initial = ChatListMemory.groups)
            LaunchedEffect(allGroups) { if (allGroups.isNotEmpty()) ChatListMemory.groups = allGroups }
            val myGroups = remember(allGroups, myAuthUid) { allGroups.filter { it.isMember(myAuthUid) }.distinctBy { it.id } }
            var groupLast by remember { mutableStateOf<Map<String, com.example.data.groups.GroupMessage?>>(ChatListMemory.groupLast) }
            // Group rows wait for their newest message, so they appear in the right place at once instead of jumping there later.
            var groupLastLoaded by remember { mutableStateOf(ChatListMemory.groupLast.isNotEmpty()) }
            val groupIds = myGroups.map { it.id }
            LaunchedEffect(groupIds) {
                while (groupIds.isNotEmpty()) {
                    groupLast = try { com.example.data.groups.GroupService.latestMessages(groupIds) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { groupLast }
                    ChatListMemory.groupLast = groupLast
                    groupLastLoaded = true
                    kotlinx.coroutines.delay(20_000L)
                }
            }
            val groupUnread = remember(myGroups, groupLast, readVersion) {
                myGroups.count { g -> groupLast[g.id]?.let { ChatReadStore.isUnreadAt("grp_${g.id}", it.senderId, it.createdAt, myAuthUid) } == true }
            }
            // My own threads with Pages I've messaged directly (see SalogRepository.observeMyPageConversations) -
            // merged into this same list so one doesn't have to remember which Page's profile to revisit to find it.
            // (unreadForVisitor lives on the document itself, kept current by the server/PageConversationDetailScreen,
            // so - unlike mine/myGroups above - this needs no separate ChatReadStore bookkeeping.)
            val myPageConvs by remember(myAuthUid) { repository.observeMyPageConversations(myAuthUid) }.collectAsState(initial = emptyList())
            val filteredPageConvs = remember(myPageConvs, selectedFilter, searchQuery) {
                if (selectedFilter == ChatFilterTab.NEGOTIATIONS || selectedFilter == ChatFilterTab.GROUPS) emptyList()
                else myPageConvs.filter { pc ->
                    searchQuery.isBlank() || pc.pageName.contains(searchQuery, ignoreCase = true) || pc.lastMessage.contains(searchQuery, ignoreCase = true)
                }
            }
            val pageConvUnread = remember(myPageConvs) { myPageConvs.count { it.unreadForVisitor > 0 } }
            val unreadAll = remember(mine, readVersion, groupUnread, pageConvUnread) { mine.count { ChatReadStore.isUnread(it, myAuthUid) } + groupUnread + pageConvUnread }
            val unreadDeals = remember(mine, readVersion) { mine.count { it.isDeal() && ChatReadStore.isUnread(it, myAuthUid) } }
            val dealsCount = remember(mine) { mine.count { it.isDeal() } }
            val unreadChats = remember(mine, readVersion, pageConvUnread) { mine.count { !it.isDeal() && !it.isGroup && ChatReadStore.isUnread(it, myAuthUid) } + pageConvUnread }
            val filteredConversations = remember(mine, selectedFilter, searchQuery) {
                mine.filter { conv ->
                    val matchesSearch = searchQuery.isBlank() ||
                            conv.title.contains(searchQuery, ignoreCase = true) ||
                            conv.getPeerDisplayName(myAuthUid).contains(searchQuery, ignoreCase = true) ||
                            (conv.productTitle ?: "").contains(searchQuery, ignoreCase = true) ||
                            conv.lastMessage.contains(searchQuery, ignoreCase = true)
                    val matchesTab = when (selectedFilter) {
                        ChatFilterTab.ALL -> true
                        ChatFilterTab.CHATS -> !conv.isDeal() && !conv.isGroup
                        ChatFilterTab.NEGOTIATIONS -> conv.isDeal()
                        ChatFilterTab.GROUPS -> conv.isGroup
                    }
                    matchesSearch && matchesTab
                }
            }

            // The list is shown only once the groups are known too (or after 2.5 s), so rows are placed right the first time instead of sliding down later.
            var waitedEnough by remember { mutableStateOf(ChatListMemory.settled) }
            LaunchedEffect(Unit) { if (!waitedEnough) { kotlinx.coroutines.delay(2500); waitedEnough = true } }
            val listSettled = waitedEnough || (groupsEmitted && (groupLastLoaded || myGroups.isEmpty()))
            LaunchedEffect(listSettled) { if (listSettled) ChatListMemory.settled = true }
            val entries = remember(filteredConversations, myGroups, groupLast, groupLastLoaded, selectedFilter, searchQuery, showClosedDeals, closedDeals, filteredPageConvs) {
                val list = ArrayList<ListEntry>()
                if (selectedFilter == ChatFilterTab.NEGOTIATIONS && showClosedDeals) {
                    closedDeals.filter { searchQuery.isBlank() || (it.productTitle ?: "").contains(searchQuery, ignoreCase = true) || it.title.contains(searchQuery, ignoreCase = true) }
                        .forEach { list.add(ListEntry.Conv(it)) }
                    return@remember list
                }
                filteredConversations.forEach { list.add(ListEntry.Conv(it)) }
                filteredPageConvs.forEach { list.add(ListEntry.PageConv(it)) }
                // On the Groups tab, groups are the only content, so they show as soon as we know which
                // ones the person is in. Waiting for every group's newest-message text too (needed on the
                // merged All tab, so a group doesn't jump position once that text arrives) would otherwise
                // flash an untrue "No groups yet" for however long that second, separate fetch takes.
                val groupsDataReady = selectedFilter == ChatFilterTab.GROUPS || groupLastLoaded || myGroups.isEmpty()
                if ((selectedFilter == ChatFilterTab.ALL || selectedFilter == ChatFilterTab.GROUPS) && groupsDataReady) {
                    myGroups.filter { searchQuery.isBlank() || it.name.contains(searchQuery, ignoreCase = true) }
                        .forEach { list.add(ListEntry.Grp(it, groupLast[it.id])) }
                }
                list.sortedByDescending { it.time }
            }

            Column(modifier = Modifier.fillMaxSize()) {
                // (25 Dec 2026) as the Store's pages: the heading on the grey page, the search box a white card, the
                // kinds of chat as pills (the chosen one purple), and the chats themselves in one white card below
                Surface(modifier = Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.background) {
                    Column(modifier = Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = tr("Chats"),
                                fontSize = 24.sp,
                                fontWeight = FontWeight.ExtraBold,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f)
                            )
                            FilledIconButton(
                                onClick = { if (selectedFilter == ChatFilterTab.GROUPS) showGroupsDirectory = true else showNewConversationDialog = true },
                                colors = IconButtonDefaults.filledIconButtonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                                modifier = Modifier.testTag(if (selectedFilter == ChatFilterTab.GROUPS) "fab_find_groups" else "fab_new_chat")
                            ) {
                                Icon(
                                    if (selectedFilter == ChatFilterTab.GROUPS) Icons.Default.Add else Icons.Outlined.Edit,
                                    contentDescription = if (selectedFilter == ChatFilterTab.GROUPS) tr("Find or create a group") else tr("New chat"),
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                        OutlinedTextField(
                            value = searchQuery,
                            onValueChange = { searchQuery = it },
                            placeholder = {
                                Text(
                                    tr(when (selectedFilter) {
                                        ChatFilterTab.NEGOTIATIONS -> "Search deals"
                                        ChatFilterTab.GROUPS -> "Search your groups"
                                        else -> "Search chats"
                                    }),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                                    fontSize = 14.sp
                                )
                            },
                            leadingIcon = { Icon(Icons.Default.Search, contentDescription = tr("Search"), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp)) },
                            trailingIcon = {
                                if (searchQuery.isNotEmpty()) {
                                    IconButton(onClick = { searchQuery = "" }) { Icon(Icons.Default.Clear, contentDescription = tr("Clear"), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
                                }
                            },
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = com.example.ui.theme.ColorTheme.brand.copy(alpha = 0.5f),
                                unfocusedBorderColor = Color.Transparent,
                                focusedContainerColor = MaterialTheme.colorScheme.surface,
                                unfocusedContainerColor = MaterialTheme.colorScheme.surface
                            ),
                            shape = RoundedCornerShape(12.dp),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp)
                        )
                        ChatTabs(
                            selected = selectedFilter,
                            unreadAll = unreadAll,
                            unreadChats = unreadChats,
                            unreadDeals = unreadDeals,
                            unreadGroups = groupUnread,
                            dealsCount = dealsCount,
                            onSelect = { selectedFilter = it }
                        )
                    }
                }
                if ((selectedFilter == ChatFilterTab.ALL && !listSettled) || (selectedFilter == ChatFilterTab.GROUPS && !groupsEmitted)) {
                    Box(modifier = Modifier.fillMaxWidth().weight(1f))
                } else if (entries.isEmpty() && !(selectedFilter == ChatFilterTab.NEGOTIATIONS && (closedDeals.isNotEmpty() || showClosedDeals))) {
                    Box(modifier = Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.padding(32.dp)
                        ) {
                            Icon(Icons.Outlined.ChatBubbleOutline, contentDescription = null, tint = ChatBrand.copy(alpha = 0.6f), modifier = Modifier.size(52.dp))
                            if (searchQuery.isNotBlank()) {
                                Text(tr("Nothing found"), fontWeight = FontWeight.Bold, fontSize = 16.sp, color = MaterialTheme.colorScheme.onSurface)
                                Text(tr("Try another name or word."), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp)
                            } else if (selectedFilter == ChatFilterTab.NEGOTIATIONS) {
                                Text(tr("No deals yet"), fontWeight = FontWeight.Bold, fontSize = 16.sp, color = MaterialTheme.colorScheme.onSurface)
                                Text(tr("When you message a seller about an item, the deal appears here."), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                            } else if (selectedFilter == ChatFilterTab.GROUPS) {
                                Text(tr("No groups yet"), fontWeight = FontWeight.Bold, fontSize = 16.sp, color = MaterialTheme.colorScheme.onSurface)
                                Text(tr("Join or create a group to chat with many people at once."), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                                Spacer(Modifier.height(4.dp))
                                Button(onClick = { showGroupsDirectory = true }, colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary)) {
                                    Text(tr("Find or create a group"), color = com.example.ui.theme.ColorTheme.onPrimary, fontWeight = FontWeight.Bold)
                                }
                            } else {
                                Text(tr("No chats yet"), fontWeight = FontWeight.Bold, fontSize = 16.sp, color = MaterialTheme.colorScheme.onSurface)
                                Text(tr("Start a conversation with a friend, a seller, or a page."), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                                Spacer(Modifier.height(4.dp))
                                Button(onClick = { showNewConversationDialog = true }, colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary)) {
                                    Text(tr("New chat"), color = com.example.ui.theme.ColorTheme.onPrimary, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                } else {
                    LazyColumn(modifier = Modifier.fillMaxWidth().weight(1f), contentPadding = PaddingValues(top = 6.dp, bottom = 96.dp)) {
                        if (selectedFilter == ChatFilterTab.NEGOTIATIONS && showClosedDeals) {
                            item(key = "closed_back") {
                                TextButton(onClick = { showClosedDeals = false }, modifier = Modifier.padding(horizontal = 8.dp)) {
                                    Text(tr("← Back to deals"), color = ChatBrand, fontWeight = FontWeight.SemiBold)
                                }
                                Text(tr("Closed deals. Messages are kept; open one to read it or bring it back."), fontSize = 12.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
                                if (entries.isEmpty()) Text(tr("No closed deals."), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
                            }
                        }
                        val rows = entries.distinctBy { it.key }
                        itemsIndexed(rows, key = { _, e -> e.key }) { index, entry ->
                            // animateItem: when a new message moves a chat to the top, the rows slide smoothly instead of jumping.
                            // All the rows together make one white card on the grey page (rounded at its top and bottom).
                            val last = index == rows.lastIndex
                            val rowShape = when {
                                rows.size == 1 -> RoundedCornerShape(16.dp)
                                index == 0 -> RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)
                                last -> RoundedCornerShape(bottomStart = 16.dp, bottomEnd = 16.dp)
                                else -> androidx.compose.ui.graphics.RectangleShape
                            }
                            Box(modifier = Modifier.animateItem().padding(horizontal = 12.dp).clip(rowShape).background(MaterialTheme.colorScheme.surface)) {
                            when (entry) {
                                is ListEntry.Conv -> ModernConversationRow(
                                    conversation = entry.c,
                                    myUid = myAuthUid,
                                    showDivider = !last,
                                    unread = ChatReadStore.isUnread(entry.c, myAuthUid),
                                    onClick = {
                                        ChatReadStore.markOpened(entry.c.id, entry.c.lastMessageTimestamp)
                                        activeConversation = entry.c
                                    },
                                    onLongClick = { rowMenuFor = entry.c }
                                )
                                is ListEntry.Grp -> GroupChatRow(
                                    group = entry.g,
                                    last = entry.last,
                                    myUid = myAuthUid,
                                    unread = entry.last?.let { ChatReadStore.isUnreadAt("grp_${entry.g.id}", it.senderId, it.createdAt, myAuthUid) } == true,
                                    onClick = {
                                        ChatReadStore.markOpened("grp_${entry.g.id}")
                                        openGroupId = entry.g.id
                                    }
                                )
                                is ListEntry.PageConv -> PageInboxRow(
                                    conv = entry.pc,
                                    amPageTeam = false,
                                    onClick = { openPageConvId = entry.pc.id }
                                )
                            }
                            }
                        }
                        if (selectedFilter == ChatFilterTab.NEGOTIATIONS && !showClosedDeals && closedDeals.isNotEmpty()) {
                            item(key = "closed_link") {
                                TextButton(onClick = { showClosedDeals = true }, modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp)) {
                                    Text(tr("Closed deals (${closedDeals.size})"), color = ChatBrand, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showNewConversationDialog) {
        NewChatUserPickerDialog(
            repository = repository,
            onDismiss = { showNewConversationDialog = false },
            onUserSelected = { selectedUser ->
                coroutineScope.launch {
                    val newConv = repository.getOrCreateDirectConversation(selectedUser)
                    showNewConversationDialog = false
                    activeConversation = newConv
                }
            }
        )
    }
}

// ONE rule, everywhere: a deal chat is only a per-product "deal_" chat. Everything else (not a group) is a normal chat.
private fun Conversation.isDeal(): Boolean = id.startsWith("deal_")

@Composable
private fun ChatTabs(
    selected: ChatFilterTab,
    unreadAll: Int,
    unreadChats: Int,
    unreadDeals: Int,
    unreadGroups: Int,
    dealsCount: Int,
    onSelect: (ChatFilterTab) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        @Composable
        fun Tab(tab: ChatFilterTab, title: String, badge: Int) {
            val isSel = selected == tab
            Surface(
                shape = RoundedCornerShape(50),
                color = if (isSel) ChatBrand else MaterialTheme.colorScheme.surface,
                modifier = Modifier
                    .clip(RoundedCornerShape(50))
                    .selectable(selected = isSel, role = androidx.compose.ui.semantics.Role.Tab, onClick = { onSelect(tab) })
            ) {
                Row(
                    modifier = Modifier.heightIn(min = 38.dp).padding(horizontal = 16.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        tr(title),
                        fontSize = 14.sp,
                        fontWeight = if (isSel) FontWeight.Bold else FontWeight.Medium,
                        color = if (isSel) Color.White else MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    if (badge > 0) {
                        Surface(color = if (isSel) Color.White else ChatBrand, shape = CircleShape) {
                            Text("$badge", color = if (isSel) ChatBrand else Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp))
                        }
                    }
                }
            }
        }
        Tab(ChatFilterTab.ALL, "All", unreadAll)
        Tab(ChatFilterTab.CHATS, "Chats", unreadChats)
        Tab(ChatFilterTab.NEGOTIATIONS, "Deals", unreadDeals)
        Tab(ChatFilterTab.GROUPS, "Groups", unreadGroups)
    }
}

fun listTime(ms: Long): String {
    if (ms <= 0L) return ""
    return try {
        val now = java.util.Calendar.getInstance()
        val then = java.util.Calendar.getInstance().apply { timeInMillis = ms }
        val sameYear = now.get(java.util.Calendar.YEAR) == then.get(java.util.Calendar.YEAR)
        val dayDiff = now.get(java.util.Calendar.DAY_OF_YEAR) - then.get(java.util.Calendar.DAY_OF_YEAR)
        when {
            sameYear && dayDiff == 0 -> SimpleDateFormat("h:mm a", com.example.util.appLocale()).format(Date(ms))
            sameYear && dayDiff == 1 -> tr("Yesterday")
            sameYear && dayDiff in 2..6 -> SimpleDateFormat("EEE", com.example.util.appLocale()).format(Date(ms))
            sameYear -> SimpleDateFormat("d MMM", com.example.util.appLocale()).format(Date(ms))
            else -> SimpleDateFormat("d/M/yy", com.example.util.appLocale()).format(Date(ms))
        }
    } catch (_: Exception) { "" }
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
fun ModernConversationRow(
    conversation: Conversation,
    myUid: String,
    unread: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit = {},
    showDivider: Boolean = true
) {
    val name0 = remember(conversation, myUid) { conversation.getPeerDisplayName(myUid).ifBlank { conversation.title }.ifBlank { tr("Salog Member") } }
    val avatar0 = remember(conversation) { chatPeerAvatar(conversation) }
    val (name, avatar) = rememberRealPeer(conversation, myUid, name0, avatar0)
    Column(modifier = Modifier.fillMaxWidth().combinedClickable(onClick = onClick, onLongClick = onLongClick)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Box(modifier = Modifier.size(54.dp)) {
                ChatAvatar(avatar, name, 54.dp)
                if (conversation.isGroup) {
                    Surface(
                        color = ChatBrand, shape = CircleShape,
                        modifier = Modifier.align(Alignment.BottomEnd).size(18.dp),
                        border = androidx.compose.foundation.BorderStroke(1.5.dp, MaterialTheme.colorScheme.surface)
                    ) { Box(contentAlignment = Alignment.Center) { Icon(Icons.Default.Group, contentDescription = null, tint = Color.White, modifier = Modifier.size(11.dp)) } }
                }
            }

            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = name,
                        fontSize = 16.sp,
                        fontWeight = if (unread) FontWeight.ExtraBold else FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Text(
                        text = listTime(conversation.lastMessageTimestamp),
                        fontSize = 12.sp,
                        fontWeight = if (unread) FontWeight.Bold else FontWeight.Normal,
                        color = if (unread) ChatBrand else MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                if (conversation.isDeal()) {
                    val price = conversation.negotiatedPricePi
                    val (text, color) = when {
                        conversation.negotiationStatus == NegotiationStatus.OFFER_PENDING && price != null -> tr("Offer pending ₦${"%.2f".format(java.util.Locale.US, price)}${conversation.productTitle?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""}") to AccentGold
                        conversation.negotiationStatus == NegotiationStatus.ACCEPTED && price != null -> tr("Deal agreed ₦${"%.2f".format(java.util.Locale.US, price)}${conversation.productTitle?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""}") to SalogGreen
                        else -> (conversation.productTitle ?: tr("Marketplace item")) to AccentGold
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Icon(Icons.Default.LocalOffer, contentDescription = null, tint = color, modifier = Modifier.size(12.dp))
                        Text(text, color = color, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (conversation.lastSenderId == myUid && conversation.lastMessage.isNotBlank()) {
                        Icon(Icons.Default.Done, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(15.dp).padding(end = 3.dp))
                    }
                    Text(
                        text = if (conversation.lastMessage.isBlank()) tr("Say hello") else com.example.util.shownPreview(conversation.lastMessage),
                        fontSize = 14.sp,
                        color = if (unread) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                        fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Normal,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    if (unread) {
                        Spacer(Modifier.width(8.dp))
                        Box(modifier = Modifier.size(11.dp).clip(CircleShape).background(ChatBrand))
                    }
                }
            }
        }
        if (showDivider) HorizontalDivider(modifier = Modifier.padding(start = 82.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
    }
}

private fun replyPreview(m: ChatMessage): String = when {
    m.isDeleted -> "🚫 Message deleted"
    m.messageText.isNotBlank() && m.messageText != "📷 Photo" -> m.messageText.take(120)
    // (a voice message and a video are quoted as what they are: both were quoted as "Photo")
    m.messageType == MessageType.VOICE -> "🎤 Voice message"
    m.messageType == MessageType.VIDEO -> "🎬 Video"
    m.mediaUrl.isNotBlank() -> "📷 Photo"
    m.messageType == MessageType.PRICE_OFFER -> "💰 Price offer"
    else -> "Message"
}

private fun seenLabel(ms: Long): String = try {
    val time = SimpleDateFormat("h:mm a", com.example.util.appLocale()).format(Date(ms))
    val day = dayLabel(ms)
    when (day) {
        "Today" -> tr("today at $time")
        "Yesterday" -> tr("yesterday at $time")
        else -> SimpleDateFormat("d MMM", com.example.util.appLocale()).format(Date(ms))
    }
} catch (_: Exception) { "" }

private sealed interface ChatRow {
    data class Day(val label: String, val key: String) : ChatRow
    data class Msg(val m: ChatMessage, val first: Boolean, val last: Boolean) : ChatRow
}

private fun dayLabel(ms: Long): String = try {
    val now = java.util.Calendar.getInstance()
    val then = java.util.Calendar.getInstance().apply { timeInMillis = ms }
    val sameYear = now.get(java.util.Calendar.YEAR) == then.get(java.util.Calendar.YEAR)
    val diff = now.get(java.util.Calendar.DAY_OF_YEAR) - then.get(java.util.Calendar.DAY_OF_YEAR)
    // (31 December seen on 1 January is yesterday too: it was shown as a full date, the years differing)
    val dayBefore = (now.clone() as java.util.Calendar).apply { add(java.util.Calendar.DAY_OF_YEAR, -1) }
    val wasYesterday = dayBefore.get(java.util.Calendar.YEAR) == then.get(java.util.Calendar.YEAR) && dayBefore.get(java.util.Calendar.DAY_OF_YEAR) == then.get(java.util.Calendar.DAY_OF_YEAR)
    when {
        sameYear && diff == 0 -> "Today"
        wasYesterday -> "Yesterday"
        sameYear -> SimpleDateFormat("EEEE, d MMMM", com.example.util.appLocale()).format(Date(ms))
        else -> SimpleDateFormat("d MMMM yyyy", com.example.util.appLocale()).format(Date(ms))
    }
} catch (_: Exception) { "" }

private fun sameDay(a: Long, b: Long): Boolean {
    val x = java.util.Calendar.getInstance().apply { timeInMillis = a }
    val y = java.util.Calendar.getInstance().apply { timeInMillis = b }
    return x.get(java.util.Calendar.YEAR) == y.get(java.util.Calendar.YEAR) && x.get(java.util.Calendar.DAY_OF_YEAR) == y.get(java.util.Calendar.DAY_OF_YEAR)
}

private fun imageRatio(url: String): Float =
    Regex("[?&]r=([0-9.]+)").find(url)?.groupValues?.get(1)?.toFloatOrNull()?.coerceIn(0.6f, 1.6f) ?: 1f

@Composable
fun ConversationDetailScreen(
    conversation: Conversation,
    repository: SalogRepository,
    myUserId: String,
    onBack: () -> Unit,
    onNavigateToCheckout: ((productId: String, negotiatedPrice: Double?) -> Unit)? = null
) {
    BackHandler { onBack() }
    val context = androidx.compose.ui.platform.LocalContext.current
    val cleanConvId = remember(conversation.id) { conversation.id.trim() }
    val coroutineScope = rememberCoroutineScope()
    // A voice message whose mediaUrl is a private-bucket key (not yet a playable address) resolves
    // to a real, short-lived signed URL the first time someone taps it - cached here per message id
    // for the life of this screen so repeat taps (pause/resume) never re-hit the server; see
    // getVoicePlaybackUrl's own comment in SalogRepository.kt for why this extra round trip exists.
    val resolvedVoiceUrls = remember { mutableStateMapOf<String, String>() }
    val onPlayVoice: (ChatMessage) -> Unit = { msg ->
        val stored = msg.mediaUrl
        if (!stored.startsWith("r2key:") || resolvedVoiceUrls.containsKey(msg.id)) {
            VoicePlayback.toggle(resolvedVoiceUrls[msg.id] ?: stored)
        } else {
            coroutineScope.launch {
                val url = repository.getVoicePlaybackUrl(cleanConvId, msg.id)
                if (url != null) { resolvedVoiceUrls[msg.id] = url; VoicePlayback.toggle(url) }
                else android.widget.Toast.makeText(context, tr("Could not play the voice message."), android.widget.Toast.LENGTH_SHORT).show()
            }
        }
    }
    // Observe live conversation updates from Room database so title/lastMessage/unread counts stay synchronized
    val liveConv by repository.getConversationByIdFlow(cleanConvId).collectAsState(initial = conversation)
    val rawConv = liveConv ?: conversation

    val roomMessages by repository.getMessagesForConversation(cleanConvId).collectAsState(initial = emptyList())

    // The chat record can be edited by either person, so the "agreed price" shown here comes from the offer that the
    // OTHER person really accepted (only they can accept it), never from the plain field on the chat.
    val currentConv = remember(rawConv, roomMessages) {
        if (!rawConv.id.startsWith("deal_") || rawConv.negotiationStatus != NegotiationStatus.ACCEPTED) rawConv
        else {
            val acc = roomMessages.filter { it.messageType == MessageType.PRICE_OFFER && it.offerStatus.uppercase() == "ACCEPTED" }.maxByOrNull { it.timestamp }
            if (acc == null) rawConv.copy(negotiationStatus = NegotiationStatus.NONE, negotiatedPricePi = null)
            else rawConv.copy(negotiatedPricePi = acc.offerPricePi)
        }
    }

    // Proactively trigger background sync and ensure synthetic phantom messages are purged
    LaunchedEffect(cleanConvId) {
        try {
            repository.syncConversationMessages(cleanConvId)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("ChatScreen", "syncConversationMessages($cleanConvId) failed: ${e.message}")
        }
    }

    // Attach manager-level conversation listener
    DisposableEffect(cleanConvId) {
        repository.attachChatConversationListener(cleanConvId)
        ChatReadStore.openConvId = cleanConvId
        onDispose {
            if (ChatReadStore.openConvId == cleanConvId) ChatReadStore.openConvId = ""
            if (VoiceRecorder.isRecording) VoiceRecorder.cancel()
            VoicePlayback.stop()
            repository.detachChatConversationListener()
        }
    }

    // Strictly deduplicated messages. Never insert synthetic fallback rows into Room!
    val messages = remember(roomMessages, currentConv.lastMessage) {
        val nonSynthetic = roomMessages.filterNot { it.id.startsWith("last_") || it.id.startsWith("preview_") }
        val source = if (nonSynthetic.isNotEmpty()) nonSynthetic else roomMessages

        val deduplicated = mutableListOf<ChatMessage>()
        val seenIds = mutableSetOf<String>()

        for (msg in source.sortedBy { it.timestamp }) {
            if (msg.id.isNotBlank() && !seenIds.add(msg.id)) {
                continue
            }
            val text = msg.messageText.trim()
            val isSemanticDuplicate = deduplicated.any { existing ->
                existing.id == msg.id || (
                    existing.senderId == msg.senderId &&
                    existing.messageText.trim() == text &&
                    existing.messageType == msg.messageType &&
                    // the SAME moment, not "within 20 seconds" (see ChatDao.deleteSemanticDuplicates): that
                    // hid the second of two photos, voice messages or equal texts sent close together
                    existing.timestamp == msg.timestamp
                )
            }
            if (!isSemanticDuplicate) {
                deduplicated.add(msg)
            }
        }

        if (deduplicated.isNotEmpty()) {
            deduplicated
        } else if (currentConv.lastMessage.isNotBlank() && currentConv.lastMessage != "Conversation started") {
            // Ephemeral in-memory preview only for newly opened conversation before cache loads; NEVER written to Room!
            listOf(
                ChatMessage(
                    id = "preview_${cleanConvId}_${currentConv.lastMessageTimestamp}",
                    conversationId = cleanConvId,
                    senderId = currentConv.lastSenderId.ifBlank { currentConv.peerId },
                    senderName = if (currentConv.lastSenderId == myUserId) "You" else currentConv.title,
                    senderAvatar = if (currentConv.lastSenderId == myUserId) "" else currentConv.avatarUrl,
                    messageText = currentConv.lastMessage,
                    timestamp = currentConv.lastMessageTimestamp
                )
            )
        } else {
            emptyList()
        }
    }

    // Date headings + grouping of neighbouring messages from the same person
    val rows = remember(messages) {
        val out = ArrayList<ChatRow>()
        messages.forEachIndexed { i, m ->
            val prev = messages.getOrNull(i - 1)
            val next = messages.getOrNull(i + 1)
            if (prev == null || !sameDay(prev.timestamp, m.timestamp)) out.add(ChatRow.Day(dayLabel(m.timestamp), "day_${m.id}"))
            val joinsPrev = prev != null && prev.senderId == m.senderId && sameDay(prev.timestamp, m.timestamp) && m.timestamp - prev.timestamp < 5 * 60_000L
            val joinsNext = next != null && next.senderId == m.senderId && sameDay(next.timestamp, m.timestamp) && next.timestamp - m.timestamp < 5 * 60_000L
            out.add(ChatRow.Msg(m, first = !joinsPrev, last = !joinsNext))
        }
        out
    }

    var inputText by remember { mutableStateOf("") }
    var isSending by remember { mutableStateOf(false) }
    var lastSendTimeMillis by remember { mutableLongStateOf(0L) }
    var fullscreenUrl by remember { mutableStateOf<String?>(null) }
    var showAttachmentMenu by remember { mutableStateOf(false) }
    var showMakeOfferDialog by remember { mutableStateOf(false) }
    var showCloseDealDialog by remember { mutableStateOf(false) }
    var showWithdrawDialog by remember { mutableStateOf(false) }
    var initialCounterPrice by remember { mutableStateOf<Double?>(null) }
    var uploadStatus by remember { mutableStateOf("") }
    var replyingTo by remember { mutableStateOf<ChatMessage?>(null) }
    var deleteTarget by remember { mutableStateOf<ChatMessage?>(null) }
    var reportTarget by remember { mutableStateOf<ChatMessage?>(null) }
    var lastTypingSent by remember { mutableLongStateOf(0L) }
    var recording by remember { mutableStateOf(false) }
    var recSeconds by remember { mutableIntStateOf(0) }
    var videoUrl by remember { mutableStateOf<String?>(null) }

    val peerName0 = remember(currentConv, myUserId) { currentConv.getPeerDisplayName(myUserId).ifBlank { currentConv.title }.ifBlank { tr("Salog Member") } }
    val peerAvatar0 = remember(currentConv) { chatPeerAvatar(currentConv) }
    val (peerName, peerAvatar) = rememberRealPeer(currentConv, myUserId, peerName0, peerAvatar0)
    val isDeal = currentConv.id.startsWith("deal_")

    // "typing…" and "online / last seen" of the other person
    val peerId = remember(currentConv, myUserId) { currentConv.getPeerUserId(myUserId) }
    val peerTypingAt by remember(cleanConvId, peerId) { ChatPresence.typingFlow(cleanConvId, peerId) }.collectAsState(initial = 0L)
    val peerSeenAt by remember(peerId) { ChatPresence.lastSeenFlow(peerId) }.collectAsState(initial = 0L)
    var tick by remember { mutableLongStateOf(System.currentTimeMillis()) }
    com.example.ui.components.ForegroundEffect(Unit) { while (true) { kotlinx.coroutines.delay(30_000L); tick = System.currentTimeMillis() } }
    LaunchedEffect(peerTypingAt) {
        tick = System.currentTimeMillis()
        if (peerTypingAt > 0L) { kotlinx.coroutines.delay(6_500L); tick = System.currentTimeMillis() }
    }
    val peerIsTyping = peerTypingAt > 0L && tick - peerTypingAt < 6_000L

    var confirmDeleteChat by remember { mutableStateOf(false) }
    var confirmBlockChat by remember { mutableStateOf(false) }
    val blockedNow by com.example.data.groups.BlockList.ids.collectAsState()
    val canBlockPeer = peerId.isNotBlank() && peerId != myUserId
    val peerBlocked = canBlockPeer && peerId in blockedNow
    val chatMuted = ChatPrefsStore.isMuted(cleanConvId)
    LaunchedEffect(myUserId) { if (myUserId.isNotBlank()) com.example.data.groups.BlockList.load(myUserId) }
    val peerOnline = peerSeenAt > 0L && tick - peerSeenAt < 120_000L

    // Opened or something new arrived while open: remember it, and let the other person see the double tick
    val incomingUnread = messages.count { it.senderId != myUserId && !it.isRead && !it.id.startsWith("preview_") }
    LaunchedEffect(cleanConvId, incomingUnread, currentConv.lastMessageTimestamp) {
        ChatReadStore.markOpened(cleanConvId, currentConv.lastMessageTimestamp)
        if (myUserId.isNotBlank() && incomingUnread > 0) repository.markChatRead(cleanConvId, myUserId)
    }

    val listState = rememberLazyListState()
    var firstScrollDone by remember { mutableStateOf(false) }
    // "Stay at the bottom" is true until the person scrolls up by hand. While it is true, older messages that arrive after the
    // chat opened (history loading in) do not push the view away from the newest message.
    var stickToBottom by remember { mutableStateOf(true) }
    LaunchedEffect(listState) {
        snapshotFlow { listState.isScrollInProgress to !listState.canScrollForward }
            .collect { (scrolling, atBottom) -> if (scrolling) stickToBottom = atBottom }
    }
    var lastRowCount by remember { mutableIntStateOf(0) }
    LaunchedEffect(rows.size) {
        if (rows.isEmpty()) return@LaunchedEffect
        val added = rows.size - lastRowCount
        lastRowCount = rows.size
        if (!firstScrollDone) {
            listState.scrollToItem(rows.lastIndex)
            firstScrollDone = true
        } else {
            val lastIsMine = (rows.lastOrNull() as? ChatRow.Msg)?.m?.senderId == myUserId
            if (lastIsMine || stickToBottom) {
                if (added > 3) listState.scrollToItem(rows.lastIndex) else listState.animateScrollToItem(rows.lastIndex)
            }
        }
    }
    // Loads one more page of older history when the person scrolls up near the top of what's
    // currently loaded (see SalogRepository.loadOlderChatMessages). Keyed on cleanConvId so
    // switching to a different chat starts this fresh. The newly loaded messages land in Room
    // and simply appear at the top of `messages`/`rows` through the existing observer above —
    // Compose's key-based LazyColumn keeps the person's current scroll position stable when
    // items are prepended, so this never yanks the view away from where they're reading.
    var isLoadingOlderMessages by remember(cleanConvId) { mutableStateOf(false) }
    var reachedStartOfHistory by remember(cleanConvId) { mutableStateOf(false) }
    LaunchedEffect(listState, cleanConvId) {
        snapshotFlow { listState.firstVisibleItemIndex }
            .collect { firstVisible ->
                if (firstScrollDone && firstVisible <= 4 && !isLoadingOlderMessages && !reachedStartOfHistory && messages.isNotEmpty()) {
                    val oldestTimestamp = messages.first().timestamp
                    isLoadingOlderMessages = true
                    val fetched = try {
                        repository.loadOlderChatMessages(cleanConvId, oldestTimestamp)
                    } catch (e: Throwable) {
                        0
                    }
                    if (fetched == 0) reachedStartOfHistory = true
                    isLoadingOlderMessages = false
                }
            }
    }

    val showJumpDown by remember { derivedStateOf { listState.canScrollForward } }

    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            uploadStatus = "Uploading photo…"
            coroutineScope.launch {
                // What was put up and then could not be sent (the other person blocked me, the server said no)
                // is taken down again - it was left in storage, belonging to no message. The same below for a
                // video and a voice message. (Not when the screen is left mid-send: it may still have gone.)
                var uploaded = ""
                try {
                    val url = ImageUploader.upload(context, repository, uri) { uploadStatus = it }
                    uploaded = url
                    repository.sendChatMessage(conversationId = cleanConvId, text = "", mediaUrl = url, messageType = MessageType.IMAGE)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    ImageUploader.deleteQuietly(repository, uploaded)
                    Toast.makeText(context, com.example.util.tr((e.message ?: "Could not send the photo.").take(120)), Toast.LENGTH_LONG).show()
                } finally {
                    uploadStatus = ""
                }
            }
        }
    }

    val videoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            uploadStatus = "Preparing video…"
            coroutineScope.launch {
                var uploaded = ""
                try {
                    val url = VideoUploader.upload(context, repository, uri) { uploadStatus = it }
                    uploaded = url
                    repository.sendChatMessage(conversationId = cleanConvId, text = "", mediaUrl = url, messageType = MessageType.VIDEO)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    ImageUploader.deleteQuietly(repository, uploaded)
                    Toast.makeText(context, com.example.util.tr((e.message ?: "Could not send the video.").take(140)), Toast.LENGTH_LONG).show()
                } finally {
                    uploadStatus = ""
                }
            }
        }
    }

    fun startRecording() {
        VoicePlayback.stop()
        if (VoiceRecorder.start(context)) { recording = true; recSeconds = 0 }
        else Toast.makeText(context, tr("Could not start the microphone."), Toast.LENGTH_SHORT).show()
    }
    val micPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startRecording() else Toast.makeText(context, tr("Allow the microphone to send voice messages."), Toast.LENGTH_LONG).show()
    }
    fun tapMic() {
        val ok = androidx.core.content.ContextCompat.checkSelfPermission(context, android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (ok) startRecording() else micPermission.launch(android.Manifest.permission.RECORD_AUDIO)
    }
    fun sendVoice() {
        val rec = VoiceRecorder.stop()
        recording = false
        if (rec == null) { Toast.makeText(context, tr("Hold on a little longer to record."), Toast.LENGTH_SHORT).show(); return }
        val (file, secs) = rec
        val quoted = replyingTo
        replyingTo = null
        uploadStatus = "Sending voice…"
        coroutineScope.launch {
            var uploaded = ""
            try {
                val url = AudioUploader.upload(repository, file) { uploadStatus = it }
                uploaded = url
                repository.sendChatMessage(
                    conversationId = cleanConvId, text = "", mediaUrl = url, messageType = MessageType.VOICE, voiceDurationSec = secs,
                    replyToId = quoted?.id.orEmpty(),
                    replyToName = if (quoted == null) "" else if (quoted.senderId == myUserId) "You" else peerName,
                    replyToText = quoted?.let { replyPreview(it) }.orEmpty()
                )
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Throwable) {
                ImageUploader.deleteQuietly(repository, uploaded)
                Toast.makeText(context, com.example.util.tr((e.message ?: "Could not send the voice message.").take(140)), Toast.LENGTH_LONG).show()
            } finally {
                uploadStatus = ""
            }
        }
    }
    LaunchedEffect(recording) {
        while (recording) {
            kotlinx.coroutines.delay(1000L)
            recSeconds++
            if (recSeconds >= VoiceRecorder.MAX_SECONDS) { sendVoice(); break }
        }
    }

    fun sendText(raw: String) {
        val now = System.currentTimeMillis()
        val textToSend = raw.trim()
        if (textToSend.isBlank() || isSending || now - lastSendTimeMillis <= 600L) return
        if (peerBlocked) { Toast.makeText(context, tr("You blocked this person. Unblock to send messages."), Toast.LENGTH_SHORT).show(); inputText = textToSend; return }
        lastSendTimeMillis = now
        isSending = true
        val quoted = replyingTo
        replyingTo = null
        coroutineScope.launch {
            try {
                ChatPresence.setTyping(cleanConvId, myUserId, false)
                repository.sendChatMessage(
                    conversationId = cleanConvId, text = textToSend, messageType = MessageType.TEXT,
                    replyToId = quoted?.id.orEmpty(),
                    replyToName = if (quoted == null) "" else if (quoted.senderId == myUserId) "You" else peerName,
                    replyToText = quoted?.let { replyPreview(it) }.orEmpty()
                )
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.e("ChatScreen", "Error sending message: ${e.message}")
                if (inputText.isBlank()) inputText = textToSend   // give the words back so nothing typed is lost
                Toast.makeText(context, tr("Message not sent. Check your connection."), Toast.LENGTH_SHORT).show()
            } finally {
                isSending = false
            }
        }
        // The message is already on the screen (saved on the phone first); the network part must not block the next message.
        isSending = false
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        ChatDetailHeader(
            currentConv = currentConv,
            peerAvatar = peerAvatar,
            peerName = peerName,
            peerIsTyping = peerIsTyping,
            peerOnline = peerOnline,
            peerSeenAt = peerSeenAt,
            isDeal = isDeal,
            myUserId = myUserId,
            chatMuted = chatMuted,
            canBlockPeer = canBlockPeer,
            peerBlocked = peerBlocked,
            onBack = onBack,
            onToggleMute = { ChatPrefsStore.setMuted(cleanConvId, !chatMuted) },
            onBlockToggle = {
                if (peerBlocked) coroutineScope.launch {
                    try { com.example.data.groups.BlockList.unblock(myUserId, peerId) }
                    catch (e: kotlinx.coroutines.CancellationException) { throw e }
                    catch (_: Throwable) { Toast.makeText(context, tr("Could not unblock. Check your connection."), Toast.LENGTH_SHORT).show() }
                } else confirmBlockChat = true
            },
            onDeleteChat = { confirmDeleteChat = true }
        )

        if (currentConv.negotiationStatus == NegotiationStatus.CLOSED && currentConv.id.startsWith("deal_")) {
            Surface(color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
                Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(tr("Deal closed${currentConv.productTitle?.let { ": $it" } ?: ""}"), fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    TextButton(onClick = { coroutineScope.launch { repository.reopenDeal(cleanConvId) } }) {
                        Text(tr("Reopen"), color = ChatBrand, fontWeight = FontWeight.Bold)
                    }
                }
            }
        } else if (currentConv.id.startsWith("deal_")) {
            ProductInquiryBanner(
                conversation = currentConv,
                onMakeOffer = {
                    initialCounterPrice = currentConv.negotiatedPricePi ?: currentConv.productPricePi
                    showMakeOfferDialog = true
                },
                onCheckout = {
                    val prodId = currentConv.relatedProductId ?: ""
                    onNavigateToCheckout?.invoke(prodId, currentConv.negotiatedPricePi)
                },
                iAmSeller = myUserId.isNotBlank() && myUserId == currentConv.sellerId,
                onCloseDeal = { showCloseDealDialog = true },
                onWithdrawPrice = { showWithdrawDialog = true }
            )
        }

        // Only the NEWEST accepted offer can be paid; older ones (and used ones) show no Checkout button.
        val latestAcceptedOfferId = remember(messages) {
            messages.filter { it.messageType == MessageType.PRICE_OFFER && it.offerStatus.uppercase() == "ACCEPTED" }.maxByOrNull { it.timestamp }?.id
        }
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (messages.isEmpty()) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
                    modifier = Modifier.fillMaxSize().padding(32.dp)
                ) {
                    ChatAvatar(peerAvatar, peerName, 84.dp)
                    Text(peerName, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = MaterialTheme.colorScheme.onSurface)
                    Text(
                        if (isDeal) "Ask about the item or make an offer." else "Say hello",
                        fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center
                    )
                }
            } else {
                LazyColumn(
                    state = listState,
                    // hidden for the first instant, until it is placed at the newest message (no flash of old messages)
                    modifier = Modifier.fillMaxSize().padding(horizontal = 10.dp).alpha(if (firstScrollDone) 1f else 0f),
                    contentPadding = PaddingValues(vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    if (isLoadingOlderMessages) {
                        item(key = "loading_older_messages") {
                            Box(modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp), contentAlignment = Alignment.Center) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = ChatBrand)
                            }
                        }
                    }
                    items(rows, key = { r -> when (r) { is ChatRow.Day -> r.key; is ChatRow.Msg -> r.m.id } }) { row ->
                        when (row) {
                            is ChatRow.Day -> Box(modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp), contentAlignment = Alignment.Center) {
                                Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                                    Text(tr(row.label), fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
                                }
                            }
                            is ChatRow.Msg -> {
                                val msg = row.m
                                Box(modifier = Modifier.padding(top = if (row.first) 6.dp else 0.dp)) {
                                    MessageBubble(
                                        message = msg,
                                        isFromMe = myUserId.isNotBlank() && msg.senderId == myUserId,
                                        first = row.first,
                                        last = row.last,
                                        onImageClick = { fullscreenUrl = it },
                                        onVideoClick = { videoUrl = it },
                                        onReply = { replyingTo = msg },
                                        onDelete = { deleteTarget = msg },
                                        onReport = { reportTarget = msg },
                                        onQuoteClick = {
                                            val target = rows.indexOfFirst { it is ChatRow.Msg && it.m.id == msg.replyToId }
                                            if (target >= 0) coroutineScope.launch { listState.animateScrollToItem(target) }
                                        },
                                        resolvedVoiceUrl = { id -> resolvedVoiceUrls[id] },
                                        onPlayVoice = onPlayVoice,
                                        onAcceptOffer = {
                                            coroutineScope.launch {
                                                try { repository.respondToPriceOffer(conversationId = cleanConvId, offerMessage = msg, accept = true) }
                                                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                                                catch (e: Exception) { android.widget.Toast.makeText(context, com.example.util.tr(e.message ?: "Could not answer the offer."), android.widget.Toast.LENGTH_LONG).show() }
                                            }
                                        },
                                        onDeclineOffer = {
                                            coroutineScope.launch {
                                                try { repository.respondToPriceOffer(conversationId = cleanConvId, offerMessage = msg, accept = false) }
                                                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                                                catch (e: Exception) { android.widget.Toast.makeText(context, com.example.util.tr(e.message ?: "Could not answer the offer."), android.widget.Toast.LENGTH_LONG).show() }
                                            }
                                        },
                                        onCounterOffer = {
                                            initialCounterPrice = msg.offerPricePi
                                            showMakeOfferDialog = true
                                        },
                                        canCheckout = myUserId.isNotBlank() && !currentConv.sellerId.isNullOrBlank() && myUserId != currentConv.sellerId &&
                                            currentConv.negotiationStatus == NegotiationStatus.ACCEPTED && msg.id == latestAcceptedOfferId,
                                        onProceedToCheckout = { price ->
                                            val prodId = conversation.relatedProductId ?: ""
                                            onNavigateToCheckout?.invoke(prodId, price)
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
                if (showJumpDown) {
                    SmallFloatingActionButton(
                        onClick = { coroutineScope.launch { if (rows.isNotEmpty()) listState.animateScrollToItem(rows.lastIndex) } },
                        containerColor = MaterialTheme.colorScheme.surface,
                        contentColor = ChatBrand,
                        modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp)
                    ) { Icon(Icons.Default.KeyboardArrowDown, contentDescription = tr("Latest")) }
                }
            }
        }

        // Quick questions for a buyer who has not written yet
        val iAmBuyerNoMessage = currentConv.id.startsWith("deal_") && !(myUserId.isNotBlank() && myUserId == currentConv.sellerId) && currentConv.negotiationStatus != NegotiationStatus.ACCEPTED &&
                messages.none { it.senderId == myUserId }
        if (iAmBuyerNoMessage) {
            LazyRow(
                modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(vertical = 6.dp),
                contentPadding = PaddingValues(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(listOf("Is this still available?", "What is your last price?", "Where can we meet?", "Can you deliver?")) { q ->
                    Surface(
                        shape = RoundedCornerShape(16.dp), color = ChatBrand.copy(alpha = 0.10f),
                        modifier = Modifier.clickable { sendText(tr(q)) }
                    ) { Text(tr(q), color = ChatBrand, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)) }
                }
            }
        }

        if (peerBlocked) {
            Row(
                modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant).padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(tr("You blocked this person. Messages cannot be sent."), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                TextButton(onClick = {
                    coroutineScope.launch {
                        try { com.example.data.groups.BlockList.unblock(myUserId, peerId) }
                        catch (e: kotlinx.coroutines.CancellationException) { throw e }
                        catch (_: Throwable) { Toast.makeText(context, tr("Could not unblock. Check your connection."), Toast.LENGTH_SHORT).show() }
                    }
                }) { Text(tr("Unblock"), color = ChatBrand, fontWeight = FontWeight.Bold) }
            }
        }

        if (uploadStatus.isNotBlank()) {
            Row(
                modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = ChatBrand)
                Text(tr(uploadStatus), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }

        Surface(
            color = MaterialTheme.colorScheme.surface,
            modifier = Modifier.fillMaxWidth().navigationBarsPadding().imePadding(),
            tonalElevation = 0.dp,
            shadowElevation = 6.dp
        ) {
            Column {
                replyingTo?.let { r ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(modifier = Modifier.width(3.dp).height(34.dp).background(ChatBrand, RoundedCornerShape(2.dp)))
                        Spacer(Modifier.width(8.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(if (r.senderId == myUserId) tr("You") else peerName, color = ChatBrand, fontWeight = FontWeight.Bold, fontSize = 12.sp, maxLines = 1)
                            Text(replyPreview(r).let { if (it == "Message") tr(it) else com.example.util.shownPreview(it) }, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        IconButton(onClick = { replyingTo = null }) { Icon(Icons.Default.Close, contentDescription = tr("Cancel reply"), modifier = Modifier.size(18.dp)) }
                    }
                }
                if (showAttachmentMenu) {
                    Row(modifier = Modifier.fillMaxWidth().padding(8.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        AttachmentOption(icon = Icons.Default.Image, label = "Photo") {
                            showAttachmentMenu = false
                            photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        }
                        AttachmentOption(icon = Icons.Default.Videocam, label = "Video") {
                            showAttachmentMenu = false
                            videoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly))
                        }
                        if (isDeal && !(myUserId.isNotBlank() && myUserId == currentConv.sellerId)) {
                            AttachmentOption(icon = Icons.Default.LocalOffer, label = "Offer price") {
                                showAttachmentMenu = false
                                initialCounterPrice = currentConv.negotiatedPricePi ?: currentConv.productPricePi
                                showMakeOfferDialog = true
                            }
                        }
                    }
                }

                if (recording) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        IconButton(onClick = { VoiceRecorder.cancel(); recording = false }) {
                            Icon(Icons.Default.Delete, contentDescription = tr("Cancel recording"), tint = MaterialTheme.colorScheme.error)
                        }
                        Box(modifier = Modifier.size(10.dp).clip(CircleShape).background(Color(0xFFE11D48)))
                        Spacer(Modifier.width(8.dp))
                        Text(
                            tr("Recording  ${recSeconds / 60}:${"%02d".format(java.util.Locale.US, recSeconds % 60)}"),
                            color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
                            modifier = Modifier.weight(1f)
                        )
                        IconButton(
                            onClick = { sendVoice() },
                            modifier = Modifier.background(ChatBrand, CircleShape)
                        ) { Icon(Icons.AutoMirrored.Filled.Send, contentDescription = tr("Send voice"), tint = Color.White, modifier = Modifier.size(19.dp)) }
                    }
                } else {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    IconButton(onClick = { showAttachmentMenu = !showAttachmentMenu }) {
                        Icon(
                            imageVector = if (showAttachmentMenu) Icons.Default.Close else Icons.Default.AddCircleOutline,
                            contentDescription = tr("Attach"), tint = ChatBrand
                        )
                    }

                    OutlinedTextField(
                        value = inputText,
                        onValueChange = {
                            inputText = it.take(2000)
                            val n = System.currentTimeMillis()
                            if (it.isNotBlank() && n - lastTypingSent > 3_000L) {
                                lastTypingSent = n
                                coroutineScope.launch { ChatPresence.setTyping(cleanConvId, myUserId, true) }
                            }
                        },
                        placeholder = { Text(tr("Message"), color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f), fontSize = 15.sp) },
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = Color.Transparent,
                            unfocusedBorderColor = Color.Transparent,
                            focusedContainerColor = com.example.ui.theme.ColorTheme.primaryTint,
                            unfocusedContainerColor = com.example.ui.theme.ColorTheme.primaryTint
                        ),
                        shape = RoundedCornerShape(24.dp),
                        maxLines = 5,
                        modifier = Modifier.weight(1f).testTag("chat_text_input")
                    )

                    val canSend = inputText.isNotBlank() && !isSending
                    val showMic = inputText.isBlank()
                    IconButton(
                        onClick = {
                            val t = inputText
                            if (t.isBlank()) tapMic() else { inputText = ""; sendText(t) }
                        },
                        enabled = canSend || showMic,
                        modifier = Modifier
                            .padding(bottom = 4.dp)
                            .background(if (canSend || showMic) ChatBrand else MaterialTheme.colorScheme.surfaceVariant, CircleShape)
                            .testTag("chat_send_button")
                    ) {
                        Icon(
                            imageVector = if (showMic) Icons.Default.Mic else Icons.AutoMirrored.Filled.Send,
                            contentDescription = if (showMic) tr("Record voice message") else tr("Send"),
                            tint = Color.White, modifier = Modifier.size(19.dp)
                        )
                    }
                }
                }
            }
        }
    }

    ChatDetailDialogs(
        confirmDeleteChat = confirmDeleteChat,
        confirmBlockChat = confirmBlockChat,
        peerName = peerName,
        fullscreenUrl = fullscreenUrl,
        videoUrl = videoUrl,
        deleteTarget = deleteTarget,
        reportTarget = reportTarget,
        showWithdrawDialog = showWithdrawDialog,
        showCloseDealDialog = showCloseDealDialog,
        showMakeOfferDialog = showMakeOfferDialog,
        currentConv = currentConv,
        conversation = conversation,
        initialCounterPrice = initialCounterPrice,
        cleanConvId = cleanConvId,
        myUserId = myUserId,
        peerId = peerId,
        repository = repository,
        coroutineScope = coroutineScope,
        context = context,
        onBack = onBack,
        onDismissConfirmDeleteChat = { confirmDeleteChat = false },
        onDismissConfirmBlockChat = { confirmBlockChat = false },
        onDismissFullscreen = { fullscreenUrl = null },
        onDismissVideo = { videoUrl = null },
        onDismissDeleteTarget = { deleteTarget = null },
        onDismissReportTarget = { reportTarget = null },
        onDismissWithdraw = { showWithdrawDialog = false },
        onDismissCloseDeal = { showCloseDealDialog = false },
        onDismissMakeOffer = { showMakeOfferDialog = false }
    )
}

@Composable
private fun ChatDetailHeader(
    currentConv: Conversation,
    peerAvatar: String,
    peerName: String,
    peerIsTyping: Boolean,
    peerOnline: Boolean,
    peerSeenAt: Long,
    isDeal: Boolean,
    myUserId: String,
    chatMuted: Boolean,
    canBlockPeer: Boolean,
    peerBlocked: Boolean,
    onBack: () -> Unit,
    onToggleMute: () -> Unit,
    onBlockToggle: () -> Unit,
    onDeleteChat: () -> Unit
) {
    var headerMenu by remember { mutableStateOf(false) }
    Surface(
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier.fillMaxWidth().statusBarsPadding(),
        shadowElevation = 2.dp
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = MaterialTheme.colorScheme.onSurface)
            }
            ChatAvatar(peerAvatar, peerName, 42.dp)
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(text = peerName, color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.Bold, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val sub = when {
                    peerIsTyping -> "typing…"
                    peerOnline -> "online"
                    peerSeenAt > 0L -> "last seen ${seenLabel(peerSeenAt)}"
                    isDeal -> if (myUserId.isNotBlank() && myUserId == currentConv.sellerId) "Buyer" else "Seller"
                    currentConv.peerUsername.isNotBlank() -> "@${currentConv.peerUsername}"
                    else -> ""
                }
                if (sub.isNotBlank()) {
                    Text(
                        text = tr(sub),
                        color = if (peerIsTyping || peerOnline) SalogGreen else MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 12.sp, fontWeight = if (peerIsTyping) FontWeight.SemiBold else FontWeight.Normal,
                        maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                }
            }
            Box {
                IconButton(onClick = { headerMenu = true }) {
                    Icon(Icons.Default.MoreVert, contentDescription = tr("More"), tint = MaterialTheme.colorScheme.onSurface)
                }
                DropdownMenu(expanded = headerMenu, onDismissRequest = { headerMenu = false }) {
                    DropdownMenuItem(
                        text = { Text(if (chatMuted) tr("Turn notifications on") else tr("Mute notifications")) },
                        leadingIcon = { Icon(if (chatMuted) Icons.Default.NotificationsActive else Icons.Default.NotificationsOff, contentDescription = null) },
                        onClick = { headerMenu = false; onToggleMute() }
                    )
                    if (canBlockPeer) DropdownMenuItem(
                        text = { Text(if (peerBlocked) tr("Unblock") else tr("Block this person")) },
                        leadingIcon = { Icon(Icons.Default.Block, contentDescription = null) },
                        onClick = { headerMenu = false; onBlockToggle() }
                    )
                    DropdownMenuItem(
                        text = { Text(tr("Delete chat"), color = MaterialTheme.colorScheme.error) },
                        leadingIcon = { Icon(Icons.Default.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error) },
                        onClick = { headerMenu = false; onDeleteChat() }
                    )
                }
            }
        }
    }
}

@Composable
private fun ChatDetailDialogs(
    confirmDeleteChat: Boolean,
    confirmBlockChat: Boolean,
    peerName: String,
    fullscreenUrl: String?,
    videoUrl: String?,
    deleteTarget: ChatMessage?,
    reportTarget: ChatMessage?,
    showWithdrawDialog: Boolean,
    showCloseDealDialog: Boolean,
    showMakeOfferDialog: Boolean,
    currentConv: Conversation,
    conversation: Conversation,
    initialCounterPrice: Double?,
    cleanConvId: String,
    myUserId: String,
    peerId: String,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    context: android.content.Context,
    onBack: () -> Unit,
    onDismissConfirmDeleteChat: () -> Unit,
    onDismissConfirmBlockChat: () -> Unit,
    onDismissFullscreen: () -> Unit,
    onDismissVideo: () -> Unit,
    onDismissDeleteTarget: () -> Unit,
    onDismissReportTarget: () -> Unit,
    onDismissWithdraw: () -> Unit,
    onDismissCloseDeal: () -> Unit,
    onDismissMakeOffer: () -> Unit
) {
    if (confirmDeleteChat) {
        AlertDialog(
            onDismissRequest = onDismissConfirmDeleteChat,
            title = { Text(tr("Delete this chat?")) },
            text = { Text(tr("It is removed from your list. The other person keeps their copy. It comes back if they send you a new message.")) },
            confirmButton = {
                TextButton(onClick = { onDismissConfirmDeleteChat(); ChatPrefsStore.deleteChat(cleanConvId); onBack() }) {
                    Text(tr("Delete"), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = { TextButton(onClick = onDismissConfirmDeleteChat) { Text(tr("Cancel")) } }
        )
    }
    if (confirmBlockChat) {
        AlertDialog(
            onDismissRequest = onDismissConfirmBlockChat,
            title = { Text(tr("Block ${peerName}?")) },
            text = { Text(tr("You will not get their notifications and this chat leaves your list. You can unblock them later.")) },
            confirmButton = {
                TextButton(onClick = {
                    onDismissConfirmBlockChat()
                    coroutineScope.launch {
                        try { com.example.data.groups.BlockList.block(myUserId, peerId); onBack() }
                        catch (e: kotlinx.coroutines.CancellationException) { throw e }
                        catch (_: Throwable) { Toast.makeText(context, tr("Could not block. Check your connection."), Toast.LENGTH_SHORT).show() }
                    }
                }) { Text(tr("Block"), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = onDismissConfirmBlockChat) { Text(tr("Cancel")) } }
        )
    }

    fullscreenUrl?.let { url ->
        FullscreenImageViewer(imageUrl = url, onDismiss = onDismissFullscreen)
    }
    videoUrl?.let { url -> ChatVideoDialog(url) { onDismissVideo() } }

    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = onDismissDeleteTarget,
            title = { Text(tr("Delete this message?")) },
            text = { Text(tr("It will disappear for both of you.")) },
            confirmButton = {
                TextButton(onClick = {
                    onDismissDeleteTarget()
                    coroutineScope.launch {
                        try { repository.deleteChatMessage(cleanConvId, target) }
                        catch (e: kotlinx.coroutines.CancellationException) { throw e }
                        catch (e: Throwable) { Toast.makeText(context, tr("Could not delete. Check your connection."), Toast.LENGTH_SHORT).show() }
                    }
                }) { Text(tr("Delete"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = onDismissDeleteTarget) { Text(tr("Cancel")) } }
        )
    }

    // Asks for a reason, then sends the report straight to the Salog team (reports collection) -
    // same pattern as reporting a post or a group message, just for a 1-to-1 chat message.
    reportTarget?.let { target ->
        AlertDialog(
            onDismissRequest = onDismissReportTarget,
            title = { Text(tr("Why are you reporting this?")) },
            text = {
                Column {
                    listOf("Spam", "Harassment or hate", "Nudity or sexual content", "Scam or fraud", "Violence or danger", "Something else").forEach { r ->
                        TextButton(
                            onClick = {
                                onDismissReportTarget()
                                val preview = target.messageText.ifBlank {
                                    when {
                                        target.messageType == MessageType.VOICE -> "🎤 Voice message"
                                        target.messageType == MessageType.VIDEO -> "🎬 Video"
                                        target.mediaUrl.isNotBlank() -> "📷 Photo"
                                        else -> "Message"
                                    }
                                }
                                coroutineScope.launch {
                                    val ok = try {
                                        repository.reportChatMessage(chatId = cleanConvId, messageId = target.id, senderId = target.senderId, preview = preview, reason = r)
                                    } catch (e: kotlinx.coroutines.CancellationException) {
                                        throw e
                                    } catch (e: Throwable) {
                                        false
                                    }
                                    Toast.makeText(context, if (ok) tr("Thank you. Our team will review it.") else tr("Could not send the report. Check your connection."), Toast.LENGTH_LONG).show()
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) { Text(tr(r), modifier = Modifier.fillMaxWidth()) }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = onDismissReportTarget) { Text(tr("Cancel")) } }
        )
    }

    if (showWithdrawDialog) {
        AlertDialog(
            onDismissRequest = onDismissWithdraw,
            title = { Text(tr("Cancel the agreed price?")) },
            text = { Text(tr("The agreed price stops applying at once and the other person is told. The chat stays open, and a new offer can be made.")) },
            confirmButton = {
                TextButton(onClick = {
                    onDismissWithdraw()
                    coroutineScope.launch {
                        try { repository.withdrawAgreedPrice(cleanConvId) }
                        catch (e: kotlinx.coroutines.CancellationException) { throw e }
                        catch (e: Exception) { android.widget.Toast.makeText(context, com.example.util.tr(e.message ?: "Could not cancel the price. Try again."), android.widget.Toast.LENGTH_LONG).show() }
                    }
                }) { Text(tr("Cancel price"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = onDismissWithdraw) { Text(tr("Keep")) } }
        )
    }

    if (showCloseDealDialog) {
        AlertDialog(
            onDismissRequest = onDismissCloseDeal,
            title = { Text(tr("Close this deal?")) },
            text = {
                Text(
                    if (currentConv.negotiationStatus == NegotiationStatus.ACCEPTED)
                        "The agreed price will no longer apply, and this becomes a normal chat again. Your messages stay."
                    else "This becomes a normal chat again. Your messages stay."
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    onDismissCloseDeal()
                    coroutineScope.launch {
                        try {
                            // closing a deal with an agreed price also takes the price back on the server
                            if (currentConv.negotiationStatus == NegotiationStatus.ACCEPTED) repository.withdrawAgreedPrice(cleanConvId)
                            repository.endDeal(cleanConvId)
                        } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                        catch (e: Exception) { android.widget.Toast.makeText(context, com.example.util.tr(e.message ?: "Could not close the deal. Try again."), android.widget.Toast.LENGTH_LONG).show() }
                    }
                }) { Text(tr("Close deal")) }
            },
            dismissButton = { TextButton(onClick = onDismissCloseDeal) { Text(tr("Keep")) } }
        )
    }

    if (showMakeOfferDialog) {
        // The price the server will compare with: the product's price right now (the chat's copy can be old).
        var livePrice by remember { mutableStateOf<Double?>(null) }
        LaunchedEffect(Unit) {
            val pid = conversation.relatedProductId.orEmpty()
            livePrice = (if (pid.isBlank()) null else try { repository.getProductById(pid).first()?.priceNgn } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { null })
                ?: conversation.productPricePi
            if (livePrice == null) { onDismissMakeOffer(); android.widget.Toast.makeText(context, tr("Could not load the item price. Try again."), android.widget.Toast.LENGTH_SHORT).show() }
        }
        val originalPrice = livePrice
        if (originalPrice != null) MakeOfferDialog(
            originalPricePi = originalPrice,
            initialOffer = initialCounterPrice,
            onDismiss = onDismissMakeOffer,
            onSubmitOffer = { offerPrice, note ->
                coroutineScope.launch {
                    try {
                        repository.sendPriceOffer(
                            conversationId = cleanConvId,
                            offerPricePi = offerPrice,
                            originalPricePi = originalPrice,
                            note = note
                        )
                        onDismissMakeOffer()
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        android.widget.Toast.makeText(context, tr("The offer was not sent. Check your internet and try again."), android.widget.Toast.LENGTH_LONG).show()
                    }
                }
            }
        )
    }
}

@Composable
fun ProductInquiryBanner(
    conversation: Conversation,
    onMakeOffer: () -> Unit,
    onCheckout: () -> Unit,
    iAmSeller: Boolean = false,
    onCloseDeal: () -> Unit = {},
    onWithdrawPrice: () -> Unit = {}
) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(46.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(8.dp))
            ) {
                if (!conversation.productImage.isNullOrBlank()) {
                    AsyncImage(
                        model = optimizeDisplayUrl(conversation.productImage ?: "", 400),
                        contentDescription = null,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop
                    )
                } else {
                    Box(modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceVariant), contentAlignment = Alignment.Center) {
                        Icon(Icons.Outlined.ShoppingBag, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(22.dp))
                    }
                }
            }

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = conversation.productTitle ?: tr("Marketplace Item"),
                    color = MaterialTheme.colorScheme.onSurface,
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (conversation.productPricePi != null) {
                    Text(
                        text = tr("List: ₦${"%.2f".format(java.util.Locale.US, conversation.productPricePi)}"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 11.5.sp
                    )
                }
            }

            if (conversation.negotiationStatus == NegotiationStatus.ACCEPTED) {
              if (!iAmSeller) Button(
                    onClick = onCheckout,
                    colors = ButtonDefaults.buttonColors(containerColor = SalogGreen),
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)
                ) {
                    Text(tr("Checkout"), fontSize = 11.5.sp, fontWeight = FontWeight.Bold, color = Color.White)
                }
                TextButton(onClick = onWithdrawPrice, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp)) {
                    Text(tr("Cancel price"), fontSize = 11.5.sp, color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold)
                }
            } else if (!iAmSeller && conversation.id.startsWith("deal_")) {   // prices are only honoured in a per-product deal chat
                OutlinedButton(
                    onClick = onMakeOffer,
                    border = androidx.compose.foundation.BorderStroke(1.dp, AccentGold),
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)
                ) {
                    Text(tr("Make Offer"), color = AccentGold, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                }
            }
            IconButton(onClick = onCloseDeal, modifier = Modifier.size(30.dp)) {
                Icon(Icons.Default.Close, contentDescription = tr("Close deal"), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun MessageBubble(
    message: ChatMessage,
    isFromMe: Boolean,
    first: Boolean = true,
    last: Boolean = true,
    onImageClick: (String) -> Unit,
    onVideoClick: (String) -> Unit = {},
    onReply: () -> Unit = {},
    onDelete: () -> Unit = {},
    onReport: () -> Unit = {},
    onQuoteClick: () -> Unit = {},
    onAcceptOffer: () -> Unit = {},
    onDeclineOffer: () -> Unit = {},
    onCounterOffer: () -> Unit = {},
    onProceedToCheckout: (Double) -> Unit = {},
    canCheckout: Boolean = false,
    // A voice message's mediaUrl may be a bare private-bucket key (see getVoicePlaybackUrl's own
    // comment in SalogRepository.kt), never itself playable - resolvedVoiceUrl(messageId) is the
    // caller's own cache of the short-lived signed URL fetched for it, if any yet; onPlayVoice(message)
    // is the tap action (resolve-if-needed, then actually play), kept as a callback rather than
    // calling the repository from in here so this composable stays a plain function of its inputs,
    // the same reason every other action on this message (onReply, onDelete, ...) is a callback too.
    resolvedVoiceUrl: (String) -> String? = { null },
    onPlayVoice: (ChatMessage) -> Unit = {},
    // Normally the same as isFromMe (a personal chat's "mine" is always the real signed-in uid).
    // A Page's shared inbox needs these to differ: every page-side message renders on "my" side
    // for the whole team (isFromMe), but only the one real person who actually sent it may take
    // it back (canDelete) - firestore.rules enforces this server-side regardless of what the UI
    // shows, so this is purely about not offering a Delete that would just fail.
    canDelete: Boolean = isFromMe
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val isOffer = message.messageType == MessageType.PRICE_OFFER
    val mineStyle = isFromMe && !isOffer
    val textColor = if (mineStyle) com.example.ui.theme.ColorTheme.onPrimary else com.example.ui.theme.ColorTheme.textPrimary
    val metaColor = if (mineStyle) com.example.ui.theme.ColorTheme.onPrimary.copy(alpha = 0.75f) else com.example.ui.theme.ColorTheme.textMuted

    // The corner next to the screen edge stays tight inside a run of messages, with a small tail on the last one
    val edgeTop = if (first) 18.dp else 5.dp
    val edgeBottom = if (last) 5.dp else 5.dp
    val shape = if (isFromMe)
        RoundedCornerShape(topStart = 18.dp, topEnd = edgeTop, bottomStart = 18.dp, bottomEnd = edgeBottom)
    else
        RoundedCornerShape(topStart = edgeTop, topEnd = 18.dp, bottomStart = edgeBottom, bottomEnd = 18.dp)

    val hasImage = !message.isDeleted && message.mediaUrl.isNotBlank() && message.messageType != MessageType.VIDEO && message.messageType != MessageType.VOICE
    val deleted = message.isDeleted
    val bodyText = when {
        deleted -> ""
        message.messageText.isNotBlank() && !(hasImage && message.messageText == "📷 Photo") -> message.messageText
        message.messageType == MessageType.VIDEO && message.mediaUrl.isBlank() -> "🎬 Video"
        message.messageType == MessageType.VOICE && message.mediaUrl.isBlank() -> "🎤 Voice message"
        else -> ""
    }
    var menu by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = if (isFromMe) Alignment.End else Alignment.Start) {
        // Sent "as a Page" rather than personally: say so, so nobody mistakes who is really speaking.
        if (!deleted && message.senderPageId.isNotBlank()) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.padding(bottom = 2.dp, start = 4.dp, end = 4.dp)
            ) {
                if (message.senderPageAvatar.isNotBlank()) {
                    AsyncImage(
                        model = message.senderPageAvatar,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.size(14.dp).clip(CircleShape)
                    )
                } else {
                    Icon(Icons.Default.Storefront, contentDescription = null, tint = com.example.ui.theme.ColorTheme.textMuted, modifier = Modifier.size(12.dp))
                }
                Text(
                    tr("via ${message.senderPageName.ifBlank { "Page" }}"),
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = com.example.ui.theme.ColorTheme.textMuted
                )
            }
        }
        Box {
            Surface(
                shape = shape,
                color = if (mineStyle) com.example.ui.theme.ColorTheme.primary else MaterialTheme.colorScheme.surface,
                border = if (mineStyle) null else androidx.compose.foundation.BorderStroke(1.dp, com.example.ui.theme.ColorTheme.border),
                modifier = Modifier
                    .widthIn(max = 300.dp)
                    .clip(shape)
                    .combinedClickable(
                        onClick = { if (hasImage) onImageClick(message.mediaUrl) },
                        onLongClick = { if (!deleted) menu = true }
                    )
            ) {
                Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp)) {
                    if (isOffer) {
                        PriceOfferCard(
                            message = message,
                            isFromMe = isFromMe,
                            onAccept = onAcceptOffer,
                            onDecline = onDeclineOffer,
                            onCounter = onCounterOffer,
                            onCheckout = { onProceedToCheckout(message.offerPricePi) },
                            canCheckout = canCheckout
                        )
                    } else if (deleted) {
                        Text(tr("🚫 This message was deleted"), color = metaColor, fontSize = 14.sp, fontStyle = androidx.compose.ui.text.font.FontStyle.Italic)
                    } else {
                        if (message.replyToId.isNotBlank() || message.replyToText.isNotBlank()) {
                            Row(
                                modifier = Modifier
                                    .padding(bottom = 5.dp)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(if (mineStyle) Color.White.copy(alpha = 0.18f) else MaterialTheme.colorScheme.surfaceVariant)
                                    .clickable { onQuoteClick() }
                                    .height(IntrinsicSize.Min)
                            ) {
                                Box(modifier = Modifier.width(3.dp).fillMaxHeight().background(if (mineStyle) Color.White else ChatBrand))
                                Column(modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)) {
                                    Text(message.replyToName.ifBlank { tr("Message") }, color = if (mineStyle) Color.White else ChatBrand, fontWeight = FontWeight.Bold, fontSize = 12.sp, maxLines = 1)
                                    Text(com.example.util.shownPreview(message.replyToText), color = textColor.copy(alpha = 0.85f), fontSize = 12.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                        if (message.messageType == MessageType.VOICE && message.mediaUrl.isNotBlank()) {
                            VoiceBubble(
                                url = resolvedVoiceUrl(message.id) ?: message.mediaUrl,
                                seconds = message.voiceDurationSec,
                                mine = mineStyle,
                                textColor = textColor,
                                onToggle = { onPlayVoice(message) }
                            )
                        } else if (message.messageType == MessageType.VIDEO && message.mediaUrl.isNotBlank()) {
                            ChatVideoThumb(url = message.mediaUrl) { onVideoClick(message.mediaUrl) }
                        }
                        if (hasImage) {
                            AsyncImage(
                                model = message.mediaUrl,
                                contentDescription = tr("Photo"),
                                modifier = Modifier
                                    .width(240.dp)
                                    .aspectRatio(imageRatio(message.mediaUrl))
                                    .clip(RoundedCornerShape(12.dp))
                                    // a calm grey while the photo comes (instead of an empty coloured box)
                                    .background(if (mineStyle) Color.White.copy(alpha = 0.18f) else MaterialTheme.colorScheme.surfaceVariant),
                                contentScale = ContentScale.Crop
                            )
                            if (bodyText.isNotBlank()) Spacer(modifier = Modifier.height(5.dp))
                        }
                        if (bodyText.isNotBlank()) {
                            // a web address in a message can be opened with a tap (it was plain letters, to copy out by hand)
                            Text(text = com.example.ui.components.linkedText(bodyText, if (mineStyle) textColor else ChatBrand, underline = true), color = textColor, fontSize = 15.sp, lineHeight = 20.sp)
                        }
                    }

                    val time = remember(message.timestamp) {
                        try { SimpleDateFormat("h:mm a", com.example.util.appLocale()).format(Date(message.timestamp)) } catch (e: Exception) { "" }
                    }
                    Row(modifier = Modifier.align(Alignment.End).padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(text = time, color = if (isOffer) com.example.ui.theme.ColorTheme.textMuted else metaColor, fontSize = 10.5.sp)
                        if (isFromMe) {
                            Spacer(Modifier.width(3.dp))
                            Icon(
                                imageVector = if (message.isRead) Icons.Default.DoneAll else Icons.Default.Done,
                                contentDescription = if (message.isRead) tr("Seen") else tr("Sent"),
                                tint = if (message.isRead) Color(0xFF38BDF8) else if (isOffer) com.example.ui.theme.ColorTheme.textMuted else metaColor,
                                modifier = Modifier.size(15.dp)
                            )
                        }
                    }
                }
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(
                    text = { Text(tr("Reply")) },
                    leadingIcon = { Icon(Icons.AutoMirrored.Filled.Reply, contentDescription = null) },
                    onClick = { menu = false; onReply() }
                )
                if (bodyText.isNotBlank()) DropdownMenuItem(
                    text = { Text(tr("Copy")) },
                    leadingIcon = { Icon(Icons.Default.ContentCopy, contentDescription = null) },
                    onClick = {
                        menu = false
                        val cm = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? android.content.ClipboardManager
                        cm?.setPrimaryClip(android.content.ClipData.newPlainText("message", bodyText))
                        Toast.makeText(context, tr("Copied"), Toast.LENGTH_SHORT).show()
                    }
                )
                if (canDelete && !isOffer) DropdownMenuItem(
                    text = { Text(tr("Delete"), color = MaterialTheme.colorScheme.error) },
                    leadingIcon = { Icon(Icons.Default.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error) },
                    onClick = { menu = false; onDelete() }
                )
                // Reporting your own message makes no sense - only offered for the other person's/team's messages.
                if (!isFromMe && !deleted) DropdownMenuItem(
                    text = { Text(tr("Report")) },
                    leadingIcon = { Icon(Icons.Default.Flag, contentDescription = null) },
                    onClick = { menu = false; onReport() }
                )
            }
        }
    }
}

@Composable
fun PriceOfferCard(
    message: ChatMessage,
    isFromMe: Boolean,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    onCounter: () -> Unit,
    onCheckout: () -> Unit,
    canCheckout: Boolean = false
) {
    val status = message.offerStatus.uppercase()
    val (label, chipBg, chipFg) = when (status) {
        "ACCEPTED" -> Triple("Accepted", Color(0xFFDCFCE7), Color(0xFF166534))
        "REJECTED", "DECLINED" -> Triple("Declined", Color(0xFFFEE2E2), Color(0xFF991B1B))
        "COUNTERED" -> Triple("Countered", Color(0xFFDBEAFE), Color(0xFF1E40AF))
        "CANCELLED", "WITHDRAWN" -> Triple("Withdrawn", Color(0xFFF3F4F6), Color(0xFF4B5563))
        else -> Triple("Waiting", Color(0xFFFEF3C7), Color(0xFF92400E))
    }
    Column(modifier = Modifier.width(230.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.LocalOffer, contentDescription = null, tint = ChatBrand, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(6.dp))
            Text(if (isFromMe) tr("Your offer") else tr("Price offer"), color = com.example.ui.theme.ColorTheme.textSecondary, fontWeight = FontWeight.SemiBold, fontSize = 12.sp, modifier = Modifier.weight(1f))
            Surface(shape = RoundedCornerShape(10.dp), color = chipBg) {
                Text(tr(label), color = chipFg, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
            }
        }

        Text(
            text = com.example.util.CurrencyUtils.formatNgn(message.offerPricePi),
            color = com.example.ui.theme.ColorTheme.textPrimary,
            fontSize = 26.sp,
            fontWeight = FontWeight.ExtraBold
        )
        if (message.originalPricePi > 0.0 && message.originalPricePi != message.offerPricePi) {
            Text(tr("Listed at ${com.example.util.CurrencyUtils.formatNgn(message.originalPricePi)}"), color = com.example.ui.theme.ColorTheme.textSecondary, fontSize = 12.sp)
        }

        when {
            status == "PENDING" && !isFromMe -> {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = onAccept, modifier = Modifier.weight(1f), shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = SalogGreen), contentPadding = PaddingValues(vertical = 8.dp)
                    ) { Text(tr("Accept"), fontSize = 13.sp, fontWeight = FontWeight.Bold, color = Color.White) }
                    OutlinedButton(
                        onClick = onDecline, modifier = Modifier.weight(1f), shape = RoundedCornerShape(10.dp),
                        contentPadding = PaddingValues(vertical = 8.dp)
                    ) { Text(tr("Decline"), fontSize = 13.sp) }
                }
                TextButton(onClick = onCounter, modifier = Modifier.fillMaxWidth()) {
                    Text(tr("Counter with another price"), color = ChatBrand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                }
            }
            status == "PENDING" && isFromMe -> {
                Text(tr("Waiting for their answer…"), color = com.example.ui.theme.ColorTheme.textSecondary, fontSize = 12.sp)
            }
            status == "ACCEPTED" && canCheckout -> {   // only the BUYER pays, whoever wrote the price
                Button(
                    onClick = onCheckout, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = ChatBrand), contentPadding = PaddingValues(vertical = 8.dp)
                ) { Text(tr("Continue to checkout"), fontSize = 13.sp, fontWeight = FontWeight.Bold, color = Color.White) }
            }
        }
    }
}

private fun offerOk(v: Double?, listed: Double): Boolean = v != null && v > 0.0 && v <= listed + 0.001

@Composable
fun MakeOfferDialog(
    originalPricePi: Double,
    initialOffer: Double? = null,
    onDismiss: () -> Unit,
    onSubmitOffer: (Double, String) -> Unit
) {
    // Written the way it is read back (toDoubleOrNull below): digits and a point, whatever the phone's
    // language. Formatted for the phone's language, the suggested offer came out as "4500,00" on a phone
    // set to French (and in other digits on one set to Arabic) - which is not a number to the check
    // under this field, so the dialog opened already in error and Send did nothing until the price was
    // typed again by hand (3 December 2026).
    val asTyped = { v: Double -> String.format(java.util.Locale.US, "%.2f", v) }
    var offerPriceText by remember { mutableStateOf(initialOffer?.let { asTyped(it) } ?: asTyped(originalPricePi * 0.9)) }

    Dialog(onDismissRequest = onDismiss) {
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(18.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
        ) {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(text = tr("Propose Offer"), fontWeight = FontWeight.Bold, fontSize = 18.sp, color = MaterialTheme.colorScheme.onSurface)

                OutlinedTextField(
                    value = offerPriceText,
                    onValueChange = { offerPriceText = it },
                    label = { Text(tr("Offer amount (₦)")) },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    isError = offerPriceText.isNotBlank() && !offerOk(offerPriceText.toDoubleOrNull(), originalPricePi),
                    supportingText = { Text(tr("Listed price: ${com.example.util.CurrencyUtils.formatNgn(originalPricePi)}. An offer must be above ₦0 and not above the listed price.")) }
                )

                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(onClick = onDismiss, modifier = Modifier.weight(1f)) { Text(tr("Cancel")) }
                    Button(
                        onClick = {
                            offerPriceText.toDoubleOrNull()?.takeIf { offerOk(it, originalPricePi) }?.let { onSubmitOffer(it, "") }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = AccentGold),
                        modifier = Modifier.weight(1f)
                    ) {
                        Text(tr("Send Offer"), color = Color.Black, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

@Composable
fun AttachmentOption(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.clickable { onClick() }.padding(6.dp)) {
        Box(modifier = Modifier.size(40.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant), contentAlignment = Alignment.Center) {
            Icon(imageVector = icon, contentDescription = label, tint = ChatBrand)
        }
        Spacer(modifier = Modifier.height(2.dp))
        Text(text = tr(label), fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun NewChatUserPickerDialog(
    repository: SalogRepository,
    onDismiss: () -> Unit,
    onUserSelected: (User) -> Unit
) {
    var searchQuery by remember { mutableStateOf("") }
    var registeredUsers by remember { mutableStateOf<List<User>>(emptyList()) }
    var isLoading by remember { mutableStateOf(true) }

    LaunchedEffect(searchQuery) {
        isLoading = true
        // Wait for a short pause in typing before asking the server, so a search isn't fired on every
        // single letter (the first, blank-query load stays instant - nothing to debounce there).
        if (searchQuery.isNotBlank()) kotlinx.coroutines.delay(300L)
        registeredUsers = repository.getRegisteredUsers(searchQuery)
        isLoading = false
    }

    Dialog(onDismissRequest = onDismiss) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.82f),
            shape = RoundedCornerShape(22.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column {
                        Text(
                            text = tr("New Conversation"),
                            fontWeight = FontWeight.ExtraBold,
                            fontSize = 18.sp,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = tr("Find & chat with verified Members"),
                            fontSize = 11.5.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    IconButton(onClick = onDismiss, modifier = Modifier.size(28.dp)) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = tr("Close"),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }

                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    placeholder = {
                        Text(
                            tr("Search Members by name or @username..."),
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f)
                        )
                    },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Default.Search,
                            contentDescription = tr("Search"),
                            tint = ChatBrand
                        )
                    },
                    trailingIcon = {
                        if (searchQuery.isNotEmpty()) {
                            IconButton(onClick = { searchQuery = "" }) {
                                Icon(imageVector = Icons.Default.Clear, contentDescription = tr("Clear"))
                            }
                        }
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.fillMaxWidth()
                )

                if (isLoading) {
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(color = ChatBrand, modifier = Modifier.size(32.dp))
                    }
                } else if (registeredUsers.isEmpty()) {
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        contentAlignment = Alignment.Center
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.PersonSearch,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(42.dp)
                            )
                            Text(
                                text = tr("No registered Members found"),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium
                            )
                        }
                    }
                } else {
                    LazyColumn(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        items(registeredUsers.distinctBy { it.id }, key = { it.id }) { user ->
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                                border = androidx.compose.foundation.BorderStroke(
                                    0.8.dp,
                                    MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f)
                                ),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onUserSelected(user) }
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(46.dp)
                                            .clip(CircleShape)
                                            .border(1.2.dp, ChatBrand, CircleShape)
                                    ) {
                                        AsyncImage(
                                            model = optimizeDisplayUrl(user.avatarUrl, 400),
                                            contentDescription = user.displayName,
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier.fillMaxSize()
                                        )
                                    }

                                    Column(modifier = Modifier.weight(1f)) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                                        ) {
                                            Text(
                                                text = user.displayName,
                                                fontWeight = FontWeight.Bold,
                                                fontSize = 14.sp,
                                                color = MaterialTheme.colorScheme.onSurface
                                            )
                                            if (user.isVerified) {
                                                Icon(
                                                    imageVector = Icons.Default.Verified,
                                                    contentDescription = tr("Verified"),
                                                    tint = Color(0xFF0284C7),
                                                    modifier = Modifier.size(14.dp)
                                                )
                                            }
                                        }
                                        Text(
                                            text = "@${user.username}",
                                            fontSize = 12.sp,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                        if (user.bio.isNotBlank()) {
                                            Text(
                                                text = user.bio,
                                                fontSize = 11.sp,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f),
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                    }

                                    Button(
                                        onClick = { onUserSelected(user) },
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                                    ) {
                                        Text(tr("Chat"), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                            }
                        }
                    }
                }

                OutlinedButton(
                    onClick = onDismiss,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text(tr("Close"))
                }
            }
        }
    }
}


@Composable
fun VoiceBubble(url: String, seconds: Int, mine: Boolean, textColor: Color, onToggle: () -> Unit = { VoicePlayback.toggle(url) }) {
    val active = VoicePlayback.currentUrl.value == url
    val playing = active && VoicePlayback.isPlaying.value
    val loading = active && VoicePlayback.loading.value
    LaunchedEffect(playing) {
        while (playing) { VoicePlayback.refreshPosition(); kotlinx.coroutines.delay(250L) }
    }
    val totalMs = if (active && VoicePlayback.durationMs.longValue > 0L) VoicePlayback.durationMs.longValue else seconds * 1000L
    val posMs = if (active) VoicePlayback.positionMs.longValue else 0L
    val progress = if (totalMs > 0L) (posMs.toFloat() / totalMs).coerceIn(0f, 1f) else 0f
    val shownSec = ((if (playing || posMs > 0L) posMs else totalMs) / 1000L).toInt()
    Row(modifier = Modifier.width(220.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(if (mine) Color.White.copy(alpha = 0.22f) else ChatBrand.copy(alpha = 0.12f))
                .clickable { onToggle() },
            contentAlignment = Alignment.Center
        ) {
            if (loading) CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = textColor)
            else Icon(if (playing) Icons.Default.Pause else Icons.Default.PlayArrow, contentDescription = if (playing) tr("Pause") else tr("Play"), tint = if (mine) Color.White else ChatBrand)
        }
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            LinearProgressIndicator(
                progress = { progress },
                modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)),
                color = if (mine) Color.White else ChatBrand,
                trackColor = textColor.copy(alpha = 0.22f)
            )
            Spacer(Modifier.height(4.dp))
            Text("${shownSec / 60}:${"%02d".format(java.util.Locale.US, shownSec % 60)}", color = textColor.copy(alpha = 0.8f), fontSize = 11.sp)
        }
    }
}

@Composable
fun ChatVideoThumb(url: String, onClick: () -> Unit) {
    val poster = rememberVideoThumbnail(url, 480)
    Box(
        modifier = Modifier
            .width(240.dp)
            .aspectRatio(imageRatio(url).coerceIn(0.75f, 1.6f))
            .clip(RoundedCornerShape(12.dp))
            .background(Color(0xFF0F0F14))
            .clickable { onClick() },
        contentAlignment = Alignment.Center
    ) {
        if (poster != null) androidx.compose.foundation.Image(bitmap = poster.asImageBitmap(), contentDescription = tr("Video"), contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        Surface(shape = CircleShape, color = Color.Black.copy(alpha = 0.6f), border = androidx.compose.foundation.BorderStroke(2.dp, Color.White), modifier = Modifier.size(50.dp)) {
            Box(contentAlignment = Alignment.Center) { Icon(Icons.Default.PlayArrow, contentDescription = tr("Play"), tint = Color.White, modifier = Modifier.size(30.dp)) }
        }
    }
}

// over the whole screen, the phone's bars hidden (storecore ui/ImageViewer.kt, WholeScreen): as a dialog, its window
// fell short of the screen's edges on some phones
@Composable
fun ChatVideoDialog(url: String, onDismiss: () -> Unit) {
    com.salog.store.ui.WholeScreen(onClose = onDismiss) {
        Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
            AndroidView(
                factory = { ctx -> CachedVideoView(ctx).also { it.fillScreen = false; it.load(url, true, false) } },
                onRelease = { v -> v.release() },
                modifier = Modifier.fillMaxSize()
            )
            IconButton(onClick = onDismiss, modifier = Modifier.align(Alignment.TopEnd).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.End)).padding(8.dp)) {
                Icon(Icons.Default.Close, contentDescription = tr("Close"), tint = Color.White)
            }
        }
    }
}


private sealed interface ListEntry {
    val time: Long
    val key: String
    class Conv(val c: Conversation) : ListEntry {
        override val time get() = c.lastMessageTimestamp
        override val key get() = c.id
    }
    class Grp(val g: com.example.data.groups.GroupInfo, val last: com.example.data.groups.GroupMessage?) : ListEntry {
        override val time get() = last?.createdAt ?: g.createdAt
        override val key get() = "grp_${g.id}"
    }
    class PageConv(val pc: PageConversation) : ListEntry {
        override val time get() = pc.lastMessageTimestamp
        override val key get() = "pgconv_${pc.id}"
    }
}

@Composable
private fun GroupChatRow(
    group: com.example.data.groups.GroupInfo,
    last: com.example.data.groups.GroupMessage?,
    myUid: String,
    unread: Boolean,
    onClick: () -> Unit
) {
    // Called unconditionally (blank authorId just falls back) so this composable call isn't
    // itself conditional on `last` - the actual group message bubbles already resolve live via
    // rememberAuthorName elsewhere; this list-row preview was the one place still left stale.
    val lastSenderNameLive = com.example.ui.components.rememberAuthorName(last?.senderId.orEmpty(), last?.senderName.orEmpty())
    val preview = when {
        last == null -> tr("No messages yet")
        else -> {
            val who = if (last.senderId == myUid) tr("You") else lastSenderNameLive.substringBefore(' ').ifBlank { tr("Someone") }
            val what = if (last.text.isNotBlank()) last.text else if (last.mediaUrl.isNotBlank()) tr("📷 Photo") else ""
            "$who: $what"
        }
    }
    Column(modifier = Modifier.fillMaxWidth().clickable(onClick = onClick)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Box(modifier = Modifier.size(54.dp)) {
                com.example.ui.groupspages.GroupAvatar(group.avatarUrl, group.name, 54.dp)
                Surface(
                    color = ChatBrand, shape = CircleShape,
                    modifier = Modifier.align(Alignment.BottomEnd).size(18.dp),
                    border = androidx.compose.foundation.BorderStroke(1.5.dp, MaterialTheme.colorScheme.surface)
                ) { Box(contentAlignment = Alignment.Center) { Icon(Icons.Default.Group, contentDescription = null, tint = Color.White, modifier = Modifier.size(11.dp)) } }
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        group.name, fontSize = 16.sp,
                        fontWeight = if (unread) FontWeight.ExtraBold else FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Text(
                        listTime(last?.createdAt ?: 0L), fontSize = 12.sp,
                        fontWeight = if (unread) FontWeight.Bold else FontWeight.Normal,
                        color = if (unread) ChatBrand else MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        preview, fontSize = 14.sp,
                        color = if (unread) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                        fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Normal,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f)
                    )
                    if (unread) {
                        Spacer(Modifier.width(8.dp))
                        Box(modifier = Modifier.size(11.dp).clip(CircleShape).background(ChatBrand))
                    }
                }
            }
        }
        HorizontalDivider(modifier = Modifier.padding(start = 82.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
    }
}


/**
 * The other person's REAL name and photo, read from their own profile. The names stored inside a chat can be stale
 * or wrong (they were written by whoever sent last), which made people see their own name on a chat.
 */
@Composable
private fun rememberRealPeer(conv: Conversation, myUid: String, name: String, avatar: String): Pair<String, String> {
    if (conv.isGroup) return name to avatar
    // The peer here is a Page's own listing, not the real person running it (see
    // FirestoreChatManager.startProductInquiry/startOrderInquiry) - trust the name/photo already
    // stored on the conversation (the Page's own, verified server-side against sellerPageId)
    // instead of overwriting it with the real owner's PERSONAL profile below. Only applies on the
    // buyer's side of the chat; the seller's own view of the buyer still gets the live lookup.
    if (conv.isSellerInquiry && myUid != conv.sellerId && !conv.sellerPageId.isNullOrBlank()) return name to avatar
    val peerUid = remember(conv.id, conv.peerId, conv.participantIdsJson, myUid) { conv.getPeerUserId(myUid) }
    if (peerUid.isBlank() || peerUid == myUid) return name to avatar
    val n = com.example.ui.components.rememberAuthorName(peerUid, name)
    val a = com.example.ui.components.rememberAuthorAvatar(peerUid, avatar)
    return n to a
}

private fun chatPeerAvatar(c: Conversation): String =
    listOf(c.peerAvatarUrl, c.avatarUrl).firstOrNull { it.isNotBlank() && !it.contains("photo-1534528741775") }.orEmpty()

@Composable
fun ChatAvatar(url: String, name: String, size: androidx.compose.ui.unit.Dp) {
    // No real photo (or only the old stock placeholder): show the person's first letter, like the big chat apps
    val hasPhoto = url.isNotBlank() && !url.contains("photo-1534528741775-53994a69daeb") && !url.contains("picsum.photos/seed/page")
    val letter: @Composable () -> Unit = {
        Box(modifier = Modifier.size(size).clip(CircleShape).background(ChatBrand.copy(alpha = 0.12f)), contentAlignment = Alignment.Center) {
            Text(name.trim().firstOrNull()?.uppercase() ?: "?", color = ChatBrand, fontWeight = FontWeight.Bold, fontSize = (size.value * 0.4f).sp)
        }
    }
    if (hasPhoto) {
        // rememberMediaModel also understands pictures kept inside the profile; the first letter shows while loading or if it cannot load
        coil.compose.SubcomposeAsyncImage(
            model = com.example.ui.home.rememberMediaModel(url, 400), contentDescription = name, contentScale = ContentScale.Crop,
            loading = { letter() }, error = { letter() },
            modifier = Modifier.size(size).clip(CircleShape)
        )
    } else {
        Box(modifier = Modifier.size(size).clip(CircleShape).background(ChatBrand.copy(alpha = 0.12f)), contentAlignment = Alignment.Center) {
            Text(name.trim().firstOrNull()?.uppercase() ?: "?", color = ChatBrand, fontWeight = FontWeight.Bold, fontSize = (size.value * 0.4f).sp)
        }
    }
}

/** Remembers the last group list between visits to the Chats tab, so group rows do not pop in late and push the others down. */
/** Sign-out: forget the last chat list so the next person never sees it. */
fun clearChatListMemory() { ChatListMemory.groups = emptyList(); ChatListMemory.groupLast = emptyMap(); ChatListMemory.settled = false }

private object ChatListMemory {
    var groups: List<com.example.data.groups.GroupInfo> = emptyList()
    var groupLast: Map<String, com.example.data.groups.GroupMessage?> = emptyMap()
    var settled: Boolean = false
}

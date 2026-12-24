package com.example.ui.discovery

import com.example.util.tr
import com.example.ui.components.textHeight
import com.example.ui.components.rememberNavBarSafeBottom
import androidx.compose.animation.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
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
import com.example.data.model.SalogGroup
import com.example.data.model.SalogPage
import com.example.data.repository.SalogRepository
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.theme.*
import kotlinx.coroutines.launch

/**
 * Pioneer Groups & Pages Hub Modal Sheet.
 * Provides tabbed browsing for:
 * 1. Groups: Pioneer communities (Join toggle & Create Group dialog).
 * 2. Pages: Creator & Merchant pages (Follow button & Link to marketplace shop).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommunityHubSheet(
    repository: SalogRepository,
    initialTab: String = "Groups", // "Groups" or "Pages"
    onDismiss: () -> Unit,
    onNavigateToPageDetail: (pageId: String) -> Unit,
    onNavigateToShop: (pageId: String) -> Unit,
    onOpenGroup: (groupId: String) -> Unit = {},
    modifier: Modifier = Modifier
) {
    val coroutineScope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var selectedTab by remember(initialTab) { mutableStateOf(initialTab) }
    var searchQuery by remember { mutableStateOf("") }

    val allGroups by repository.allGroups.collectAsState(initial = emptyList())
    val allPages by repository.allPages.collectAsState(initial = emptyList())

    var showCreateGroupDialog by remember { mutableStateOf(false) }
    var showCreatePageDialog by remember { mutableStateOf(false) }

    // Seed default communities if room is initially sparse
    val displayGroups = remember(allGroups, searchQuery) {
        val baseGroups = allGroups
        if (searchQuery.isBlank()) {
            baseGroups
        } else {
            baseGroups.filter {
                it.name.contains(searchQuery, ignoreCase = true) ||
                it.description.contains(searchQuery, ignoreCase = true) ||
                it.category.contains(searchQuery, ignoreCase = true)
            }
        }
    }

    val displayPages = remember(allPages, searchQuery) {
        val basePages = allPages
        if (searchQuery.isBlank()) {
            basePages
        } else {
            basePages.filter {
                it.name.contains(searchQuery, ignoreCase = true) ||
                it.handle.contains(searchQuery, ignoreCase = true) ||
                it.category.contains(searchQuery, ignoreCase = true)
            }
        }
    }

    // Followed page IDs map for instant reactive UI updates
    val followedIds by repository.followedIds.collectAsState()
    LaunchedEffect(Unit) { repository.ensurePagesSync() }

    val (navMeasure, navExtra) = com.example.ui.components.rememberNavBarSafeBottom(onlyWhenUnreported = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
        dragHandle = {
            BottomSheetDefaults.DragHandle(color = ColorTheme.border)
        },
        modifier = modifier
            .fillMaxWidth()
            .testTag("community_hub_bottom_sheet")
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.88f)
                .then(navMeasure)
                .padding(bottom = navExtra)
                .padding(horizontal = 16.dp)
        ) {
            // Header Row: Title & Subtitle + Close Button
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(34.dp)
                                .clip(CircleShape)
                                .background(SalogPurple.copy(alpha = 0.15f)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = if (selectedTab == "Groups") Icons.Outlined.Groups else Icons.Outlined.Flag,
                                contentDescription = null,
                                tint = SalogPurplePrimary,
                                modifier = Modifier.size(19.dp)
                            )
                        }
                        Text(
                            text = if (selectedTab == "Groups") tr("Member Communities") else tr("Pages & Brands"),
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Black,
                            color = ColorTheme.textPrimary
                        )
                    }
                    Text(
                        text = if (selectedTab == "Groups") tr("Join groups and take part in discussions") else tr("Discover shops and creators"),
                        style = MaterialTheme.typography.bodySmall,
                        color = ColorTheme.textSecondary,
                        modifier = Modifier.padding(top = 2.dp)
                    )
                }

                IconButton(
                    onClick = {
                        coroutineScope.launch {
                            sheetState.hide()
                            onDismiss()
                        }
                    },
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(ColorTheme.surfaceVariant)
                        .testTag("btn_close_community_sheet")
                ) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = tr("Close"),
                        tint = ColorTheme.textPrimary,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }

            // Tab Navigation: Groups vs Pages
            TabRow(
                selectedTabIndex = if (selectedTab == "Groups") 0 else 1,
                containerColor = ColorTheme.surface,
                contentColor = SalogPurplePrimary,
                indicator = { tabPositions ->
                    TabRowDefaults.SecondaryIndicator(
                        Modifier.tabIndicatorOffset(tabPositions[if (selectedTab == "Groups") 0 else 1]),
                        color = SalogPurplePrimary,
                        height = 3.dp
                    )
                },
                divider = { HorizontalDivider(color = ColorTheme.border) }
            ) {
                Tab(
                    selected = selectedTab == "Groups",
                    onClick = { selectedTab = "Groups" },
                    icon = { Icon(Icons.Outlined.Groups, contentDescription = null, modifier = Modifier.size(18.dp)) },
                    text = { Text(tr("Groups"), fontWeight = FontWeight.Bold) },
                    selectedContentColor = com.example.ui.theme.ColorTheme.brand,
                    unselectedContentColor = ColorTheme.textSecondary
                )
                Tab(
                    selected = selectedTab == "Pages",
                    onClick = { selectedTab = "Pages" },
                    icon = { Icon(Icons.Outlined.Flag, contentDescription = null, modifier = Modifier.size(18.dp)) },
                    text = { Text(tr("Pages & Brands"), fontWeight = FontWeight.Bold) },
                    selectedContentColor = com.example.ui.theme.ColorTheme.brand,
                    unselectedContentColor = ColorTheme.textSecondary
                )
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Search Bar & Create Button Row
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    placeholder = {
                        Text(
                            text = if (selectedTab == "Groups") tr("Search groups…") else tr("Search pages & brands…"),
                            color = ColorTheme.textSecondary,
                            fontSize = 13.sp
                        )
                    },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Default.Search,
                            contentDescription = tr("Search"),
                            tint = ColorTheme.textSecondary,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    trailingIcon = {
                        if (searchQuery.isNotEmpty()) {
                            IconButton(onClick = { searchQuery = "" }) {
                                Icon(Icons.Default.Clear, contentDescription = tr("Clear"), modifier = Modifier.size(16.dp))
                            }
                        }
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = ColorTheme.surfaceVariant.copy(alpha = 0.5f),
                        unfocusedContainerColor = ColorTheme.surfaceVariant.copy(alpha = 0.5f),
                        focusedBorderColor = com.example.ui.theme.ColorTheme.brand,
                        unfocusedBorderColor = ColorTheme.border
                    ),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("input_search_community")
                )

                // Quick Create Button
                Button(
                    onClick = {
                        if (selectedTab == "Groups") {
                            showCreateGroupDialog = true
                        } else {
                            showCreatePageDialog = true
                        }
                    },
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = com.example.ui.theme.ColorTheme.primary,
                        contentColor = com.example.ui.theme.ColorTheme.onPrimary
                    ),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                    modifier = Modifier
                        .textHeight(48.dp)
                        .testTag("btn_create_community_item")
                ) {
                    Icon(
                        imageVector = Icons.Default.Add,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                        text = if (selectedTab == "Groups") tr("New Group") else tr("New Page"),
                        fontWeight = FontWeight.Bold,
                        fontSize = 12.sp
                    )
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Main Content Stream based on tab
            Crossfade(targetState = selectedTab, label = "community_tab_crossfade") { tab ->
                if (tab == "Groups") {
                    LazyColumn(
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        contentPadding = PaddingValues(bottom = 24.dp),
                        modifier = Modifier
                            .fillMaxSize()
                            .testTag("groups_list")
                    ) {
                        items(displayGroups.distinctBy { it.id }, key = { it.id }) { group ->
                            GroupItemCard(
                                group = group,
                                // Opening the group page is where a person joins (or asks to join a private group), reads and posts.
                                onToggleJoin = {
                                    coroutineScope.launch {
                                        sheetState.hide()
                                        onDismiss()
                                        onOpenGroup(group.id)
                                    }
                                }
                            )
                        }
                    }
                } else {
                    LazyColumn(
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        contentPadding = PaddingValues(bottom = 24.dp),
                        modifier = Modifier
                            .fillMaxSize()
                            .testTag("pages_list")
                    ) {
                        items(displayPages.distinctBy { it.id }, key = { it.id }) { page ->
                            val isFollowed = page.id in followedIds
                            PageItemCard(
                                page = page,
                                isFollowed = isFollowed,
                                onToggleFollow = {
                                    val nextState = !isFollowed
                                    coroutineScope.launch {
                                        repository.toggleFollowPage(page, nextState)
                                    }
                                },
                                onVisitShop = {
                                    coroutineScope.launch {
                                        sheetState.hide()
                                        onDismiss()
                                        onNavigateToShop(page.id)
                                    }
                                },
                                onCardClick = {
                                    coroutineScope.launch {
                                        sheetState.hide()
                                        onDismiss()
                                        onNavigateToPageDetail(page.id)
                                    }
                                }
                            )
                        }
                    }
                }
            }
        }
    }

    // Create Group Dialog
    if (showCreateGroupDialog) {
        com.example.ui.groupspages.CreateGroupFlow(
            repository = repository,
            onDismiss = { showCreateGroupDialog = false },
            onCreated = { id ->
                showCreateGroupDialog = false
                coroutineScope.launch {
                    sheetState.hide()
                    onDismiss()
                    onOpenGroup(id)
                }
            }
        )
    }

    // Create Page Dialog
    if (showCreatePageDialog) {
        com.example.ui.groupspages.PageFormDialog(
            repository = repository, existing = null,
            onDismiss = { showCreatePageDialog = false },
            onDone = { id ->
                showCreatePageDialog = false
                coroutineScope.launch {
                    sheetState.hide()
                    onDismiss()
                    onNavigateToPageDetail(id)
                }
            }
        )
    }
}

/**
 * Group Item Card displaying Pioneer community details with Join/Joined toggle.
 */
@Composable
fun GroupItemCard(
    group: SalogGroup,
    onToggleJoin: () -> Unit,
    modifier: Modifier = Modifier
) {
    Card(
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = ColorTheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.5.dp),
        modifier = modifier
            .fillMaxWidth()
            .testTag("group_card_${group.id}")
            .clickable { onToggleJoin() }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    com.example.ui.groupspages.GroupAvatar(url = group.avatarUrl, name = group.name, size = 46.dp, shape = RoundedCornerShape(12.dp))

                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = group.name,
                            fontWeight = FontWeight.Bold,
                            fontSize = 14.5.sp,
                            color = ColorTheme.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text(
                                text = tr("${group.memberCount} members"),
                                fontSize = 11.5.sp,
                                color = ColorTheme.primary,
                                fontWeight = FontWeight.SemiBold
                            )
                            Text(
                                text = "• ${group.category}",
                                fontSize = 11.5.sp,
                                color = ColorTheme.textSecondary
                            )
                        }
                    }
                }

                // Join / Joined Button
                Button(
                    onClick = onToggleJoin,
                    shape = RoundedCornerShape(10.dp),
                    colors = if (group.isJoined) {
                        ButtonDefaults.buttonColors(
                            containerColor = SalogGreen.copy(alpha = 0.15f),
                            contentColor = SalogGreen
                        )
                    } else {
                        ButtonDefaults.buttonColors(
                            containerColor = com.example.ui.theme.ColorTheme.primary,
                            contentColor = com.example.ui.theme.ColorTheme.onPrimary
                        )
                    },
                    border = if (group.isJoined) androidx.compose.foundation.BorderStroke(1.dp, SalogGreen) else null,
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                    modifier = Modifier
                        .textHeight(36.dp)
                        .testTag("btn_join_group_${group.id}")
                ) {
                    Icon(
                        imageVector = if (group.isJoined) Icons.Default.Check else Icons.Default.GroupAdd,
                        contentDescription = null,
                        modifier = Modifier.size(15.dp)
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                        text = if (group.isJoined) tr("Open") else tr("View"),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }

            if (group.description.isNotBlank()) {
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = group.description,
                    fontSize = 12.sp,
                    color = ColorTheme.textSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    lineHeight = 16.sp
                )
            }
        }
    }
}

/**
 * Page Item Card displaying Merchant/Creator page with Follow toggle and Visit Shop button.
 */
@Composable
fun PageItemCard(
    page: SalogPage,
    isFollowed: Boolean,
    onToggleFollow: () -> Unit,
    onVisitShop: () -> Unit,
    onCardClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Card(
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = ColorTheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.5.dp),
        modifier = modifier
            .fillMaxWidth()
            .clickable { onCardClick() }
            .testTag("page_card_${page.id}")
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Box(
                        modifier = Modifier
                            .size(46.dp)
                            .clip(CircleShape)
                            .border(1.dp, ColorTheme.border, CircleShape)
                            .background(ColorTheme.surfaceVariant)
                    ) {
                        if (page.avatarUrl.isBlank()) {
                            com.example.ui.groupspages.GroupAvatar(url = "", name = page.name, size = 46.dp)
                        } else AsyncImage(
                            model = optimizeDisplayUrl(page.avatarUrl, 300),
                            contentDescription = page.name,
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
                                text = page.name,
                                fontWeight = FontWeight.Bold,
                                fontSize = 14.5.sp,
                                color = ColorTheme.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (page.isVerified) {
                                Icon(
                                    imageVector = Icons.Default.CheckCircle,
                                    contentDescription = tr("Verified Merchant"),
                                    tint = AccentGold,
                                    modifier = Modifier.size(15.dp)
                                )
                            }
                        }

                        Text(
                            text = "@${page.handle}",
                            fontSize = 11.5.sp,
                            color = ColorTheme.textSecondary
                        )

                        Text(
                            text = page.category,
                            fontSize = 11.sp,
                            color = ColorTheme.primary,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            }

            if (page.bio.isNotBlank()) {
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = page.bio,
                    fontSize = 12.sp,
                    color = ColorTheme.textSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    lineHeight = 16.sp
                )
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Action Buttons: Follow & Visit Shop
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                // 1. Follow Button
                Button(
                    onClick = onToggleFollow,
                    shape = RoundedCornerShape(10.dp),
                    colors = if (isFollowed) {
                        ButtonDefaults.buttonColors(
                            containerColor = SalogGreen.copy(alpha = 0.15f),
                            contentColor = SalogGreen
                        )
                    } else {
                        ButtonDefaults.buttonColors(
                            containerColor = com.example.ui.theme.ColorTheme.primary,
                            contentColor = com.example.ui.theme.ColorTheme.onPrimary
                        )
                    },
                    border = if (isFollowed) androidx.compose.foundation.BorderStroke(1.dp, SalogGreen) else null,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    modifier = Modifier
                        .weight(1f)
                        .textHeight(38.dp)
                        .testTag("btn_follow_page_${page.id}")
                ) {
                    Icon(
                        imageVector = if (isFollowed) Icons.Default.Check else Icons.Outlined.Flag,
                        contentDescription = null,
                        modifier = Modifier.size(15.dp)
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                        text = if (isFollowed) tr("Following") else tr("Follow"),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold
                    )
                }

                // 2. Visit Shop Button
                OutlinedButton(
                    onClick = onVisitShop,
                    shape = RoundedCornerShape(10.dp),
                    border = androidx.compose.foundation.BorderStroke(1.dp, AccentGold),
                    colors = ButtonDefaults.outlinedButtonColors(
                        contentColor = AccentGold
                    ),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    modifier = Modifier
                        .weight(1f)
                        .textHeight(38.dp)
                        .testTag("btn_shop_page_${page.id}")
                ) {
                    Icon(
                        imageVector = Icons.Default.Storefront,
                        contentDescription = tr("Shop"),
                        tint = AccentGold,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                        text = tr("Visit Shop"),
                        fontWeight = FontWeight.Bold,
                        fontSize = 12.sp
                    )
                }
            }
        }
    }
}

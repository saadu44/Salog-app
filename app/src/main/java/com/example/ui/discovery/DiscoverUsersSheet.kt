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
import coil.compose.AsyncImage
import com.example.data.model.User
import com.example.data.repository.SalogRepository
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.theme.*
import kotlinx.coroutines.launch

/**
 * Discover Members bottom sheet. Without a search it shows people the server suggests for this person
 * (shared interests, active, popular); with a search it filters the registered members.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DiscoverUsersSheet(
    repository: SalogRepository,
    onDismiss: () -> Unit,
    onNavigateToChat: (conversationId: String) -> Unit,
    onNavigateToProfile: ((userId: String) -> Unit)? = null,
    showChat: Boolean = true,
    modifier: Modifier = Modifier
) {
    val coroutineScope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var searchQuery by remember { mutableStateOf("") }
    var selectedFilterChip by remember { mutableStateOf("All Members") }
    val filterChips = listOf("All Members", "Merchants", "Creators", "Verified")

    var usersList by remember { mutableStateOf<List<User>>(emptyList()) }
    var isLoading by remember { mutableStateOf(true) }

    // Set of target user IDs followed in this session
    val followedUserIds = remember { mutableStateMapOf<String, Boolean>() }
    // Dynamic followers count overrides
    val dynamicFollowersCount = remember { mutableStateMapOf<String, Int>() }

    val followedNow by repository.followedIds.collectAsState()
    var reasons by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var suggestedMode by remember { mutableStateOf(false) }

    // No search: the server's suggestions (fallback: the member list). With a search: filter the members.
    LaunchedEffect(searchQuery) {
        if (searchQuery.isNotBlank()) kotlinx.coroutines.delay(500)   // wait until typing pauses, one request instead of one per letter
        isLoading = true
        try {
            val suggested = if (searchQuery.isBlank()) repository.suggestedPeople() else null
            suggestedMode = !suggested.isNullOrEmpty()
            reasons = suggested?.associate { it.first.id to it.second } ?: emptyMap()
            val results = if (!suggested.isNullOrEmpty()) suggested.map { it.first } else repository.getRegisteredUsers(searchQuery)
            usersList = results
            results.forEach { u ->
                if (!dynamicFollowersCount.containsKey(u.id)) {
                    dynamicFollowersCount[u.id] = u.followersCount
                }
            }
        } catch (e: Throwable) {
            android.util.Log.w("DiscoverUsersSheet", "Error querying users: ${e.message}")
        } finally {
            isLoading = false
        }
    }

    // Filter displayed users by chip
    val displayedUsers = remember(usersList, selectedFilterChip) {
        when (selectedFilterChip) {
            "Merchants" -> usersList.filter { it.isSeller || it.bio.contains("store", ignoreCase = true) || it.bio.contains("shop", ignoreCase = true) || it.displayName.contains("labs", ignoreCase = true) || it.displayName.contains("craft", ignoreCase = true) }
            "Creators" -> usersList.filter { it.bio.contains("creator", ignoreCase = true) || it.bio.contains("enthusiast", ignoreCase = true) || it.bio.contains("modder", ignoreCase = true) || it.bio.contains("artist", ignoreCase = true) }
            "Verified" -> usersList.filter { it.isVerified }
            else -> usersList
        }
    }

    val (navMeasure, navExtra) = com.example.ui.components.rememberNavBarSafeBottom(onlyWhenUnreported = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
        dragHandle = {
            BottomSheetDefaults.DragHandle(
                color = ColorTheme.border
            )
        },
        modifier = modifier
            .fillMaxWidth()
            .testTag("discover_members_bottom_sheet")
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
                    .padding(bottom = 12.dp),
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
                                imageVector = Icons.Outlined.PersonAdd,
                                contentDescription = null,
                                tint = SalogPurplePrimary,
                                modifier = Modifier.size(19.dp)
                            )
                        }
                        Text(
                            text = tr("Discover Members"),
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Black,
                            color = ColorTheme.textPrimary
                        )
                    }
                    Text(
                        text = if (suggestedMode && searchQuery.isBlank()) tr("Suggested for you") else tr("Find people to follow on Salog"),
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
                        .testTag("btn_close_discover_sheet")
                ) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = tr("Close sheet"),
                        tint = ColorTheme.textPrimary,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }

            // Search Bar Input
            OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                placeholder = {
                    Text(
                        text = tr("Search by name, @username, or interests…"),
                        color = ColorTheme.textSecondary,
                        fontSize = 13.5.sp
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Default.Search,
                        contentDescription = tr("Search icon"),
                        tint = ColorTheme.textSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                },
                trailingIcon = {
                    if (searchQuery.isNotEmpty()) {
                        IconButton(onClick = { searchQuery = "" }) {
                            Icon(
                                imageVector = Icons.Default.Clear,
                                contentDescription = tr("Clear search"),
                                tint = ColorTheme.textSecondary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(14.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = ColorTheme.surfaceVariant.copy(alpha = 0.5f),
                    unfocusedContainerColor = ColorTheme.surfaceVariant.copy(alpha = 0.5f),
                    focusedBorderColor = com.example.ui.theme.ColorTheme.brand,
                    unfocusedBorderColor = ColorTheme.border
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("input_search_members")
            )

            Spacer(modifier = Modifier.height(10.dp))

            // Filter Chips Row
            LazyRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(vertical = 4.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                items(filterChips) { chip ->
                    val isSelected = selectedFilterChip == chip
                    FilterChip(
                        selected = isSelected,
                        onClick = { selectedFilterChip = chip },
                        label = {
                            Text(
                                text = tr(chip),
                                fontSize = 12.sp,
                                fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium
                            )
                        },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = com.example.ui.theme.ColorTheme.brand.copy(alpha = 0.12f),
                            selectedLabelColor = com.example.ui.theme.ColorTheme.brand,
                            containerColor = ColorTheme.surfaceVariant,
                            labelColor = ColorTheme.textSecondary
                        ),
                        border = FilterChipDefaults.filterChipBorder(
                            borderColor = if (isSelected) SalogPurplePrimary else ColorTheme.border,
                            enabled = true,
                            selected = isSelected
                        ),
                        shape = RoundedCornerShape(10.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))

            // User Cards Stream
            if (isLoading && usersList.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    CircularProgressIndicator(
                        color = SalogPurplePrimary,
                        modifier = Modifier.size(36.dp)
                    )
                }
            } else if (displayedUsers.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.PersonSearch,
                            contentDescription = null,
                            tint = ColorTheme.textSecondary,
                            modifier = Modifier.size(48.dp)
                        )
                        Text(
                            text = if (searchQuery.isBlank()) tr("No members found in this category") else tr("No members match '$searchQuery'"),
                            color = ColorTheme.textSecondary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium
                        )
                        if (searchQuery.isNotBlank()) {
                            TextButton(onClick = { searchQuery = "" }) {
                                Text(tr("Clear Search"), color = SalogPurplePrimary, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            } else {
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    contentPadding = PaddingValues(bottom = 24.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f)
                        .testTag("discover_members_list")
                ) {
                    items(displayedUsers.distinctBy { it.id }, key = { it.id }) { user ->
                        val isFollowing = followedUserIds[user.id] ?: (user.id in followedNow)
                        val currentFollowers = dynamicFollowersCount[user.id] ?: user.followersCount

                        DiscoverUserCard(
                            user = user,
                            isFollowing = isFollowing,
                            followersCount = currentFollowers,
                            reason = reasons[user.id].orEmpty(),
                            showChat = showChat,
                            onToggleFollow = {
                                val newFollowState = !isFollowing
                                followedUserIds[user.id] = newFollowState
                                val delta = if (newFollowState) 1 else -1
                                dynamicFollowersCount[user.id] = (currentFollowers + delta).coerceAtLeast(0)

                                coroutineScope.launch {
                                    repository.toggleFollowUser(user.id, newFollowState)
                                }
                            },
                            onMessageClick = {
                                coroutineScope.launch {
                                    try {
                                        val conv = repository.getOrCreateDirectConversation(user)
                                        sheetState.hide()
                                        onDismiss()
                                        onNavigateToChat(conv.id)
                                    } catch (e: Throwable) {
                                        val activeUser = repository.getActiveUser()
                                        val fallbackConvId = repository.getDeterministicConversationId(
                                            userA = activeUser.id,
                                            userB = user.id
                                        )
                                        sheetState.hide()
                                        onDismiss()
                                        onNavigateToChat(fallbackConvId)
                                    }
                                }
                            },
                            onCardClick = {
                                onNavigateToProfile?.invoke(user.id)
                            }
                        )
                    }
                }
            }
        }
    }
}

/**
 * Individual card displaying a pioneer user with follow and 1-on-1 message affordances.
 */
@Composable
fun DiscoverUserCard(
    user: User,
    isFollowing: Boolean,
    followersCount: Int,
    reason: String = "",
    onToggleFollow: () -> Unit,
    onMessageClick: () -> Unit,
    onCardClick: () -> Unit,
    showChat: Boolean = true,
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
            .testTag("member_user_card_${user.id}")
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
                // User Avatar + Info
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clip(CircleShape)
                            .border(1.5.dp, SalogPurplePrimary.copy(alpha = 0.4f), CircleShape)
                            .background(ColorTheme.surfaceVariant)
                    ) {
                        AsyncImage(
                            model = optimizeDisplayUrl(
                                user.avatarUrl.ifBlank { "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=400&q=85" },
                                400
                            ),
                            contentDescription = tr("${user.displayName}'s avatar"),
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
                                text = user.displayName.ifBlank { tr("Salog Member") },
                                fontWeight = FontWeight.Bold,
                                fontSize = 14.5.sp,
                                color = ColorTheme.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (user.isVerified) {
                                Icon(
                                    imageVector = Icons.Default.CheckCircle,
                                    contentDescription = tr("Verified Member"),
                                    tint = AccentGold,
                                    modifier = Modifier.size(15.dp)
                                )
                            }
                        }

                        Text(
                            text = "@${user.username.ifBlank { "member" }}",
                            fontSize = 12.sp,
                            color = ColorTheme.textSecondary,
                            maxLines = 1
                        )

                        Spacer(modifier = Modifier.height(2.dp))

                        if (reason.isNotBlank() || followersCount > 0) Text(
                            text = if (reason.isNotBlank()) reason else tr("$followersCount followers"),
                            fontSize = 11.sp,
                            color = ColorTheme.primary,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            }

            // User Bio Snippet
            if (user.bio.isNotBlank()) {
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = user.bio,
                    fontSize = 12.sp,
                    color = ColorTheme.textSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    lineHeight = 16.sp
                )
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Action Buttons: Follow / Add & Message
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                // 1. Follow / Add Button
                Button(
                    onClick = onToggleFollow,
                    shape = RoundedCornerShape(10.dp),
                    colors = if (isFollowing) {
                        ButtonDefaults.buttonColors(
                            containerColor = SalogGreen.copy(alpha = 0.12f),
                            contentColor = SalogGreen
                        )
                    } else {
                        ButtonDefaults.buttonColors(
                            containerColor = com.example.ui.theme.ColorTheme.primary,
                            contentColor = com.example.ui.theme.ColorTheme.onPrimary
                        )
                    },
                    border = if (isFollowing) androidx.compose.foundation.BorderStroke(1.dp, SalogGreen) else null,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    modifier = Modifier
                        .weight(1f)
                        .textHeight(38.dp)
                        .testTag("btn_follow_${user.id}")
                ) {
                    Icon(
                        imageVector = if (isFollowing) Icons.Default.Check else Icons.Outlined.PersonAdd,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = if (isFollowing) tr("Following") else tr("Follow / Add"),
                        fontWeight = FontWeight.Bold,
                        fontSize = 12.5.sp
                    )
                }

                // 2. Message Button (Direct Chat - controlled by nuna_chat)
                if (showChat) {
                    OutlinedButton(
                        onClick = onMessageClick,
                        shape = RoundedCornerShape(10.dp),
                        border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
                        colors = ButtonDefaults.outlinedButtonColors(
                            contentColor = ColorTheme.textPrimary
                        ),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        modifier = Modifier
                            .weight(1f)
                            .textHeight(38.dp)
                            .testTag("btn_message_${user.id}")
                    ) {
                        Icon(
                            imageVector = Icons.Default.ChatBubbleOutline,
                            contentDescription = tr("Message"),
                            tint = SalogPurplePrimary,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = tr("Message"),
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 12.5.sp
                        )
                    }
                }
            }
        }
    }
}

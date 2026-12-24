package com.example.ui.home

import com.example.util.tr
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.Post
import com.example.data.repository.SalogRepository
import com.example.ui.theme.*
import com.example.util.OwnershipUtils
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Full-text post search, opened from the Home top bar's search icon. The query goes to
 * repository.searchPosts(), which is scoped server-side to the newest batch of posts rather than
 * the whole history (see that function's own doc comment) - fast enough to call as the person
 * types, at the honest cost that a very old, untouched post may not surface.
 *
 * Results render with the same PostCard used on Home/Profile/Pages, so a post looks identical
 * here. Only liking works directly on the card (same fire-and-forget call Home itself uses,
 * plus our own local optimistic flip since these results are not the Room-backed list Home
 * observes). Everything that needs the full post's own state - comments, edit, delete, report,
 * save, copy link - opens the real PostDetailScreen instead of rebuilding that here: a menu item
 * that just hands off to a screen where it genuinely works beats one that silently does nothing.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PostSearchScreen(
    repository: SalogRepository,
    onBack: () -> Unit,
    onOpenPost: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()
    val currentUser by repository.currentUser.collectAsState(initial = null)
    val currentUserId = OwnershipUtils.resolveCurrentUid(currentUser)

    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<Post>>(emptyList()) }
    var isLoading by remember { mutableStateOf(false) }
    var hasSearched by remember { mutableStateOf(false) }
    val focusRequester = remember { FocusRequester() }

    LaunchedEffect(query) {
        if (query.isBlank()) {
            results = emptyList(); isLoading = false; hasSearched = false
            return@LaunchedEffect
        }
        delay(500)   // wait until typing pauses, one request instead of one per letter
        isLoading = true
        try {
            results = repository.searchPosts(query)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            results = emptyList()
        } finally {
            isLoading = false
            hasSearched = true
        }
    }

    LaunchedEffect(Unit) {
        try { focusRequester.requestFocus() } catch (_: Throwable) {}
    }

    Scaffold(
        modifier = modifier,
        containerColor = MaterialTheme.colorScheme.surface,
        topBar = {
            Surface(color = MaterialTheme.colorScheme.surface, shadowElevation = 1.dp) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .statusBarsPadding()
                        .padding(horizontal = 4.dp, vertical = 6.dp)
                ) {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("Back"), tint = ColorTheme.textPrimary)
                    }
                    OutlinedTextField(
                        value = query,
                        onValueChange = { query = it },
                        placeholder = { Text(tr("Search posts…"), color = ColorTheme.textSecondary, fontSize = 14.sp) },
                        singleLine = true,
                        shape = RoundedCornerShape(14.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = ColorTheme.surfaceVariant.copy(alpha = 0.5f),
                            unfocusedContainerColor = ColorTheme.surfaceVariant.copy(alpha = 0.5f),
                            focusedBorderColor = ColorTheme.brand,
                            unfocusedBorderColor = ColorTheme.border
                        ),
                        trailingIcon = {
                            if (query.isNotEmpty()) {
                                IconButton(onClick = { query = "" }) {
                                    Icon(Icons.Default.Clear, contentDescription = tr("Clear search"), tint = ColorTheme.textSecondary, modifier = Modifier.size(18.dp))
                                }
                            }
                        },
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = 8.dp)
                            .focusRequester(focusRequester)
                    )
                }
            }
        }
    ) { innerPadding ->
        Box(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
            when {
                isLoading -> {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = ColorTheme.brand)
                    }
                }
                !hasSearched -> PostSearchMessage(
                    title = "Search posts",
                    subtitle = "Type a word, #hashtag, or an author's name to find matching posts."
                )
                results.isEmpty() -> PostSearchMessage(
                    title = "No posts match \"$query\"",
                    subtitle = "Search only looks at recent posts - an older post nobody has interacted with lately may not turn up."
                )
                else -> {
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        items(results, key = { it.id }) { post ->
                            Column {
                                PostCard(
                                    post = post,
                                    currentUserId = currentUserId,
                                    onLikeClick = {
                                        val liked = !post.isLiked
                                        val updated = post.copy(
                                            isLiked = liked,
                                            likesCount = (post.likesCount + if (liked) 1 else -1).coerceAtLeast(0)
                                        )
                                        results = results.map { if (it.id == post.id) updated else it }
                                        // the post as it WAS: toggleLikePost does the flip itself. Handing it the
                                        // already-flipped copy (as this did until 28 November 2026) flipped it back,
                                        // so a like made here showed as liked and was sent as an unlike.
                                        coroutineScope.launch { repository.toggleLikePost(post) }
                                    },
                                    onCommentClick = { onOpenPost(post.id) },
                                    onAuthorClick = { onOpenPost(post.id) },
                                    onShareClick = { sharePost(context, post) },
                                    onImageClick = { onOpenPost(post.id) },
                                    onEditClick = { onOpenPost(post.id) },
                                    onDeleteClick = { onOpenPost(post.id) },
                                    onReportClick = { onOpenPost(post.id) },
                                    onCopyLinkClick = { onOpenPost(post.id) },
                                    onHideClick = { onOpenPost(post.id) },
                                    onSaveClick = { onOpenPost(post.id) },
                                    onShowLikers = { onOpenPost(post.id) }
                                )
                                TextButton(
                                    onClick = { onOpenPost(post.id) },
                                    modifier = Modifier.padding(start = 8.dp, bottom = 4.dp)
                                ) {
                                    Text(tr("View full post"), color = ColorTheme.brand, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                }
                                HorizontalDivider(color = ColorTheme.border, thickness = 0.5.dp)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PostSearchMessage(title: String, subtitle: String) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(Icons.Default.Search, contentDescription = null, tint = ColorTheme.textSecondary, modifier = Modifier.size(40.dp))
        Spacer(Modifier.height(12.dp))
        Text(tr(title), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, textAlign = TextAlign.Center)
        Spacer(Modifier.height(4.dp))
        Text(tr(subtitle), color = ColorTheme.textSecondary, fontSize = 12.5.sp, textAlign = TextAlign.Center)
    }
}


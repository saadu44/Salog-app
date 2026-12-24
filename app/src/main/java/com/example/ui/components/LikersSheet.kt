package com.example.ui.components

import com.example.util.tr
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Storefront
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.example.data.model.LikerInfo
import com.example.data.repository.SalogRepository
import com.example.ui.theme.SalogPurplePrimary

/**
 * "Liked by" bottom sheet for a post or a comment (pass [commentId] for the latter). A one-shot
 * fetch - likes are not cached in Room, same as the comments list used to be before it got a
 * realtime listener. Shows a small store icon next to anyone who liked it "as" a Page (see
 * ActiveIdentityStore / SalogRepository.toggleLikePost / toggleCommentLike).
 *
 * [repository] is only used when [fetchOverride] is omitted. Group comments live under a
 * different Firestore path (groups/{g}/posts/{p}/comments/{c}/likes, read via GroupService, not
 * SalogRepository) but want this exact same sheet - passing a [fetchOverride] reuses the whole
 * UI without needing a SalogRepository instance at all.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LikersSheet(
    repository: SalogRepository? = null,
    postId: String,
    commentId: String? = null,
    onDismiss: () -> Unit,
    fetchOverride: (suspend () -> List<LikerInfo>)? = null
) {
    var likers by remember(postId, commentId) { mutableStateOf<List<LikerInfo>?>(null) }
    LaunchedEffect(postId, commentId) {
        likers = fetchOverride?.invoke()
            ?: repository?.let { if (commentId != null) it.fetchCommentLikers(postId, commentId) else it.fetchPostLikers(postId) }
            ?: emptyList()
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.surface
    ) {
        Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.7f).padding(horizontal = 16.dp, vertical = 6.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Text(tr("Likes"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
                IconButton(onClick = onDismiss) { Icon(imageVector = Icons.Default.Close, contentDescription = tr("Close")) }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.25f))

            val current = likers
            when {
                current == null -> Box(modifier = Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
                }
                current.isEmpty() -> Box(modifier = Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                    Text(tr("No likes yet"), color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f), fontSize = 13.sp)
                }
                else -> LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    items(current, key = { it.id }) { liker -> LikerRow(liker) }
                }
            }
        }
    }
}

@Composable
private fun LikerRow(liker: LikerInfo) {
    // "Who liked this" is exactly the archetypal case this live-lookup exists for - it had no
    // live lookup at all before, always showing the name/photo as they were at like-time.
    val likerNameLive = if (liker.isPage) liker.name else com.example.ui.components.rememberAuthorName(liker.id, liker.name)
    val likerAvatarLive = if (liker.isPage) liker.avatar else com.example.ui.components.rememberAuthorAvatar(liker.id, liker.avatar)
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Box(
            modifier = Modifier.size(38.dp).clip(CircleShape)
                .border(0.8.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f), CircleShape)
                .background(SalogPurplePrimary.copy(alpha = 0.15f)),
            contentAlignment = Alignment.Center
        ) {
            Text(text = likerNameLive.take(1).uppercase(), fontSize = 13.sp, fontWeight = FontWeight.Bold, color = SalogPurplePrimary)
            if (likerAvatarLive.isNotBlank()) {
                AsyncImage(
                    model = likerAvatarLive,
                    contentDescription = likerNameLive,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(text = likerNameLive, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface)
            if (liker.isPage) {
                Icon(imageVector = Icons.Default.Storefront, contentDescription = tr("Page"), tint = SalogPurplePrimary, modifier = Modifier.size(13.dp))
            }
        }
    }
}

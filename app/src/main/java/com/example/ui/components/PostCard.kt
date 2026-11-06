package com.example.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.example.data.model.Post
import com.example.ui.home.PostCard as HomePostCard

/**
 * Unified Modern PostCard Component delegating to the redesigned architecture.
 * Ensures consistent high-fidelity UI across Home Feed, Profile Feed, and Community feeds.
 */
@Composable
fun PostCard(
    post: Post,
    onLikeClick: () -> Unit = {},
    onCommentClick: () -> Unit = {},
    onShareClick: () -> Unit = {},
    onImageClick: (String) -> Unit = {},
    onPhotoClick: ((List<String>, Int) -> Unit)? = null,
    onAuthorClick: () -> Unit = {},
    currentUserId: String = "",
    onEditClick: () -> Unit = {},
    onDeleteClick: () -> Unit = {},
    onReportClick: () -> Unit = {},
    onHideClick: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    HomePostCard(
        post = post,
        modifier = modifier,
        currentUserId = currentUserId,
        onLikeClick = onLikeClick,
        onCommentClick = onCommentClick,
        onShareClick = onShareClick,
        onImageClick = onImageClick,
        onAuthorClick = onAuthorClick,
        onEditClick = onEditClick,
        onDeleteClick = onDeleteClick,
        onReportClick = onReportClick,
        onHideClick = onHideClick
    )
}

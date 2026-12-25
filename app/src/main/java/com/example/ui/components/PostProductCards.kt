package com.example.ui.components

import com.example.util.tr
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.example.data.model.Post
import com.example.data.model.Product
import com.example.ui.theme.*

@Composable
fun PostCard(
    post: Post,
    onLikeClick: () -> Unit,
    onCommentClick: () -> Unit,
    onShareClick: () -> Unit,
    onImageClick: (String) -> Unit,
    onAuthorClick: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    var showMenu by remember { mutableStateOf(false) }
    var isExpanded by remember { mutableStateOf(false) }
    var hasOverflow by remember { mutableStateOf(false) }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .testTag("post_card_${post.id}"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(
            containerColor = ColorTheme.surface
        ),
        border = androidx.compose.foundation.BorderStroke(
            1.dp,
            ColorTheme.border
        ),
        elevation = CardDefaults.cardElevation(
            defaultElevation = 1.dp
        )
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 14.dp)
        ) {
            // Author Header Row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .clickable { onAuthorClick() },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    // Circular Avatar with crisp border
                    // Same live lookup as the avatar - the name/contentDescription below were
                    // still reading the stale, post-time snapshot.
                    val postAuthorNameLive = rememberAuthorName(post.authorId, post.authorName, post.isPagePost)
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(CircleShape)
                            .border(1.dp, ColorTheme.border, CircleShape)
                            .background(ColorTheme.surfaceVariant)
                    ) {
                        AsyncImage(
                            model = optimizeDisplayUrl(
                                com.example.ui.components.rememberAuthorAvatar(post.authorId, post.authorAvatar, post.isPagePost).ifEmpty { "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=400&q=90" },
                                400
                            ),
                            contentDescription = postAuthorNameLive,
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
                                text = postAuthorNameLive,
                                color = ColorTheme.textPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 15.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (rememberAuthorVerified(post.authorId, post.isPagePost)) Icon(
                                imageVector = Icons.Default.CheckCircle,
                                contentDescription = tr("Verified"),
                                tint = ColorTheme.info,
                                modifier = Modifier.size(15.dp)
                            )
                            if (post.isPagePost) {
                                Surface(
                                    shape = RoundedCornerShape(4.dp),
                                    color = ColorTheme.primaryTint,
                                    modifier = Modifier.padding(start = 2.dp)
                                ) {
                                    Text(
                                        text = tr("PAGE"),
                                        color = ColorTheme.primaryDark,
                                        fontSize = 8.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp)
                                    )
                                }
                            }
                        }

                        // Username and Relative Time Posted
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Text(
                                text = "@${post.authorUsername}",
                                color = ColorTheme.textSecondary,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                text = "•",
                                color = ColorTheme.textMuted,
                                fontSize = 11.sp
                            )
                            Text(
                                text = com.example.util.shownAge(formatPostRelativeTime(post.timestamp)),
                                color = ColorTheme.textMuted,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Normal
                            )
                        }
                    }
                }

                // Three-dot Options Menu (48dp touch target)
                Box {
                    IconButton(
                        onClick = { showMenu = true },
                        modifier = Modifier.size(48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.MoreHoriz,
                            contentDescription = tr("Post options"),
                            tint = ColorTheme.textSecondary,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                    DropdownMenu(
                        expanded = showMenu,
                        onDismissRequest = { showMenu = false }
                    ) {
                        DropdownMenuItem(
                            text = { Text(tr("Copy Text"), color = ColorTheme.textPrimary) },
                            leadingIcon = { Icon(Icons.Default.Link, contentDescription = null, tint = ColorTheme.textSecondary) },
                            onClick = {
                                showMenu = false
                                onShareClick()
                            }
                        )
                        DropdownMenuItem(
                            text = { Text(tr("Save Post"), color = ColorTheme.textPrimary) },
                            leadingIcon = { Icon(Icons.Default.BookmarkBorder, contentDescription = null, tint = ColorTheme.textSecondary) },
                            onClick = { showMenu = false }
                        )
                        DropdownMenuItem(
                            text = { Text(tr("Report Post"), color = ColorTheme.error) },
                            leadingIcon = { Icon(Icons.Default.Flag, contentDescription = null, tint = ColorTheme.error) },
                            onClick = { showMenu = false }
                        )
                    }
                }
            }

            // Post Text Content with Smooth Collapsible (Read More / Read Less)
            if (post.content.isNotEmpty()) {
                Spacer(modifier = Modifier.height(10.dp))
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp)
                        .animateContentSize()
                        .clickable {
                            if (hasOverflow || isExpanded) {
                                isExpanded = !isExpanded
                            }
                        }
                ) {
                    Text(
                        text = post.content,
                        color = MaterialTheme.colorScheme.onSurface,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Normal,
                        lineHeight = 24.sp,
                        letterSpacing = 0.15.sp,
                        maxLines = if (isExpanded) Int.MAX_VALUE else 3,
                        overflow = TextOverflow.Ellipsis,
                        onTextLayout = { textLayoutResult ->
                            if (!isExpanded && textLayoutResult.hasVisualOverflow) {
                                hasOverflow = true
                            }
                        }
                    )
                    if (hasOverflow || post.content.length > 80) {
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = if (isExpanded) tr("See less") else tr("See more"),
                            color = ColorTheme.primary,
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.5.sp,
                            modifier = Modifier
                                .clip(RoundedCornerShape(4.dp))
                                .clickable { isExpanded = !isExpanded }
                                .padding(vertical = 2.dp, horizontal = 2.dp)
                        )
                    }
                }
            }

            // Media Attachment (Intelligent Responsive Container with Clean Vertical Margin)
            if (post.mediaUrlsJson.isNotEmpty()) {
                Spacer(modifier = Modifier.height(12.dp))
                ResponsivePostMedia(
                    post = post,
                    onMediaClick = onImageClick
                )
            }

            // Interactions Row (Like, Comment, Share, and Pi/Gift)
            Spacer(modifier = Modifier.height(12.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    // Like Action
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onLikeClick() }
                            .padding(horizontal = 8.dp, vertical = 8.dp)
                            .testTag("post_like_${post.id}")
                    ) {
                        Icon(
                            imageVector = if (post.isLiked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                            contentDescription = tr("Like"),
                            tint = if (post.isLiked) ColorTheme.heart else ColorTheme.textSecondary,
                            modifier = Modifier.size(20.dp)
                        )
                        Text(
                            text = if (post.likesCount > 0) "${post.likesCount}" else tr("Like"),
                            color = if (post.isLiked) ColorTheme.heart else ColorTheme.textSecondary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }

                    // Comment Action
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onCommentClick() }
                            .padding(horizontal = 8.dp, vertical = 8.dp)
                            .testTag("post_comment_${post.id}")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.ChatBubbleOutline,
                            contentDescription = tr("Comment"),
                            tint = ColorTheme.textSecondary,
                            modifier = Modifier.size(19.dp)
                        )
                        Text(
                            text = if (post.commentsCount > 0) "${post.commentsCount}" else tr("Comment"),
                            color = ColorTheme.textSecondary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }

                    // Share Action
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onShareClick() }
                            .padding(horizontal = 8.dp, vertical = 8.dp)
                            .testTag("post_share_${post.id}")
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.Send,
                            contentDescription = tr("Share"),
                            tint = ColorTheme.textSecondary,
                            modifier = Modifier.size(19.dp)
                        )
                    }
                }
            }
        }
    }
}

private fun formatPostRelativeTime(timestamp: Long): String {
    val diff = System.currentTimeMillis() - timestamp
    val seconds = diff / 1000
    val minutes = seconds / 60
    val hours = minutes / 60
    val days = hours / 24
    return when {
        minutes < 1 -> "Just now"
        minutes < 60 -> "${minutes}m"
        hours < 24 -> "${hours}h"
        days < 7 -> "${days}d"
        else -> "${days / 7}w"
    }
}

@Composable
fun ProductCard(
    product: Product,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    onBuyNow: ((Product) -> Unit)? = null
) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .clickable { onClick() }
            .shadow(2.dp, RoundedCornerShape(16.dp), spotColor = Color.Black.copy(alpha = 0.08f))
            .testTag("product_card_${product.id}"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = ColorTheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border)
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            // Product Image with rounded 12dp corners & badges
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(8.dp)
                    .height(148.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .border(1.dp, ColorTheme.border, RoundedCornerShape(12.dp))
                    .background(ColorTheme.surfaceVariant)
            ) {
                val firstImg = remember(product.imageUrlsJson) {
                    com.example.util.Base64ImageHelper.parseMediaUrls(product.imageUrlsJson).firstOrNull() ?: ""
                }
                AsyncImage(
                    model = remember(firstImg) {
                        if (firstImg.isNotBlank()) {
                            com.example.util.Base64ImageHelper.resolveImageModel(firstImg, 800)
                        } else {
                            ""
                        }
                    },
                    contentDescription = product.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )

                // Category pill top-left
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = Color.Black.copy(alpha = 0.7f),
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(6.dp)
                ) {
                    Text(
                        text = product.category,
                        color = Color.White,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp)
                    )
                }

                // Stock indicator top-right
                if (product.stock <= 5) {
                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = if (product.stock <= 0) ColorTheme.error else ColorTheme.warning,
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(6.dp)
                    ) {
                        Text(
                            text = if (product.stock <= 0) tr("Sold Out") else tr("${product.stock} left"),
                            color = Color.White,
                            fontSize = 9.5.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }
                }
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 8.dp)
            ) {
                // Title (prominent and readable)
                Text(
                    text = product.title,
                    color = ColorTheme.textPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 14.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    lineHeight = 19.sp
                )

                Spacer(modifier = Modifier.height(6.dp))

                // Distinct Bold Pi Price Tag in brand purple/amber with Escrow Protected badge
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        Text(
                            text = "₦",
                            color = ColorTheme.accentGold,
                            fontWeight = FontWeight.Black,
                            fontSize = 17.sp
                        )
                        Text(
                            text = "%.2f".format(java.util.Locale.US, product.priceNgn),
                            color = ColorTheme.primary,
                            fontWeight = FontWeight.ExtraBold,
                            fontSize = 16.sp
                        )
                    }

                    // Escrow status pill
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(ColorTheme.successBg)
                            .padding(horizontal = 6.dp, vertical = 3.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Lock,
                            contentDescription = null,
                            tint = ColorTheme.successText,
                            modifier = Modifier.size(11.dp)
                        )
                        Text(
                            text = tr("Protected"),
                            color = ColorTheme.successText,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }

                Spacer(modifier = Modifier.height(6.dp))

                // Clear Seller / Brand Name with Verified Badge. A listing only stores the
                // seller's name as it was the day it was posted - look up their current name
                // instead, same live-refresh already used for the verified badge just below.
                val brandName = if (product.isPageShop) rememberAuthorName(product.pageId.orEmpty(), product.pageName ?: product.sellerName, true)
                    else rememberAuthorName(product.sellerId, product.sellerName)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(
                        imageVector = if (product.isPageShop) Icons.Default.Storefront else Icons.Default.Person,
                        contentDescription = null,
                        tint = ColorTheme.primary,
                        modifier = Modifier.size(14.dp)
                    )
                    Text(
                        text = brandName,
                        color = ColorTheme.textSecondary,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (rememberAuthorVerified(if (product.isPageShop) product.pageId.orEmpty() else product.sellerId, product.isPageShop)) Icon(
                        imageVector = Icons.Default.CheckCircle,
                        contentDescription = tr("Verified Seller"),
                        tint = ColorTheme.info,
                        modifier = Modifier.size(13.dp)
                    )
                }

                Spacer(modifier = Modifier.height(6.dp))

                // Rating Stars & Sold Row
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Star,
                            contentDescription = null,
                            tint = ColorTheme.accentGold,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = "%.1f".format(java.util.Locale.US, product.rating),
                            color = ColorTheme.textPrimary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Text(
                        text = tr("${product.soldCount} sold"),
                        color = ColorTheme.textMuted,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))

                // Buy Now Action Button directly linked to Escrow Payment Flow
                Button(
                    onClick = {
                        if (onBuyNow != null) {
                            onBuyNow(product)
                        } else {
                            onClick()
                        }
                    },
                    enabled = product.stock > 0,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = com.example.ui.theme.ColorTheme.primary,
                        contentColor = ColorTheme.onPrimary,
                        disabledContainerColor = ColorTheme.surfaceVariant,
                        disabledContentColor = ColorTheme.textMuted
                    ),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .textHeight(40.dp)
                        .testTag("btn_buy_now_${product.id}")
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center
                    ) {
                        Icon(
                            imageVector = if (product.stock > 0) Icons.Default.Lock else Icons.Default.Block,
                            contentDescription = null,
                            tint = if (product.stock > 0) ColorTheme.accentGoldLight else Color.Gray,
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(modifier = Modifier.width(5.dp))
                        Text(
                            text = if (product.stock > 0) tr("Buy Now") else tr("Sold Out"),
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp
                        )
                    }
                }
            }
        }
    }
}


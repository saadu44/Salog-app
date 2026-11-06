package com.example.ui.components

import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp

/**
 * Creates an animated linear gradient brush that sweeps across the target area
 * producing a smooth, high-fidelity shimmer loading effect.
 */
@Composable
fun rememberShimmerBrush(): Brush {
    val isDark = isSystemInDarkTheme()

    val shimmerColors = if (isDark) {
        listOf(
            Color(0xFF2A2B30),
            Color(0xFF3D3E45),
            Color(0xFF2A2B30)
        )
    } else {
        listOf(
            Color(0xFFE9ECF0),
            Color(0xFFF6F8FA),
            Color(0xFFE9ECF0)
        )
    }

    val transition = rememberInfiniteTransition(label = "shimmer_transition")
    val translateAnim by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1200f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1300, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "shimmer_translation"
    )

    return Brush.linearGradient(
        colors = shimmerColors,
        start = Offset(translateAnim - 400f, translateAnim - 400f),
        end = Offset(translateAnim, translateAnim)
    )
}

/**
 * A reusable basic placeholder block that applies the shimmer effect.
 */
@Composable
fun ShimmerBox(
    modifier: Modifier = Modifier,
    shape: Shape = RoundedCornerShape(8.dp),
    brush: Brush = rememberShimmerBrush()
) {
    Box(
        modifier = modifier
            .clip(shape)
            .background(brush)
    )
}

/**
 * A polished shimmer skeleton card mirroring the exact visual layout,
 * proportions, borders, and margins of the redesigned [PostCard].
 */
@Composable
fun PostCardShimmer(
    modifier: Modifier = Modifier,
    brush: Brush = rememberShimmerBrush()
) {
    val isDark = isSystemInDarkTheme()
    val cardBorderColor = if (isDark) MaterialTheme.colorScheme.outlineVariant else Color(0xFFE5E7EB)

    Card(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 7.dp)
            .shadow(
                elevation = 2.dp,
                shape = RoundedCornerShape(16.dp),
                spotColor = Color.Black.copy(alpha = 0.06f),
                ambientColor = Color.Black.copy(alpha = 0.04f)
            )
            .testTag("post_card_shimmer"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, cardBorderColor)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
        ) {
            // Header Row: Avatar + Author Info + Menu Dots Skeleton
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    // Avatar Skeleton
                    ShimmerBox(
                        modifier = Modifier.size(42.dp),
                        shape = CircleShape,
                        brush = brush
                    )

                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        // Author Name Pill
                        ShimmerBox(
                            modifier = Modifier
                                .width(130.dp)
                                .height(14.dp),
                            shape = RoundedCornerShape(4.dp),
                            brush = brush
                        )
                        // Handle Pill
                        ShimmerBox(
                            modifier = Modifier
                                .width(75.dp)
                                .height(10.dp),
                            shape = RoundedCornerShape(4.dp),
                            brush = brush
                        )
                    }
                }

                // Options Placeholder
                ShimmerBox(
                    modifier = Modifier.size(20.dp),
                    shape = CircleShape,
                    brush = brush
                )
            }

            // Post Text Lines Skeleton
            Spacer(modifier = Modifier.height(14.dp))
            ShimmerBox(
                modifier = Modifier
                    .fillMaxWidth(0.92f)
                    .height(12.dp),
                shape = RoundedCornerShape(4.dp),
                brush = brush
            )
            Spacer(modifier = Modifier.height(6.dp))
            ShimmerBox(
                modifier = Modifier
                    .fillMaxWidth(0.65f)
                    .height(12.dp),
                shape = RoundedCornerShape(4.dp),
                brush = brush
            )

            // Standardized Media Aspect Ratio Skeleton (16:10)
            Spacer(modifier = Modifier.height(12.dp))
            ShimmerBox(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(16f / 10f)
                    .border(0.5.dp, cardBorderColor, RoundedCornerShape(12.dp)),
                shape = RoundedCornerShape(12.dp),
                brush = brush
            )

            // Divider matching PostCard
            Spacer(modifier = Modifier.height(14.dp))
            HorizontalDivider(color = cardBorderColor, thickness = 0.8.dp)
            Spacer(modifier = Modifier.height(10.dp))

            // Action Buttons Row Skeleton (Like, Comment, Share, Pi Escrow)
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    // Like Button Skeleton
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        ShimmerBox(modifier = Modifier.size(18.dp), shape = CircleShape, brush = brush)
                        ShimmerBox(modifier = Modifier.width(22.dp).height(10.dp), brush = brush)
                    }

                    // Comment Button Skeleton
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        ShimmerBox(modifier = Modifier.size(18.dp), shape = CircleShape, brush = brush)
                        ShimmerBox(modifier = Modifier.width(18.dp).height(10.dp), brush = brush)
                    }

                    // Share Icon Skeleton
                    ShimmerBox(modifier = Modifier.size(18.dp), shape = CircleShape, brush = brush)
                }

                // Pi Escrow Tip Pill Skeleton
                ShimmerBox(
                    modifier = Modifier
                        .width(82.dp)
                        .height(26.dp),
                    shape = RoundedCornerShape(20.dp),
                    brush = brush
                )
            }
        }
    }
}


package com.example.ui.marketplace

import com.example.util.tr
import com.example.ui.components.textHeight
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.StarHalf
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.data.model.EscrowStatus
import com.example.data.model.Order
import com.example.data.model.OrderStatus
import com.example.data.model.Product
import com.example.data.repository.SalogRepository
import com.example.data.media.ImageUploader
import com.example.data.reviews.ProductReview
import com.example.data.reviews.ReviewService
import com.example.data.reviews.ReviewableOrder
import com.example.ui.components.FullscreenImageViewer
import com.example.ui.theme.ColorTheme
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

val StarColor = Color(0xFFF59E0B)
private val Brand = ColorTheme.brand

private fun ratingWord(r: Int) = when (r) {
    1 -> "Poor"; 2 -> "Fair"; 3 -> "Good"; 4 -> "Very good"; 5 -> "Excellent"; else -> "Tap a star"
}

/** Five-star row (full/half/empty). Not private: also used for the seller-level rating badge on ProfileScreen. */
@Composable
fun Stars(rating: Float, size: Int = 14) {
    Row {
        for (i in 1..5) {
            val full = rating >= i - 0.25f
            val half = !full && rating >= i - 0.75f
            Icon(
                imageVector = if (full) Icons.Default.Star else if (half) Icons.AutoMirrored.Filled.StarHalf else Icons.Default.StarBorder,
                contentDescription = null,
                tint = if (full || half) StarColor else ColorTheme.border,
                modifier = Modifier.size(size.dp)
            )
        }
    }
}

/** "Ratings & reviews" block of the product page. Only real buyers (delivery confirmed) can add to it. */
@Composable
fun ProductReviewsSection(
    product: Product,
    repository: SalogRepository,
    myUid: String,
    // Whether the signed-in person can manage THIS product's reviews - the strict owner, or (when
    // sold through a Page) that Page's own ADMIN/EDITOR team, same people who can already list and
    // edit it (SellerDashboardScreen). Not just "is this literally the owner".
    canManageReviews: Boolean
) {
    val reviews by remember(product.id) { ReviewService.reviewsFlow(product.id) }.collectAsState(initial = emptyList())
    var reviewable by remember { mutableStateOf<List<ReviewableOrder>>(emptyList()) }
    var refresh by remember { mutableIntStateOf(0) }
    var writing by remember { mutableStateOf<ReviewableOrder?>(null) }
    var viewerUrl by remember { mutableStateOf<String?>(null) }
    var replying by remember { mutableStateOf<ProductReview?>(null) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(product.id, myUid, refresh) {
        reviewable = if (canManageReviews || myUid.isBlank()) emptyList() else ReviewService.reviewableOrders(product.id, myUid)
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        Text(tr("Ratings & reviews"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
        Spacer(Modifier.height(10.dp))

        if (reviews.isEmpty()) {
            Surface(shape = RoundedCornerShape(14.dp), color = ColorTheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Default.StarBorder, null, tint = ColorTheme.textSecondary, modifier = Modifier.size(28.dp))
                    Spacer(Modifier.height(6.dp))
                    Text(tr("No reviews yet"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    Text(
                        tr("Only people who bought and received this item can review it."),
                        color = ColorTheme.textSecondary, fontSize = 12.sp, lineHeight = 17.sp
                    )
                }
            }
        } else {
            val avg = if (product.reviewsCount > 0) product.rating else reviews.map { it.rating }.average().toFloat()
            val total = if (product.reviewsCount > 0) product.reviewsCount else reviews.size
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(18.dp)) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("%.1f".format(Locale.US, avg), color = ColorTheme.textPrimary, fontWeight = FontWeight.Black, fontSize = 36.sp)
                    Stars(avg, 15)
                    Text(tr(if (total == 1) "1 review" else "$total reviews"), color = ColorTheme.textSecondary, fontSize = 11.5.sp)
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    for (star in 5 downTo 1) {
                        val n = reviews.count { it.rating == star }
                        val frac = if (reviews.isEmpty()) 0f else n.toFloat() / reviews.size
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("$star", color = ColorTheme.textSecondary, fontSize = 11.sp, modifier = Modifier.width(10.dp))
                            LinearProgressIndicator(
                                progress = { frac },
                                modifier = Modifier.weight(1f).height(6.dp).clip(RoundedCornerShape(3.dp)),
                                color = StarColor, trackColor = ColorTheme.surfaceVariant
                            )
                            Text("$n", color = ColorTheme.textSecondary, fontSize = 11.sp, modifier = Modifier.width(22.dp))
                        }
                    }
                }
            }
        }

        // Invitation: only shown to a buyer who received the item and has not reviewed it yet
        reviewable.firstOrNull()?.let { ord ->
            Spacer(Modifier.height(12.dp))
            Surface(
                shape = RoundedCornerShape(14.dp), color = Brand.copy(alpha = 0.07f),
                border = BorderStroke(1.dp, Brand.copy(alpha = 0.25f)), modifier = Modifier.fillMaxWidth()
            ) {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f)) {
                        Text(tr("You received this item"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                        Text(tr("Tell other buyers what you think."), color = ColorTheme.textSecondary, fontSize = 12.sp)
                    }
                    Button(
                        onClick = { writing = ord },
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Brand, contentColor = Color.White),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)
                    ) { Text(tr("Write a review"), fontWeight = FontWeight.Bold, fontSize = 12.5.sp) }
                }
            }
        }

        reviews.forEach { r ->
            Spacer(Modifier.height(14.dp))
            HorizontalDivider(color = ColorTheme.border)
            Spacer(Modifier.height(12.dp))
            ReviewItem(
                r = r,
                canReply = canManageReviews,
                pageName = product.pageName.takeIf { product.isPageShop },
                // Live lookup either way now - keyed by the Page's own id for a Page shop (so its
                // reply photo stays current the same way its name/badge already do), or by the
                // seller's id for a personal reply.
                pageAvatar = if (product.isPageShop) com.example.ui.components.rememberAuthorAvatar(product.pageId.orEmpty(), product.sellerAvatar, true)
                    else com.example.ui.components.rememberAuthorAvatar(product.sellerId, product.sellerAvatar),
                onImage = { viewerUrl = it },
                onReply = { replying = r }
            )
        }
    }

    writing?.let { ord ->
        WriteReviewDialog(
            order = ord, repository = repository,
            onDismiss = { writing = null },
            onDone = { writing = null; refresh++ }
        )
    }
    viewerUrl?.let { FullscreenImageViewer(imageUrl = it, onDismiss = { viewerUrl = null }) }
    replying?.let { r ->
        var text by remember(r.orderId) { mutableStateOf(r.sellerReply) }
        var busy by remember { mutableStateOf(false) }
        var err by remember { mutableStateOf<String?>(null) }
        val replyToBuyerNameLive = com.example.ui.components.rememberAuthorName(r.buyerId, r.buyerName)
        AlertDialog(
            onDismissRequest = { if (!busy) replying = null },
            title = { Text(tr("Reply to $replyToBuyerNameLive")) },
            text = {
                Column {
                    OutlinedTextField(
                        value = text, onValueChange = { if (it.length <= 500) text = it },
                        placeholder = { Text(tr("Write a polite public reply")) }, minLines = 3, maxLines = 6,
                        modifier = Modifier.fillMaxWidth()
                    )
                    err?.let { Text(it, color = ColorTheme.error, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp)) }
                }
            },
            confirmButton = {
                Button(
                    enabled = !busy && text.isNotBlank(),
                    onClick = {
                        busy = true; err = null
                        scope.launch {
                            val e = ReviewService.reply(repository, product.id, r.orderId, text.trim())
                            busy = false
                            if (e == null) replying = null else err = e
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Brand)
                ) { Text(if (busy) tr("Saving…") else tr("Post reply")) }
            },
            dismissButton = { TextButton(enabled = !busy, onClick = { replying = null }) { Text(tr("Cancel")) } }
        )
    }
}

@Composable
private fun ReviewItem(r: ProductReview, canReply: Boolean, pageName: String?, pageAvatar: String, onImage: (String) -> Unit, onReply: () -> Unit) {
    // A review is a persisted record people keep reading, same as a comment thread - the
    // reviewer's own name/photo was still the stale, review-time snapshot (the seller's reply
    // avatar just above this in the caller already gets the live-lookup treatment).
    val buyerNameLive = com.example.ui.components.rememberAuthorName(r.buyerId, r.buyerName)
    val buyerAvatarLive = com.example.ui.components.rememberAuthorAvatar(r.buyerId, r.buyerAvatar)
    Column(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                Modifier.size(36.dp).clip(CircleShape).background(Brand.copy(alpha = 0.12f)),
                contentAlignment = Alignment.Center
            ) {
                if (buyerAvatarLive.isNotBlank()) {
                    AsyncImage(model = buyerAvatarLive, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                } else {
                    Text(buyerNameLive.trim().take(1).uppercase().ifBlank { "?" }, color = Brand, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                }
            }
            Column(Modifier.weight(1f)) {
                Text(buyerNameLive, color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Stars(r.rating.toFloat(), 12)
                    Text(
                        SimpleDateFormat("d MMM yyyy", com.example.util.appLocale()).format(Date(r.createdAt)),
                        color = ColorTheme.textSecondary, fontSize = 11.sp
                    )
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            Icon(Icons.Default.Verified, null, tint = Color(0xFF16A34A), modifier = Modifier.size(13.dp))
            Text(tr("Verified purchase"), color = Color(0xFF16A34A), fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
        }
        if (r.text.isNotBlank()) {
            Spacer(Modifier.height(6.dp))
            Text(r.text, color = ColorTheme.textPrimary, fontSize = 14.sp, lineHeight = 21.sp)
        }
        if (r.imageUrls.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(r.imageUrls) { u ->
                    AsyncImage(
                        model = u, contentDescription = tr("Review photo"), contentScale = ContentScale.Crop,
                        modifier = Modifier.size(84.dp).clip(RoundedCornerShape(10.dp)).clickable { onImage(u) }
                    )
                }
            }
        }
        if (r.sellerReply.isNotBlank()) {
            Spacer(Modifier.height(8.dp))
            Surface(shape = RoundedCornerShape(10.dp), color = ColorTheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(10.dp)) {
                    if (!pageName.isNullOrBlank()) {
                        com.example.ui.components.PageAttributionTag(pageName = pageName, pageAvatar = pageAvatar)
                        Spacer(Modifier.height(3.dp))
                    } else {
                        Text(tr("Reply from the seller"), color = ColorTheme.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Spacer(Modifier.height(2.dp))
                    Text(r.sellerReply, color = ColorTheme.textPrimary, fontSize = 13.sp, lineHeight = 19.sp)
                }
            }
        }
        if (canReply) {
            TextButton(onClick = onReply, contentPadding = PaddingValues(horizontal = 0.dp)) {
                Text(if (r.sellerReply.isBlank()) tr("Reply") else tr("Edit reply"), color = Brand, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
            }
        }
    }
}

@Composable
fun WriteReviewDialog(order: ReviewableOrder, repository: SalogRepository, onDismiss: () -> Unit, onDone: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var rating by remember { mutableIntStateOf(0) }
    var text by remember { mutableStateOf("") }
    var photos by remember { mutableStateOf<List<Uri>>(emptyList()) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        photos = (photos + uris).distinct().take(3)
    }

    Dialog(onDismissRequest = { if (!busy) onDismiss() }, properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) {
        Surface(
            shape = RoundedCornerShape(20.dp), color = ColorTheme.surface,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).imePadding()
        ) {
            // No scroll here before meant the stars + rating label + notes field + photo picker +
            // Submit button could overflow the screen with no way to reach the button - worse once
            // the keyboard is up for the notes field (same shape as the Raise a Dispute bug).
            Column(Modifier.verticalScroll(rememberScrollState()).padding(18.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(tr("Rate your purchase"), fontWeight = FontWeight.Bold, fontSize = 17.sp, color = ColorTheme.textPrimary)
                        if (order.productTitle.isNotBlank())
                            Text(order.productTitle, color = ColorTheme.textSecondary, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    IconButton(onClick = onDismiss, enabled = !busy) { Icon(Icons.Default.Close, "Close", tint = ColorTheme.textSecondary) }
                }
                Spacer(Modifier.height(10.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                    for (i in 1..5) {
                        Icon(
                            imageVector = if (i <= rating) Icons.Default.Star else Icons.Default.StarBorder,
                            contentDescription = tr("$i stars"),
                            tint = if (i <= rating) StarColor else ColorTheme.textSecondary.copy(alpha = 0.5f),
                            modifier = Modifier.size(44.dp).clip(CircleShape).clickable(enabled = !busy) { rating = i }.padding(4.dp)
                        )
                    }
                }
                Text(
                    tr(ratingWord(rating)), color = if (rating > 0) ColorTheme.textPrimary else ColorTheme.textSecondary,
                    fontWeight = FontWeight.SemiBold, fontSize = 13.sp, modifier = Modifier.fillMaxWidth(),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center
                )
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = text, onValueChange = { if (it.length <= 1000) text = it }, enabled = !busy,
                    placeholder = { Text(tr("What did you like or dislike? (optional)")) },
                    minLines = 3, maxLines = 5, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)
                )
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    photos.forEach { u ->
                        Box(Modifier.size(64.dp)) {
                            AsyncImage(model = u, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp)))
                            if (!busy) Box(
                                Modifier.align(Alignment.TopEnd).size(20.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.65f)).clickable { photos = photos - u },
                                contentAlignment = Alignment.Center
                            ) { Icon(Icons.Default.Close, "Remove", tint = Color.White, modifier = Modifier.size(13.dp)) }
                        }
                    }
                    if (photos.size < 3) {
                        Box(
                            Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)).border(1.dp, ColorTheme.border, RoundedCornerShape(10.dp))
                                .clickable(enabled = !busy) { picker.launch("image/*") },
                            contentAlignment = Alignment.Center
                        ) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Icon(Icons.Default.AddPhotoAlternate, null, tint = Brand, modifier = Modifier.size(22.dp))
                                Text(tr("Photo"), color = Brand, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
                error?.let { Text(it, color = ColorTheme.error, fontSize = 12.5.sp, modifier = Modifier.padding(top = 8.dp)) }
                Spacer(Modifier.height(14.dp))
                Button(
                    enabled = rating > 0 && !busy,
                    onClick = {
                        busy = true; error = null
                        scope.launch {
                            try {
                                val urls = mutableListOf<String>()
                                photos.forEachIndexed { i, u ->
                                    status = "Uploading photo ${i + 1} of ${photos.size}…"
                                    urls += ImageUploader.upload(context, repository, u) { }
                                }
                                status = "Saving…"
                                val e = ReviewService.submit(repository, order.orderId, rating, text.trim(), urls, order.productId)
                                if (e == null) onDone() else error = e
                            } catch (c: kotlinx.coroutines.CancellationException) {
                                throw c
                            } catch (t: Throwable) {
                                error = t.message?.takeIf { it.isNotBlank() } ?: "Could not send your review. Try again."
                            } finally { busy = false }
                        }
                    },
                    modifier = Modifier.fillMaxWidth().textHeight(48.dp), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Brand, contentColor = Color.White)
                ) {
                    if (busy) {
                        CircularProgressIndicator(Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                        Text(status.ifBlank { "Please wait…" }, fontWeight = FontWeight.Bold)
                    } else Text(tr("Submit review"), fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

/** Shown on a received (COMPLETED) order of the buyer: lets them rate it once. */
@Composable
fun RateOrderButton(order: Order, repository: SalogRepository) {
    if (order.status != OrderStatus.COMPLETED || order.escrowStatus != EscrowStatus.RELEASED) return
    var reviewed by remember(order.id) { mutableStateOf<Boolean?>(null) }
    var open by remember { mutableStateOf(false) }
    LaunchedEffect(order.id) { reviewed = ReviewService.hasReview(order.productId, order.id) }
    when (reviewed) {
        false -> OutlinedButton(
            onClick = { open = true }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp),
            border = BorderStroke(1.dp, Brand), colors = ButtonDefaults.outlinedButtonColors(contentColor = Brand)
        ) {
            Icon(Icons.Default.Star, null, tint = StarColor, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text(tr("Rate & review this item"), fontWeight = FontWeight.Bold)
        }
        true -> Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.CheckCircle, null, tint = Color(0xFF16A34A), modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(6.dp))
            Text(tr("You reviewed this item"), color = ColorTheme.textSecondary, fontSize = 12.5.sp)
        }
        null -> Unit
    }
    if (open) {
        WriteReviewDialog(
            ReviewableOrder(order.id, order.productId, order.productTitle, order.productImage), repository,
            onDismiss = { open = false }, onDone = { open = false; reviewed = true }
        )
    }
}

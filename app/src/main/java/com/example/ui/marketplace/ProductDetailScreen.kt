package com.example.ui.marketplace

import com.example.util.tr
import com.example.util.trIn
import com.example.ui.components.textHeight
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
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
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.example.data.model.Product
import com.example.data.pages.PageService
import com.example.data.repository.SalogRepository
import com.example.ui.components.FullscreenGalleryDialog
import com.example.ui.components.GlowingButton
import com.example.ui.components.optimizeDisplayUrl
import com.example.ui.theme.*
import com.example.util.OwnershipUtils
import kotlinx.coroutines.launch

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun ProductDetailScreen(
    productId: String,
    repository: SalogRepository,
    onBack: () -> Unit,
    onVisitShop: (isPage: Boolean, id: String) -> Unit,
    onOrderSuccess: (orderId: String) -> Unit,
    onNavigateToChat: (conversationId: String) -> Unit = {},
    onOpenProduct: (productId: String) -> Unit = {}
) {
    BackHandler { onBack() }

    val context = androidx.compose.ui.platform.LocalContext.current
    val coroutineScope = rememberCoroutineScope()
    val product by repository.getProductById(productId).collectAsState(initial = null)
    // Looking at a product for a few seconds tells us what the buyer is shopping for
    LaunchedEffect(product?.id) {
        val p = product ?: return@LaunchedEffect
        kotlinx.coroutines.delay(3_000L)
        repository.trackProductView(p)
    }
    val currentUser by repository.currentUser.collectAsState(initial = null)
    val homeConfig by repository.homeConfig.collectAsState()

    var selectedQuantity by remember { mutableStateOf(1) }
    var selectedImageIndex by remember { mutableStateOf(0) }
    var showProductVideo by remember { mutableStateOf(false) }
    var showGallery by remember { mutableStateOf(false) }
    var showCheckoutSheet by remember { mutableStateOf(false) }
    var showEditDialog by remember { mutableStateOf(false) }
    var showDeleteConfirmDialog by remember { mutableStateOf(false) }
    var showOptionsMenu by remember { mutableStateOf(false) }
    var actionNotification by remember { mutableStateOf<String?>(null) }

    // The listing as it is NOW, read once on opening: the phone keeps only the newest few hundred
    // live, so one opened from a notification, a link or the Saved list may not be held at all (it
    // used to say "no longer available" after 8 seconds though it was there), or held with an old
    // price. false = it really is gone. (One read per product opened.)
    var gone by remember(productId) { mutableStateOf(false) }
    LaunchedEffect(productId) { if (repository.refreshProduct(productId) == false) gone = true }
    var waitedForProduct by remember { mutableStateOf(false) }
    LaunchedEffect(productId) { kotlinx.coroutines.delay(8_000L); waitedForProduct = true }
    if (product == null && (waitedForProduct || gone)) {
        Column(
            modifier = Modifier.fillMaxSize().background(SalogBackground).padding(32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Text(tr("This product is no longer available."), fontWeight = FontWeight.Bold, fontSize = 16.sp)
            Spacer(Modifier.height(12.dp))
            Button(onClick = onBack) { Text(tr("Go back")) }
        }
        return
    }
    if (product == null) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(SalogBackground),
            contentAlignment = Alignment.Center
        ) {
            CircularProgressIndicator(color = SalogPurplePrimary)
        }
        return
    }

    val prod = product!!
    // Size/Color/etc: null for a plain product (nothing to choose). One value per attribute must be
    // picked (chosenVariant) before selectedVariantKey is non-null and buying is allowed - keyed to
    // prod.id so switching to a different product (e.g. via Similar Products) never leaves a stale
    // choice from the last one looking selected here.
    val productVariants = remember(prod.variantsJson) { com.example.data.model.parseProductVariants(prod.variantsJson) }
    var chosenVariant by remember(prod.id) { mutableStateOf<Map<String, String>>(emptyMap()) }
    val selectedVariantKey = remember(productVariants, chosenVariant) {
        productVariants?.let { v -> if (v.attrs.all { chosenVariant.containsKey(it.name) }) v.keyFor(chosenVariant) else null }
    }
    // How many of what's actually selected are available: the chosen combination's own count, 0 while
    // the buyer hasn't finished choosing yet, or (no variants at all) the product's plain stock.
    val availableStock = when {
        productVariants == null -> prod.stock
        selectedVariantKey == null -> 0
        else -> productVariants.stock[selectedVariantKey] ?: 0
    }
    // How many one order may hold: what is in stock, and never more than 100 - the server refuses more
    // (POST /api/orders/initialize), so the picker stops there instead of leading to a checkout that fails.
    val mostInOneOrder = availableStock.coerceAtMost(100)
    LaunchedEffect(mostInOneOrder) { if (selectedQuantity > mostInOneOrder) selectedQuantity = mostInOneOrder.coerceAtLeast(1) }
    // The price the seller agreed to in chat for this buyer (the server decides; one item only)
    var agreedPrice by remember(prod.id) { mutableStateOf<Double?>(null) }
    LaunchedEffect(prod.id) {
        val r = try { repository.callRenderBackend("/api/deals/agreed-price?productId=" + java.net.URLEncoder.encode(prod.id, "UTF-8"), method = "GET").getOrNull() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { null }
        agreedPrice = if (r != null && r.optBoolean("agreed", false)) r.optDouble("unitPriceNgn").takeIf { !it.isNaN() && it > 0.0 && it <= prod.priceNgn } else null
    }
    
    // May buyers see this listing now (its seller banned or not allowed to sell, waiting for the
    // admin, turned down)? The server's marketplace list knows; the phone's copy of the listing does
    // not. "hidden" = say it is not available instead of offering what checkout would refuse.
    // null (could not ask, or the server does not know it): the page as before.
    val listingState by produceState<String?>(null, prod.id) { value = repository.listingStatus(prod.id) }

    // Strict ownership verification through OwnershipUtils
    val isSeller = remember(prod.sellerId, currentUser) {
        OwnershipUtils.isProductOwner(prod, currentUser)
    }
    val currentUid = remember(currentUser) {
        OwnershipUtils.resolveCurrentUid(currentUser)
    }
    // This product's exact role for the current person on its Page ("OWNER"/"ADMIN"/"EDITOR"/""),
    // when it's a Page listing at all - isSeller alone only matches the literal sellerId, which for
    // a Page listing is always the page's OWNER (see ProductUploadDialog), never an admin or editor
    // who actually lists/manages for it. This was the exact same bug MarketplaceScreen's old "isMine"
    // check had, so every isSeller-based gate below is reviewed against the right tier, not just this one.
    val myPageRole by produceState("", prod.pageId, currentUid) {
        value = if (prod.pageId.isNullOrBlank() || currentUid.isBlank()) "" else PageService.roleOf(prod.pageId, currentUid)
    }
    // Edit/delete/"Seller Mode"/stock toggle below - owner or admin, the same tier Seller Dashboard
    // already trusts to manage a Page's listings (and the only tier firestore.rules' isPageOwnerOrAdmin
    // allows to write a Page's product at all) - widened from isSeller so a page's admin, not only its
    // owner, gets the management controls they're actually authorized to use.
    val canManageListing = isSeller || PageService.canManageBusiness(myPageRole)
    // Reviews, "chat with seller", and "can't buy your own page's product" below - the WIDEST tier
    // (owner, admin, or a plain editor too), matching the self-purchase block the checkout server
    // enforces for the whole team either way (so this is UI-consistency, not the real security line).
    val isOnPageTeam = isSeller || PageService.isOnTeamRole(myPageRole)

    val images = remember(prod.imageUrlsJson) {
        com.example.util.Base64ImageHelper.parseMediaUrls(prod.imageUrlsJson)
            .ifEmpty { listOf("") }
    }

    // A listing only ever stores the seller's name/photo as they were on the day it was posted
    // (see AuthorAvatarCache's own doc comment - "a post stores the author's picture only as it
    // was on the day it was written"). This screen already does the live lookup for the verified
    // badge just below (rememberAuthorVerified) - now the name and photo get the same treatment,
    // keyed by the Page's own id for a Page shop (same as the verified badge) so a seller OR a
    // Page that later changes its photo/name shows the new one here too.
    val brandName = if (prod.isPageShop) com.example.ui.components.rememberAuthorName(prod.pageId.orEmpty(), prod.pageName ?: prod.sellerName, true)
        else com.example.ui.components.rememberAuthorName(prod.sellerId, prod.sellerName)
    val brandAvatar = if (prod.isPageShop) com.example.ui.components.rememberAuthorAvatar(prod.pageId.orEmpty(), prod.sellerAvatar, true)
        else com.example.ui.components.rememberAuthorAvatar(prod.sellerId, prod.sellerAvatar)

    Box(modifier = Modifier.fillMaxSize().background(ColorTheme.backgroundSubtle)) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = 150.dp)
        ) {
            // Header Image Gallery with Floating Circular Back Button & Carousel Dots
            item {
                Column(modifier = Modifier.fillMaxWidth()) {
                    // The seller can add several photos - this is what lets a buyer actually get to
                    // all of them: swiping the big photo itself moves between them (not just the
                    // small dots/thumbnails below), and the two stay in sync in both directions.
                    val pagerState = rememberPagerState(initialPage = selectedImageIndex.coerceIn(0, images.lastIndex)) { images.size }
                    LaunchedEffect(pagerState.currentPage) { selectedImageIndex = pagerState.currentPage }
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(310.dp)
                    ) {
                        HorizontalPager(state = pagerState, modifier = Modifier.fillMaxSize()) { page ->
                            AsyncImage(
                                model = com.example.util.Base64ImageHelper.resolveImageModel(images[page], 1080),
                                contentDescription = prod.title,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clickable { showGallery = true }
                            )
                        }

                        // The seller's video of the item: a clear play button + label so buyers can watch it before buying
                        if (prod.videoUrl.isNotBlank()) {
                            Surface(
                                shape = CircleShape,
                                color = Color.Black.copy(alpha = 0.55f),
                                border = androidx.compose.foundation.BorderStroke(2.dp, Color.White),
                                modifier = Modifier.align(Alignment.Center).size(62.dp).clickable { showProductVideo = true }
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(Icons.Default.PlayArrow, contentDescription = tr("Watch video"), tint = Color.White, modifier = Modifier.size(36.dp))
                                }
                            }
                            Surface(
                                shape = RoundedCornerShape(topEnd = 14.dp),
                                color = Color.Black.copy(alpha = 0.65f),
                                modifier = Modifier.align(Alignment.BottomStart).clickable { showProductVideo = true }
                            ) {
                                Text(tr("▶  Watch video"), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp))
                            }
                        }

                        // Subtle dark gradient vignette at the top for clean contrast
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(80.dp)
                                .background(
                                    Brush.verticalGradient(
                                        listOf(Color.Black.copy(alpha = 0.35f), Color.Transparent)
                                    )
                                )
                        )

                        // Floating Top Bar with Back Button & Seller Mode Badge
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .statusBarsPadding()
                                .padding(top = 8.dp, start = 12.dp, end = 12.dp)
                                .align(Alignment.TopCenter),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(42.dp)
                                    .shadow(6.dp, CircleShape, spotColor = Color.Black.copy(alpha = 0.25f))
                                    .clip(CircleShape)
                                    .background(Color.White.copy(alpha = 0.92f))
                                    .clickable { onBack() }
                                    .testTag("product_detail_back_button"),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                    contentDescription = tr("Back"),
                                    tint = Color(0xFF1E1B4B),
                                    modifier = Modifier.size(20.dp)
                                )
                            }

                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                if (canManageListing) {
                                    Surface(
                                        shape = RoundedCornerShape(20.dp),
                                        color = SalogPurplePrimary,
                                        shadowElevation = 6.dp
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.VerifiedUser,
                                                contentDescription = null,
                                                tint = Color.White,
                                                modifier = Modifier.size(15.dp)
                                            )
                                            Spacer(modifier = Modifier.width(5.dp))
                                            Text(
                                                text = tr("Seller Mode"),
                                                color = Color.White,
                                                fontWeight = FontWeight.Bold,
                                                fontSize = 12.sp
                                            )
                                        }
                                    }

                                    Box(
                                        modifier = Modifier
                                            .size(38.dp)
                                            .shadow(4.dp, CircleShape)
                                            .clip(CircleShape)
                                            .background(Color.White)
                                            .clickable { showEditDialog = true }
                                            .testTag("btn_edit_product_top"),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Icon(imageVector = Icons.Default.Edit, contentDescription = tr("Edit Listing"), tint = SalogPurplePrimary, modifier = Modifier.size(18.dp))
                                    }

                                    Box(
                                        modifier = Modifier
                                            .size(38.dp)
                                            .shadow(4.dp, CircleShape)
                                            .clip(CircleShape)
                                            .background(Color.White)
                                            .clickable { showDeleteConfirmDialog = true }
                                            .testTag("btn_delete_product_top"),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Icon(imageVector = Icons.Default.DeleteOutline, contentDescription = tr("Delete Listing"), tint = SalogRed, modifier = Modifier.size(18.dp))
                                    }
                                }

                                // Overflow Menu (MoreVert) for all users with strict seller checks
                                Box {
                                    Box(
                                        modifier = Modifier
                                            .size(38.dp)
                                            .shadow(4.dp, CircleShape)
                                            .clip(CircleShape)
                                            .background(Color.White)
                                            .clickable { showOptionsMenu = true }
                                            .testTag("btn_product_options_menu"),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Icon(
                                            imageVector = Icons.Default.MoreVert,
                                            contentDescription = tr("Product Options"),
                                            tint = Color(0xFF1E1B4B),
                                            modifier = Modifier.size(20.dp)
                                        )
                                    }

                                    DropdownMenu(
                                        expanded = showOptionsMenu,
                                        onDismissRequest = { showOptionsMenu = false }
                                    ) {
                                        if (canManageListing) {
                                            DropdownMenuItem(
                                                text = { Text(tr("Edit Product")) },
                                                leadingIcon = {
                                                    Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(18.dp))
                                                },
                                                onClick = {
                                                    showOptionsMenu = false
                                                    showEditDialog = true
                                                }
                                            )
                                            DropdownMenuItem(
                                                text = { Text(if (prod.isActive) tr("Deactivate Listing") else tr("Reactivate Listing")) },
                                                leadingIcon = {
                                                    Icon(if (prod.isActive) Icons.Default.VisibilityOff else Icons.Default.Visibility, contentDescription = null, modifier = Modifier.size(18.dp))
                                                },
                                                onClick = {
                                                    showOptionsMenu = false
                                                    val makingActive = !prod.isActive
                                                    coroutineScope.launch {
                                                        val success = repository.updateProduct(prod.copy(isActive = makingActive))
                                                        actionNotification = if (success) {
                                                            if (makingActive) "Listing reactivated. Buyers can find and buy it again."
                                                            else "Listing deactivated. Buyers can't find or buy it until you turn it back on."
                                                        } else {
                                                            "Could not update the product. " + repository.lastActionError.ifBlank { "Check your connection and that you own this listing, then try again." }
                                                        }
                                                    }
                                                }
                                            )
                                            DropdownMenuItem(
                                                text = { Text(tr("Delete Product"), color = MaterialTheme.colorScheme.error) },
                                                leadingIcon = {
                                                    Icon(Icons.Default.DeleteOutline, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp))
                                                },
                                                onClick = {
                                                    showOptionsMenu = false
                                                    showDeleteConfirmDialog = true
                                                }
                                            )
                                        } else {
                                            DropdownMenuItem(
                                                text = { Text(tr("Share Listing")) },
                                                leadingIcon = {
                                                    Icon(Icons.Default.Share, contentDescription = null, modifier = Modifier.size(18.dp))
                                                },
                                                onClick = {
                                                    showOptionsMenu = false
                                                    try {
                                                        val link = "${com.example.data.network.BackendConfig.BASE_URL}/p/${prod.id}"
                                                        val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                                                            type = "text/plain"
                                                            putExtra(android.content.Intent.EXTRA_TEXT, tr("${prod.title} - ${com.example.util.CurrencyUtils.formatNgn(prod.priceNgn)} on Salog") + "\n$link")
                                                        }
                                                        context.startActivity(android.content.Intent.createChooser(send, tr("Share listing")).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
                                                    } catch (_: Throwable) { actionNotification = "Could not open sharing." }
                                                }
                                            )
                                            if (!isOnPageTeam) {
                                                // Nobody on this page's own team (owner, admin, or editor) can report
                                                // their own team's listing - matches isOnPageTeam's other uses.
                                                DropdownMenuItem(
                                                    text = { Text(tr("Report Listing")) },
                                                    leadingIcon = {
                                                        Icon(Icons.Default.Flag, contentDescription = null, modifier = Modifier.size(18.dp))
                                                    },
                                                    onClick = {
                                                        showOptionsMenu = false
                                                        coroutineScope.launch {
                                                            val ok = try { repository.reportProduct(prod) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { false }
                                                            actionNotification = if (ok) "Listing reported for review. Thank you." else "Could not send the report. Please try again."
                                                        }
                                                    }
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Image count badge on bottom-right of preview
                        if (images.size > 1) {
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = Color.White.copy(alpha = 0.90f),
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .padding(12.dp)
                            ) {
                                Text(
                                    text = "${selectedImageIndex + 1} / ${images.size}",
                                    color = com.example.ui.theme.ColorTheme.textPrimary,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                                )
                            }
                        }
                    }

                    // Carousel Dots Indicator below the main preview
                    if (images.size > 1) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            images.indices.forEach { idx ->
                                val isSelected = selectedImageIndex == idx
                                Box(
                                    modifier = Modifier
                                        .padding(horizontal = 3.dp)
                                        .height(6.dp)
                                        .width(if (isSelected) 22.dp else 6.dp)
                                        .clip(CircleShape)
                                        .background(if (isSelected) com.example.ui.theme.ColorTheme.primary else com.example.ui.theme.ColorTheme.onPrimary.copy(alpha = 0.35f))
                                        .clickable { coroutineScope.launch { pagerState.animateScrollToPage(idx) } }
                                )
                            }
                        }

                        // Thumbnail strip
                        Spacer(modifier = Modifier.height(8.dp))
                        LazyRow(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(images.indices.toList()) { idx ->
                                val isSelected = selectedImageIndex == idx
                                Box(
                                    modifier = Modifier
                                        .size(48.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                        .border(
                                            2.dp,
                                            if (isSelected) SalogPurplePrimary else Color.Transparent,
                                            RoundedCornerShape(10.dp)
                                        )
                                        .clickable { coroutineScope.launch { pagerState.animateScrollToPage(idx) } }
                                ) {
                                    AsyncImage(
                                        model = com.example.util.Base64ImageHelper.resolveImageModel(images[idx], 200),
                                        contentDescription = null,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.fillMaxSize()
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Main Product Details
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp)
                ) {
                    // Category & Rating
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = ColorTheme.primaryTint,
                            border = androidx.compose.foundation.BorderStroke(1.dp,ColorTheme.primary.copy(alpha = 0.3f))
) {
Text(
text = trIn("category", prod.category),
color = ColorTheme.onPrimaryContainer,
fontSize = 12.sp,
fontWeight = FontWeight.Bold,
modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
)
}
Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
if (prod.reviewsCount > 0) {
Icon(imageVector = Icons.Default.Star, contentDescription = null, tint = Color(0xFFF59E0B), modifier = Modifier.size(16.dp))
Text(text = "%.1f".format(java.util.Locale.US, prod.rating), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
Text(text = tr("(${prod.reviewsCount}) • ${prod.soldCount} sold"), color = ColorTheme.textSecondary, fontSize = 12.sp)
} else {
Text(text = if (prod.soldCount > 0) tr("${prod.soldCount} sold • No reviews yet") else tr("No reviews yet"), color = ColorTheme.textSecondary, fontSize = 12.sp)
}
}
}
Spacer(modifier = Modifier.height(10.dp))
// Title
Text(
text = prod.title,
color = ColorTheme.textPrimary,
fontWeight = FontWeight.Bold,
fontSize = 20.sp,
lineHeight = 26.sp
)
Spacer(modifier = Modifier.height(14.dp))
// Price & Stock Row
Card(
modifier = Modifier.fillMaxWidth(),
shape = RoundedCornerShape(16.dp),
colors = CardDefaults.cardColors(containerColor = ColorTheme.surface)) {
Row(
modifier = Modifier
.fillMaxWidth()
.padding(16.dp),
verticalAlignment = Alignment.CenterVertically,
horizontalArrangement = Arrangement.SpaceBetween
) {
Column {
Text(text = tr("Price"), color = ColorTheme.textSecondary, fontSize = 12.sp)
Spacer(modifier = Modifier.height(4.dp))
// the same way of writing a price as everywhere else in the app (₦185,000 - kobo only when there are some)
Text(text = com.example.util.CurrencyUtils.formatNgn(agreedPrice ?: prod.priceNgn), color = ColorTheme.primary, fontSize = 24.sp, fontWeight = FontWeight.Bold)
if (agreedPrice != null) Text(text = tr("Agreed price (listed ${com.example.util.CurrencyUtils.formatNgn(prod.priceNgn)})"), color = ColorTheme.textSecondary, fontSize = 11.sp)
}
Column(horizontalAlignment = Alignment.End) {
Text(text = tr("Available Stock"), color = SalogTextSecondary, fontSize = 12.sp)
Spacer(modifier = Modifier.height(4.dp))
// A product with Size/Color options has no single stock count - prod.stock is only ever
// their total, and stockFor()/the server both ignore it once variantsJson exists (see
// Product.stockFor in CommerceModels.kt) - so this badge used to show "in stock" from that
// total while the exact combination the buyer was about to pick could be sold out, and vice
// versa. Mirror the same three states the Quantity Selector below already distinguishes.
val (stockLabel, stockColor) = when {
    productVariants == null -> if (prod.stock > 0) "${prod.stock} units" to SalogGreen else "Out of Stock" to SalogRed
    selectedVariantKey == null -> "Varies by option" to SalogPurplePrimary
    availableStock > 0 -> "$availableStock units" to SalogGreen
    else -> "Out of Stock" to SalogRed
}
Surface(
shape = RoundedCornerShape(8.dp),
color = stockColor.copy(alpha = 0.2f),
border = androidx.compose.foundation.BorderStroke(1.dp, stockColor)
) {
Text(
text = tr(stockLabel),
color = stockColor,
fontSize = 12.sp,
fontWeight = FontWeight.Bold,
modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
)
}
}
}
}
Spacer(modifier = Modifier.height(16.dp))
// Size/Color/etc picker - only for a product the seller set these up for. Placed right here,
// straight after Price/Stock (not lower, past Seller/Description/Delivery) because picking a
// variant is usually the buyer's very next decision, and it's what the stock, the quantity
// stepper and the Buy button below all depend on.
if (productVariants != null) {
Card(
modifier = Modifier.fillMaxWidth(),
shape = RoundedCornerShape(14.dp),
colors = CardDefaults.cardColors(containerColor = ColorTheme.surface)) {
Column(modifier = Modifier.fillMaxWidth().padding(14.dp)) {
VariantPicker(
variants = productVariants,
chosen = chosenVariant,
onChoose = { name, value -> chosenVariant = chosenVariant + (name to value) }
)
if (selectedVariantKey != null && availableStock <= 0) {
Spacer(modifier = Modifier.height(8.dp))
Text(tr("Out of stock for this choice."), color = SalogRed, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
}
}
}
Spacer(modifier = Modifier.height(16.dp))
}
// Quantity Selector - right after Options (not down past Seller/Description/Delivery): choosing
// a variant and then how many of it are the same "configure the purchase" step, so they stay
// together, before the more informational sections below.
Card(
modifier = Modifier.fillMaxWidth(),
shape = RoundedCornerShape(14.dp),
colors = CardDefaults.cardColors(containerColor = ColorTheme.surface)) {
Row(
modifier = Modifier
.fillMaxWidth()
.padding(14.dp),
verticalAlignment = Alignment.CenterVertically,
horizontalArrangement = Arrangement.SpaceBetween
) {
Text(text = tr("Select Quantity:"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
// A locked "1" that can't actually be increased or decreased (both buttons disabled) reads as
// broken, not unavailable - so when nothing is buyable yet, say so in words instead.
if (availableStock > 0) {
Row(
verticalAlignment = Alignment.CenterVertically,
horizontalArrangement = Arrangement.spacedBy(12.dp)
) {
IconButton(
onClick = { if (selectedQuantity > 1) selectedQuantity-- },
enabled = selectedQuantity > 1,
modifier = Modifier
.size(36.dp)
.clip(CircleShape)
.background(ColorTheme.surfaceVariant)
.testTag("qty_minus_button")
) {
Icon(imageVector = Icons.Default.Remove, contentDescription = tr("Decrease"), tint = ColorTheme.textPrimary)
}
Text(
text = "$selectedQuantity",
color = ColorTheme.textPrimary,
fontWeight = FontWeight.Bold,
fontSize = 16.sp
)
IconButton(
onClick = { if (selectedQuantity < mostInOneOrder) selectedQuantity++ },
enabled = selectedQuantity < mostInOneOrder,
modifier = Modifier
.size(36.dp)
.clip(CircleShape)
.background(ColorTheme.surfaceVariant)
.testTag("qty_plus_button")
) {
Icon(imageVector = Icons.Default.Add, contentDescription = tr("Increase"), tint = ColorTheme.textPrimary)
}
}
} else {
Text(
text = if (productVariants != null && selectedVariantKey == null) tr("Choose an option above") else tr("Out of stock"),
color = SalogRed,
fontWeight = FontWeight.SemiBold,
fontSize = 13.sp
)
}
}
}
Spacer(modifier = Modifier.height(16.dp))
// Seller / Brand Profile Box
Card(
modifier = Modifier.fillMaxWidth(),
shape = RoundedCornerShape(16.dp),
colors = CardDefaults.cardColors(containerColor = ColorTheme.surface)) {
Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
Box(
modifier = Modifier
.size(48.dp)
.clip(CircleShape)
.background(ColorTheme.brand.copy(alpha = 0.12f))
.border(1.5.dp, ColorTheme.brand, CircleShape),
contentAlignment = Alignment.Center
) {
if (brandAvatar.isNotBlank()) {
AsyncImage(
model = optimizeDisplayUrl(brandAvatar, 400),
contentDescription = brandName,
contentScale = ContentScale.Crop,
modifier = Modifier.fillMaxSize()
)
} else {
Text(brandName.trim().take(1).uppercase().ifBlank { "S" }, color = ColorTheme.brand, fontWeight = FontWeight.Bold, fontSize = 18.sp)
}
}
Column(modifier = Modifier.weight(1f)) {
Text(
text = if (prod.isPageShop) tr("Official Brand Shop") else tr("Seller"),
color = ColorTheme.textSecondary,
fontSize = 11.5.sp,
fontWeight = FontWeight.Medium
)
Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
Text(text = brandName, color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
if (com.example.ui.components.rememberAuthorVerified(if (prod.isPageShop) prod.pageId.orEmpty() else prod.sellerId, prod.isPageShop)) Icon(imageVector = Icons.Default.CheckCircle, contentDescription = tr("Verified"), tint = ColorTheme.info, modifier = Modifier.size(15.dp))
}
}
}
Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
if (homeConfig.nunaChat && !isOnPageTeam) {
OutlinedButton(
onClick = {
coroutineScope.launch {
try {
val conv = repository.startProductInquiry(prod)
onNavigateToChat(conv.id)
} catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) {
android.widget.Toast.makeText(context, com.example.util.tr(e.message ?: "Could not start the deal."), android.widget.Toast.LENGTH_LONG).show()
}
}
},
modifier = Modifier.weight(1f),
shape = RoundedCornerShape(10.dp),
colors = ButtonDefaults.outlinedButtonColors(contentColor = ColorTheme.textPrimary),
border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp)
) {
Icon(imageVector = Icons.Default.ChatBubbleOutline, contentDescription = null, modifier = Modifier.size(16.dp))
Spacer(modifier = Modifier.width(6.dp))
Text(tr("Message"), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
}
}
OutlinedButton(
onClick = { onVisitShop(prod.isPageShop, if (prod.isPageShop) prod.pageId ?: "" else prod.sellerId) },
modifier = Modifier.weight(1f),
shape = RoundedCornerShape(10.dp),
colors = ButtonDefaults.outlinedButtonColors(contentColor = ColorTheme.brand),
border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.brand),
contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp)
) {
Icon(imageVector = Icons.Default.Storefront, contentDescription = null, modifier = Modifier.size(16.dp))
Spacer(modifier = Modifier.width(6.dp))
Text(tr("Visit shop"), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
}
}
}
}
Spacer(modifier = Modifier.height(16.dp))
// Description
Text(
text = tr("Description"),
color = ColorTheme.textPrimary,
fontWeight = FontWeight.Bold,
fontSize = 16.sp
)
Spacer(modifier = Modifier.height(6.dp))
Text(
text = prod.description,
color = ColorTheme.textSecondary,
fontSize = 14.sp,
lineHeight = 22.sp
)
Spacer(modifier = Modifier.height(16.dp))
// Delivery Information Card
Card(
modifier = Modifier.fillMaxWidth(),
shape = RoundedCornerShape(14.dp),
colors = CardDefaults.cardColors(containerColor = ColorTheme.surfaceVariant)) {
Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
Icon(imageVector = Icons.Default.LocalShipping, contentDescription = null, tint = ColorTheme.primary, modifier = Modifier.size(18.dp))
Text(text = tr("Delivery & Buyer Protection"), color = ColorTheme.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
}
// GIGL listings get an honest live-tracking/checkout-priced message here regardless of whatever
// deliveryDays/deliveryFeeNgn/deliveryZonesJson happen to already hold (all three predate GIGL
// and are the seller's OWN flat/zone system, which GIGL replaces entirely - see
// quoteGiglDelivery's own comment in index.js). Deciding this from shipViaGigLogistics directly,
// not from what deliveryDays currently contains, also means an existing GIGL listing saved
// before this fix shows correctly immediately, with no backfill needed.
Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
Text(text = tr("Delivery Time:"), color = ColorTheme.textSecondary, fontSize = 12.5.sp)
Text(
    text = if (prod.shipViaGigLogistics) tr("Live courier tracking") else if (prod.deliveryDays.endsWith(" business days")) tr(prod.deliveryDays) else prod.deliveryDays,
    color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp
)
}
if (prod.shipViaGigLogistics) {
Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
Text(text = tr("Delivery Fee:"), color = ColorTheme.textSecondary, fontSize = 12.5.sp)
Text(text = tr("Calculated by our logistics partner at checkout"), color = ColorTheme.accentGoldDark, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
}
} else {
val deliveryZones = com.example.util.DeliveryZones.parse(prod.deliveryZonesJson)
if (deliveryZones.isEmpty()) {
Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
Text(text = tr("Delivery Fee:"), color = ColorTheme.textSecondary, fontSize = 12.5.sp)
Text(text = com.example.util.CurrencyUtils.formatNgn(prod.deliveryFeeNgn), color = ColorTheme.accentGoldDark, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
}
} else {
Text(text = tr("Delivery Fee by place:"), color = ColorTheme.textSecondary, fontSize = 12.5.sp)
deliveryZones.forEach { (zone, fee) ->
Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
Text(text = if (zone == com.example.util.DeliveryZones.OTHER_STATES) tr("All other states") else zone, color = ColorTheme.textPrimary, fontSize = 12.5.sp)
Text(text = if (fee == 0.0) tr("Free") else com.example.util.CurrencyUtils.formatNgn(fee), color = ColorTheme.accentGoldDark, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
}
}
if (com.example.util.DeliveryZones.OTHER_STATES !in deliveryZones) {
Text(text = tr("Not delivered to other states."), color = ColorTheme.textSecondary, fontSize = 11.5.sp)
}
}
}
// label and value side by side like the lines above; a long value wraps under itself, at the right
Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
Text(text = tr("Buyer Protection:"), color = ColorTheme.textSecondary, fontSize = 12.5.sp)
Text(text = tr("100% Protected until delivery confirmed"), color = ColorTheme.successText, fontSize = 12.5.sp, fontWeight = FontWeight.Bold, textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.weight(1f))
}
}
}
Spacer(modifier = Modifier.height(22.dp))
ProductReviewsSection(product = prod, repository = repository, myUid = currentUid, canManageReviews = isOnPageTeam)
Spacer(modifier = Modifier.height(22.dp))
SimilarProductsRow(productId = prod.id, repository = repository, onOpen = onOpenProduct)
}
}
}
// Bottom Fixed Bar
Surface(
modifier = Modifier
.align(Alignment.BottomCenter)
.fillMaxWidth()
.navigationBarsPadding(),
color = ColorTheme.surface,
shadowElevation = 0.dp,
border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border)
) {
if (canManageListing) {
// SELLER CONTROLS: owner or admin only - matches canManageListing above
Row(
modifier = Modifier
.fillMaxWidth()
.padding(horizontal = 14.dp, vertical = 10.dp),
verticalAlignment = Alignment.CenterVertically,
horizontalArrangement = Arrangement.spacedBy(8.dp)
) {
OutlinedButton(
onClick = {
coroutineScope.launch {
val markingSold = prod.stock > 0
// A product with Size/Color options has no single stock field to flip - stockFor()/the
// server both read ONLY variantsJson's own per-combination map once one exists (see
// Product.stockFor in CommerceModels.kt), so toggling just `stock` here used to show
// "Out of Stock" in the seller's own view while every option stayed fully buyable
// underneath. Apply the same on/off toggle to every combination instead, and keep
// `stock` mirroring their new total so this card and the server-side check still agree.
val updated = productVariants?.let { v ->
    val newVariants = v.copy(stock = v.stock.mapValues { if (markingSold) 0 else 1 })
    prod.copy(variantsJson = newVariants.toJson(), stock = newVariants.totalStock)
} ?: prod.copy(stock = if (markingSold) 0 else 1)
val success = repository.updateProduct(updated)
if (success) {
actionNotification = if (markingSold) "Product marked as Sold / Out of stock" else "Product marked as Available"
} else {
actionNotification = "Could not update the product. " + repository.lastActionError.ifBlank { "Check your connection and that you own this listing, then try again." }
}
}
},
shape = RoundedCornerShape(12.dp),
border = androidx.compose.foundation.BorderStroke(1.dp, if (prod.stock > 0) SalogRed else SalogGreen),
colors = ButtonDefaults.outlinedButtonColors(contentColor = if (prod.stock > 0) SalogRed else SalogGreen),
modifier = Modifier.weight(1f).testTag("btn_mark_as_sold")
) {
Icon(imageVector = if (prod.stock > 0) Icons.Default.CheckCircle else Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
Spacer(modifier = Modifier.width(4.dp))
Text(text = if (prod.stock > 0) tr("Mark as Sold") else tr("Relist Product"), fontWeight = FontWeight.Bold, fontSize = 12.sp)
}
Button(
onClick = { showEditDialog = true },
shape = RoundedCornerShape(12.dp),
colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
modifier = Modifier.weight(1f).testTag("btn_edit_product")
) {
Icon(imageVector = Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(16.dp))
Spacer(modifier = Modifier.width(4.dp))
Text(tr("Edit Listing"), fontWeight = FontWeight.Bold, fontSize = 12.sp)
}
IconButton(
onClick = { showDeleteConfirmDialog = true },
modifier = Modifier
.size(42.dp)
.clip(RoundedCornerShape(12.dp))
.background(SalogRed.copy(alpha = 0.12f))
.testTag("btn_delete_product")
) {
Icon(imageVector = Icons.Default.DeleteOutline, contentDescription = tr("Delete Listing"), tint = SalogRed, modifier = Modifier.size(20.dp))
}
}
} else if (!isOnPageTeam) {
// BUYER ACTIONS: nobody from this page's own team sees these, even a plain editor who
// can't manage the listing above - same self-purchase/fake-review line the checkout
// server enforces for the whole team, not just its owner or admin.
// The Buyer Protection fee is the admin's, read from the server; the app has no number of its own
// for it. Until it is known (feeKnown) the bar below shows the price of the goods only, and says so.
LaunchedEffect(Unit) { com.example.data.payment.FeeConfig.awaitEscrowFee() }
val feeKnown = com.example.data.payment.FeeConfig.escrowFeeKnown
val subtotal = ((if (selectedQuantity == 1) agreedPrice else null) ?: prod.priceNgn) * selectedQuantity
val escrowFee = com.example.data.payment.FeeConfig.escrowFee(subtotal)
// For a GIGL listing, deliveryFeeNgn is the seller's OWN flat/zone number, which GIGL's real,
// live quote replaces entirely (same reasoning as the Delivery Information Card above) - adding
// it in here would show the buyer a "Total" that is not actually what GIGL will charge, so a
// GIGL listing's preview total deliberately excludes it rather than folding in a number that
// has nothing to do with the real delivery cost.
val totalNgn = subtotal + (if (prod.shipViaGigLogistics) 0.0 else prod.deliveryFeeNgn) + escrowFee   // delivery shown here is the lowest (or excluded for GIGL); the exact fee is set at checkout
if (!prod.isActive) {
// The seller paused this listing (see the Deactivate/Reactivate control in the seller's own
// overflow menu) - said plainly instead of just disabling Buy, so it doesn't read as a stock
// glitch: restocking will not bring this back, only the seller turning it back on will.
Row(
modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 16.dp),
verticalAlignment = Alignment.CenterVertically,
horizontalArrangement = Arrangement.spacedBy(10.dp)
) {
Icon(imageVector = Icons.Default.VisibilityOff, contentDescription = null, tint = SalogTextSecondary, modifier = Modifier.size(18.dp))
Text(tr("This listing is currently unavailable. The seller has paused it."), color = SalogTextSecondary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
}
} else if (listingState == "hidden") {
Row(
modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 16.dp).testTag("listing_not_available"),
verticalAlignment = Alignment.CenterVertically,
horizontalArrangement = Arrangement.spacedBy(10.dp)
) {
Icon(imageVector = Icons.Default.VisibilityOff, contentDescription = null, tint = SalogTextSecondary, modifier = Modifier.size(18.dp))
Text(tr("This listing is not available right now."), color = SalogTextSecondary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
}
} else {
Row(
modifier = Modifier
.fillMaxWidth()
.padding(horizontal = 14.dp, vertical = 10.dp),
verticalAlignment = Alignment.CenterVertically,
horizontalArrangement = Arrangement.spacedBy(10.dp)
) {
Column(modifier = Modifier.widthIn(min = 92.dp)) {
Text(text = if (!feeKnown) tr("Price (${selectedQuantity}x)") else if (prod.shipViaGigLogistics) tr("Subtotal (${selectedQuantity}x)") else tr("Total (${selectedQuantity}x)"), color = ColorTheme.textSecondary, fontSize = 11.sp)
Text(text = com.example.util.CurrencyUtils.formatNgn(if (feeKnown) totalNgn else subtotal), color = ColorTheme.textPrimary, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
if (prod.shipViaGigLogistics) {
Text(text = tr("+ courier delivery at checkout"), color = ColorTheme.textSecondary, fontSize = 9.5.sp, maxLines = 1)
}
}
if (homeConfig.nunaChat) {
OutlinedButton(
onClick = {
coroutineScope.launch {
try {
val conv = repository.startProductInquiry(prod)
onNavigateToChat(conv.id)
} catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) {
android.widget.Toast.makeText(context, com.example.util.tr(e.message ?: "Could not start the deal."), android.widget.Toast.LENGTH_LONG).show()
}
}
},
shape = RoundedCornerShape(12.dp),
border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.brand),
colors = ButtonDefaults.outlinedButtonColors(contentColor = ColorTheme.brand),
contentPadding = PaddingValues(horizontal = 12.dp),
modifier = Modifier.textHeight(48.dp).testTag("btn_chat_negotiate_product")
) {
Icon(imageVector = Icons.Default.ChatBubbleOutline, contentDescription = null, modifier = Modifier.size(17.dp))
Spacer(modifier = Modifier.width(5.dp))
Text(tr("Offer"), fontWeight = FontWeight.Bold, fontSize = 13.sp)
}
}
Button(
onClick = { showCheckoutSheet = true },
enabled = availableStock > 0,
shape = RoundedCornerShape(12.dp),
colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.brand, contentColor = Color.White),
modifier = Modifier.weight(1f).textHeight(48.dp).testTag("btn_buy_now_pi")
) {
Icon(imageVector = Icons.Default.Lock, contentDescription = null, modifier = Modifier.size(16.dp))
Spacer(modifier = Modifier.width(6.dp))
Text(
tr(when {
    availableStock > 0 -> "Buy now"
    productVariants != null && selectedVariantKey == null -> "Choose options"
    else -> "Out of stock"
}),
fontWeight = FontWeight.Bold, fontSize = 15.sp, maxLines = 1)
}
}
}
}
}
// Action Notification Banner
actionNotification?.let { msg ->
Card(
modifier = Modifier
.align(Alignment.TopCenter)
.statusBarsPadding()
.padding(top = 56.dp, start = 16.dp, end = 16.dp)
.fillMaxWidth(),
shape = RoundedCornerShape(12.dp),
colors = CardDefaults.cardColors(containerColor = com.example.ui.theme.ColorTheme.primary),
elevation = CardDefaults.cardElevation(0.dp)
) {
Row(
modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
verticalAlignment = Alignment.CenterVertically,
horizontalArrangement = Arrangement.SpaceBetween
) {
Text(text = tr(msg), color = com.example.ui.theme.ColorTheme.onPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
IconButton(onClick = { actionNotification = null }, modifier = Modifier.size(24.dp)) {
Icon(imageVector = Icons.Default.Close, contentDescription = tr("Dismiss"), tint = com.example.ui.theme.ColorTheme.onPrimary, modifier = Modifier.size(16.dp))
}
}
}
}
}
if (showProductVideo && prod.videoUrl.isNotBlank()) {
    com.example.ui.home.FullscreenVideoPlayerDialog(videoUrl = prod.videoUrl, onDismiss = { showProductVideo = false })
}
// Fullscreen photo gallery - every photo the seller added, swipeable and pinch-to-zoom.
if (showGallery) {
FullscreenGalleryDialog(photos = images, initialIndex = selectedImageIndex, onDismiss = { showGallery = false })
}
// Checkout Bottom Sheet (Buyer Only)
if (showCheckoutSheet && !isOnPageTeam) {
CheckoutSheet(
product = prod,
quantity = selectedQuantity,
variant = selectedVariantKey ?: "",
repository = repository,
onDismiss = { showCheckoutSheet = false },
onSuccess = { order ->
showCheckoutSheet = false
agreedPrice = null   // the agreed price is used up by this purchase
onOrderSuccess(order.id)
}
)
}
// Seller Edit Product Dialog (Seller Only)
if (showEditDialog && canManageListing) {
AddEditProductDialog(
product = prod,
repository = repository,
onDismiss = { showEditDialog = false },
onSave = { updated ->
if (!canManageListing) {
actionNotification = "Security Alert: Unauthorized to edit this product."
showEditDialog = false
return@AddEditProductDialog
}
coroutineScope.launch {
val success = repository.updateProduct(updated)
if (success) {
actionNotification = "Product updated successfully."
showEditDialog = false
} else {
actionNotification = "Could not update the product. " + repository.lastActionError.ifBlank { "Check your connection and that you own this listing, then try again." }
}
}
}
)
}
// Seller Delete Confirm Dialog (Seller Only)
if (showDeleteConfirmDialog && canManageListing) {
AlertDialog(
onDismissRequest = { showDeleteConfirmDialog = false },
title = { Text(tr("Delete Product Listing?")) },
text = { Text(tr("Are you sure you want to delete '${prod.title}'? This action cannot be undone.")) },
confirmButton = {
Button(
onClick = {
showDeleteConfirmDialog = false
if (!canManageListing) {
actionNotification = "Security Alert: Unauthorized to delete this product."
return@Button
}
coroutineScope.launch {
val success = repository.deleteProduct(prod.id)
if (success) {
onBack()
} else {
actionNotification = "Could not delete the product. It may have an active order, or the connection failed — please try again."
}
}
},
colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error)
) {
Text(tr("Delete"), color = Color.White)
}
},
dismissButton = {
TextButton(onClick = { showDeleteConfirmDialog = false }) {
Text(tr("Cancel"))
}
}
)
}
}


/** "More like this": the server picks products in the same category with a similar price. Hidden when there are none. */
@Composable
private fun SimilarProductsRow(productId: String, repository: SalogRepository, onOpen: (String) -> Unit) {
    val all by repository.allProducts.collectAsState(initial = emptyList())
    var ids by remember(productId) { mutableStateOf<List<String>>(emptyList()) }
    LaunchedEffect(productId) { ids = repository.fetchSimilarProductIds(productId) }
    val byId = remember(all) { all.associateBy { it.id } }
    val items = remember(ids, byId) { ids.mapNotNull { byId[it] }.take(10) }
    if (items.isEmpty()) return
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(tr("More like this"), color = ColorTheme.textPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold)
        Spacer(modifier = Modifier.height(10.dp))
        LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(items.distinctBy { it.id }, key = { it.id }) { p ->
                val img = com.example.util.Base64ImageHelper.parseMediaUrls(p.imageUrlsJson).firstOrNull().orEmpty()
                Column(
                    modifier = Modifier
                        .width(140.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(ColorTheme.surface)
                        .border(1.dp, ColorTheme.border, RoundedCornerShape(12.dp))
                        .clickable { onOpen(p.id) }
                ) {
                    AsyncImage(
                        model = com.example.util.Base64ImageHelper.resolveImageModel(img, 400),
                        contentDescription = p.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxWidth().height(110.dp)
                    )
                    Column(modifier = Modifier.padding(8.dp)) {
                        Text(p.title, color = ColorTheme.textPrimary, fontSize = 13.sp, maxLines = 2, fontWeight = FontWeight.Medium)
                        Spacer(modifier = Modifier.height(4.dp))
                        Text("\u20A6%,.0f".format(p.priceNgn), color = ColorTheme.primary, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

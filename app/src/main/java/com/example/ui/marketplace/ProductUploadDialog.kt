package com.example.ui.marketplace

import com.example.util.tr
import com.example.ui.components.textHeight
import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import coil.compose.AsyncImage
import com.example.data.identity.ActiveIdentityStore
import com.example.data.model.Product
import com.example.data.model.User
import com.example.data.pages.PageService
import com.example.ui.theme.*
import com.example.util.OwnershipUtils
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

// Photos are stored inside the Firestore product document (limit: 1 MiB per document),
// so the number and the total size of the photos must stay small.
// Sample stock-photo shortcuts are hidden for a clean production form.
private const val SHOW_SAMPLE_PRESETS = false
private const val MAX_PRODUCT_PHOTOS = 5
private const val MAX_TOTAL_PHOTO_CHARS = 900_000

private fun Context.findActivity(): Activity? {
    var ctx: Context = this
    while (ctx is ContextWrapper) {
        if (ctx is Activity) return ctx
        ctx = ctx.baseContext
    }
    return null
}

// the list the server accepts (MARKET_CATEGORIES in functions/index.js)
private val PRODUCT_CATEGORIES = com.example.util.MarketCategories.ALL

private val PRESET_PRODUCT_IMAGES = listOf(
    "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=600&q=80" to "Headphones",
    "https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=600&q=80" to "Smartwatch",
    "https://images.unsplash.com/photo-1546868871-7041f2a55e12?w=600&q=80" to "Earbuds",
    "https://images.unsplash.com/photo-1583394838336-acd977736f90?w=600&q=80" to "Camera Gear",
    "https://images.unsplash.com/photo-1572635196237-14b3f281503f?w=600&q=80" to "Sunglasses"
)

/**
 * ProductUploadDialog allows sellers to list products directly to their Personal Shop,
 * including camera photo capture, price in Naira with Escrow protection, category, description,
 * and direct synchronization to Cloud Firestore.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun ProductUploadDialog(
    currentUser: User?,
    onDismissRequest: () -> Unit,
    onProductUploaded: (Product) -> Unit,
    modifier: Modifier = Modifier,
    // Set by the caller when saving fails (and back to null before a new attempt):
    // re-enables the Publish button and shows the message.
    submitError: String? = null,
    repository: com.example.data.repository.SalogRepository
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()
    val allPagesForShop by repository.allPages.collectAsState(initial = emptyList())
    val resolvedUid = OwnershipUtils.resolveCurrentUid(currentUser)
    // Pages you merely help run (ADMIN/EDITOR) can be sold as too, same set the Personal/Page
    // switcher on Profile already treats as "yours" - not owner-only, so a team member listing
    // a product for the page they manage isn't silently limited to "Myself".
    // adminPageIds, not teamPageIds: a plain editor must never show up here. A listing's sellerId
    // below always becomes the Page's OWNER (never whoever is actually signing it in), so only
    // owner/admin may create one in the first place - same tier as Sell/Orders in the app
    // (MainApp.kt's canManagePageBusiness) and enforced again server-side by firestore.rules'
    // isPageOwnerOrAdmin, which would otherwise reject the write outright.
    val myAdminPageIds by produceState(emptyList<String>(), resolvedUid) {
        value = if (resolvedUid.isBlank()) emptyList() else PageService.adminPageIds(resolvedUid)
    }
    val myShopPages = remember(allPagesForShop, resolvedUid, myAdminPageIds) {
        allPagesForShop.filter { it.ownerId.isNotBlank() && (it.ownerId == resolvedUid || it.id in myAdminPageIds) }
    }
    // No manual "Sell as" choice anymore: a new listing is automatically attributed to whichever
    // identity this phone is currently "acting as" (Personal, or a Page via the Profile switcher) -
    // the same automatic attribution already used everywhere else (posts, likes, comments, chat -
    // see ActiveIdentityStore). If that identity turns out not to be a page you still manage
    // (sellingAsPage below resolves to null), this quietly lists as yourself instead of blocking you.
    val sellAsPageId = ActiveIdentityStore.activePageId().orEmpty()
    val sellingAsPage = remember(myShopPages, sellAsPageId) { myShopPages.firstOrNull { it.id == sellAsPageId } }

    // Form Fields State
    var title by rememberSaveable { mutableStateOf("") }
    var priceNgnText by rememberSaveable { mutableStateOf("") }
    var description by rememberSaveable { mutableStateOf("") }
    var selectedCategory by rememberSaveable { mutableStateOf("") }
    var categoryError by remember { mutableStateOf<String?>(null) }
    var stockText by rememberSaveable { mutableStateOf("") }
    val zoneRows = remember { zoneRowsFor(null) }
    // Size/Color (each with an optional real photo per colour) + any extra option, all in one
    // state holder - see VariantsEditorState. New listing, so nothing to pre-fill (null).
    val variantsState = remember { VariantsEditorState(null) }
    var variantError by remember { mutableStateOf<String?>(null) }
    var deliveryDaysText by rememberSaveable { mutableStateOf("") }
    // GIG Logistics real-courier fulfilment: off by default (every existing listing keeps working
    // exactly as before - the seller's own zones above). When the seller switches it on, GIGL prices
    // and books the shipment itself at checkout, so an accurate weight becomes required.
    var shipViaGigLogistics by rememberSaveable { mutableStateOf(false) }
    var weightKgText by rememberSaveable { mutableStateOf("") }
    var weightError by remember { mutableStateOf<String?>(null) }
    // Optional alternative to typing a plain weight: pick one of GIG Logistics' own standard box
    // sizes instead (see GiglPackageTypePickerDialog, Product.giglBoxLengthCm etc.). Stored as
    // plain primitives (not the GiglPackageType data class itself) so rememberSaveable can survive
    // a rotation, same reasoning as weightKgText being a String above rather than a Double.
    // selectedBoxDescription blank = no box chosen yet, same meaning as "" everywhere else here.
    var useBoxSize by rememberSaveable { mutableStateOf(false) }
    var selectedBoxDescription by rememberSaveable { mutableStateOf("") }
    var selectedBoxLengthCm by rememberSaveable { mutableStateOf(0.0) }
    var selectedBoxHeightCm by rememberSaveable { mutableStateOf(0.0) }
    var selectedBoxWidthCm by rememberSaveable { mutableStateOf(0.0) }
    var selectedBoxWeightKg by rememberSaveable { mutableStateOf(0.0) }
    var showPackageTypeDialog by remember { mutableStateOf(false) }
    // A seller can only turn GIGL on for a listing once they have their OWN pickup station set
    // (users/{uid}/private/profile.giglStationId) - otherwise every buyer who reaches checkout
    // hits a hard "this seller has not set up a GIG Logistics pickup branch yet" dead end (see
    // quoteGiglDelivery on the backend). Catching it here, at listing time, is much kinder than
    // letting a real buyer discover it. The picker itself is the same shared dialog used on the
    // Seller Dashboard and at buyer checkout (com.example.ui.components.GiglStationPickerDialog).
    var giglStationError by remember { mutableStateOf<String?>(null) }
    var showSellerGiglStationDialog by remember { mutableStateOf(false) }

    // Images State (captured from camera, picked from gallery, or debug presets)
    val capturedImageUris = remember { mutableStateListOf<String>() }
    // Photos uploaded in THIS session: if they never reach a saved listing they are removed from storage.
    val sessionUploads = remember { mutableSetOf<String>() }
    var listingSaved by remember { mutableStateOf(false) }
    DisposableEffect(Unit) {
        onDispose { if (!listingSaved) sessionUploads.forEach { com.example.data.media.ImageUploader.deleteQuietly(repository, it) } }
    }
    // Optional product video: uploaded when chosen; it also plays in the Videos tab with a Buy card.
    var videoUrl by rememberSaveable { mutableStateOf("") }
    var videoBusy by remember { mutableStateOf(false) }
    var videoStatus by remember { mutableStateOf("") }
    var videoError by remember { mutableStateOf<String?>(null) }
    DisposableEffect(Unit) {
        onDispose {
            if (!listingSaved && videoUrl.isNotBlank()) {
                val u = videoUrl
                kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch { try { com.example.data.media.VideoUploader.deleteRemote(repository, u) } catch (_: Throwable) {} }
            }
        }
    }
    val videoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) {
            videoBusy = true; videoStatus = "Preparing video..."; videoError = null
            coroutineScope.launch {
                try {
                    val url = com.example.data.media.VideoUploader.upload(context, repository, uri) { videoStatus = it }
                    if (videoUrl.isNotBlank()) { val old = videoUrl; try { com.example.data.media.VideoUploader.deleteRemote(repository, old) } catch (_: Throwable) {} }
                    videoUrl = url
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                    videoError = e.message?.takeIf { it.isNotBlank() } ?: "The video could not be added. Check your internet and try again."
                }
                videoBusy = false; videoStatus = ""
            }
        }
    }
    var currentCameraCaptureUri by rememberSaveable { mutableStateOf<Uri?>(null) }
    var currentCameraFilePath by rememberSaveable { mutableStateOf<String?>(null) }
    var showCameraRationale by remember { mutableStateOf(false) }
    var cameraPermissionPermanentlyDenied by remember { mutableStateOf(false) }
    var isProcessingImage by remember { mutableStateOf(false) }

    // Sample presets are only offered in debug builds (they are stock photos, not the seller's product)
    val isDebuggable = remember { (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0 }

    // UI & Validation State
    var isSubmitting by remember { mutableStateOf(false) }
    var titleError by remember { mutableStateOf<String?>(null) }
    var priceError by remember { mutableStateOf<String?>(null) }
    var imageError by remember { mutableStateOf<String?>(null) }
    var stockError by remember { mutableStateOf<String?>(null) }
    var deliveryError by remember { mutableStateOf<String?>(null) }

    // The caller reported a failure: let the seller fix things and retry
    LaunchedEffect(submitError) {
        if (submitError != null) isSubmitting = false
    }

    // Adds a compressed photo (base64 data string) while respecting the count / size limits
    fun addPhoto(data: String) {
        if (capturedImageUris.contains(data)) return
        if (capturedImageUris.size >= MAX_PRODUCT_PHOTOS) {
            imageError = "You can add up to $MAX_PRODUCT_PHOTOS photos."
            return
        }
        if (capturedImageUris.sumOf { it.length } + data.length > MAX_TOTAL_PHOTO_CHARS) {
            imageError = "Photos are too large in total. Remove one photo and try again."
            return
        }
        capturedImageUris.add(0, data)
        imageError = null
    }

    // Compress off the main thread. A photo that cannot be compressed is rejected:
    // a local content:// URI would be useless to buyers.
    fun processPickedImage(uri: Uri, cleanupFile: File? = null) {
        isProcessingImage = true
        coroutineScope.launch {
            // Photos go to our own storage (Cloudflare R2); the listing keeps only the short link.
            var failMsg: String? = null
            val data = try {
                com.example.data.media.ImageUploader.upload(context, repository, uri, smallCopy = true)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                failMsg = com.example.util.friendlyError(e, "Could not upload the photo. Please try again.")
                null
            }
            cleanupFile?.delete()
            isProcessingImage = false
            if (data.isNullOrBlank()) {
                Toast.makeText(context, com.example.util.tr(failMsg?.takeIf { it.isNotBlank() } ?: "Could not upload this photo. Check your internet and try again."), Toast.LENGTH_LONG).show()
            } else {
                addPhoto(data)
                if (capturedImageUris.contains(data)) sessionUploads.add(data)
                else com.example.data.media.ImageUploader.deleteQuietly(repository, data)   // rejected (limit): do not leave it in storage
            }
        }
    }

    // 1. Camera TakePicture Launcher
    val takePictureLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.TakePicture()
    ) { success: Boolean ->
        val uri = currentCameraCaptureUri
        val file = currentCameraFilePath?.let { File(it) }
        if (success && uri != null) {
            processPickedImage(uri, file)
        } else {
            file?.delete()
        }
        currentCameraCaptureUri = null
        currentCameraFilePath = null
    }

    // 1b. Gallery Visual Media Picker Launcher - multi-select, so the seller can tap up to
    // MAX_PRODUCT_PHOTOS photos in one visit to the gallery instead of reopening it for each one.
    // addPhoto() still enforces the limit itself if more than the remaining slots get picked.
    val galleryPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(maxItems = MAX_PRODUCT_PHOTOS)
    ) { uris: List<Uri> ->
        uris.forEach { processPickedImage(it) }
    }

    // Function to launch camera capture with FileProvider
    fun launchCamera() {
        try {
            val photoFile = File(context.cacheDir, "product_photo_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                photoFile
            )
            currentCameraCaptureUri = uri
            currentCameraFilePath = photoFile.absolutePath
            takePictureLauncher.launch(uri)
        } catch (e: Exception) {
            Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not open the camera.")), Toast.LENGTH_SHORT).show()
        }
    }

    // 2. Camera Permission Launcher
    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { isGranted: Boolean ->
        if (isGranted) {
            cameraPermissionPermanentlyDenied = false
            launchCamera()
        } else {
            val activity = context.findActivity()
            // After a denial, "no rationale" means the user chose "Don't ask again"
            cameraPermissionPermanentlyDenied = activity != null &&
                !ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.CAMERA)
            showCameraRationale = true
        }
    }

    fun requestCameraAndCapture() {
        when {
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> {
                launchCamera()
            }
            else -> {
                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            }
        }
    }

    val brand = com.example.ui.theme.ColorTheme.brand
    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = brand,
        unfocusedBorderColor = com.example.ui.theme.ColorTheme.border,
        focusedContainerColor = com.example.ui.theme.ColorTheme.surface,
        unfocusedContainerColor = com.example.ui.theme.ColorTheme.surface,
        errorContainerColor = com.example.ui.theme.ColorTheme.surface,
        focusedLabelColor = brand,
        cursorColor = brand
    )
    var showAddMenu by remember { mutableStateOf(false) }

    // Lets the Publish button (and the progress strip below) take the seller straight to whichever
    // section still needs attention, instead of leaving them to scroll and hunt for it themselves.
    // Each tracked section records its own on-screen position the first time it's drawn; jumping
    // just animates the shared scroll state to that remembered position.
    val formScrollState = rememberScrollState()
    val sectionOffsets = remember { mutableStateMapOf<String, Float>() }
    var formIssues by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    fun jumpToSection(key: String) {
        val y = sectionOffsets[key] ?: return
        coroutineScope.launch { formScrollState.animateScrollTo(y.toInt().coerceAtLeast(0)) }
    }
    fun trackSection(key: String): Modifier = Modifier.onGloballyPositioned { sectionOffsets[key] = it.positionInParent().y }

    // Live, best-effort "is this section filled in" check for the progress strip - the real
    // validation (with its exact error messages) still only runs when Publish is tapped, below.
    val photosDone = capturedImageUris.isNotEmpty()
    val detailsDone = title.isNotBlank() && selectedCategory.isNotBlank()
    val priceDone = (priceNgnText.trim().toDoubleOrNull() ?: 0.0) > 0.0
    val stockDone = if (variantsState.hasAnyChoice()) validateVariants(variantsState).first != null
        else stockText.trim().toIntOrNull()?.let { it >= 0 } == true
    // A GIGL listing has nothing to fill in here at all (see the Delivery section's own comment
    // for why) - the step is done the moment GIGL is on, regardless of the zone table underneath.
    val deliveryDone = shipViaGigLogistics || validateZoneRows(zoneRows).first != null

    Dialog(
        onDismissRequest = onDismissRequest,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnClickOutside = false,
            decorFitsSystemWindows = true   // the system keeps the form clear of the status bar and the phone's navigation buttons
        )
    ) {
        val (navMeasure, navExtra) = com.example.ui.components.rememberNavBarSafeBottom()
        Surface(
            modifier = modifier.fillMaxSize().then(navMeasure).testTag("dialog_product_upload"),
            shape = androidx.compose.ui.graphics.RectangleShape,
            color = com.example.ui.theme.ColorTheme.surface,
            tonalElevation = 0.dp
        ) {
            Column(modifier = Modifier.fillMaxSize().imePadding().padding(bottom = navExtra)) {
                // Header
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 6.dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(onClick = onDismissRequest) {
                        Icon(Icons.Default.Close, contentDescription = tr("Close"), tint = com.example.ui.theme.ColorTheme.textPrimary)
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(tr("New product"), color = com.example.ui.theme.ColorTheme.textPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                        Text(tr("Covered by Salog Buyer Protection"), color = com.example.ui.theme.ColorTheme.textSecondary, fontSize = 12.sp)
                    }
                }
                HorizontalDivider(color = com.example.ui.theme.ColorTheme.border)

                // At a glance: what's done and what's left, each tappable to jump straight there -
                // so the seller never has to scroll around hunting for the one thing still missing.
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceEvenly
                ) {
                    ProgressStep("Photos", photosDone, brand) { jumpToSection("photos") }
                    ProgressStep("Details", detailsDone, brand) { jumpToSection("details") }
                    ProgressStep("Price", priceDone, brand) { jumpToSection("price") }
                    ProgressStep("Stock", stockDone, brand) { jumpToSection("stock") }
                    ProgressStep("Delivery", deliveryDone, brand) { jumpToSection("delivery") }
                }
                HorizontalDivider(color = com.example.ui.theme.ColorTheme.border)

                // Form
                Column(
                    modifier = Modifier.weight(1f).verticalScroll(formScrollState).padding(horizontal = 18.dp, vertical = 18.dp),
                    verticalArrangement = Arrangement.spacedBy(24.dp)
                ) {
                    // ---- Photos ----
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = trackSection("photos")) {
                        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                            FormHeading("Photos", required = true)
                            Text("${capturedImageUris.size}/$MAX_PRODUCT_PHOTOS", fontSize = 12.sp, color = com.example.ui.theme.ColorTheme.textSecondary)
                        }
                        if (capturedImageUris.isEmpty()) {
                            Surface(
                                shape = RoundedCornerShape(16.dp),
                                color = com.example.ui.theme.ColorTheme.background,
                                border = BorderStroke(1.dp, com.example.ui.theme.ColorTheme.border),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Column(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 22.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(10.dp)
                                ) {
                                    Box(modifier = Modifier.size(52.dp).clip(CircleShape).background(brand.copy(alpha = 0.10f)), contentAlignment = Alignment.Center) {
                                        Icon(Icons.Default.AddAPhoto, contentDescription = null, tint = brand, modifier = Modifier.size(26.dp))
                                    }
                                    Text(tr("Add clear photos of your item"), fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = com.example.ui.theme.ColorTheme.textPrimary)
                                    Text(
                                        tr("Good photos sell faster. The first photo is the cover."),
                                        fontSize = 12.sp, color = com.example.ui.theme.ColorTheme.textSecondary,
                                        textAlign = androidx.compose.ui.text.style.TextAlign.Center
                                    )
                                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                        Button(
                                            onClick = { requestCameraAndCapture() },
                                            enabled = !isProcessingImage,
                                            shape = RoundedCornerShape(12.dp),
                                            colors = ButtonDefaults.buttonColors(containerColor = brand, contentColor = Color.White),
                                            modifier = Modifier.testTag("btn_camera_capture")
                                        ) {
                                            Icon(Icons.Default.PhotoCamera, null, modifier = Modifier.size(18.dp))
                                            Spacer(Modifier.width(6.dp))
                                            Text(tr("Camera"), fontWeight = FontWeight.SemiBold)
                                        }
                                        OutlinedButton(
                                            onClick = {
                                                galleryPickerLauncher.launch(androidx.activity.result.PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                                            },
                                            enabled = !isProcessingImage,
                                            shape = RoundedCornerShape(12.dp),
                                            border = BorderStroke(1.dp, brand),
                                            colors = ButtonDefaults.outlinedButtonColors(contentColor = brand),
                                            modifier = Modifier.testTag("btn_gallery_pick")
                                        ) {
                                            Icon(Icons.Default.PhotoLibrary, null, modifier = Modifier.size(18.dp))
                                            Spacer(Modifier.width(6.dp))
                                            Text(tr("Gallery"), fontWeight = FontWeight.SemiBold)
                                        }
                                    }
                                }
                            }
                        } else {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                                items(capturedImageUris.toList()) { imageUri ->
                                    Box(
                                        modifier = Modifier.size(100.dp).clip(RoundedCornerShape(14.dp))
                                            .border(1.dp, com.example.ui.theme.ColorTheme.border, RoundedCornerShape(14.dp))
                                    ) {
                                        AsyncImage(
                                            model = com.example.util.Base64ImageHelper.resolveImageModel(imageUri, 400),
                                            contentDescription = tr("Product photo"),
                                            modifier = Modifier.fillMaxSize(),
                                            contentScale = ContentScale.Crop
                                        )
                                        Box(
                                            modifier = Modifier.align(Alignment.TopEnd).padding(5.dp).size(24.dp).clip(CircleShape)
                                                .background(Color.Black.copy(alpha = 0.65f)).clickable {
                                                    capturedImageUris.remove(imageUri)
                                                    if (sessionUploads.remove(imageUri)) com.example.data.media.ImageUploader.deleteQuietly(repository, imageUri)
                                                },
                                            contentAlignment = Alignment.Center
                                        ) { Icon(Icons.Default.Close, "Remove photo", tint = Color.White, modifier = Modifier.size(14.dp)) }
                                        if (capturedImageUris.indexOf(imageUri) == 0) {
                                            Surface(
                                                shape = RoundedCornerShape(topEnd = 8.dp),
                                                color = brand,
                                                modifier = Modifier.align(Alignment.BottomStart)
                                            ) {
                                                Text(tr("Cover"), color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
                                            }
                                        }
                                    }
                                }
                                if (capturedImageUris.size < MAX_PRODUCT_PHOTOS) item {
                                    Box {
                                        Box(
                                            modifier = Modifier.size(100.dp).clip(RoundedCornerShape(14.dp))
                                                .border(1.dp, com.example.ui.theme.ColorTheme.border, RoundedCornerShape(14.dp))
                                                .clickable(enabled = !isProcessingImage) { showAddMenu = true },
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                                Icon(Icons.Default.AddAPhoto, null, tint = brand, modifier = Modifier.size(26.dp))
                                                Spacer(Modifier.height(4.dp))
                                                Text(tr("Add"), color = brand, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                            }
                                        }
                                        DropdownMenu(expanded = showAddMenu, onDismissRequest = { showAddMenu = false }) {
                                            DropdownMenuItem(
                                                text = { Text(tr("Take a photo")) },
                                                leadingIcon = { Icon(Icons.Default.PhotoCamera, null) },
                                                onClick = { showAddMenu = false; requestCameraAndCapture() }
                                            )
                                            DropdownMenuItem(
                                                text = { Text(tr("Choose from gallery")) },
                                                leadingIcon = { Icon(Icons.Default.PhotoLibrary, null) },
                                                onClick = {
                                                    showAddMenu = false
                                                    galleryPickerLauncher.launch(androidx.activity.result.PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                                                }
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        // Sample presets are for debug builds only (stock photos)
                        if (SHOW_SAMPLE_PRESETS) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(tr("Sample presets:"), fontSize = 11.sp, color = com.example.ui.theme.ColorTheme.textSecondary)
                                PRESET_PRODUCT_IMAGES.take(3).forEach { (presetUrl, name) ->
                                    TextButton(
                                        onClick = { if (!capturedImageUris.contains(presetUrl)) { capturedImageUris.add(presetUrl); imageError = null } },
                                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp)
                                    ) { Text("+$name", fontSize = 11.sp, color = brand) }
                                }
                            }
                        }
                        if (isProcessingImage) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = brand)
                                Text(tr("Uploading photo…"), fontSize = 12.sp, color = com.example.ui.theme.ColorTheme.textSecondary)
                            }
                        }
                        imageError?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 12.sp) }
                    }

                    // ---- Product video (optional) ----
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        FormHeading("Product video (optional)")
                        Text(
                            tr("A short video sells faster. Buyers also see it while scrolling Videos, with a Buy button for this product."),
                            fontSize = 12.sp, lineHeight = 17.sp, color = com.example.ui.theme.ColorTheme.textSecondary
                        )
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = com.example.ui.theme.ColorTheme.background,
                            border = BorderStroke(1.dp, com.example.ui.theme.ColorTheme.border),
                            modifier = Modifier.fillMaxWidth().clickable(enabled = !videoBusy) {
                                videoPickerLauncher.launch(androidx.activity.result.PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly))
                            }.testTag("btn_add_product_video")
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                if (videoBusy) CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = brand)
                                else Icon(Icons.Default.Videocam, null, tint = brand, modifier = Modifier.size(24.dp))
                                Text(
                                    tr(when {
                                        videoBusy -> videoStatus.ifBlank { "Uploading video…" }
                                        videoUrl.isNotBlank() -> "Video added. Tap to change it"
                                        else -> "Add a video"
                                    }),
                                    color = brand, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f)
                                )
                                if (videoUrl.isNotBlank() && !videoBusy) Text(
                                    tr("Remove"), color = MaterialTheme.colorScheme.error, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.clickable {
                                        val u = videoUrl
                                        videoUrl = ""
                                        coroutineScope.launch { try { com.example.data.media.VideoUploader.deleteRemote(repository, u) } catch (_: Throwable) {} }
                                    }
                                )
                            }
                        }
                        videoError?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 12.sp) }
                    }

                    // ---- Details ----
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp), modifier = trackSection("details")) {
                        FormHeading("Details")
                        OutlinedTextField(
                            value = title,
                            onValueChange = {
                                if (it.length <= 100) title = it
                                if (it.isNotBlank()) titleError = null
                            },
                            label = { Text(tr("Product name")) },
                            placeholder = { Text(tr("e.g. Wireless earbuds")) },
                            modifier = Modifier.fillMaxWidth().testTag("input_product_title"),
                            shape = RoundedCornerShape(12.dp),
                            colors = fieldColors,
                            isError = titleError != null,
                            supportingText = { titleError?.let { Text(it) } },
                            singleLine = true
                        )
                        Text(tr("Category"), fontSize = 13.sp, fontWeight = FontWeight.Medium, color = com.example.ui.theme.ColorTheme.textSecondary)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            PRODUCT_CATEGORIES.forEach { cat ->
                                FormChip(text = cat, selected = selectedCategory == cat) { selectedCategory = cat; categoryError = null }
                            }
                        }
                        categoryError?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 12.sp) }
                        OutlinedTextField(
                            value = description,
                            onValueChange = { if (it.length <= 2000) description = it },
                            label = { Text(tr("Description (optional)")) },
                            placeholder = { Text(tr("Condition, size, colour, warranty…")) },
                            modifier = Modifier.fillMaxWidth().testTag("input_product_desc"),
                            shape = RoundedCornerShape(12.dp),
                            colors = fieldColors,
                            supportingText = { Text("${description.length}/2000", color = com.example.ui.theme.ColorTheme.textSecondary) },
                            minLines = 3,
                            maxLines = 6
                        )
                    }

                    // ---- Price ----
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = trackSection("price")) {
                        FormHeading("Price", required = true)
                        OutlinedTextField(
                            value = priceNgnText,
                            onValueChange = { raw ->
                                val cleaned = raw.replace(",", "")
                                if (cleaned.length <= 12 && cleaned.count { c -> c == '.' } <= 1 && cleaned.all { c -> c.isDigit() || c == '.' }) {
                                    priceNgnText = cleaned
                                    val parsed = cleaned.toDoubleOrNull()
                                    if (parsed != null && parsed > 0) priceError = null
                                }
                            },
                            label = { Text(tr("Price in Naira")) },
                            prefix = { Text("₦ ", fontWeight = FontWeight.Bold) },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            modifier = Modifier.fillMaxWidth().testTag("input_product_price"),
                            shape = RoundedCornerShape(12.dp),
                            colors = fieldColors,
                            isError = priceError != null,
                            supportingText = {
                                val shown = priceNgnText.toDoubleOrNull()
                                when {
                                    priceError != null -> Text(tr(priceError ?: ""))
                                    shown != null && shown > 0 -> Text(tr("Buyers will see ₦") + "%,.2f".format(java.util.Locale.US, shown))
                                }
                            },
                            singleLine = true
                        )
                    }

                    // ---- Stock ----
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp), modifier = trackSection("stock")) {
                        FormHeading("Stock", required = true)
                        Text(
                            tr("How many do you have to sell? If it comes in different sizes or colours, set the count for each one further down instead - this box turns off as soon as you add one."),
                            fontSize = 12.sp, lineHeight = 17.sp, color = com.example.ui.theme.ColorTheme.textSecondary
                        )
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            OutlinedTextField(
                                value = stockText,
                                onValueChange = {
                                    if (it.length <= 9 && it.all { c -> c.isDigit() }) { stockText = it; stockError = null }
                                },
                                label = { Text(tr("In stock")) },
                                enabled = !variantsState.hasAnyChoice(),
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(12.dp),
                                colors = fieldColors,
                                isError = stockError != null,
                                supportingText = { Text(stockError ?: if (!variantsState.hasAnyChoice()) tr("units available") else tr("Already set below, for each size or colour")) },
                                singleLine = true
                            )
                        }
                        VariantsEditor(state = variantsState, availablePhotos = capturedImageUris, error = variantError, colors = fieldColors)
                    }

                    // ---- Delivery ----
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp), modifier = trackSection("delivery")) {
                        FormHeading("Delivery", required = true)
                        // Both the zone-price table AND the free-text delivery-time field are the OLDER,
                        // pre-GIGL system: the seller's own per-state price list and a typed promise. A
                        // GIGL-enabled listing has a real courier whose price is quoted live (per order,
                        // from the buyer's actual station/address - see quoteGiglDelivery's own comment in
                        // index.js) and whose delivery time shows up as real tracking, not a number anyone
                        // here can know in advance - so neither applies, and collecting/requiring them was
                        // both pointless busywork for the seller and, for the zone table specifically, a
                        // hard block on publishing if left empty (the earlier version of this screen still
                        // demanded "choose the place for every delivery line" even with GIGL on). Hidden
                        // for GIGL, unchanged for every other listing - see the matching change to what
                        // actually gets validated/saved, a few lines below where this product is built.
                        if (!shipViaGigLogistics) {
                            DeliveryZonesEditor(rows = zoneRows, error = deliveryError, colors = fieldColors)
                            OutlinedTextField(
                                value = deliveryDaysText,
                                onValueChange = { if (it.length <= 40) deliveryDaysText = it },
                                label = { Text(tr("Delivery time (optional)")) },
                                placeholder = { Text(tr("e.g. 2-4 business days")) },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(12.dp),
                                colors = fieldColors,
                                singleLine = true
                            )
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(listOf("1-2 business days", "2-4 business days", "3-7 business days")) { opt ->
                                    FormChip(text = opt, selected = deliveryDaysText == opt) { deliveryDaysText = opt }
                                }
                            }
                        } else {
                            Text(
                                tr("Delivery price and time: both handled live by the courier - priced for the buyer at checkout, then shown as real tracking once this item ships. Nothing to set here."),
                                fontSize = 11.5.sp, lineHeight = 15.sp, color = com.example.ui.theme.ColorTheme.textSecondary
                            )
                        }
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = if (shipViaGigLogistics) brand.copy(alpha = 0.08f) else com.example.ui.theme.ColorTheme.background,
                            border = BorderStroke(1.dp, if (shipViaGigLogistics) brand else com.example.ui.theme.ColorTheme.border),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Icon(Icons.Default.LocalShipping, null, tint = brand, modifier = Modifier.size(20.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(tr("Ship with a tracked courier"), fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = com.example.ui.theme.ColorTheme.textPrimary)
                                        Text(
                                            tr("A real courier picks up and delivers this item, with live tracking. The buyer pays the courier's real cost instead of the fee above."),
                                            fontSize = 11.5.sp, lineHeight = 15.sp, color = com.example.ui.theme.ColorTheme.textSecondary
                                        )
                                    }
                                    Switch(
                                        checked = shipViaGigLogistics,
                                        onCheckedChange = { shipViaGigLogistics = it; if (!it) { weightError = null; giglStationError = null } },
                                        colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = brand),
                                        modifier = Modifier.testTag("switch_gig_logistics")
                                    )
                                }
                                if (shipViaGigLogistics) {
                                    Spacer(Modifier.height(10.dp))
                                    // Plain weight (the original, still-default way) vs. picking one of
                                    // GIGL's own standard box sizes (optional - see
                                    // GiglPackageTypePickerDialog) - either describes the SAME thing
                                    // (this listing's packed size, for GIGL's own pricing/booking), so
                                    // only one is shown/required at a time, never both.
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        FormChip(text = "Enter weight", selected = !useBoxSize) {
                                            useBoxSize = false; weightError = null
                                        }
                                        FormChip(text = "Pick a box size", selected = useBoxSize) {
                                            useBoxSize = true; weightError = null
                                            if (selectedBoxDescription.isBlank()) showPackageTypeDialog = true
                                        }
                                    }
                                    Spacer(Modifier.height(10.dp))
                                    if (useBoxSize) {
                                        if (selectedBoxDescription.isNotBlank()) {
                                            Surface(
                                                shape = RoundedCornerShape(12.dp),
                                                color = com.example.ui.theme.ColorTheme.surface,
                                                border = BorderStroke(1.dp, com.example.ui.theme.ColorTheme.border),
                                                modifier = Modifier.fillMaxWidth()
                                            ) {
                                                Row(
                                                    modifier = Modifier.padding(12.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                                                ) {
                                                    Column(modifier = Modifier.weight(1f)) {
                                                        Text(selectedBoxDescription, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = com.example.ui.theme.ColorTheme.textPrimary)
                                                        Text(
                                                            tr("${selectedBoxLengthCm} × ${selectedBoxHeightCm} × ${selectedBoxWidthCm} cm, ${selectedBoxWeightKg} kg"),
                                                            fontSize = 11.5.sp, color = com.example.ui.theme.ColorTheme.textSecondary
                                                        )
                                                    }
                                                    TextButton(onClick = { showPackageTypeDialog = true }, contentPadding = PaddingValues(0.dp)) {
                                                        Text(tr("Change"), color = brand, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                                    }
                                                }
                                            }
                                        } else {
                                            OutlinedButton(
                                                onClick = { showPackageTypeDialog = true },
                                                modifier = Modifier.fillMaxWidth(),
                                                shape = RoundedCornerShape(12.dp)
                                            ) { Text(tr("Choose a box size")) }
                                        }
                                        weightError?.let {
                                            Spacer(Modifier.height(4.dp))
                                            Text(it, color = MaterialTheme.colorScheme.error, fontSize = 12.sp)
                                        }
                                    } else {
                                        OutlinedTextField(
                                            value = weightKgText,
                                            onValueChange = { raw ->
                                                val cleaned = raw.replace(",", "")
                                                if (cleaned.length <= 8 && cleaned.count { c -> c == '.' } <= 1 && cleaned.all { c -> c.isDigit() || c == '.' }) {
                                                    weightKgText = cleaned
                                                    val parsed = cleaned.toDoubleOrNull()
                                                    if (parsed != null && parsed > 0) weightError = null
                                                }
                                            },
                                            label = { Text(tr("Item weight (kg)")) },
                                            placeholder = { Text(tr("e.g. 1.5")) },
                                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                            modifier = Modifier.fillMaxWidth().testTag("input_product_weight"),
                                            shape = RoundedCornerShape(12.dp),
                                            colors = fieldColors,
                                            isError = weightError != null,
                                            supportingText = { Text(tr(weightError ?: "Packed weight, including box/wrapping - used to price the courier")) },
                                            singleLine = true
                                        )
                                    }
                                    if (currentUser?.giglStationId.isNullOrBlank()) {
                                        Spacer(Modifier.height(10.dp))
                                        Surface(
                                            shape = RoundedCornerShape(10.dp),
                                            color = com.example.ui.theme.ColorTheme.errorBg,
                                            border = BorderStroke(1.dp, com.example.ui.theme.ColorTheme.error.copy(alpha = 0.5f)),
                                            modifier = Modifier.fillMaxWidth()
                                        ) {
                                            Column(modifier = Modifier.padding(10.dp)) {
                                                Text(
                                                    tr(giglStationError ?: "You haven't set your own courier pickup station yet. Buyers won't be able to buy this item until you do."),
                                                    color = com.example.ui.theme.ColorTheme.errorText, fontSize = 12.sp, lineHeight = 16.sp
                                                )
                                                Spacer(Modifier.height(6.dp))
                                                TextButton(onClick = { showSellerGiglStationDialog = true }, contentPadding = PaddingValues(0.dp)) {
                                                    Text(tr("Set Pickup Station Now"), color = brand, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // ---- Who this is listed as: automatic, read-only (see sellAsPageId above) ----
                    if (myShopPages.isNotEmpty()) {
                        Surface(shape = RoundedCornerShape(12.dp), color = com.example.ui.theme.ColorTheme.background, border = BorderStroke(1.dp, com.example.ui.theme.ColorTheme.border), modifier = Modifier.fillMaxWidth()) {
                            Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Icon(if (sellingAsPage != null) Icons.Default.Storefront else Icons.Default.Person, null, tint = brand, modifier = Modifier.size(20.dp))
                                Column {
                                    Text(tr("Selling as ${sellingAsPage?.name ?: "yourself"}"), fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = com.example.ui.theme.ColorTheme.textPrimary)
                                    Text(
                                        tr(if (sellingAsPage != null) "Buyers will see this product in the page's shop. Orders and money go to the page's owner, not to you."
                                        else "To list this as one of your pages instead, switch identity from your Profile first."),
                                        fontSize = 11.5.sp, color = com.example.ui.theme.ColorTheme.textSecondary
                                    )
                                }
                            }
                        }
                    }

                    // ---- Buyer protection note ----
                    Surface(shape = RoundedCornerShape(12.dp), color = com.example.ui.theme.ColorTheme.primaryTint, modifier = Modifier.fillMaxWidth()) {
                        Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Icon(Icons.Default.Shield, null, tint = brand, modifier = Modifier.size(22.dp))
                            Column {
                                Text(tr("Protected by Salog Buyer Protection"), fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = com.example.ui.theme.ColorTheme.textPrimary)
                                Text(
                                    tr("Buyers pay Salog first. You get paid once the buyer confirms they received the item."),
                                    fontSize = 12.sp, lineHeight = 17.sp, color = com.example.ui.theme.ColorTheme.textSecondary
                                )
                            }
                        }
                    }
                }

                // Bottom bar
                Surface(color = com.example.ui.theme.ColorTheme.surface, shadowElevation = 8.dp, tonalElevation = 0.dp, modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 12.dp)) {
                        if (formIssues.isNotEmpty()) {
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = com.example.ui.theme.ColorTheme.errorBg,
                                border = BorderStroke(1.dp, com.example.ui.theme.ColorTheme.error.copy(alpha = 0.5f)),
                                modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp)
                            ) {
                                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Icon(Icons.Default.ErrorOutline, null, tint = Color(0xFFDC2626), modifier = Modifier.size(18.dp))
                                        Text(tr("Please fix before publishing:"), fontWeight = FontWeight.Bold, fontSize = 13.sp, color = com.example.ui.theme.ColorTheme.errorText)
                                    }
                                    formIssues.distinctBy { it.second }.forEach { (key, msg) ->
                                        Text(
                                            "•  $msg",
                                            fontSize = 12.5.sp,
                                            color = com.example.ui.theme.ColorTheme.errorText,
                                            textDecoration = androidx.compose.ui.text.style.TextDecoration.Underline,
                                            modifier = Modifier.fillMaxWidth().clickable { jumpToSection(key) }
                                        )
                                    }
                                }
                            }
                        }
                        submitError?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 12.sp, modifier = Modifier.padding(bottom = 8.dp)) }
                        Button(
                            onClick = {
                                if (isSubmitting || isProcessingImage) return@Button
                                if (videoBusy) {
                                    videoError = "Please wait, the video is still uploading."
                                    return@Button
                                }

                                val price = priceNgnText.trim().toDoubleOrNull()
                                var stock = stockText.trim().toIntOrNull()
                                val (zonesRaw, zonesErrorRaw) = validateZoneRows(zoneRows)
                                // A GIGL listing's delivery price is quoted live by GIGL itself at checkout
                                // (see the Delivery section's own comment above) - the seller's zone table is
                                // moot, so it must never block publishing even left empty/incomplete. Falls
                                // back to an empty map (never null) rather than discarding whatever the
                                // seller may have entered before turning GIGL on - that data is simply
                                // unused while GIGL stays on, not erased.
                                val zones = if (shipViaGigLogistics) (zonesRaw ?: emptyMap()) else zonesRaw
                                val zonesError = if (shipViaGigLogistics) null else zonesErrorRaw
                                val (variants, variantsErr) = validateVariants(variantsState)
                                val authUid = OwnershipUtils.resolveCurrentUid(currentUser)
                                var hasError = false

                                if (title.isBlank()) {
                                    titleError = "Please enter product name"
                                    hasError = true
                                }
                                if (price == null || !price.isFinite() || price <= 0.0) {
                                    priceError = "Please enter a valid price in Naira"
                                    hasError = true
                                }
                                if (selectedCategory.isBlank()) {
                                    categoryError = "Please choose a category"
                                    hasError = true
                                }
                                variantError = variantsErr
                                if (variantsErr != null) hasError = true
                                if (variants != null) stock = variants.totalStock // tracked per option instead; the plain field above is now disabled
                                if (stock == null || stock < 0) {
                                    stockError = "Enter a valid stock quantity (0 or more)"
                                    hasError = true
                                }
                                deliveryError = zonesError
                                if (zones == null) hasError = true
                                val weightKg = weightKgText.trim().toDoubleOrNull()
                                if (shipViaGigLogistics && useBoxSize && selectedBoxDescription.isBlank()) {
                                    weightError = "Please choose a box size"
                                    hasError = true
                                }
                                if (shipViaGigLogistics && !useBoxSize && (weightKg == null || !weightKg.isFinite() || weightKg <= 0.0)) {
                                    weightError = "Enter the item's real weight in kg"
                                    hasError = true
                                }
                                if (shipViaGigLogistics) {
                                    // A seller can be in either pickup mode (see User.giglPickupMode) - this used to
                                    // check giglStationId only, wrongly blocking a seller who had correctly set up
                                    // HOME pickup instead of a branch station.
                                    val giglReady = if (currentUser?.giglPickupMode == "HOME") {
                                        com.example.data.model.GiglHomeAddress.parse(currentUser?.giglHomeAddressJson.orEmpty()).isComplete
                                    } else {
                                        !currentUser?.giglStationId.isNullOrBlank()
                                    }
                                    if (!giglReady) {
                                        giglStationError = if (currentUser?.giglPickupMode == "HOME")
                                            "Finish your courier home pickup address in Wallet before listing this item"
                                        else "Set your courier pickup station before listing this item"
                                        hasError = true
                                    }
                                }
                                if (capturedImageUris.isEmpty()) {
                                    imageError = "Please take a photo with the camera or choose one from your gallery"
                                    hasError = true
                                }
                                if (authUid.isBlank()) {
                                    Toast.makeText(context, tr("Please sign in to list a product."), Toast.LENGTH_SHORT).show()
                                    hasError = true
                                }

                                if (hasError || price == null || stock == null || zones == null) {
                                    val issues = buildList {
                                        imageError?.let { add("photos" to it) }
                                        titleError?.let { add("details" to it) }
                                        categoryError?.let { add("details" to it) }
                                        priceError?.let { add("price" to it) }
                                        stockError?.let { add("stock" to it) }
                                        variantError?.let { add("stock" to it) }
                                        deliveryError?.let { add("delivery" to it) }
                                        weightError?.let { add("delivery" to it) }
                                        giglStationError?.let { add("delivery" to it) }
                                    }
                                    formIssues = issues
                                    issues.firstOrNull()?.let { (key, _) -> jumpToSection(key) }
                                    return@Button
                                }

                                formIssues = emptyList()
                                isSubmitting = true
                                listingSaved = true
                                val seller = currentUser ?: User()
                                val shopPage = sellingAsPage

                                val newProduct = Product(
                                    id = com.example.util.ListingRules.newId(),
                                    title = title.trim(),
                                    description = description.trim(),
                                    priceNgn = price,
                                    stock = stock,
                                    variantsJson = variants?.toJson() ?: "",
                                    imageUrlsJson = com.example.util.Base64ImageHelper.formatMediaUrls(capturedImageUris),
                                    // The Page's own owner, never whoever is actually signing in and
                                    // creating this listing (an admin, say) - see the Sell-as-a-Page
                                    // note on firestore.rules' /products create rule for why.
                                    sellerId = shopPage?.ownerId?.takeIf { it.isNotBlank() } ?: authUid,
                                    sellerName = shopPage?.name ?: seller.displayName.ifBlank { "Merchant" },
                                    sellerAvatar = shopPage?.avatarUrl ?: seller.avatarUrl,
                                    isPageShop = shopPage != null,
                                    pageId = shopPage?.id,
                                    pageName = shopPage?.name,
                                    category = selectedCategory,
                                    deliveryFeeNgn = com.example.util.DeliveryZones.minFee(zones),
                                    deliveryZonesJson = com.example.util.DeliveryZones.toJson(zones),
                                    // GIGL ignores whatever is in the (now-hidden, for GIGL) text field above and
                                    // always gets the same honest, generic phrase - see ProductDetailScreen's
                                    // matching display and the field's own comment above for why.
                                    deliveryDays = if (shipViaGigLogistics) "Tracked live via courier" else deliveryDaysText.trim().ifBlank { "2-4 business days" },
                                    shipViaGigLogistics = shipViaGigLogistics,
                                    // A chosen box's own catalog weight stands in for the typed weight when
                                    // useBoxSize is on, so every existing calculation that already sums
                                    // weightKg * quantity (cart totals etc.) keeps working unchanged either way.
                                    weightKg = if (shipViaGigLogistics) (if (useBoxSize) selectedBoxWeightKg else (weightKg ?: 1.0)) else 1.0,
                                    giglBoxDescription = if (shipViaGigLogistics && useBoxSize) selectedBoxDescription else null,
                                    giglBoxLengthCm = if (shipViaGigLogistics && useBoxSize) selectedBoxLengthCm else null,
                                    giglBoxHeightCm = if (shipViaGigLogistics && useBoxSize) selectedBoxHeightCm else null,
                                    giglBoxWidthCm = if (shipViaGigLogistics && useBoxSize) selectedBoxWidthCm else null,
                                    rating = 0.0f, // a brand-new listing has no rating yet
                                    reviewsCount = 0,
                                    soldCount = 0,
                                    createdAt = System.currentTimeMillis(),
                                    videoUrl = videoUrl
                                )

                                onProductUploaded(newProduct)
                            },
                            enabled = !isSubmitting && !isProcessingImage && !videoBusy,
                            modifier = Modifier.fillMaxWidth().textHeight(52.dp).testTag("btn_publish_product"),
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = brand, contentColor = Color.White)
                        ) {
                            if (isSubmitting) {
                                CircularProgressIndicator(color = Color.White, modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                                Spacer(Modifier.width(8.dp))
                                Text(tr("Publishing…"), fontWeight = FontWeight.Bold)
                            } else {
                                Text(tr("Publish listing"), fontWeight = FontWeight.Bold, fontSize = 15.sp)
                            }
                        }
                    }
                }
            }
        }
    }

    // Camera Permission Rationale Dialog
    if (showCameraRationale) {
        AlertDialog(
            onDismissRequest = { showCameraRationale = false },
            icon = {
                Icon(
                    imageVector = Icons.Default.PhotoCamera,
                    contentDescription = null,
                    tint = SalogPurplePrimary,
                    modifier = Modifier.size(36.dp)
                )
            },
            title = {
                Text(tr("Camera Permission Needed"), fontWeight = FontWeight.Bold)
            },
            text = {
                Text(tr("Salog requires camera access to let you capture real product photos for your Personal Shop listings."))
            },
            confirmButton = {
                Button(
                    onClick = {
                        showCameraRationale = false
                        if (cameraPermissionPermanentlyDenied) {
                            try {
                                context.startActivity(
                                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                        data = Uri.fromParts("package", context.packageName, null)
                                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    }
                                )
                            } catch (e: Exception) {
                                Toast.makeText(context, tr("Open Settings > Apps > Salog > Permissions to allow the camera."), Toast.LENGTH_LONG).show()
                            }
                        } else {
                            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
                ) {
                    Text(if (cameraPermissionPermanentlyDenied) tr("Open Settings") else tr("Grant Permission"), color = com.example.ui.theme.ColorTheme.onPrimary)
                }
            },
            dismissButton = {
                TextButton(onClick = { showCameraRationale = false }) {
                    Text(tr("Cancel"))
                }
            }
        )
    }

    // Lets the seller set their GIG Logistics pickup station right here, the moment they notice
    // it's missing above, instead of having to leave this dialog to find it on their Seller
    // Dashboard. Saves to the same users/{uid}/private/profile fields that dashboard screen uses
    // (see SellerDashboardScreen's own showEditGiglStationDialog for the original of this pattern);
    // currentUser is sourced from a live Firestore listener upstream, so once this succeeds the
    // warning above disappears on its own as soon as the updated profile comes back down.
    if (showSellerGiglStationDialog) {
        com.example.ui.components.GiglStationPickerDialog(
            repository = repository,
            title = "Courier Pickup Station",
            description = "This is the courier branch you will personally drop packages off at, or where their rider picks up from. It is used to price courier delivery exactly for your courier-enabled listings.",
            initialStationId = currentUser?.giglStationId.orEmpty(),
            initialStateName = currentUser?.giglStateName.orEmpty(),
            confirmLabel = "Save",
            onDismiss = { showSellerGiglStationDialog = false },
            onConfirm = { station, stateName ->
                val current = currentUser ?: return@GiglStationPickerDialog
                try {
                    val updatedUser = current.copy(
                        giglStationId = station.id,
                        giglStationName = station.name,
                        giglStateName = stateName
                    )
                    repository.updateCurrentUser(updatedUser)
                    giglStationError = null
                    Toast.makeText(context, tr("Pickup station saved!"), Toast.LENGTH_SHORT).show()
                    showSellerGiglStationDialog = false
                } catch (e: Exception) {
                    Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not save your pickup station. Please try again.")), Toast.LENGTH_SHORT).show()
                }
            }
        )
    }

    if (showPackageTypeDialog) {
        com.example.ui.components.GiglPackageTypePickerDialog(
            repository = repository,
            initialDescription = selectedBoxDescription,
            onDismiss = {
                showPackageTypeDialog = false
                // Opened automatically when the seller tapped "Pick a box size" with nothing chosen
                // yet (see the chip's onClick above) - dismissing without picking anything then
                // leaves them on a dead-end "Choose a box size" button, so this quietly falls back
                // to the weight chip instead, same as if they'd never tapped it.
                if (selectedBoxDescription.isBlank()) useBoxSize = false
            },
            onConfirm = { type ->
                selectedBoxDescription = type.description
                selectedBoxLengthCm = type.lengthCm
                selectedBoxHeightCm = type.heightCm
                selectedBoxWidthCm = type.widthCm
                selectedBoxWeightKg = type.weightKg
                weightError = null
                showPackageTypeDialog = false
            }
        )
    }
}

@Composable
private fun FormHeading(text: String, required: Boolean = false) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(tr(text), fontWeight = FontWeight.Bold, fontSize = 16.sp, color = com.example.ui.theme.ColorTheme.textPrimary)
        if (required) {
            Surface(shape = RoundedCornerShape(6.dp), color = com.example.ui.theme.ColorTheme.errorBg) {
                Text(
                    tr("Required"),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color(0xFFDC2626),
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                )
            }
        }
    }
}

/** One dot + label in the top progress strip (Photos/Details/Price/Stock/Delivery): filled with a
 *  check once that section looks filled in, outlined otherwise. Tapping it scrolls straight there -
 *  the fast way to see what's left and jump to it, without having to scroll around looking for it. */
@Composable
private fun ProgressStep(label: String, done: Boolean, brand: Color, onClick: () -> Unit) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.clickable(onClick = onClick).padding(horizontal = 4.dp, vertical = 2.dp)
    ) {
        Box(
            modifier = Modifier.size(22.dp).clip(CircleShape)
                .background(if (done) brand else com.example.ui.theme.ColorTheme.surfaceVariant)
                .border(1.dp, if (done) brand else com.example.ui.theme.ColorTheme.borderStrong, CircleShape),
            contentAlignment = Alignment.Center
        ) {
            if (done) Icon(Icons.Default.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(14.dp))
        }
        Spacer(Modifier.height(3.dp))
        Text(
            tr(label),
            fontSize = 10.sp,
            fontWeight = if (done) FontWeight.SemiBold else FontWeight.Normal,
            color = if (done) brand else com.example.ui.theme.ColorTheme.textSecondary
        )
    }
}

// internal (not private): SellerDashboardScreen's own AddEditProductDialog reuses this for its
// own "Sell as" picker, so the two product-creation entry points look identical.
@Composable
internal fun FormChip(text: String, selected: Boolean, onClick: () -> Unit) {
    val brand = com.example.ui.theme.ColorTheme.brand
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(20.dp),
        color = if (selected) brand else com.example.ui.theme.ColorTheme.surface,
        border = BorderStroke(1.dp, if (selected) brand else com.example.ui.theme.ColorTheme.border)
    ) {
        Text(
            tr(text),
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
            fontSize = 13.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (selected) Color.White else com.example.ui.theme.ColorTheme.textPrimary
        )
    }
}

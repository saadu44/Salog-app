package com.example.ui.home

import com.example.util.tr
import com.example.ui.components.textHeight
import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import coil.compose.AsyncImage
import com.example.data.model.SalogPage
import com.example.data.model.User
import com.example.data.repository.SalogRepository
import com.example.ui.theme.*
import com.example.util.Base64ImageHelper
import com.example.util.OwnershipUtils
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

/**
 * Representation of an attached photo in the composer.
 */
data class AttachedPhoto(
    val id: String = UUID.randomUUID().toString(),
    val uri: Uri? = null,
    val base64Data: String? = null,
    val displayModel: Any
)

/**
 * Dedicated Full Screen Page for creating and publishing posts to Salog.
 * Features:
 * - Proper window insets handling for top header, status bar, and camera notch.
 * - Multi-image selection (up to 10 photos) with horizontal thumbnail carousel and individual delete badges.
 * - Dedicated video clip picker and preview card.
 * - Soft keyboard and navigation bar insets (imePadding and navigationBarsPadding).
 * - Audience selector (Public, Followers, or Post as Page).
 * - Clean production UI with no mock/placeholder clutter.
 */
@OptIn(ExperimentalMaterial3Api::class)
/** Encodes a photo as base64 JPEG, shrinking until it fits [budget] chars (Firestore docs max 1MB). */
private fun encodeWithinBudget(context: android.content.Context, uri: Uri, budget: Int): String? {
    for ((side, q) in listOf(1280 to 74, 1024 to 70, 800 to 62, 640 to 55, 480 to 50)) {
        val b = Base64ImageHelper.uriToBase64Jpeg(context, uri, side, side, q) ?: return null
        if (b.length <= budget) return b
    }
    return null
}

@Composable
fun CreatePostScreen(
    repository: SalogRepository,
    onBack: () -> Unit,
    onPostPublished: () -> Unit
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()
    val scrollState = rememberScrollState()

    val currentUser by repository.currentUser.collectAsState(initial = User())
    LaunchedEffect(Unit) { repository.ensurePagesSync() }
    val allPagesList by repository.allPages.collectAsState(initial = emptyList())
    val myPageUid by produceState("") { value = try { repository.getCurrentUserId() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { "" } }
    val teamPageIds by produceState(emptyList<String>(), myPageUid) { value = if (myPageUid.isBlank()) emptyList() else com.example.data.pages.PageService.teamPageIds(myPageUid) }
    val pages = remember(allPagesList, myPageUid, teamPageIds) { allPagesList.filter { myPageUid.isNotBlank() && (it.ownerId == myPageUid || it.id in teamPageIds) } }

    // The words being written are kept on the phone until the post is published (PostDraftStore): the
    // box opens with what was there when the screen was last left, however it was left.
    val draftUid = remember { try { com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid.orEmpty() } catch (_: Throwable) { "" } }
    var postContent by remember { mutableStateOf(PostDraftStore.load(context, draftUid)) }
    val postPublished = remember { java.util.concurrent.atomic.AtomicBoolean(false) }
    val latestPostContent by rememberUpdatedState(postContent)
    // a moment after the typing stops...
    LaunchedEffect(postContent) {
        kotlinx.coroutines.delay(400)
        if (!postPublished.get()) PostDraftStore.save(context, draftUid, postContent)
    }
    // ...and on the way out, for what was typed in that last moment
    DisposableEffect(Unit) { onDispose { if (!postPublished.get()) PostDraftStore.save(context, draftUid, latestPostContent) } }

    // Multi-Image State (up to 10 photos)
    val attachedPhotos = remember { mutableStateListOf<AttachedPhoto>() }

    // Video State (mutually exclusive with photos for clarity)
    var attachedVideoUri by remember { mutableStateOf<Uri?>(null) }

    var isProcessingMedia by remember { mutableStateOf(false) }
    var uploadStatus by remember { mutableStateOf("") }
    var processingMessage by remember { mutableStateOf("") }

    // Audience & Profile selection
    var selectedAudience by remember { mutableStateOf("Public") } // "Public", "Followers"
    var showAudienceDialog by remember { mutableStateOf(false) }
    var isPostingAsPage by remember { mutableStateOf(false) }
    var selectedPage by remember { mutableStateOf<SalogPage?>(null) }

    // Default to whichever Page this phone is currently "acting as" (see ActiveIdentityStore /
    // the Profile switcher), same as Facebook pre-selecting the active Page when you compose.
    // Applied once (not re-keyed on every `pages` emission) so it never overwrites a choice the
    // person makes afterwards in the Audience & Identity dialog.
    var appliedIdentityDefault by remember { mutableStateOf(false) }
    LaunchedEffect(pages, myPageUid) {
        if (appliedIdentityDefault || myPageUid.isBlank()) return@LaunchedEffect
        val activeId = com.example.data.identity.ActiveIdentityStore.activePageId()
        if (activeId == null) {
            // Not acting as any Page right now - nothing to wait for, safe to stop checking.
            appliedIdentityDefault = true
            return@LaunchedEffect
        }
        val active = pages.find { it.id == activeId }
        if (active != null) {
            isPostingAsPage = true
            selectedPage = active
            appliedIdentityDefault = true   // only freeze once the default was actually applied
        }
        // else: `pages` (filtered by teamPageIds, a separate Firestore round-trip - see above) may
        // still be missing this Page if the person is an admin/editor rather than its owner, since
        // teamPageIds resolves slower than myPageUid. Leaving appliedIdentityDefault false here lets
        // the next `pages` emission retry, instead of this previously giving up for good the moment
        // myPageUid happened to resolve first - which silently posted as the person instead of the
        // Page they'd switched to, with nothing telling them it had happened.
    }

    // Toolbar expandable helpers
    var showEmojiBar by remember { mutableStateOf(false) }
    var showTagBar by remember { mutableStateOf(false) }
    var showLocationSelector by remember { mutableStateOf(false) }
    var selectedLocation by remember { mutableStateOf<String?>(null) }
    val selectedTags = remember { mutableStateListOf<String>() }

    var isPublishing by remember { mutableStateOf(false) }

    // Intercept system back press
    BackHandler {
        onBack()
    }

    // 1. Android Photo Picker Launcher for Multi-Image Selection (up to 10 photos)
    val multiImagePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(maxItems = 10)
    ) { uris: List<Uri> ->
        if (uris.isNotEmpty()) {
            val remainingSlots = 10 - attachedPhotos.size
            if (remainingSlots <= 0) {
                Toast.makeText(context, tr("Maximum 10 photos reached"), Toast.LENGTH_SHORT).show()
                return@rememberLauncherForActivityResult
            }

            val toProcess = uris.take(remainingSlots)
            if (uris.size > toProcess.size) {
                // Picked more than the remaining slots: say so, instead of the extra ones just
                // quietly never appearing with nothing explaining why.
                Toast.makeText(context, tr("Only added ${toProcess.size} - maximum 10 photos per post"), Toast.LENGTH_SHORT).show()
            }
            isProcessingMedia = true
            coroutineScope.launch(Dispatchers.IO) {
                val processedList = mutableListOf<AttachedPhoto>()
                toProcess.forEachIndexed { index, uri ->
                    withContext(Dispatchers.Main) {
                        processingMessage = "Optimizing photo ${index + 1} of ${toProcess.size}..."
                    }
                    val usedChars = attachedPhotos.sumOf { it.base64Data?.length ?: 0 } + processedList.sumOf { it.base64Data?.length ?: 0 }
                    val perPhoto = 150_000   // preview size only; the sharp photo is uploaded to cloud storage when publishing
                    val base64 = encodeWithinBudget(context, uri, perPhoto)
                    if (base64 != null) {
                        val bitmap = Base64ImageHelper.decodeBase64ToBitmap(base64)
                        processedList.add(
                            AttachedPhoto(
                                uri = uri,
                                base64Data = base64,
                                displayModel = bitmap ?: uri
                            )
                        )
                    }
                }

                withContext(Dispatchers.Main) {
                    attachedPhotos.addAll(processedList)
                    if (processedList.isNotEmpty()) {
                        attachedVideoUri = null // Photos and video are mutually exclusive
                    }
                    isProcessingMedia = false
                    processingMessage = ""
                    if (processedList.isEmpty()) {
                        Toast.makeText(context, tr("Could not process selected photos"), Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
    }

    // 2. Android Photo Picker Launcher for Video Selection
    val videoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) {
            attachedVideoUri = uri
            attachedPhotos.clear() // Clear photos when video is attached
            Toast.makeText(context, tr("Video clip attached"), Toast.LENGTH_SHORT).show()
        }
    }

    // Direct Camera Photo and Video Capture integration
    var showCameraChoiceDialog by remember { mutableStateOf(false) }
    var showCameraPermissionRationale by remember { mutableStateOf(false) }
    var pendingCameraMode by remember { mutableStateOf<String?>(null) } // "PHOTO" or "VIDEO"
    var currentCaptureUri by remember { mutableStateOf<Uri?>(null) }

    // Launcher for capturing a new photo with camera (compressed to Base64)
    val takePictureLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.TakePicture()
    ) { success: Boolean ->
        if (success && currentCaptureUri != null) {
            val uri = currentCaptureUri!!
            if (attachedPhotos.size >= 10) {
                Toast.makeText(context, tr("Maximum 10 photos reached"), Toast.LENGTH_SHORT).show()
                return@rememberLauncherForActivityResult
            }
            isProcessingMedia = true
            processingMessage = "Optimizing captured photo..."
            coroutineScope.launch(Dispatchers.IO) {
                val base64 = encodeWithinBudget(
                    context, uri,
                    150_000
                )
                withContext(Dispatchers.Main) {
                    isProcessingMedia = false
                    processingMessage = ""
                    if (base64 != null) {
                        val bitmap = Base64ImageHelper.decodeBase64ToBitmap(base64)
                        attachedPhotos.add(
                            AttachedPhoto(
                                uri = uri,
                                base64Data = base64,
                                displayModel = bitmap ?: uri
                            )
                        )
                        attachedVideoUri = null
                        Toast.makeText(context, tr("Photo added to post!"), Toast.LENGTH_SHORT).show()
                    } else {
                        Toast.makeText(context, tr("Could not process photo"), Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
    }

    // Launcher for recording a new video with camera
    val captureVideoLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CaptureVideo()
    ) { success: Boolean ->
        if (success && currentCaptureUri != null) {
            attachedVideoUri = currentCaptureUri
            attachedPhotos.clear()
            Toast.makeText(context, tr("Video clip recorded!"), Toast.LENGTH_SHORT).show()
        }
    }

    fun startCameraPhotoCapture() {
        try {
            val photoFile = File(context.cacheDir, "camera_photo_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                photoFile
            )
            currentCaptureUri = uri
            takePictureLauncher.launch(uri)
        } catch (e: Exception) {
            Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not open the camera.")), Toast.LENGTH_SHORT).show()
        }
    }

    fun startCameraVideoCapture() {
        try {
            val videoFile = File(context.cacheDir, "camera_video_${System.currentTimeMillis()}.mp4")
            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                videoFile
            )
            currentCaptureUri = uri
            captureVideoLauncher.launch(uri)
        } catch (e: Exception) {
            Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not open the camera.")), Toast.LENGTH_SHORT).show()
        }
    }

    // Permission launcher for Camera
    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { isGranted: Boolean ->
        if (isGranted) {
            if (pendingCameraMode == "VIDEO") {
                startCameraVideoCapture()
            } else {
                startCameraPhotoCapture()
            }
        } else {
            showCameraPermissionRationale = true
        }
    }

    fun triggerCameraAction(mode: String) {
        pendingCameraMode = mode
        val hasPermission = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED

        if (hasPermission) {
            if (mode == "VIDEO") {
                startCameraVideoCapture()
            } else {
                startCameraPhotoCapture()
            }
        } else {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    val hasMedia = attachedPhotos.isNotEmpty() || attachedVideoUri != null
    val canPublish = (postContent.isNotBlank() || hasMedia) && !isProcessingMedia && !isPublishing

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            Surface(
                color = MaterialTheme.colorScheme.surface,
                shadowElevation = 0.dp,
                border = androidx.compose.foundation.BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .statusBarsPadding()
                        .textHeight(60.dp)      // the bar grows with bigger letters, like the Publish button in it
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    // Back button with accessible touch target
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("create_post_back_button")
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = tr("Navigate Back"),
                            tint = MaterialTheme.colorScheme.onSurface
                        )
                    }

                    // Title
                    Text(
                        text = tr("Create Post"),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                        fontSize = 17.5.sp
                    )

                    // Prominent Publish Button
                    Button(
                        onClick = {
                            if (canPublish) {
                                isPublishing = true
                                coroutineScope.launch {
                                    try {
                                        publishPost(
                                            repository = repository,
                                            context = context,
                                            currentUser = currentUser,
                                            postContent = postContent,
                                            selectedLocation = selectedLocation,
                                            selectedTags = selectedTags,
                                            attachedVideoUri = attachedVideoUri,
                                            attachedPhotos = attachedPhotos,
                                            isPostingAsPage = isPostingAsPage,
                                            selectedPage = selectedPage,
                                            onStatus = { uploadStatus = it },
                                            onPublished = {
                                                // published: there is no draft any more
                                                postPublished.set(true)
                                                PostDraftStore.clear(context, draftUid)
                                                onPostPublished()
                                            }
                                        )
                                    } finally {
                                        isPublishing = false
                                        uploadStatus = ""
                                    }
                                }
                            }
                        },
                        enabled = canPublish,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = com.example.ui.theme.ColorTheme.primary,
                            disabledContainerColor = SalogPurplePrimary.copy(alpha = 0.35f),
                            contentColor = com.example.ui.theme.ColorTheme.onPrimary,
                            disabledContentColor = com.example.ui.theme.ColorTheme.onPrimary.copy(alpha = 0.6f)
                        ),
                        shape = RoundedCornerShape(20.dp),
                        contentPadding = PaddingValues(horizontal = 20.dp, vertical = 8.dp),
                        modifier = Modifier
                            .textHeight(40.dp)
                            .testTag("publish_post_button")
                    ) {
                        if (isPublishing) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                color = com.example.ui.theme.ColorTheme.onPrimary,
                                strokeWidth = 2.dp
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                        }
                        Text(
                            text = if (isPublishing) uploadStatus.ifBlank { tr("Publishing...") } else tr("Publish"),
                            fontWeight = FontWeight.Bold,
                            fontSize = 14.sp
                        )
                    }
                }
            }
        },
        bottomBar = {
            // Clean bottom toolbar anchored with both IME and navigation insets
            Surface(
                color = MaterialTheme.colorScheme.surface,
                shadowElevation = 0.dp,
                border = androidx.compose.foundation.BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier
                    .fillMaxWidth()
                    .imePadding()
                    .navigationBarsPadding()
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    // Quick Emoji Picker Tray
                    AnimatedVisibility(visible = showEmojiBar) {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                val emojis = listOf("🚀", "₦", "💎", "✨", "🔥", "👍", "🛒", "⚡", "🎉", "❤️")
                                emojis.forEach { emoji ->
                                    Text(
                                        text = emoji,
                                        fontSize = 22.sp,
                                        modifier = Modifier
                                            .clickable {
                                                postContent = (postContent + emoji).take(1000)
                                            }
                                            .padding(4.dp)
                                    )
                                }
                            }
                        }
                    }

                    // Quick Tag Suggestions Tray
                    AnimatedVisibility(visible = showTagBar) {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            LazyRow(
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                val commonTags = listOf("#Salog", "#Marketplace", "#ForSale", "#BuyerProtected", "#Business", "#Community")
                                items(commonTags) { tag ->
                                    val isAdded = selectedTags.contains(tag)
                                    FilterChip(
                                        selected = isAdded,
                                        onClick = {
                                            if (isAdded) selectedTags.remove(tag) else selectedTags.add(tag)
                                        },
                                        label = { Text(tag, fontSize = 12.sp, fontWeight = FontWeight.Medium) },
                                        colors = FilterChipDefaults.filterChipColors(
                                            selectedContainerColor = com.example.ui.theme.ColorTheme.brand.copy(alpha = 0.12f),
                                            selectedLabelColor = com.example.ui.theme.ColorTheme.brand
                                        )
                                    )
                                }
                            }
                        }
                    }

                    // Quick Location Suggestions Tray
                    AnimatedVisibility(visible = showLocationSelector) {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            LazyRow(
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                val locations = listOf("Salog Community", "San Francisco, CA", "London, UK", "Singapore", "Tokyo, Japan")
                                items(locations) { loc ->
                                    val isChosen = selectedLocation == loc
                                    FilterChip(
                                        selected = isChosen,
                                        onClick = {
                                            selectedLocation = if (isChosen) null else loc
                                        },
                                        leadingIcon = {
                                            Icon(imageVector = Icons.Default.LocationOn, contentDescription = null, modifier = Modifier.size(14.dp))
                                        },
                                        label = { Text(if (loc == "Salog Community") tr(loc) else loc, fontSize = 12.sp) },  // the cities are names, said as they are
                                        colors = FilterChipDefaults.filterChipColors(
                                            selectedContainerColor = com.example.ui.theme.ColorTheme.brand.copy(alpha = 0.12f),
                                            selectedLabelColor = com.example.ui.theme.ColorTheme.brand
                                        )
                                    )
                                }
                            }
                        }
                    }

                    // Main Action Row
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            // 1. Camera Button (Take Photo or Video)
                            IconButton(
                                onClick = { showCameraChoiceDialog = true },
                                modifier = Modifier
                                    .size(44.dp)
                                    .testTag("camera_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Default.PhotoCamera,
                                    contentDescription = tr("Take Photo or Video with Camera"),
                                    tint = ColorTheme.brand
                                )
                            }

                            // 2. Multi-Photos Picker Button (Up to 10 photos)
                            IconButton(
                                onClick = {
                                    val remaining = 10 - attachedPhotos.size
                                    if (remaining <= 0) {
                                        Toast.makeText(context, tr("Maximum 10 photos attached"), Toast.LENGTH_SHORT).show()
                                    } else {
                                        multiImagePickerLauncher.launch(
                                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                        )
                                    }
                                },
                                modifier = Modifier
                                    .size(44.dp)
                                    .testTag("multi_image_picker_button")
                            ) {
                                BadgedBox(
                                    badge = {
                                        if (attachedPhotos.isNotEmpty()) {
                                            Badge(
                                                containerColor = com.example.ui.theme.ColorTheme.primary,
                                                contentColor = com.example.ui.theme.ColorTheme.onPrimary
                                            ) {
                                                Text("${attachedPhotos.size}")
                                            }
                                        }
                                    }
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.PhotoLibrary,
                                        contentDescription = tr("Upload Photos from Gallery (Up to 10)"),
                                        tint = ColorTheme.brand
                                    )
                                }
                            }

                            // 3. Separate Video Picker Button
                            IconButton(
                                onClick = {
                                    videoPickerLauncher.launch(
                                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)
                                    )
                                },
                                modifier = Modifier
                                    .size(44.dp)
                                    .testTag("video_picker_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Videocam,
                                    contentDescription = tr("Attach Video Clip"),
                                    tint = if (attachedVideoUri != null) SalogPurplePrimary else MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }

                            // 4. Tag Button
                            IconButton(
                                onClick = { showTagBar = !showTagBar },
                                modifier = Modifier
                                    .size(44.dp)
                                    .testTag("tag_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Default.AlternateEmail,
                                    contentDescription = tr("Tag Topics or Friends"),
                                    tint = if (showTagBar || selectedTags.isNotEmpty()) SalogPurplePrimary else MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }

                            // 5. Emoji Button
                            IconButton(
                                onClick = { showEmojiBar = !showEmojiBar },
                                modifier = Modifier
                                    .size(44.dp)
                                    .testTag("emoji_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Default.SentimentSatisfiedAlt,
                                    contentDescription = tr("Insert Emoji"),
                                    tint = if (showEmojiBar) SalogPurplePrimary else MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }

                            // 6. Location Button
                            IconButton(
                                onClick = { showLocationSelector = !showLocationSelector },
                                modifier = Modifier
                                    .size(44.dp)
                                    .testTag("location_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Default.LocationOn,
                                    contentDescription = tr("Add Location"),
                                    tint = if (showLocationSelector || selectedLocation != null) SalogPurplePrimary else MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }

                        // Character Count Indicator
                        Text(
                            text = "${postContent.length}/1000",
                            fontSize = 11.5.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(end = 8.dp)
                        )
                    }
                }
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .verticalScroll(scrollState)
                .padding(horizontal = 16.dp, vertical = 12.dp)
        ) {
            // User Header + Audience Selector
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Avatar
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .border(1.dp, ColorTheme.border, CircleShape)
                ) {
                    val avatarUrl: Any = (if (isPostingAsPage && selectedPage != null) selectedPage!!.avatarUrl else currentUser?.avatarUrl.orEmpty())
                        .let { if (it.isBlank()) com.example.R.drawable.default_avatar else it }
                    AsyncImage(
                        model = avatarUrl,
                        contentDescription = tr("User Avatar"),
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                }

                Spacer(modifier = Modifier.width(12.dp))

                Column {
                    // Display Name
                    Text(
                        text = if (isPostingAsPage && selectedPage != null) selectedPage!!.name else (currentUser?.displayName?.takeIf { it.isNotBlank() } ?: tr("Member")),
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.5.sp,
                        color = MaterialTheme.colorScheme.onSurface
                    )

                    Spacer(modifier = Modifier.height(3.dp))

                    // Audience Selector Pill (Public / Followers / Page)
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier
                            .clickable { showAudienceDialog = true }
                            .testTag("audience_selector_pill")
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            val audienceIcon = when {
                                isPostingAsPage -> Icons.Default.Storefront
                                selectedAudience == "Followers" -> Icons.Default.Group
                                else -> Icons.Default.Public
                            }
                            Icon(
                                imageVector = audienceIcon,
                                contentDescription = null,
                                modifier = Modifier.size(12.dp),
                                tint = SalogPurplePrimary
                            )
                            Text(
                                text = if (isPostingAsPage) tr("Page • ${selectedPage?.name ?: "Page"}") else tr(selectedAudience),
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                            Icon(
                                imageVector = Icons.Default.ArrowDropDown,
                                contentDescription = tr("Select Audience"),
                                modifier = Modifier.size(14.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Active Chips (Location / Tags)
            if (selectedLocation != null || selectedTags.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    if (selectedLocation != null) {
                        AssistChip(
                            onClick = { selectedLocation = null },
                            label = { Text("📍 $selectedLocation", fontSize = 11.5.sp) },
                            trailingIcon = {
                                Icon(Icons.Default.Close, contentDescription = tr("Remove location"), modifier = Modifier.size(12.dp))
                            }
                        )
                    }
                    selectedTags.take(4).forEach { tag ->
                        AssistChip(
                            onClick = { selectedTags.remove(tag) },
                            label = { Text(tag, fontSize = 11.5.sp, color = SalogPurplePrimary) },
                            trailingIcon = {
                                Icon(Icons.Default.Close, contentDescription = tr("Remove tag"), modifier = Modifier.size(12.dp))
                            }
                        )
                    }
                }
            }

            // Spacious, Borderless Auto-Expanding Text Input Area
            OutlinedTextField(
                value = postContent,
                onValueChange = { postContent = it.take(1000) },
                placeholder = {
                    Text(
                        text = tr("What's happening?"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                        fontSize = 16.sp,
                        lineHeight = 22.sp
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 140.dp)
                    .testTag("create_post_text_field"),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = Color.Transparent,
                    unfocusedBorderColor = Color.Transparent,
                    disabledBorderColor = Color.Transparent,
                    focusedContainerColor = Color.Transparent,
                    unfocusedContainerColor = Color.Transparent,
                    focusedTextColor = MaterialTheme.colorScheme.onSurface,
                    unfocusedTextColor = MaterialTheme.colorScheme.onSurface
                ),
                textStyle = MaterialTheme.typography.bodyLarge.copy(
                    fontSize = 16.5.sp,
                    lineHeight = 23.sp
                )
            )

            // Progress banner while optimizing images or videos
            if (isProcessingMedia) {
                Spacer(modifier = Modifier.height(10.dp))
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                    border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(20.dp),
                            color = SalogPurplePrimary,
                            strokeWidth = 2.dp
                        )
                        Text(
                            text = tr(processingMessage.ifBlank { "Processing media..." }),
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
            }

            // 1. MULTI-IMAGE HORIZONTAL PREVIEW CAROUSEL (UP TO 10 PHOTOS)
            if (attachedPhotos.isNotEmpty()) {
                Spacer(modifier = Modifier.height(14.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = tr("${attachedPhotos.size}/10 photos"),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = ColorTheme.textSecondary
                    )

                    TextButton(
                        onClick = { attachedPhotos.clear() },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp)
                    ) {
                        Text(tr("Clear All"), fontSize = 11.5.sp, color = MaterialTheme.colorScheme.error)
                    }
                }

                Spacer(modifier = Modifier.height(6.dp))

                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    contentPadding = PaddingValues(vertical = 4.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    items(attachedPhotos.distinctBy { it.id }, key = { it.id }) { photo ->
                        Box(
                            modifier = Modifier
                                .size(112.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .border(1.dp, ColorTheme.border, RoundedCornerShape(10.dp))
                        ) {
                            AsyncImage(
                                model = photo.displayModel,
                                contentDescription = tr("Attached Photo Thumbnail"),
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize()
                            )

                            // Individual Delete/Close ("X") badge overlay
                            IconButton(
                                onClick = { attachedPhotos.remove(photo) },
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .padding(4.dp)
                                    .size(26.dp)
                                    .background(Color.Black.copy(alpha = 0.72f), CircleShape)
                                    .testTag("remove_photo_${photo.id}")
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Close,
                                    contentDescription = tr("Remove this photo"),
                                    tint = Color.White,
                                    modifier = Modifier.size(15.dp)
                                )
                            }
                        }
                    }

                    // "Add More" tile if fewer than 10 images are currently selected
                    if (attachedPhotos.size < 10) {
                        item {
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = ColorTheme.surfaceVariant,
                                border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
                                modifier = Modifier
                                    .size(112.dp)
                                    .clickable {
                                        multiImagePickerLauncher.launch(
                                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                        )
                                    }
                                    .testTag("add_more_photos_tile")
                            ) {
                                Column(
                                    modifier = Modifier.fillMaxSize(),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.AddPhotoAlternate,
                                        contentDescription = tr("Add More Photos"),
                                        tint = SalogPurplePrimary,
                                        modifier = Modifier.size(28.dp)
                                    )
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(
                                        text = tr("Add More"),
                                        fontSize = 11.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = SalogPurplePrimary
                                    )
                                    Text(
                                        text = tr("(${10 - attachedPhotos.size} left)"),
                                        fontSize = 9.5.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 2. SEPARATE DEDICATED VIDEO PREVIEW CARD
            if (attachedVideoUri != null) {
                Spacer(modifier = Modifier.height(14.dp))

                Card(
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("video_preview_card")
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(170.dp)
                            .background(
                                Color(0xFF14171A)
                            )
                    ) {
                        // Play Icon Center Visual
                        Column(
                            modifier = Modifier.align(Alignment.Center),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Surface(
                                shape = CircleShape,
                                color = SalogPurplePrimary.copy(alpha = 0.85f),
                                modifier = Modifier.size(48.dp)
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(
                                        imageVector = Icons.Default.PlayArrow,
                                        contentDescription = null,
                                        tint = Color.White,
                                        modifier = Modifier.size(28.dp)
                                    )
                                }
                            }
                            Text(
                                text = tr("Video Clip Ready"),
                                color = Color.White,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = tr("Attached from device storage"),
                                color = Color.White.copy(alpha = 0.7f),
                                fontSize = 11.sp
                            )
                        }

                        // Close (X) button at top-right to remove video
                        IconButton(
                            onClick = { attachedVideoUri = null },
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .padding(8.dp)
                                .size(32.dp)
                                .background(Color.Black.copy(alpha = 0.65f), CircleShape)
                                .testTag("remove_video_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.Close,
                                contentDescription = tr("Remove Video"),
                                tint = Color.White,
                                modifier = Modifier.size(18.dp)
                            )
                        }

                        // Video Badge Pill at bottom-start
                        Surface(
                            color = SalogPurplePrimary.copy(alpha = 0.9f),
                            shape = RoundedCornerShape(6.dp),
                            modifier = Modifier
                                .align(Alignment.BottomStart)
                                .padding(10.dp)
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Videocam,
                                    contentDescription = null,
                                    tint = Color.White,
                                    modifier = Modifier.size(13.dp)
                                )
                                Text(
                                    text = tr("VIDEO"),
                                    color = Color.White,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 10.sp
                                )
                            }
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(100.dp))
        }
    }

    // This screen's three dialogs (audience picker, camera choice, camera permission) each
    // live in their own function below, instead of being written out in full here.
    if (showAudienceDialog) {
        // Who you're posting AS (Personal, or a Page) is no longer chosen here - it is set
        // automatically from whichever identity the Profile switcher has active (see the
        // LaunchedEffect above / ActiveIdentityStore), same as everywhere else in the app. This
        // dialog only ever adjusts Public/Followers now, so it must never touch isPostingAsPage -
        // it used to reset it to false on every Public/Followers tap, which was harmless back when
        // the same dialog could also set it back to true, but would otherwise strand a Page post
        // back on Personal with no way in this dialog to switch back.
        CreatePostAudienceDialog(
            selectedAudience = selectedAudience,
            onDismiss = { showAudienceDialog = false },
            onSelectPublic = {
                selectedAudience = "Public"
                showAudienceDialog = false
            },
            onSelectFollowers = {
                selectedAudience = "Followers"
                showAudienceDialog = false
            }
        )
    }

    if (showCameraChoiceDialog) {
        CreatePostCameraChoiceDialog(
            onDismiss = { showCameraChoiceDialog = false },
            onTakePhoto = {
                showCameraChoiceDialog = false
                triggerCameraAction("PHOTO")
            },
            onRecordVideo = {
                showCameraChoiceDialog = false
                triggerCameraAction("VIDEO")
            }
        )
    }

    if (showCameraPermissionRationale) {
        CreatePostCameraPermissionDialog(
            onDismiss = { showCameraPermissionRationale = false },
            onAllowCamera = {
                showCameraPermissionRationale = false
                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            }
        )
    }
}

// ==============================================================================
// PUBLISHING
// Split out of CreatePostScreen so the upload/publish steps can be read and
// changed on their own.
// ==============================================================================

/** Uploads any attached media, builds the final post and publishes it. Shows its own toasts. */
private suspend fun publishPost(
    repository: SalogRepository,
    context: android.content.Context,
    currentUser: User?,
    postContent: String,
    selectedLocation: String?,
    selectedTags: List<String>,
    attachedVideoUri: Uri?,
    attachedPhotos: List<AttachedPhoto>,
    isPostingAsPage: Boolean,
    selectedPage: SalogPage?,
    onStatus: (String) -> Unit,
    onPublished: () -> Unit
) {
    var uploadedVideo: String? = null   // put up in cloud storage, and not yet part of a post
    try {
        val authUid = OwnershipUtils.resolveCurrentUid(currentUser)
        require(authUid.isNotBlank()) { "User must be authenticated to create posts" }

        // Build post content including tags and location if selected
        var finalContent = postContent.trim()
        if (selectedLocation != null) {
            finalContent += "\n📍 $selectedLocation"
        }
        if (selectedTags.isNotEmpty()) {
            finalContent += "\n" + selectedTags.joinToString(" ")
        }

        // A video is uploaded to our cloud storage first, so EVERYONE can watch it
        // (a path inside this phone would work only here).
        val videoPublicUrl: String? = attachedVideoUri?.let { picked ->
            com.example.data.media.VideoUploader.upload(
                context = context,
                repository = repository,
                source = picked,
                withPoster = true,
                onStatus = onStatus
            )
        }
        uploadedVideo = videoPublicUrl
        onStatus("Publishing...")

        val mediaUrlsString = when {
            videoPublicUrl != null -> videoPublicUrl
            attachedPhotos.isNotEmpty() -> {
                // Photos live in cloud storage (sharp, and the post stays tiny). No heavy in-post fallback.
                val remote = try {
                    attachedPhotos.mapIndexed { i, ph ->
                        val src = ph.uri ?: throw IllegalStateException("This photo could not be read.")
                        com.example.data.media.ImageUploader.upload(context, repository, src) { onStatus("Photo ${i + 1}/${attachedPhotos.size}: $it") }
                    }
                } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                  catch (e: com.example.data.media.VideoUploadException) { throw e }
                  catch (e: Exception) { throw IllegalStateException("Could not upload the photos. Check your internet and try again.") }
                Base64ImageHelper.formatMediaUrls(remote)
            }
            else -> ""
        }

        val finalMediaType = when {
            attachedVideoUri != null -> "VIDEO"
            attachedPhotos.size > 1 -> "COLLAGE"
            attachedPhotos.size == 1 -> "IMAGE"
            else -> "TEXT"
        }

        val detected = com.example.util.ContentCategoryDetector.detect(finalContent)
        val combinedTags = (selectedTags.toList() + detected.tags).distinct()

        val made = repository.createPost(
            content = finalContent,
            mediaUrls = mediaUrlsString,
            mediaType = finalMediaType,
            isPagePost = isPostingAsPage,
            pageId = if (isPostingAsPage) selectedPage?.id else null,
            pageName = if (isPostingAsPage) selectedPage?.name else null,
            authorUid = authUid,
            category = detected.category,
            tags = combinedTags
        )
        if (!made) throw IllegalStateException("Could not publish the post. Please try again.")
        uploadedVideo = null   // it belongs to the post now
        Toast.makeText(context, tr("Post published successfully!"), Toast.LENGTH_SHORT).show()
        onPublished()
    } catch (e: kotlinx.coroutines.CancellationException) {
        uploadedVideo?.let { com.example.data.media.ImageUploader.deleteQuietly(repository, it) }   // and its poster (deleteRemote)
        throw e
    } catch (e: Exception) {
        // The video was put up but the post was not made: it is taken down again (with its poster), not left
        // in cloud storage for good with nothing pointing at it. (Until 28 November 2026 it was left.)
        uploadedVideo?.let { com.example.data.media.ImageUploader.deleteQuietly(repository, it) }   // and its poster (deleteRemote)
        Toast.makeText(context, com.example.util.tr(com.example.util.friendlyError(e, "Could not publish the post. Please try again.")), Toast.LENGTH_LONG).show()
    }
}

// ==============================================================================
// DIALOGS
// Split out of CreatePostScreen so a given dialog can be found and changed on
// its own.
// ==============================================================================

@Composable
private fun CreatePostAudienceDialog(
    selectedAudience: String,
    onDismiss: () -> Unit,
    onSelectPublic: () -> Unit,
    onSelectFollowers: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                text = tr("Select Audience"),
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
                color = MaterialTheme.colorScheme.onSurface
            )
        },
        text = {
            // Who you're posting AS (Personal or a Page) is a separate, automatic choice - see
            // the identity pill above this dialog and ActiveIdentityStore. This only picks who
            // can see the post.
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                // Option 1: Public
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = if (selectedAudience == "Public") SalogPurplePrimary.copy(alpha = 0.12f) else MaterialTheme.colorScheme.surfaceVariant,
                    border = androidx.compose.foundation.BorderStroke(
                        1.dp,
                        if (selectedAudience == "Public") SalogPurplePrimary else MaterialTheme.colorScheme.outlineVariant
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onSelectPublic() }
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(Icons.Default.Public, contentDescription = null, tint = SalogPurplePrimary)
                        Column {
                            Text(tr("Public (Anyone on Salog)"), fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                            Text(tr("Visible to all users in the For You feed"), fontSize = 11.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }

                // Option 2: Followers Only
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = if (selectedAudience == "Followers") SalogPurplePrimary.copy(alpha = 0.12f) else MaterialTheme.colorScheme.surfaceVariant,
                    border = androidx.compose.foundation.BorderStroke(
                        1.dp,
                        if (selectedAudience == "Followers") SalogPurplePrimary else MaterialTheme.colorScheme.outlineVariant
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onSelectFollowers() }
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(Icons.Default.Group, contentDescription = null, tint = SalogPurplePrimary)
                        Column {
                            Text(tr("Followers Only"), fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                            Text(tr("Visible only to members who follow you"), fontSize = 11.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(tr("Close"), color = SalogPurplePrimary)
            }
        }
    )
}

@Composable
private fun CreatePostCameraChoiceDialog(
    onDismiss: () -> Unit,
    onTakePhoto: () -> Unit,
    onRecordVideo: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.PhotoCamera,
                    contentDescription = null,
                    tint = SalogPurplePrimary
                )
                Text(
                    text = tr("Camera Capture"),
                    fontWeight = FontWeight.Bold,
                    fontSize = 18.sp,
                    color = MaterialTheme.colorScheme.onSurface
                )
            }
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = tr("Capture fresh media directly using your device camera:"),
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )

                // Option 1: Take Photo
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onTakePhoto() }
                        .testTag("take_photo_camera_action")
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Surface(
                            shape = CircleShape,
                            color = SalogPurplePrimary.copy(alpha = 0.12f),
                            modifier = Modifier.size(42.dp)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    imageVector = Icons.Default.CameraAlt,
                                    contentDescription = null,
                                    tint = SalogPurplePrimary,
                                    modifier = Modifier.size(22.dp)
                                )
                            }
                        }
                        Column {
                            Text(tr("Take Photo"), fontWeight = FontWeight.Bold, fontSize = 14.5.sp)
                            Text(tr("Capture a new picture for your post"), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }

                // Option 2: Record Video
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onRecordVideo() }
                        .testTag("record_video_camera_action")
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Surface(
                            shape = CircleShape,
                            color = SalogPurplePrimary.copy(alpha = 0.12f),
                            modifier = Modifier.size(42.dp)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    imageVector = Icons.Default.Videocam,
                                    contentDescription = null,
                                    tint = SalogPurplePrimary,
                                    modifier = Modifier.size(22.dp)
                                )
                            }
                        }
                        Column {
                            Text(tr("Record Video"), fontWeight = FontWeight.Bold, fontSize = 14.5.sp)
                            Text(tr("Record a video clip to share with members"), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(tr("Cancel"), color = SalogPurplePrimary)
            }
        }
    )
}

@Composable
private fun CreatePostCameraPermissionDialog(
    onDismiss: () -> Unit,
    onAllowCamera: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = {
            Icon(
                imageVector = Icons.Default.PhotoCamera,
                contentDescription = null,
                tint = SalogPurplePrimary,
                modifier = Modifier.size(32.dp)
            )
        },
        title = {
            Text(
                text = tr("Camera Permission Required"),
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
                color = MaterialTheme.colorScheme.onSurface
            )
        },
        text = {
            Text(
                text = tr("Salog needs camera access so you can snap new photos or record videos to publish directly to the feed. Please grant camera permission to continue."),
                fontSize = 13.5.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                lineHeight = 19.sp
            )
        },
        confirmButton = {
            Button(
                onClick = onAllowCamera,
                colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary)
            ) {
                Text(tr("Allow Camera"), color = com.example.ui.theme.ColorTheme.onPrimary)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(tr("Not Now"), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    )
}

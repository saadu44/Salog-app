package com.example.ui.orders

import com.example.util.tr
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.platform.LocalContext
import com.example.data.repository.SalogRepository
import kotlinx.coroutines.launch
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.example.data.model.Order
import com.example.ui.theme.*

@Composable
fun RaiseDisputeDialog(
    order: Order,
    repository: SalogRepository,
    onDismiss: () -> Unit,
    onSubmitDispute: (reason: String, photoUrls: List<String>) -> Unit
) {
    var photoUrls by remember { mutableStateOf(listOf<String>()) }
    // Whether the dispute was actually submitted. Lets onDispose below tell a legitimately-attached
    // set of evidence photos (leave them alone) apart from ones abandoned by cancelling/backing out
    // of this dialog (orphaned uploads - delete them).
    var dialogSubmitted by remember { mutableStateOf(false) }
    var selectedReasonCategory by remember { mutableStateOf("Item not received") }
    var detailedNotes by remember { mutableStateOf("") }
    val commonReasons = listOf(
        "Item not received",
        "Item significantly damaged",
        "Counterfeit or incorrect product",
        "Package tracking stagnant",
        "Other dispute issue"
    )

    DisposableEffect(Unit) {
        onDispose { if (!dialogSubmitted) photoUrls.forEach { com.example.data.media.ImageUploader.deleteQuietly(repository, it) } }
    }

    Dialog(onDismissRequest = onDismiss) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .testTag("raise_dispute_dialog"),
            shape = RoundedCornerShape(20.dp),
            colors = CardDefaults.cardColors(containerColor = SalogSurface),
            border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFEF4444).copy(alpha = 0.8f))
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    // This dialog uses the plain, wrap-content Dialog sizing (a Card centered on
                    // screen, not the full-screen style used elsewhere in orders/). With 5 reason
                    // options plus the banner, notes field and photo picker, its natural height
                    // regularly exceeds the screen - especially with the keyboard up while typing
                    // notes - and without a scroll modifier the Cancel/Submit row at the bottom just
                    // renders past the visible/dialog-window bounds with no way to reach it, exactly
                    // as reported ("ba a gani kuma baya scroll"). verticalScroll makes the whole
                    // dialog body (including the button row) scroll to fit whatever height the
                    // dialog window actually has.
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp)
            ) {
                // Header
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .clip(CircleShape)
                                .background(Color(0xFFEF4444).copy(alpha = 0.2f)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Warning,
                                contentDescription = null,
                                tint = Color(0xFFEF4444),
                                modifier = Modifier.size(20.dp)
                            )
                        }
                        Column {
                            Text(
                                text = tr("Raise a Dispute"),
                                color = ColorTheme.textPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 16.sp
                            )
                            Text(
                                text = tr("Order #${order.orderNumber}"),
                                color = SalogTextSecondary,
                                fontSize = 11.5.sp
                            )
                        }
                    }
                    IconButton(onClick = onDismiss) {
                        Icon(imageVector = Icons.Default.Close, contentDescription = tr("Close"), tint = SalogTextSecondary)
                    }
                }

                Spacer(modifier = Modifier.height(10.dp))

                // Info banner
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = Color(0xFFEF4444).copy(alpha = 0.1f),
                    border = androidx.compose.foundation.BorderStroke(0.8.dp, Color(0xFFEF4444).copy(alpha = 0.3f))
                ) {
                    Row(
                        modifier = Modifier.padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(imageVector = Icons.Default.Security, contentDescription = null, tint = Color(0xFFEF4444), modifier = Modifier.size(18.dp))
                        Text(
                            text = tr("Opening a dispute pauses and freezes the Buyer Protection. Funds will not be released until resolved or mediated."),
                            color = ColorTheme.errorText,
                            fontSize = 11.sp,
                            lineHeight = 15.sp
                        )
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))

                Text(
                    text = tr("What went wrong?"),
                    color = ColorTheme.textPrimary,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 12.5.sp
                )

                Spacer(modifier = Modifier.height(6.dp))

                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    commonReasons.forEach { reason ->
                        val isSelected = selectedReasonCategory == reason
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = if (isSelected) SalogPurplePrimary.copy(alpha = 0.2f) else SalogSurfaceVariant,
                            border = androidx.compose.foundation.BorderStroke(
                                1.dp,
                                if (isSelected) SalogPurplePrimary else SalogSurfaceBorder
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { selectedReasonCategory = reason }
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                RadioButton(
                                    selected = isSelected,
                                    onClick = { selectedReasonCategory = reason },
                                    colors = RadioButtonDefaults.colors(selectedColor = com.example.ui.theme.ColorTheme.brand)
                                )
                                Text(
                                    text = tr(reason),
                                    color = if (isSelected) ColorTheme.textPrimary else SalogTextSecondary,
                                    fontSize = 12.sp
                                )
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(10.dp))

                OutlinedTextField(
                    value = detailedNotes,
                    onValueChange = { detailedNotes = it },
                    label = { Text(tr("Details & Evidence Description")) },
                    placeholder = { Text(tr("Describe the problem with delivery, tracking, or items...")) },
                    modifier = Modifier.fillMaxWidth(),
                    maxLines = 3,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = com.example.ui.theme.ColorTheme.brand,
                        unfocusedBorderColor = SalogSurfaceBorder
                    )
                )

                Spacer(modifier = Modifier.height(10.dp))
                EvidencePhotoPicker(repository = repository, urls = photoUrls, onChange = { photoUrls = it })

                Spacer(modifier = Modifier.height(14.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    OutlinedButton(
                        onClick = onDismiss,
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Text(tr("Cancel"), color = SalogTextSecondary)
                    }

                    Button(
                        onClick = {
                            val finalReason = if (detailedNotes.isNotBlank()) "$selectedReasonCategory: ${detailedNotes.trim()}" else selectedReasonCategory
                            dialogSubmitted = true
                            onSubmitDispute(finalReason, photoUrls)
                            onDismiss()
                        },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFDC2626))
                    ) {
                        Text(tr("Submit dispute"), color = Color.White, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

/** Up to 3 photos as proof (what arrived, parcel receipt, etc.). Uploaded straight away; returns the addresses. */
@Composable
fun EvidencePhotoPicker(repository: SalogRepository, urls: List<String>, onChange: (List<String>) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        if (uri == null || busy) return@rememberLauncherForActivityResult
        busy = true
        scope.launch {
            try {
                val url = com.example.data.media.ImageUploader.upload(context, repository, uri)
                onChange((urls + url).take(3))
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Throwable) {
                Toast.makeText(context, tr("Photo could not be uploaded. Try again."), Toast.LENGTH_SHORT).show()
            } finally { busy = false }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(tr("Photos as proof (optional, up to 3)"), color = ColorTheme.textPrimary, fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(
                onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                enabled = !busy && urls.size < 3,
                shape = RoundedCornerShape(10.dp)
            ) { Text(if (busy) tr("Uploading...") else tr("Add photo"), fontSize = 12.sp) }
            Text(tr("${urls.size}/3 added"), color = SalogTextSecondary, fontSize = 11.5.sp)
            if (urls.isNotEmpty()) {
                TextButton(onClick = {
                    urls.forEach { com.example.data.media.ImageUploader.deleteQuietly(repository, it) }
                    onChange(emptyList())
                }) { Text(tr("Clear"), color = Color(0xFFEF4444), fontSize = 12.sp) }
            }
        }
    }
}

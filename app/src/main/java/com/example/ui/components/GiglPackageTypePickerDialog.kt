package com.example.ui.components

import com.example.util.tr
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.GiglPackageType
import com.example.data.repository.SalogRepository
import com.example.ui.theme.ColorTheme

/**
 * A GIG Logistics standard box/package size picker: loads the live catalog from
 * SalogRepository.getGiglPackageTypes() and lets the seller pick one as an OPTIONAL alternative
 * to typing a plain weight when listing a GIGL-enabled product (see Product.giglBoxLengthCm etc.
 * on the Product model). Same "this dialog never persists anything itself" design as
 * GiglStationPickerDialog in this same package - the caller's onConfirm decides what to do with
 * the chosen box; ProductUploadDialog/SellerDashboardScreen both just hold it in their own form
 * state until the listing is actually saved, exactly like the plain weight field they're an
 * alternative to.
 *
 * Unlike GiglStationPickerDialog's onConfirm (which saves to Firestore, so it's suspend),
 * onConfirm here is a plain callback - picking a box is only ever a local form-state change until
 * the whole listing is submitted, never its own save.
 */
@Composable
fun GiglPackageTypePickerDialog(
    repository: SalogRepository,
    initialDescription: String = "",
    onDismiss: () -> Unit,
    onConfirm: (type: GiglPackageType) -> Unit
) {
    var types by remember { mutableStateOf<List<GiglPackageType>>(emptyList()) }
    var isLoading by remember { mutableStateOf(true) }
    var loadError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        repository.getGiglPackageTypes()
            .onSuccess { types = it; isLoading = false }
            .onFailure {
                loadError = com.example.util.friendlyError(it, "Could not load the courier's box size catalog. Please try again.")
                isLoading = false
            }
    }

    var selected by remember(types) {
        mutableStateOf(types.find { it.description == initialDescription } ?: types.firstOrNull())
    }
    var menuExpanded by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("Choose a Box Size")) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    tr("Pick the standard courier box that best fits this item, packed. Its weight and dimensions price and book the courier - you won't need to enter a weight separately."),
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                when {
                    isLoading -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), color = ColorTheme.primary)
                        Text(tr("Loading box sizes…"), color = ColorTheme.textMuted, fontSize = 12.sp)
                    }
                    loadError != null -> Text(text = tr(loadError ?: ""), color = ColorTheme.error, fontSize = 12.sp)
                    types.isEmpty() -> Text(
                        tr("No box sizes were returned. Please try again shortly, or cancel and enter a plain weight instead."),
                        color = ColorTheme.textMuted, fontSize = 12.sp
                    )
                    else -> {
                        Box {
                            OutlinedTextField(
                                value = selected?.description ?: "",
                                onValueChange = {},
                                readOnly = true,
                                label = { Text(tr("Box size")) },
                                trailingIcon = { Icon(Icons.Default.ArrowDropDown, contentDescription = null) },
                                modifier = Modifier.fillMaxWidth(),
                                singleLine = true
                            )
                            Box(modifier = Modifier.matchParentSize().clickable { menuExpanded = true })
                            DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                                types.forEach { t ->
                                    DropdownMenuItem(
                                        text = { Text(tr("${t.description} (${t.weightKg} kg)")) },
                                        onClick = { selected = t; menuExpanded = false }
                                    )
                                }
                            }
                        }
                        selected?.let {
                            Text(
                                tr("${it.lengthCm} × ${it.heightCm} × ${it.widthCm} cm, ${it.weightKg} kg"),
                                fontSize = 11.5.sp, color = ColorTheme.textMuted
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = { selected?.let(onConfirm) },
                colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary),
                enabled = selected != null
            ) {
                Text(tr("Use this box"), color = ColorTheme.onPrimary)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(tr("Cancel")) }
        }
    )
}

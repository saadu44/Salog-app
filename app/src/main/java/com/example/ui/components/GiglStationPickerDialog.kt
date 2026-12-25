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
import com.example.data.model.*
import com.example.data.repository.SalogRepository
import com.example.ui.theme.ColorTheme
import kotlinx.coroutines.launch

// Groups any GIG Logistics branch whose state the server couldn't resolve (see gigl.normalizeStation
// on the backend) so it stays pickable instead of silently disappearing from the list below.
private const val GIGL_OTHER_BRANCHES_LABEL = "Other branches"

/**
 * A GIG Logistics branch picker: loads the live branch list from SalogRepository.getGiglStations(),
 * lets the person narrow by state then pick a branch, and hands the chosen branch back through
 * onConfirm when they tap the confirm button. This dialog never persists anything itself - that is
 * what makes it equally useful for the seller's "set your pickup station" setting
 * (SellerDashboardScreen - a one-time profile field, saved to Firestore) and the buyer's "choose
 * your delivery branch" step at checkout (CheckoutSheet.kt, CartCheckout.kt - a per-order choice
 * that is never saved to the profile). Same branch list, same picking UI; each caller's onConfirm
 * decides what to do with the result and is responsible for its own error handling (e.g. a Toast
 * with a message specific to what it was trying to do) - this dialog only guarantees the Save/
 * confirm button re-enables itself if onConfirm throws, so it can never get stuck.
 *
 * A branch GIGL's data didn't let the server resolve a state for still shows up here, grouped under
 * "Other branches", instead of silently disappearing.
 */
@Composable
fun GiglStationPickerDialog(
    repository: SalogRepository,
    title: String,
    description: String,
    initialStationId: String = "",
    initialStateName: String = "",
    confirmLabel: String = "Save",
    onDismiss: () -> Unit,
    onConfirm: suspend (station: GiglStation, stateName: String) -> Unit
) {
    val coroutineScope = rememberCoroutineScope()
    var stations by remember { mutableStateOf<List<GiglStation>>(emptyList()) }
    var isLoadingStations by remember { mutableStateOf(true) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var isConfirming by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        repository.getGiglStations()
            .onSuccess { stations = it; isLoadingStations = false }
            .onFailure {
                loadError = com.example.util.friendlyError(it, "Could not load the courier branch list. Please try again.")
                isLoadingStations = false
            }
    }

    val statesAvailable = remember(stations) {
        val named = stations.mapNotNull { it.stateName.ifBlank { null } }.distinct().sorted()
        if (stations.any { it.stateName.isBlank() }) named + GIGL_OTHER_BRANCHES_LABEL else named
    }
    var selectedState by remember(statesAvailable) {
        mutableStateOf(
            initialStateName.takeIf { it.isNotBlank() && it in statesAvailable } ?: statesAvailable.firstOrNull() ?: ""
        )
    }
    val stationsInState = remember(stations, selectedState) {
        if (selectedState == GIGL_OTHER_BRANCHES_LABEL) stations.filter { it.stateName.isBlank() }
        else stations.filter { it.stateName == selectedState }
    }
    var selectedStation by remember(stationsInState) {
        mutableStateOf(stationsInState.find { it.id == initialStationId } ?: stationsInState.firstOrNull())
    }
    var stateMenuExpanded by remember { mutableStateOf(false) }
    var stationMenuExpanded by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = { if (!isConfirming) onDismiss() },
        title = { Text(tr(title)) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(tr(description), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                when {
                    isLoadingStations -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), color = ColorTheme.primary)
                        Text(tr("Loading courier branches…"), color = ColorTheme.textMuted, fontSize = 12.sp)
                    }
                    loadError != null -> Text(text = tr(loadError ?: ""), color = ColorTheme.error, fontSize = 12.sp)
                    statesAvailable.isEmpty() -> Text(tr("No branches were returned. Please try again shortly."), color = ColorTheme.textMuted, fontSize = 12.sp)
                    else -> {
                        Box {
                            OutlinedTextField(
                                value = if (selectedState == GIGL_OTHER_BRANCHES_LABEL) tr(selectedState) else selectedState,
                                onValueChange = {},
                                readOnly = true,
                                label = { Text(tr("State")) },
                                trailingIcon = { Icon(Icons.Default.ArrowDropDown, contentDescription = null) },
                                modifier = Modifier.fillMaxWidth(),
                                singleLine = true
                            )
                            Box(modifier = Modifier.matchParentSize().clickable { stateMenuExpanded = true })
                            DropdownMenu(expanded = stateMenuExpanded, onDismissRequest = { stateMenuExpanded = false }) {
                                statesAvailable.forEach { state ->
                                    DropdownMenuItem(
                                        text = { Text(if (state == GIGL_OTHER_BRANCHES_LABEL) tr(state) else state) },
                                        onClick = { selectedState = state; stateMenuExpanded = false }
                                    )
                                }
                            }
                        }

                        Box {
                            OutlinedTextField(
                                value = selectedStation?.name ?: "",
                                onValueChange = {},
                                readOnly = true,
                                label = { Text(tr("Branch")) },
                                trailingIcon = { Icon(Icons.Default.ArrowDropDown, contentDescription = null) },
                                modifier = Modifier.fillMaxWidth(),
                                singleLine = true
                            )
                            Box(
                                modifier = Modifier
                                    .matchParentSize()
                                    .clickable { if (stationsInState.isNotEmpty()) stationMenuExpanded = true }
                            )
                            DropdownMenu(expanded = stationMenuExpanded, onDismissRequest = { stationMenuExpanded = false }) {
                                stationsInState.forEach { st ->
                                    DropdownMenuItem(
                                        text = { Text(st.name) },
                                        onClick = { selectedStation = st; stationMenuExpanded = false }
                                    )
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    if (isConfirming) return@Button
                    val station = selectedStation ?: return@Button
                    isConfirming = true
                    coroutineScope.launch {
                        try {
                            onConfirm(station, selectedState)
                        } catch (e: Exception) {
                            // Each caller's onConfirm handles its own errors (e.g. a context-specific
                            // Toast) - this is only a safety net so the button never stays stuck.
                        } finally {
                            isConfirming = false
                        }
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.primary, contentColor = ColorTheme.onPrimary),
                enabled = !isConfirming && selectedStation != null
            ) {
                if (isConfirming) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), color = ColorTheme.onPrimary, strokeWidth = 2.dp)
                } else {
                    Text(tr(confirmLabel), color = ColorTheme.onPrimary)
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isConfirming) {
                Text(tr("Cancel"))
            }
        }
    )
}

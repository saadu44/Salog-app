package com.example.ui.home

import com.example.util.tr
import com.example.ui.components.textHeight
import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.example.data.repository.SalogRepository
import com.example.ui.theme.ColorTheme
import com.example.util.ContentCategoryDetector
import kotlinx.coroutines.launch

private fun prefsKey(uid: String) = "interests_asked_$uid"

/** Shown once per account: the first feed is made of what the person says they like (then their own behaviour takes over). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun InterestPickerOnce(repository: SalogRepository, uid: String) {
    if (uid.isBlank()) return
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("salog_prefs", Context.MODE_PRIVATE) }
    var show by remember(uid) { mutableStateOf(false) }
    // Ask only people who have never picked. "Picked" is remembered on the server, so deleting and reinstalling the app does not ask again.
    LaunchedEffect(uid) {
        if (prefs.getBoolean(prefsKey(uid), false)) return@LaunchedEffect
        when (repository.hasPickedInterests()) {
            true -> prefs.edit().putBoolean(prefsKey(uid), true).apply()
            false -> show = true
            null -> { }   // offline: do not bother them now, ask next time
        }
    }
    if (!show) return
    val scope = rememberCoroutineScope()
    var picked by remember { mutableStateOf(setOf<String>()) }
    val finish = { prefs.edit().putBoolean(prefsKey(uid), true).apply(); show = false }

    Dialog(onDismissRequest = { finish() }, properties = androidx.compose.ui.window.DialogProperties(dismissOnClickOutside = false)) {
        Surface(shape = RoundedCornerShape(22.dp), color = ColorTheme.surface, modifier = Modifier.heightIn(max = 620.dp)) {
            Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(tr("What do you like?"), fontWeight = FontWeight.Bold, fontSize = 19.sp, color = ColorTheme.textPrimary)
                Text(
                    tr("Pick at least 3. Your feed starts with these, then follows what you watch and like."),
                    fontSize = 13.sp, color = ColorTheme.textSecondary, lineHeight = 18.sp
                )
                // The choices scroll if the screen is short; the buttons below always stay visible.
                FlowRow(
                    modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    ContentCategoryDetector.PICKABLE_INTERESTS.forEach { (key, label) ->
                        FilterChip(
                            selected = key in picked,
                            onClick = { picked = if (key in picked) picked - key else picked + key },
                            label = { Text(tr(label), fontSize = 13.sp) },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = ColorTheme.brand, selectedLabelColor = ColorTheme.onPrimary
                            )
                        )
                    }
                }
                Button(
                    onClick = {
                        picked.forEach { key ->
                            repository.recordEngagementSignal(postId = "pick_$key", category = key, signalType = "INTEREST_PICK", score = 15.0)
                        }
                        scope.launch { repository.flushSignals() }
                        finish()
                    },
                    enabled = picked.size >= 3,
                    modifier = Modifier.fillMaxWidth().textHeight(48.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.brand, contentColor = ColorTheme.onPrimary)
                ) { Text(if (picked.size >= 3) tr("Continue") else tr("Pick ${3 - picked.size} more"), fontWeight = FontWeight.Bold) }
                TextButton(onClick = { finish() }, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                    Text(tr("Skip for now"), color = ColorTheme.textSecondary, textAlign = TextAlign.Center)
                }
            }
        }
    }
}

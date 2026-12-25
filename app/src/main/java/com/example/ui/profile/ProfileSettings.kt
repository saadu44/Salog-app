package com.example.ui.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.ui.theme.SalogLook
import com.example.util.SalogLanguage
import com.example.util.tr
import com.salog.store.T
import com.salog.store.ui.MenuRow

/**
 * My own Settings, from the button on my profile's cover (25 Dec 2026), in the Store's way: white cards on the grey sheet,
 * each line with its icon in a soft purple square, what it is and a word more about it. Before, four bare icons on the cover.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProfileSettingsSheet(
    onDismiss: () -> Unit,
    onHelp: () -> Unit,
    onBlueTick: () -> Unit,
    onBlocked: () -> Unit,
    onSignOut: () -> Unit,
    onPhone: () -> Unit = {}
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background
    ) {
        ProfileSettingsList(onHelp = onHelp, onBlueTick = onBlueTick, onBlocked = onBlocked, onSignOut = onSignOut, onPhone = onPhone)
    }
}

/** What the sheet holds (drawn by itself in the screen pictures). */
@Composable
fun ProfileSettingsList(
    onHelp: () -> Unit,
    onBlueTick: () -> Unit,
    onBlocked: () -> Unit,
    onSignOut: () -> Unit,
    modifier: Modifier = Modifier,
    /** Phone number and signing in (25 Dec 2026): the number, confirming it with WhatsApp, the password. */
    onPhone: () -> Unit = {}
) {
    val context = LocalContext.current
    var choosingLook by remember { mutableStateOf(false) }
    var choosingLanguage by remember { mutableStateOf(false) }
    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 12.dp)
            .padding(bottom = 16.dp)
            .navigationBarsPadding()
            .testTag("profile_settings")
    ) {
        Text(
            tr("Settings"),
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.padding(start = 4.dp, bottom = 12.dp)
        )
        SettingsCard {
            MenuRow(title = tr("Phone number and sign-in"), subtitle = tr("Your number, WhatsApp sign-in and your password"), icon = Icons.Filled.PhoneAndroid, onClick = onPhone)
        }
        Spacer(Modifier.height(12.dp))
        SettingsCard {
            MenuRow(title = tr("Help and support"), subtitle = tr("A question, or a problem with an order"), icon = Icons.Filled.SupportAgent, onClick = onHelp)
            SettingsDivider()
            MenuRow(title = tr("Get the blue tick"), subtitle = tr("Show people your account is really you"), icon = Icons.Filled.Verified, onClick = onBlueTick)
            SettingsDivider()
            MenuRow(title = tr("Blocked people"), subtitle = tr("See or unblock the people you blocked"), icon = Icons.Filled.Block, onClick = onBlocked)
        }
        Spacer(Modifier.height(12.dp))
        SettingsCard {
            MenuRow(title = tr("Appearance"), subtitle = tr(SalogLook.label()), icon = Icons.Filled.DarkMode, onClick = { choosingLook = true })
            SettingsDivider()
            // the phone's language unless another is chosen, as the big apps (25 Dec 2026)
            MenuRow(
                title = tr("Language"),
                subtitle = SalogLanguage.name(if (T.followsPhone) null else T.lang),
                icon = Icons.Filled.Language,
                onClick = { choosingLanguage = true }
            )
        }
        Spacer(Modifier.height(12.dp))
        SettingsCard {
            MenuRow(title = tr("Sign out"), danger = true, icon = Icons.AutoMirrored.Filled.ExitToApp, onClick = onSignOut)
        }
    }

    if (choosingLook) AlertDialog(
        onDismissRequest = { choosingLook = false },
        title = { Text(tr("Appearance"), fontWeight = FontWeight.Bold) },
        text = {
            Column {
                listOf(SalogLook.LIGHT, SalogLook.DARK, SalogLook.PHONE).forEach { m ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .selectable(selected = SalogLook.mode == m, role = Role.RadioButton) {
                                SalogLook.choose(context, m)
                                choosingLook = false
                            }
                            .testTag("look_$m"),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        RadioButton(selected = SalogLook.mode == m, onClick = null)
                        Spacer(Modifier.width(12.dp))
                        Text(tr(SalogLook.label(m)), style = MaterialTheme.typography.bodyLarge)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { choosingLook = false }) { Text(tr("Close")) } }
    )

    if (choosingLanguage) AlertDialog(
        onDismissRequest = { choosingLanguage = false },
        title = { Text(tr("Language"), fontWeight = FontWeight.Bold) },
        text = {
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                val current = if (T.followsPhone) null else T.lang
                SalogLanguage.choices.forEach { code ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .selectable(selected = current == code, role = Role.RadioButton) {
                                SalogLanguage.choose(context, code)
                                choosingLanguage = false
                            }
                            .testTag("language_${code ?: "phone"}"),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        RadioButton(selected = current == code, onClick = null)
                        Spacer(Modifier.width(12.dp))
                        Text(SalogLanguage.name(code), style = MaterialTheme.typography.bodyLarge)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { choosingLanguage = false }) { Text(tr("Close")) } }
    )
}

@Composable
private fun SettingsCard(content: @Composable () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(16.dp))
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.Top
    ) { content() }
}

@Composable
private fun SettingsDivider() {
    HorizontalDivider(modifier = Modifier.padding(start = 50.dp), color = MaterialTheme.colorScheme.outlineVariant)
}

package com.example.ui.components

import com.example.util.tr
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.repository.SalogRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * Re-proves the signed-in person's password (via SalogRepository.reauthenticateWithPassword -
 * Firebase itself checks it, never sent to our own server) before a sensitive change proceeds.
 * Built alongside the same protection on account deletion, for changing payout bank details -
 * a stolen-but-unlocked phone could otherwise redirect a seller's future earnings with nothing
 * more than the ordinary Edit Profile / Link Bank Account screens. Found by an account-takeover
 * audit; the caller decides WHEN to show this (only when the sensitive field actually changed),
 * this composable only handles proving the password and reporting success back.
 */
@Composable
fun ReauthPasswordDialog(
    title: String,
    message: String,
    repository: SalogRepository,
    coroutineScope: CoroutineScope,
    onDismiss: () -> Unit,
    onConfirmed: () -> Unit
) {
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var confirming by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = { if (!confirming) onDismiss() },
        title = { Text(tr(title), fontWeight = FontWeight.Bold) },
        text = {
            Column {
                Text(tr(message))
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it; error = null },
                    label = { Text(tr("Password")) },
                    singleLine = true,
                    enabled = !confirming,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    isError = error != null,
                    supportingText = {
                        if (error != null) Text(tr(error!!), color = MaterialTheme.colorScheme.error, fontSize = 12.sp)
                    },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            TextButton(
                enabled = !confirming && password.isNotBlank(),
                onClick = {
                    confirming = true
                    error = null
                    coroutineScope.launch {
                        val result = repository.reauthenticateWithPassword(password)
                        confirming = false
                        if (result.isFailure) {
                            error = result.exceptionOrNull()?.message?.takeIf { it.isNotBlank() } ?: "Incorrect password. Please try again."
                        } else {
                            onConfirmed()
                        }
                    }
                }
            ) {
                Text(if (confirming) tr("Confirming…") else tr("Confirm"))
            }
        },
        dismissButton = {
            TextButton(enabled = !confirming, onClick = onDismiss) { Text(tr("Cancel")) }
        }
    )
}

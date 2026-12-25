package com.example.ui.auth

import com.example.util.tr
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.components.GlowingButton
import com.example.ui.theme.*

@Composable
fun LoginScreen(
    authViewModel: AuthViewModel,
    onNavigateToSignUp: () -> Unit,
    modifier: Modifier = Modifier
) {
    val uiState by authViewModel.uiState.collectAsState()
    val focusManager = LocalFocusManager.current
    val scrollState = rememberScrollState()

    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var isPasswordVisible by remember { mutableStateOf(false) }

    var localValidationError by remember { mutableStateOf<String?>(null) }
    var showForgotPasswordDialog by remember { mutableStateOf(false) }
    // signing in with WhatsApp instead of the password (25 Dec 2026)
    var showWhatsAppSignIn by remember { mutableStateOf(false) }

    val isLoading = uiState is AuthUiState.Loading
    val context = androidx.compose.ui.platform.LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(uiState) {
        val state = uiState
        if (state is AuthUiState.Error) {
            android.widget.Toast.makeText(context, com.example.util.tr(state.message), android.widget.Toast.LENGTH_LONG).show()
            snackbarHostState.showSnackbar(
                message = com.example.util.tr(state.message),
                duration = SnackbarDuration.Long
            )
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(ColorTheme.backgroundSubtle)
            .statusBarsPadding()
            .imePadding()
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(scrollState)
                .padding(horizontal = 24.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Spacer(modifier = Modifier.height(28.dp))

            // Salog App Shield / Lock Logo
            Box(
                modifier = Modifier
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(ColorTheme.primary)
                    .border(2.5.dp, SalogPurpleLight.copy(alpha = 0.6f), CircleShape),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.Lock,
                    contentDescription = tr("Salog Login"),
                    tint = Color.White,
                    modifier = Modifier.size(36.dp)
                )
            }

            Spacer(modifier = Modifier.height(18.dp))

            // Header and Subtitle
            Text(
                text = tr("Welcome Back"),
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.Bold,
                color = ColorTheme.textPrimary,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(6.dp))

            Text(
                text = tr("Log in to your Salog account"),
                style = MaterialTheme.typography.bodyMedium,
                color = ColorTheme.textSecondary,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(26.dp))

            // Success Banner (Password Reset Sent)
            if (uiState is AuthUiState.PasswordResetSent) {
                val sentMessage = (uiState as AuthUiState.PasswordResetSent).message
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 16.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(
                        containerColor = SalogGreen.copy(alpha = 0.1f)
                    ),
                    border = androidx.compose.foundation.BorderStroke(1.dp, SalogGreen.copy(alpha = 0.4f))
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.CheckCircle,
                            contentDescription = null,
                            tint = SalogGreen,
                            modifier = Modifier.size(20.dp)
                        )
                        Text(
                            text = tr(sentMessage),
                            color = SalogGreen,
                            fontSize = 12.5.sp,
                            lineHeight = 17.sp,
                            modifier = Modifier.weight(1f)
                        )
                        IconButton(
                            onClick = { authViewModel.clearError() },
                            modifier = Modifier.size(20.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.Close,
                                contentDescription = tr("Dismiss"),
                                tint = SalogGreen,
                                modifier = Modifier.size(14.dp)
                            )
                        }
                    }
                }
            }

            // Error Banner
            val errorMessage = localValidationError ?: (uiState as? AuthUiState.Error)?.message
            AnimatedVisibility(visible = errorMessage != null) {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 16.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(
                        containerColor = SalogRed.copy(alpha = 0.08f)
                    ),
                    border = androidx.compose.foundation.BorderStroke(1.dp, SalogRed.copy(alpha = 0.35f))
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(12.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.ErrorOutline,
                                contentDescription = null,
                                tint = SalogRed,
                                modifier = Modifier.size(20.dp)
                            )
                            Text(
                                text = tr(errorMessage ?: ""),
                                color = SalogRed,
                                fontSize = 12.5.sp,
                                lineHeight = 17.sp,
                                modifier = Modifier.weight(1f)
                            )
                            IconButton(
                                onClick = {
                                    localValidationError = null
                                    authViewModel.clearError()
                                },
                                modifier = Modifier.size(20.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Close,
                                    contentDescription = tr("Dismiss"),
                                    tint = SalogRed,
                                    modifier = Modifier.size(14.dp)
                                )
                            }
                        }

                    }
                }
            }

            // Login Form Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(8.dp),
                colors = CardDefaults.cardColors(containerColor = ColorTheme.surface),
                border = androidx.compose.foundation.BorderStroke(1.dp, ColorTheme.border),
                elevation = CardDefaults.cardElevation(defaultElevation = 0.dp)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    // Email Input
                    OutlinedTextField(
                        value = email,
                        onValueChange = {
                            email = it
                            localValidationError = null
                        },
                        label = { Text(tr("Email Address")) },
                        placeholder = { Text(tr("your.email@example.com")) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Email,
                                contentDescription = null,
                                tint = ColorTheme.textMuted
                            )
                        },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Email,
                            imeAction = ImeAction.Next
                        ),
                        keyboardActions = KeyboardActions(
                            onNext = { focusManager.moveFocus(FocusDirection.Down) }
                        ),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = ColorTheme.primary,
                            unfocusedBorderColor = ColorTheme.border,
                            focusedContainerColor = Color.Transparent,
                            unfocusedContainerColor = Color.Transparent
                        ),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("login_email_input")
                    )

                    // Password Input
                    OutlinedTextField(
                        value = password,
                        onValueChange = {
                            password = it
                            localValidationError = null
                        },
                        label = { Text(tr("Password")) },
                        placeholder = { Text(tr("Enter your password")) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Lock,
                                contentDescription = null,
                                tint = ColorTheme.textMuted
                            )
                        },
                        trailingIcon = {
                            IconButton(onClick = { isPasswordVisible = !isPasswordVisible }) {
                                Icon(
                                    imageVector = if (isPasswordVisible) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                                    contentDescription = if (isPasswordVisible) tr("Hide password") else tr("Show password"),
                                    tint = ColorTheme.textSecondary
                                )
                            }
                        },
                        singleLine = true,
                        visualTransformation = if (isPasswordVisible) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            imeAction = ImeAction.Done
                        ),
                        keyboardActions = KeyboardActions(
                            onDone = {
                                focusManager.clearFocus()
                                submitLogin(
                                    email = email,
                                    password = password,
                                    authViewModel = authViewModel,
                                    onError = { localValidationError = it }
                                )
                            }
                        ),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = ColorTheme.primary,
                            unfocusedBorderColor = ColorTheme.border,
                            focusedContainerColor = Color.Transparent,
                            unfocusedContainerColor = Color.Transparent
                        ),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("login_password_input")
                    )

                    // Forgot Password Action Link
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End
                    ) {
                        Text(
                            text = tr("Forgot Password?"),
                            color = ColorTheme.primary,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clickable { showForgotPasswordDialog = true }
                                .padding(vertical = 4.dp)
                                .testTag("btn_forgot_password")
                        )
                    }

                    Spacer(modifier = Modifier.height(2.dp))

                    // Log In Button
                    GlowingButton(
                        text = if (isLoading) tr("Signing In...") else tr("Log In"),
                        onClick = {
                            focusManager.clearFocus()
                            submitLogin(
                                email = email,
                                password = password,
                                authViewModel = authViewModel,
                                onError = { localValidationError = it }
                            )
                        },
                        enabled = !isLoading,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("btn_login")
                    )

                    // or with the number confirmed on the account, through WhatsApp - no password, no SMS
                    OutlinedButton(
                        onClick = { focusManager.clearFocus(); showWhatsAppSignIn = true },
                        enabled = !isLoading,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("btn_login_whatsapp")
                    ) {
                        Icon(Icons.Filled.PhoneAndroid, contentDescription = null, tint = ColorTheme.primary, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(tr("Log in with WhatsApp"), color = ColorTheme.primary, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            Spacer(modifier = Modifier.height(18.dp))

            Spacer(modifier = Modifier.height(18.dp))

            // Navigation to Sign Up
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = tr("Don't have an account? "),
                    style = MaterialTheme.typography.bodyMedium,
                    color = ColorTheme.textSecondary
                )
                Text(
                    text = tr("Sign Up"),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Bold,
                    color = ColorTheme.primary,
                    modifier = Modifier
                        .clickable { onNavigateToSignUp() }
                        .testTag("btn_go_to_signup")
                )
            }

            Spacer(modifier = Modifier.height(16.dp))
        }

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 16.dp)
        )
    }

    // Forgot Password Dialog
    if (showForgotPasswordDialog) {
        ForgotPasswordDialog(
            initialEmail = email,
            onDismiss = { showForgotPasswordDialog = false },
            onSubmit = { resetEmail ->
                authViewModel.resetPassword(resetEmail)
                showForgotPasswordDialog = false
            },
            onWhatsApp = { showForgotPasswordDialog = false; showWhatsAppSignIn = true }
        )
    }

    if (showWhatsAppSignIn) {
        WhatsAppSignInDialog(
            authViewModel = authViewModel,
            onToken = { token -> showWhatsAppSignIn = false; authViewModel.loginWithWhatsAppToken(token) },
            onDismiss = { showWhatsAppSignIn = false }
        )
    }
}

@Composable
fun ForgotPasswordDialog(
    initialEmail: String,
    onDismiss: () -> Unit,
    onSubmit: (String) -> Unit,
    /** Back in through WhatsApp instead, for one who cannot open their e-mail (25 Dec 2026). */
    onWhatsApp: (() -> Unit)? = null
) {
    var emailInput by remember { mutableStateOf(initialEmail) }
    var inputError by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.LockReset,
                    contentDescription = null,
                    tint = ColorTheme.textMuted
                )
                Text(
                    text = tr("Reset Password"),
                    fontWeight = FontWeight.Bold,
                    fontSize = 18.sp
                )
            }
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = tr("Enter your registered email address and we'll send you a link to reset your password."),
                    style = MaterialTheme.typography.bodyMedium,
                    color = ColorTheme.textSecondary
                )

                OutlinedTextField(
                    value = emailInput,
                    onValueChange = {
                        emailInput = it
                        inputError = null
                    },
                    label = { Text(tr("Email Address")) },
                    placeholder = { Text(tr("your.email@example.com")) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = ColorTheme.primary,
                        unfocusedBorderColor = ColorTheme.border
                    ),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth().testTag("reset_email_input")
                )

                inputError?.let { err ->
                    Text(text = tr(err), color = SalogRed, fontSize = 12.sp)
                }
                if (onWhatsApp != null) {
                    Text(
                        text = tr("Cannot open your email? Log in with WhatsApp, then set a new password in Settings."),
                        style = MaterialTheme.typography.bodySmall,
                        color = ColorTheme.textSecondary
                    )
                    TextButton(onClick = onWhatsApp, contentPadding = PaddingValues(0.dp)) {
                        Text(tr("Log in with WhatsApp"), color = ColorTheme.primary, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    if (emailInput.isBlank()) {
                        inputError = "Please enter an email address."
                    } else {
                        onSubmit(emailInput.trim())
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = com.example.ui.theme.ColorTheme.primary, contentColor = com.example.ui.theme.ColorTheme.onPrimary),
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.testTag("btn_send_reset_link")
            ) {
                Text(tr("Send Reset Link"))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(tr("Cancel"), color = ColorTheme.textSecondary)
            }
        },
        shape = RoundedCornerShape(16.dp),
        containerColor = ColorTheme.surface
    )
}

private fun submitLogin(
    email: String,
    password: String,
    authViewModel: AuthViewModel,
    onError: (String) -> Unit
) {
    if (email.isBlank()) {
        onError("Please enter your email address.")
        return
    }
    if (password.isBlank()) {
        onError("Please enter your password.")
        return
    }

    authViewModel.login(
        email = email,
        password = password
    )
}

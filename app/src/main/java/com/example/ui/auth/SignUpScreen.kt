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
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.components.GlowingButton
import com.example.ui.theme.*

/** The Terms of Service (docs/terms.html, on salogapp.com): what may and may not be posted on Salog. */
const val SALOG_TERMS_URL = "https://salogapp.com/terms.html"

@Composable
fun SignUpScreen(
    authViewModel: AuthViewModel,
    onNavigateToLogin: () -> Unit,
    modifier: Modifier = Modifier
) {
    val uiState by authViewModel.uiState.collectAsState()
    val focusManager = LocalFocusManager.current
    val scrollState = rememberScrollState()

    var fullName by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    // the country the person lives in, and their number's code: first guessed from the phone (its SIM, its network), as the
    // world's apps do; the person can choose another, and choosing where they live moves the number's code there too
    val guessContext = androidx.compose.ui.platform.LocalContext.current
    var country by remember { mutableStateOf(com.salog.store.Phones.guess(guessContext)) }
    var phoneCountry by remember { mutableStateOf(country) }
    var password by remember { mutableStateOf("") }
    var confirmPassword by remember { mutableStateOf("") }

    var isPasswordVisible by remember { mutableStateOf(false) }
    var isConfirmPasswordVisible by remember { mutableStateOf(false) }
    var localValidationError by remember { mutableStateOf<String?>(null) }

    val isLoading = uiState is AuthUiState.Loading
    val context = androidx.compose.ui.platform.LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }

    // Expose registration errors immediately via Toast and Snackbar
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
                .padding(horizontal = 24.dp, vertical = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Spacer(modifier = Modifier.height(16.dp))

            // Brand Icon & Badge
            Box(
                modifier = Modifier
                    .size(64.dp)
                    .clip(CircleShape)
                    .background(ColorTheme.primary)
                    .border(2.dp, SalogPurpleLight.copy(alpha = 0.5f), CircleShape),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.PersonAdd,
                    contentDescription = tr("Sign Up"),
                    tint = Color.White,
                    modifier = Modifier.size(32.dp)
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Header and Subtitle
            Text(
                text = tr("Create New Account"),
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.Bold,
                color = ColorTheme.textPrimary,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(4.dp))

            Text(
                text = tr("Join the Salog community today"),
                style = MaterialTheme.typography.bodyMedium,
                color = ColorTheme.textSecondary,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(24.dp))

            // Error Message Banner (Local validation or Firebase error)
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

            // Form Container Card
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
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    // Full Name Input
                    OutlinedTextField(
                        value = fullName,
                        onValueChange = {
                            fullName = it.take(80)   // a name: the server keeps 80 letters of it, and the rules refuse a profile with more than 100
                            localValidationError = null
                        },
                        label = { Text(tr("Full Name")) },
                        placeholder = { Text(tr("e.g. John Member")) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Person,
                                contentDescription = null,
                                tint = ColorTheme.textMuted
                            )
                        },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Text,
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
                            .testTag("name_input")
                    )

                    // Username Input
                    OutlinedTextField(
                        value = username,
                        onValueChange = {
                            username = it.removePrefix("@")
                            localValidationError = null
                        },
                        label = { Text(tr("Username")) },
                        placeholder = { Text(tr("alex_vance")) },
                        prefix = {
                            Text(
                                text = "@",
                                color = ColorTheme.primary,
                                fontWeight = FontWeight.Bold
                            )
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.AlternateEmail,
                                contentDescription = null,
                                tint = ColorTheme.textMuted
                            )
                        },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Text,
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
                            .testTag("username_input")
                    )

                    // Email Address Input
                    OutlinedTextField(
                        value = email,
                        onValueChange = {
                            email = it
                            localValidationError = null
                        },
                        label = { Text(tr("Email Address")) },
                        placeholder = { Text(tr("alex.vance@example.com")) },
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
                            .testTag("email_input")
                    )

                    // The country the person lives in, then their phone number (required) with its country's code in front, as the
                    // world's apps ask them; the number is kept with the private details, never on the public profile
                    val fieldColors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = ColorTheme.primary,
                        unfocusedBorderColor = ColorTheme.border,
                        focusedContainerColor = Color.Transparent,
                        unfocusedContainerColor = Color.Transparent
                    )
                    com.salog.store.ui.CountryField(
                        region = country,
                        onRegion = { country = it; phoneCountry = it; localValidationError = null },
                        lang = com.salog.store.T.lang,
                        words = com.example.util.salogPhoneWords(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors,
                        modifier = Modifier.testTag("country_input")
                    )
                    com.salog.store.ui.PhoneNumberField(
                        region = phoneCountry,
                        onRegion = { phoneCountry = it; localValidationError = null },
                        number = phone,
                        onNumber = { phone = it; localValidationError = null },
                        lang = com.salog.store.T.lang,
                        words = com.example.util.salogPhoneWords(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors,
                        supporting = { Text(tr("Only you and Salog can see it."), color = ColorTheme.textMuted) },
                        modifier = Modifier.testTag("phone_input")
                    )

                    // Password Input (Min 8 characters)
                    OutlinedTextField(
                        value = password,
                        onValueChange = {
                            password = it
                            localValidationError = null
                        },
                        label = { Text(tr("Password")) },
                        placeholder = { Text(tr("At least 8 characters")) },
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
                            .testTag("password_input")
                    )

                    // Confirm Password Input
                    OutlinedTextField(
                        value = confirmPassword,
                        onValueChange = {
                            confirmPassword = it
                            localValidationError = null
                        },
                        label = { Text(tr("Confirm Password")) },
                        placeholder = { Text(tr("Re-enter your password")) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.LockReset,
                                contentDescription = null,
                                tint = ColorTheme.textMuted
                            )
                        },
                        trailingIcon = {
                            IconButton(onClick = { isConfirmPasswordVisible = !isConfirmPasswordVisible }) {
                                Icon(
                                    imageVector = if (isConfirmPasswordVisible) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                                    contentDescription = if (isConfirmPasswordVisible) tr("Hide password") else tr("Show password"),
                                    tint = ColorTheme.textSecondary
                                )
                            }
                        },
                        singleLine = true,
                        visualTransformation = if (isConfirmPasswordVisible) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            imeAction = ImeAction.Done
                        ),
                        keyboardActions = KeyboardActions(
                            onDone = {
                                focusManager.clearFocus()
                                submitSignUp(
                                    fullName = fullName,
                                    username = username,
                                    email = email,
                                    phone = phone,
                                    country = country,
                                    phoneCountry = phoneCountry,
                                    password = password,
                                    confirmPassword = confirmPassword,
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
                            .testTag("confirm_password_input")
                    )

                    Spacer(modifier = Modifier.height(4.dp))

                    // Sign Up Action Button
                    GlowingButton(
                        text = if (isLoading) tr("Creating Account...") else tr("Sign Up"),
                        onClick = {
                            focusManager.clearFocus()
                            submitSignUp(
                                fullName = fullName,
                                username = username,
                                email = email,
                                phone = phone,
                                country = country,
                                phoneCountry = phoneCountry,
                                password = password,
                                confirmPassword = confirmPassword,
                                authViewModel = authViewModel,
                                onError = { localValidationError = it }
                            )
                        },
                        enabled = !isLoading,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("btn_signup")
                    )

                    val signUpContext = androidx.compose.ui.platform.LocalContext.current
                    // BOTH PAPERS ONE SIGNS UP TO, each one tap away (24 Dec 2026): the Terms of Service - what may
                    // and may not be posted, which Google Play asks people to accept before they post anything -
                    // and the Privacy Policy. Until then only the Privacy Policy was named.
                    val openPage: (String) -> Unit = { url ->
                        try {
                            signUpContext.startActivity(
                                android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))
                                    .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                            )
                        } catch (_: Throwable) {}
                    }
                    val linkLook = TextLinkStyles(SpanStyle(color = ColorTheme.primary, fontWeight = FontWeight.SemiBold))
                    Text(
                        text = buildAnnotatedString {
                            // one sentence in the app's language, the two links ({1}, {2}) where that language puts them
                            val sentence = tr("By signing up you agree to the Salog {1} and {2}.")
                            var at = 0
                            for (hole in Regex("\\{([12])\\}").findAll(sentence)) {
                                append(sentence.substring(at, hole.range.first))
                                if (hole.groupValues[1] == "1") withLink(LinkAnnotation.Clickable("terms", linkLook) { openPage(SALOG_TERMS_URL) }) { append(tr("Terms of Service")) }
                                else withLink(LinkAnnotation.Clickable("privacy", linkLook) { openPage(com.example.data.network.BackendConfig.BASE_URL + "/privacy") }) { append(tr("Privacy Policy")) }
                                at = hole.range.last + 1
                            }
                            append(sentence.substring(at))
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = ColorTheme.textSecondary,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("signup_terms")
                            .padding(top = 4.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            Spacer(modifier = Modifier.height(16.dp))

            // Navigation to Login
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = tr("Already have an account? "),
                    style = MaterialTheme.typography.bodyMedium,
                    color = ColorTheme.textSecondary
                )
                Text(
                    text = tr("Log In"),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Bold,
                    color = ColorTheme.primary,
                    modifier = Modifier
                        .clickable { onNavigateToLogin() }
                        .testTag("btn_go_to_login")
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
}

private fun submitSignUp(
    fullName: String,
    username: String,
    email: String,
    phone: String,
    country: String,
    phoneCountry: String,
    password: String,
    confirmPassword: String,
    authViewModel: AuthViewModel,
    onError: (String) -> Unit
) {
    if (fullName.isBlank()) {
        onError("Please enter your full name.")
        return
    }
    if (username.isBlank()) {
        onError("Please choose a username.")
        return
    }
    if (email.isBlank()) {
        onError("Please enter your email address.")
        return
    }
    if (phone.isBlank()) {
        onError("Please enter your phone number.")
        return
    }
    // checked by its own country's rules (Google's libphonenumber), and sent in the world's form (+ and the code)
    val fullPhone = com.salog.store.Phones.full(phone, phoneCountry)
    if (fullPhone.isEmpty()) {
        onError("That is not a mobile number in ${com.salog.store.Phones.name(phoneCountry, com.salog.store.T.lang)}. Check the number, or choose its country.")
        return
    }
    if (password.length < 8) {
        onError("Password must be at least 8 characters.")
        return
    }
    if (password != confirmPassword) {
        onError("Passwords do not match. Please re-enter.")
        return
    }

    authViewModel.signUp(
        fullName = fullName,
        username = username,
        email = email,
        phone = fullPhone,
        password = password,
        country = country
    )
}

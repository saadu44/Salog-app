package com.example.ui.auth

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.data.repository.SalogRepository
import com.example.ui.MainApp
import com.example.ui.SalogScreen
import com.example.ui.UpdateRequiredScreen
import com.example.ui.installedVersionCode
import com.example.ui.theme.ColorTheme

enum class AuthScreen {
    LOGIN,
    SIGN_UP
}

/**
 * Authentication Gate Composable.
 * Checks Firebase Authentication state:
 * - If user is authenticated, directs immediately to the Main Salog experience.
 * - If unauthenticated, provides smooth transitions between LoginScreen and SignUpScreen.
 */
@Composable
fun AuthWrapper(
    repository: SalogRepository,
    isDarkMode: Boolean,
    initialScreen: SalogScreen? = null,
    initialOrderId: String? = null,
    initialChatConversationId: String? = null,
    initialProductId: String? = null,
    initialPageId: String? = null,
    onToggleTheme: () -> Unit = {},
    authViewModel: AuthViewModel = viewModel()
) {
    // Same remote "minimum version" gate as MainApp below, but checked here too: MainApp's copy only
    // ever ran AFTER a successful login, so a phone on a too-old build could still reach Login/SignUp
    // and create a brand new account even while far below the required version. Admins who need every
    // old build stopped, not just updated ones, raise this alongside new_signups_paused.
    val gateConfig by repository.homeConfig.collectAsState()
    val gateContext = androidx.compose.ui.platform.LocalContext.current
    val installedVersion = remember { installedVersionCode(gateContext) }
    if (gateConfig.minVersionCode > installedVersion) {
        UpdateRequiredScreen(message = gateConfig.updateMessage, updateUrl = gateConfig.updateUrl)
        return
    }
    // The whole app closed by an admin (app controls): nothing but the closing screen until it opens again
    if (gateConfig.appClosed) {
        com.example.ui.AppClosedScreen(message = gateConfig.closedMessage)
        return
    }

    val uiState by authViewModel.uiState.collectAsState()
    var currentAuthScreen by remember { mutableStateOf(AuthScreen.LOGIN) }
    // the first pages (OnboardingScreen), once, on a phone that has never had anyone signed in
    val onboardingContext = androidx.compose.ui.platform.LocalContext.current
    var showOnboarding by remember { mutableStateOf(!OnboardingStore.seen(onboardingContext)) }

    LaunchedEffect(uiState) {
        // After sign-up we show the "verify your email" banner on the login screen.
        if (uiState is AuthUiState.PasswordResetSent) currentAuthScreen = AuthScreen.LOGIN
    }

    when (val state = uiState) {
        is AuthUiState.Authenticated -> {
            // someone signed in has no need of the first pages - not now, nor after signing out
            LaunchedEffect(Unit) { OnboardingStore.markSeen(onboardingContext) }
            MainApp(
                repository = repository,
                isDarkMode = isDarkMode,
                initialScreen = initialScreen,
                initialOrderId = initialOrderId,
                initialChatConversationId = initialChatConversationId,
                initialProductId = initialProductId,
                initialPageId = initialPageId,
                onToggleTheme = onToggleTheme,
                currentUser = state.user,
                userProfile = state.profile,
                onSignOut = {
                    authViewModel.signOut()
                }
            )
            // an account made before phone numbers were asked for at sign-up is asked for one (see PhonePrompt)
            PhonePrompt(repository = repository, uid = state.user?.uid.orEmpty())
        }
        else -> if (showOnboarding) {
            OnboardingScreen(
                onGetStarted = {
                    OnboardingStore.markSeen(onboardingContext)
                    showOnboarding = false
                    currentAuthScreen = AuthScreen.SIGN_UP
                },
                onHaveAccount = {
                    OnboardingStore.markSeen(onboardingContext)
                    showOnboarding = false
                    currentAuthScreen = AuthScreen.LOGIN
                }
            )
        } else {
            AnimatedContent(
                targetState = currentAuthScreen,
                transitionSpec = { fadeIn() togetherWith fadeOut() },
                label = "auth_screen_flow"
            ) { screen ->
                when (screen) {
                    AuthScreen.LOGIN -> {
                        LoginScreen(
                            authViewModel = authViewModel,
                            onNavigateToSignUp = {
                                authViewModel.clearError()
                                currentAuthScreen = AuthScreen.SIGN_UP
                            }
                        )
                    }
                    AuthScreen.SIGN_UP -> {
                        SignUpScreen(
                            authViewModel = authViewModel,
                            onNavigateToLogin = {
                                authViewModel.clearError()
                                currentAuthScreen = AuthScreen.LOGIN
                            }
                        )
                    }
                }
            }
        }
    }
}

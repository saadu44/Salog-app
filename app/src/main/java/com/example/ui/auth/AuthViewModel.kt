package com.example.ui.auth

import android.app.Application
import android.util.Log
import android.util.Patterns
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.model.User
import com.example.data.model.UserProfile
import com.example.data.repository.SalogRepository
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.UserProfileChangeRequest
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull

/**
 * State representation for Authentication UI flows.
 */
sealed interface AuthUiState {
    object Idle : AuthUiState
    object Loading : AuthUiState
    data class Authenticated(
        val user: FirebaseUser? = null,
        val profile: UserProfile? = null
    ) : AuthUiState
    data class Error(val message: String) : AuthUiState
    data class PasswordResetSent(val message: String) : AuthUiState
}

/**
 * ViewModel responsible for user Authentication (Sign Up, Login, and Password Reset)
 */
class AuthViewModel(application: Application) : AndroidViewModel(application) {

    companion object {
        private const val TAG = "AuthViewModel"
        const val USERS_COLLECTION = "users"
        // A private holding spot for the name/username chosen at sign-up, written before the email is
        // verified (isUser() alone guards it - no isVerified() check, same as the local prefs copy this
        // backs up). Firestore, unlike local prefs, is not tied to the phone that signed up - so the
        // choice survives even when the first verified login happens on a different phone. Cleaned up
        // once the real users/{uid} profile is actually written.
        private const val PENDING_PROFILES_COLLECTION = "pending_profiles"
        private const val NETWORK_TIMEOUT_MS = 25000L
        private const val FIRESTORE_TIMEOUT_MS = 10000L
    }

    private val _uiState = MutableStateFlow<AuthUiState>(AuthUiState.Idle)
    val uiState: StateFlow<AuthUiState> = _uiState.asStateFlow()

    private val _userProfile = MutableStateFlow<UserProfile?>(null)
    val userProfile: StateFlow<UserProfile?> = _userProfile.asStateFlow()

    private val repository by lazy { SalogRepository(getApplication()) }

    private fun getFirebaseAuth(): FirebaseAuth? {
        return try {
            val appCtx = getApplication<Application>()
            if (FirebaseApp.getApps(appCtx).isEmpty()) {
                FirebaseApp.initializeApp(appCtx)
            }
            FirebaseAuth.getInstance()
        } catch (e: Throwable) {
            Log.w(TAG, "FirebaseAuth initialization warning: ${e.message}")
            null
        }
    }

    private fun getFirebaseFirestore(): FirebaseFirestore? {
        return try {
            val appCtx = getApplication<Application>()
            if (FirebaseApp.getApps(appCtx).isEmpty()) {
                FirebaseApp.initializeApp(appCtx)
            }
            FirebaseFirestore.getInstance()
        } catch (e: Throwable) {
            Log.w(TAG, "Firestore initialization warning: ${e.message}")
            null
        }
    }

    init {
        try {
            val appCtx = getApplication<Application>()
            if (FirebaseApp.getApps(appCtx).isEmpty()) {
                FirebaseApp.initializeApp(appCtx)
            }
        } catch (e: Throwable) {
            Log.e(TAG, "FirebaseApp init failure: ${e.message}")
        }
        checkCurrentUser()
    }

    fun checkCurrentUser() {
        try {
            val currentFirebaseUser = getFirebaseAuth()?.currentUser
            if (currentFirebaseUser != null && !currentFirebaseUser.isEmailVerified) {
                signOut()
                _uiState.value = AuthUiState.Error("Please verify your email, then log in again.")
                return
            }
            if (currentFirebaseUser != null) {
                _uiState.value = AuthUiState.Authenticated(user = currentFirebaseUser)
                fetchUserProfile(currentFirebaseUser.uid)
                return
            }
        } catch (e: Throwable) {
            Log.d(TAG, "checkCurrentUser notice: ${e.message}")
        }

        val prefs = getApplication<Application>().getSharedPreferences("salog_auth_prefs", android.content.Context.MODE_PRIVATE)
        val hasSignedOut = prefs.getBoolean("user_has_signed_out", false)
        val savedUserId = prefs.getString("authenticated_user_id", null)

        // Old builds could save fake "guest" / Pi sessions. Wipe them so nobody is auto-logged-in as a fake user.
        if (prefs.getBoolean("demo_mode_active", false) ||
            (savedUserId != null && (savedUserId.startsWith("member_guest_") || savedUserId.startsWith("pi_")))) {
            prefs.edit().clear().apply()
            return
        }

        // No Firebase session means the user is NOT signed in (a saved id alone cannot talk to the server or Firestore).
        // Old saved ids are forgotten so the login screen is shown.
        if (!savedUserId.isNullOrBlank()) {
            prefs.edit()
                .remove("authenticated_user_id").remove("authenticated_username").remove("authenticated_email")
                .remove("authenticated_display_name").remove("authenticated_avatar").apply()
        }

        // Fresh launch / unauthenticated: Present the Login & Signup screen!
        _userProfile.value = null
        _uiState.value = AuthUiState.Idle
    }

    fun signUp(
        fullName: String,
        username: String,
        email: String,
        phone: String,
        password: String,
        country: String = ""
    ) {
        val trimmedName = fullName.trim()
        val trimmedEmail = email.trim()
        val cleanUsername = username.trim().removePrefix("@").lowercase()

        if (trimmedName.isEmpty()) {
            _uiState.value = AuthUiState.Error("Please enter your full name.")
            return
        }
        if (cleanUsername.isEmpty()) {
            _uiState.value = AuthUiState.Error("Please enter a username.")
            return
        }
        if (cleanUsername.length < 3) {
            _uiState.value = AuthUiState.Error("Username must be at least 3 characters long.")
            return
        }
        if (trimmedEmail.isEmpty()) {
            _uiState.value = AuthUiState.Error("Please enter your email address.")
            return
        }
        if (!Patterns.EMAIL_ADDRESS.matcher(trimmedEmail).matches()) {
            _uiState.value = AuthUiState.Error("Please enter a valid email address.")
            return
        }
        if (password.length < 8) {
            _uiState.value = AuthUiState.Error("Password must be at least 8 characters long.")
            return
        }
        // A mobile number of any country, in one form (the server checks it the same way)
        val cleanPhone = mobileNumber(phone)
        if (cleanPhone.isEmpty()) {
            _uiState.value = AuthUiState.Error("Please enter your mobile number, e.g. 0803 123 4567 - or, outside Nigeria, with your country code, e.g. +44 7700 900123.")
            return
        }

        if (!cleanUsername.matches(Regex("^[a-z0-9_.]{3,20}$"))) {
            _uiState.value = AuthUiState.Error("Username must be 3 to 20 letters, numbers, _ or . (no spaces).")
            return
        }

        _uiState.value = AuthUiState.Loading

        viewModelScope.launch {
            try {
                // One @name per person: tell them now, before the account is created.
                if (repository.isUsernameAvailable(cleanUsername) == false) {
                    _uiState.value = AuthUiState.Error("The username @$cleanUsername is already taken. Please choose another.")
                    return@launch
                }

                // The account itself is created on the server (Admin SDK), not here on the phone - that
                // is the only way an admin's "pause new accounts" switch can really stop a signup, on
                // ANY build of the app, since the server decides before any account exists at all. See
                // SalogRepository.serverSignUp().
                val serverResult = repository.serverSignUp(trimmedName, cleanUsername, trimmedEmail, password, cleanPhone, country)
                if (serverResult.isFailure) {
                    _uiState.value = AuthUiState.Error(serverResult.exceptionOrNull()?.message ?: "Registration failed. Please try again.")
                    return@launch
                }

                val authInstance = getFirebaseAuth()
                    ?: throw IllegalStateException("Sign-in service is temporarily unavailable. Please retry.")

                // The server already created the account above - sign in to it with the same credentials
                // the person just typed, instead of creating a second one.
                val authResult = withTimeout(NETWORK_TIMEOUT_MS) {
                    authInstance.signInWithEmailAndPassword(trimmedEmail, password).await()
                }

                val firebaseUser = authResult.user
                    ?: throw IllegalStateException("Registration succeeded but no user session was returned.")

                try {
                    val profileUpdates = UserProfileChangeRequest.Builder()
                        .setDisplayName(trimmedName)
                        .build()
                    withTimeoutOrNull(5000L) {
                        firebaseUser.updateProfile(profileUpdates).await()
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Auth user profile update warning: ${e.message}")
                }

                // Verify the email BEFORE the account can be used (stops fake / bot accounts).
                var verificationSendError: String? = null
                try {
                    firebaseUser.sendEmailVerification().await()
                } catch (e: Exception) {
                    Log.w(TAG, "Verification email warning: ${e.message}")
                    verificationSendError = com.example.util.friendlyError(e, "please try again")
                }

                // Remember the chosen name/username; the real profile is written at the first verified login.
                try {
                    val prefs = getApplication<Application>().getSharedPreferences("salog_auth_prefs", android.content.Context.MODE_PRIVATE)
                    prefs.edit()
                        .putString("pending_profile_uid", firebaseUser.uid)
                        .putString("pending_profile_name", trimmedName)
                        .putString("pending_profile_username", cleanUsername)
                        .apply()
                } catch (e: Exception) {
                    Log.w(TAG, "Pending profile save notice: ${e.message}")
                }
                // Also save it to Firestore (pending_profiles/{uid}), reachable from ANY phone - the
                // local prefs above only help when verification is finished on this same phone; without
                // this, logging in for the first time on a different phone (or after a reinstall) lost
                // the chosen name/username completely and silently fell back to one derived from the
                // e-mail address instead.
                try {
                    withTimeoutOrNull(5000L) {
                        getFirebaseFirestore()?.collection(PENDING_PROFILES_COLLECTION)?.document(firebaseUser.uid)?.set(
                            mapOf("fullName" to trimmedName, "username" to cleanUsername, "createdAt" to System.currentTimeMillis())
                        )?.await()
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Pending profile cloud save notice: ${e.message}")
                }

                try { authInstance.signOut() } catch (_: Throwable) {}
                _uiState.value = if (verificationSendError == null) AuthUiState.PasswordResetSent(
                    "Account created! We sent a verification link to $trimmedEmail. Open it (check Spam too), then log in here."
                ) else AuthUiState.Error(
                    "Account created, but the verification email could not be sent ($verificationSendError). Log in with your password and we will try again."
                )
            } catch (e: Exception) {
                Log.e(TAG, "Registration failed: ${e.message}", e)
                val errorMessage = formatErrorMessage(e, "Registration failed")
                _uiState.value = AuthUiState.Error(errorMessage)
            }
        }
    }

    fun login(email: String, password: String) {
        val trimmedEmail = email.trim()

        if (trimmedEmail.isEmpty()) {
            _uiState.value = AuthUiState.Error("Please enter your email address.")
            return
        }
        if (!Patterns.EMAIL_ADDRESS.matcher(trimmedEmail).matches()) {
            _uiState.value = AuthUiState.Error("Please enter a valid email address.")
            return
        }
        if (password.isEmpty()) {
            _uiState.value = AuthUiState.Error("Please enter your password.")
            return
        }

        _uiState.value = AuthUiState.Loading

        viewModelScope.launch {
            try {
                val authInstance = getFirebaseAuth()
                    ?: throw IllegalStateException("Sign-in service is temporarily unavailable. Please retry.")

                val authResult = withTimeout(NETWORK_TIMEOUT_MS) {
                    authInstance.signInWithEmailAndPassword(trimmedEmail, password).await()
                }

                completeSignIn(authInstance, authResult.user, trimmedEmail)
            } catch (e: Exception) {
                Log.e(TAG, "Login failed: ${e.message}", e)
                val errorMessage = formatErrorMessage(e, "Login failed")
                _uiState.value = AuthUiState.Error(errorMessage)
            }
        }
    }

    /**
     * After any sign-in (the password, or WhatsApp - 25 Dec 2026): the e-mail must be verified, the profile is fetched
     * (or made, the first time), kept on the phone, and the person is in. [trimmedEmail] is what they typed, or the
     * account's own address. Was the second half of login() itself.
     */
    private suspend fun completeSignIn(authInstance: FirebaseAuth, signedIn: FirebaseUser?, trimmedEmail: String) {
        var firebaseUser = signedIn
            ?: throw IllegalStateException("Login succeeded but no user session was returned.")

        // Refresh, then require a verified email.
        try { withTimeoutOrNull(8000L) { firebaseUser.reload().await() } } catch (_: Exception) {}
        firebaseUser = authInstance.currentUser ?: firebaseUser
        if (!firebaseUser.isEmailVerified) {
            try { firebaseUser.sendEmailVerification().await() } catch (_: Exception) {}
            try { authInstance.signOut() } catch (_: Throwable) {}
            _uiState.value = AuthUiState.Error(
                "Please verify your email first. We sent a new link to $trimmedEmail. Open it, then log in again."
            )
            return
        }
        // Make the token carry email_verified=true (Firestore rules and the server check it).
        try { withTimeoutOrNull(8000L) { firebaseUser.getIdToken(true).await() } } catch (_: Exception) {}
        writePendingProfileIfAny(firebaseUser.uid)

        var profile = fetchProfileFromFirestore(firebaseUser.uid)
        // A profile that is already there but still has no @username (the one automatic claim
        // at an earlier first login failed): try again now. Only for a profile that already
        // existed - the "create it" branch just below makes its own claim attempt.
        val existingProfile = profile
        if (existingProfile != null && existingProfile.username.isBlank()) {
            val claimed = claimMissingUsername(firebaseUser.uid, trimmedEmail, existingProfile.fullName)
            if (claimed.isNotBlank()) profile = existingProfile.copy(username = claimed)
        }
        if (profile == null) {
            val currentRoomUser = repository.currentUser.firstOrNull()
            // firebaseUser.displayName is a Firebase Auth user-record field, settable by
            // anyone signed in as that uid via the SDK's own updateProfile() - Firestore rules
            // don't touch it at all, so it could carry a reserved/impersonation name into this
            // brand-new profile doc otherwise. Fall through to the next option exactly like an
            // already-blank value does. Found by an account-takeover audit.
            val displayName = firebaseUser.displayName?.ifBlank { null }?.takeUnless { com.example.util.ReservedNames.hasReservedWord(it) }
                ?: currentRoomUser?.displayName?.ifBlank { null }?.takeUnless { com.example.util.ReservedNames.hasReservedWord(it) }
                ?: trimmedEmail.substringBefore("@").replace(".", " ")
                    .replaceFirstChar { if (it.isLowerCase()) it.uppercase() else it.toString() }
            val username = currentRoomUser?.username?.ifBlank { null }?.takeUnless { com.example.util.ReservedNames.hasReservedWord(it) }
                ?: trimmedEmail.substringBefore("@").lowercase()

            profile = UserProfile(
                userId = firebaseUser.uid,
                fullName = displayName,
                username = username,
                email = trimmedEmail,
                profilePicUrl = currentRoomUser?.avatarUrl.orEmpty(),
                createdAt = System.currentTimeMillis()
            )
            // Verified on another phone (or the first save failed): there is no profile on the server yet. Create it now,
            // but ONLY when the server really says it does not exist (a failed read must never overwrite a real profile).
            if (profileDocReallyMissing(firebaseUser.uid)) {
                val wanted = profile.username.lowercase().replace(Regex("[^a-z0-9_.]"), "").take(20).padEnd(3, '0')
                // Reserve the name on the server FIRST: a profile must never be created with a
                // username nobody has actually claimed for this uid - firestore.rules now
                // enforces this too (see ownsUsername()). auto=true adds digits if someone else
                // took it a moment ago, so this practically never fails outright. Security audit
                // (2026-11-25): username ownership & duplicate-username fix.
                val claim = try {
                    repository.claimUsername(wanted, auto = true)
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { Result.failure(e) }
                val confirmedUsername = claim.getOrNull()
                profile = profile.copy(username = confirmedUsername.orEmpty())
                try {
                    val fields = mutableMapOf<String, Any>(
                        "userId" to firebaseUser.uid, "fullName" to profile.fullName, "displayName" to profile.fullName,
                        "createdAt" to System.currentTimeMillis()
                    )
                    // Only ever write the EXACT username the server just confirmed we own - never
                    // the raw, unclaimed candidate. A failed claim still creates the profile (so
                    // the person is not locked out of their own account), just without a username
                    // yet; claimMissingUsername() tries again the next time the app opens or the
                    // person logs in, or the person can set one from Edit Profile. (This comment
                    // used to name ensureUsernameClaimed() as the retry - but that function
                    // returns at once when the username is blank, so in fact nothing ever retried.)
                    if (!confirmedUsername.isNullOrBlank()) fields["username"] = confirmedUsername
                    getFirebaseFirestore()?.collection(USERS_COLLECTION)?.document(firebaseUser.uid)?.set(
                        fields, SetOptions.merge()
                    )?.await()
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { Log.w(TAG, "Profile create notice: ${e.message}") }
            }
        }

        try {
            val base = repository.currentUser.firstOrNull()?.takeIf { it.id == firebaseUser.uid } ?: User(id = firebaseUser.uid)
            val updatedUser = base.copy(
                displayName = profile.fullName,
                username = profile.username,
                email = profile.email.ifBlank { trimmedEmail },
                avatarUrl = profile.profilePicUrl.ifBlank { base.avatarUrl },
                coverUrl = profile.coverUrl.ifBlank { base.coverUrl },
                bio = profile.bio.ifBlank { base.bio }
            )
            repository.updateCurrentUser(updatedUser)
        } catch (e: Exception) {
            Log.w(TAG, "Room sync notice: ${e.message}")
        }

        try {
            val prefs = getApplication<Application>().getSharedPreferences("salog_auth_prefs", android.content.Context.MODE_PRIVATE)
            prefs.edit()
                .putString("authenticated_user_id", firebaseUser.uid)
                .putString("authenticated_username", profile.username)
                .putString("authenticated_email", profile.email)
                .putString("authenticated_display_name", profile.fullName)
                .putString("authenticated_avatar", profile.profilePicUrl)
                .putLong("authenticated_created_at", profile.createdAt)
                .putBoolean("user_has_signed_out", false)
                .putBoolean("demo_mode_active", false)
                .apply()
        } catch (e: Exception) {
            Log.w(TAG, "Prefs login update notice: ${e.message}")
        }

        _userProfile.value = profile
        _uiState.value = AuthUiState.Authenticated(
            user = firebaseUser,
            profile = profile
        )
    }

    /**
     * SIGNING IN WITH WHATSAPP (25 Dec 2026): the server proved the number through WhatsApp and gave a sign-in token
     * (functions/index.js: /api/auth/whatsapp/finish). The rest is the same as after the password.
     */
    fun loginWithWhatsAppToken(token: String) {
        if (token.isBlank()) return
        _uiState.value = AuthUiState.Loading
        viewModelScope.launch {
            try {
                val authInstance = getFirebaseAuth()
                    ?: throw IllegalStateException("Sign-in service is temporarily unavailable. Please retry.")
                val result = withTimeout(NETWORK_TIMEOUT_MS) { authInstance.signInWithCustomToken(token).await() }
                val user = result.user ?: throw IllegalStateException("Login succeeded but no user session was returned.")
                // the server and the rules want a token that says the e-mail is verified: check it says so before going on
                val claims = try { withTimeoutOrNull(8000L) { user.getIdToken(true).await() }?.claims } catch (_: Exception) { null }
                if (claims?.get("email_verified") != true) {
                    try { authInstance.signOut() } catch (_: Throwable) {}
                    _uiState.value = AuthUiState.Error("Could not sign you in with WhatsApp. Log in with your email and password.")
                    return@launch
                }
                completeSignIn(authInstance, user, user.email.orEmpty())
            } catch (e: Exception) {
                Log.e(TAG, "WhatsApp login failed: ${e.message}", e)
                _uiState.value = AuthUiState.Error(formatErrorMessage(e, "Login failed"))
            }
        }
    }

    /** The server's answer to a call made before anyone is signed in (signing in with WhatsApp). */
    suspend fun publicCall(path: String, body: org.json.JSONObject): Result<org.json.JSONObject> = repository.callPublicBackend(path, "POST", body)


    /** Writes the name/username chosen at sign-up to the real profile, once the email is verified -
     *  on WHICHEVER phone completes that first verified login. Prefers the Firestore copy saved to
     *  pending_profiles/{uid} at sign-up (reachable from any phone); the local prefs copy is only a
     *  same-phone fallback for the rare case nothing ever reached Firestore. Without the Firestore
     *  copy, verifying on a different phone than the one used to sign up found no pending data at all
     *  and silently fell back to a username derived from the e-mail address. */
    private suspend fun writePendingProfileIfAny(uid: String) {
        try {
            val fs = getFirebaseFirestore() ?: return
            val prefs = getApplication<Application>().getSharedPreferences("salog_auth_prefs", android.content.Context.MODE_PRIVATE)

            val cloudSnap = try {
                withTimeoutOrNull(FIRESTORE_TIMEOUT_MS) { fs.collection(PENDING_PROFILES_COLLECTION).document(uid).get().await() }
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }

            val (name, uname) = when {
                cloudSnap != null && cloudSnap.exists() ->
                    (cloudSnap.getString("fullName") ?: "") to (cloudSnap.getString("username") ?: "")
                prefs.getString("pending_profile_uid", null) == uid ->
                    (prefs.getString("pending_profile_name", "") ?: "") to (prefs.getString("pending_profile_username", "") ?: "")
                else -> return
            }
            if (name.isBlank() && uname.isBlank()) return

            // Someone could sign up with a DIFFERENT email than the one they actually control, pick
            // an innocuous name to pass /api/auth/signup's reserved-word check, then write a reserved/
            // impersonation name straight into this Firestore doc afterwards (that write never goes
            // through the signup route's validation again). If the email's real owner later verifies
            // that same account, this function would otherwise silently hand them that poisoned name.
            // Treat a reserved name/username sitting here exactly like no pending profile at all -
            // the real owner still gets their account, just without adopting the planted name. Found
            // by an account-takeover audit.
            if (com.example.util.ReservedNames.hasReservedWord(name) || com.example.util.ReservedNames.hasReservedWord(uname)) {
                Log.w(TAG, "Pending profile for $uid carried a reserved name/username - ignored, not adopted.")
                return
            }

            // Looked up BEFORE the claim below, which itself creates users/{uid} (holding only the
            // username) when it does not exist yet. null = no profile, or it could not be read.
            val alreadyNamed = fetchProfileFromFirestore(uid)?.fullName?.isNotBlank() == true

            // Reserve the @name on the server FIRST (adds digits if someone took it a moment ago) - a
            // profile must never be created with a username nobody has actually claimed for this uid;
            // firestore.rules now enforces this too (see ownsUsername()). Security audit (2026-11-25):
            // username ownership & duplicate-username fix.
            val claim = try {
                repository.claimUsername(uname, auto = true)
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { Result.failure(e) }
            val confirmedUsername = claim.getOrNull()
            val fields = mutableMapOf<String, Any>("userId" to uid)
            // The sign-up name (and "created now") only go onto a profile that has no name yet. The
            // sign-up details now really do wait on the server until a claim succeeds (the server
            // saves them itself at sign-up - see /api/auth/signup), so this function can run again at
            // a LATER login, for an account whose first claim failed; by then the person may have
            // changed their name, and that must not be put back to what they typed at sign-up.
            if (!alreadyNamed) {
                fields["fullName"] = name
                fields["displayName"] = name
                fields["createdAt"] = System.currentTimeMillis()
            }
            // Only ever write the EXACT username the server just confirmed we own - never the raw
            // candidate pulled from pending_profiles/local prefs. A failed claim still creates the
            // profile (never blocks login), just without a username yet.
            if (!confirmedUsername.isNullOrBlank()) fields["username"] = confirmedUsername
            val ok = withTimeoutOrNull(FIRESTORE_TIMEOUT_MS) {
                fs.collection(USERS_COLLECTION).document(uid).set(fields, SetOptions.merge()).await()
                true
            }
            if (ok == true && !confirmedUsername.isNullOrBlank()) {
                // Marked "claimed", and the pending-profile data cleared, only once the CLAIM itself
                // actually succeeded - not just because the profile-document write succeeded (that used
                // to let a genuinely failed claim get permanently marked "done", so it would never be
                // retried and the chosen name would be lost for good). When the claim fails, everything
                // here is deliberately left in place so the NEXT login's writePendingProfileIfAny() call
                // retries the exact same desired username again. Found by a security audit (2026-11-25):
                // username ownership & duplicate-username fix.
                prefs.edit().putBoolean("username_claimed_$uid", true)
                    .remove("pending_profile_uid").remove("pending_profile_name").remove("pending_profile_username").apply()
                try { fs.collection(PENDING_PROFILES_COLLECTION).document(uid).delete().await() }
                catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {}
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "Pending profile write warning: ${e.message}")
        }
    }

    fun resetPassword(email: String) {
        val trimmedEmail = email.trim()

        if (trimmedEmail.isEmpty()) {
            _uiState.value = AuthUiState.Error("Please enter your email address to reset password.")
            return
        }
        if (!Patterns.EMAIL_ADDRESS.matcher(trimmedEmail).matches()) {
            _uiState.value = AuthUiState.Error("Please enter a valid email address.")
            return
        }

        _uiState.value = AuthUiState.Loading

        viewModelScope.launch {
            try {
                val authInstance = getFirebaseAuth()
                    ?: throw IllegalStateException("Sign-in service is temporarily unavailable. Please retry.")

                withTimeout(NETWORK_TIMEOUT_MS) {
                    authInstance.sendPasswordResetEmail(trimmedEmail).await()
                }
                _uiState.value = AuthUiState.PasswordResetSent(
                    "If $trimmedEmail has a Salog account, a reset link is on its way. Check your inbox and Spam."
                )
            } catch (e: Exception) {
                Log.e(TAG, "Password reset failed: ${e.message}", e)
                val errorMessage = formatErrorMessage(e, "Password reset failed")
                _uiState.value = AuthUiState.Error(errorMessage)
            }
        }
    }

    fun signOut() {
        try {
            val prefs = getApplication<Application>().getSharedPreferences("salog_auth_prefs", android.content.Context.MODE_PRIVATE)
            prefs.edit()
                .remove("authenticated_user_id")
                .remove("authenticated_username")
                .remove("authenticated_email")
                .remove("authenticated_display_name")
                .remove("authenticated_avatar")
                .putBoolean("demo_mode_active", false)
                .putBoolean("user_has_signed_out", true)
                .apply()
        } catch (e: Exception) {
            Log.d(TAG, "clear prefs notice: ${e.message}")
        }
        try { com.example.services.PushRegistrar.unregisterBeforeSignOut(getApplication()) } catch (_: Throwable) {}
        // The next person on this phone must not see this person's chats, hidden posts or voice messages.
        try {
            com.example.ui.chat.ChatPrefsStore.clearAll()
            com.example.ui.chat.ChatReadStore.clearAll()
            com.example.ui.chat.clearChatListMemory()
            com.example.ui.home.clearHomeMemory()
            // (the videos this person watched were kept for whoever signed in next, who was then not shown them)
            com.example.ui.videos.VideoSeenStore.clearAll(getApplication())
            // (the same for the posts this person scrolled past on Home, and the group comments they liked)
            com.example.ui.home.FeedSeenStore.clearAll(getApplication())
            com.example.ui.home.PostDraftStore.clearAll(getApplication())   // and a post they had begun to write
            com.example.data.groups.GroupService.clearLikedComments(getApplication())
            // Hidden/reported post ids now live in the repository (see hiddenPostIds there) and are
            // cleared by repository.clearUserSession() below, same as followed/saved/liked ids.
            // The next person on this phone must start on THEIR OWN Personal identity, never
            // "acting as" a Page this person ran.
            com.example.data.identity.ActiveIdentityStore.clearAll()
            java.io.File(getApplication<Application>().cacheDir, "voice_cache").deleteRecursively()
        } catch (_: Throwable) {}
        try {
            getFirebaseAuth()?.signOut()
        } catch (e: Throwable) {
            Log.w(TAG, "Error signing out: ${e.message}")
        }
        viewModelScope.launch {
            try {
                repository.clearUserSession()
            } catch (e: Throwable) {
                Log.w(TAG, "Error clearing Room user: ${e.message}")
            }
        }
        _userProfile.value = null
        _uiState.value = AuthUiState.Idle
    }

    fun clearError() {
        if (_uiState.value is AuthUiState.Error || _uiState.value is AuthUiState.PasswordResetSent) {
            _uiState.value = AuthUiState.Idle
        }
    }


    private fun fetchUserProfile(uid: String) {
        viewModelScope.launch {
            val fbUser = getFirebaseAuth()?.currentUser
            val profile = fetchProfileFromFirestore(uid)
            val local = try { repository.currentUser.firstOrNull()?.takeIf { it.id == uid } } catch (_: Throwable) { null }

            // Offline / profile not readable: keep what we already have. NEVER write fallback values
            // ("Salog Member", "member", a stock photo) back to the server.
            if (profile == null) {
                _userProfile.value = UserProfile(
                    userId = uid,
                    fullName = local?.displayName?.ifBlank { null } ?: fbUser?.displayName.orEmpty(),
                    username = local?.username.orEmpty(),
                    email = fbUser?.email.orEmpty(),
                    profilePicUrl = local?.avatarUrl.orEmpty()
                )
                try { repository.startListeningToConversations(uid) } catch (e: Exception) { Log.w(TAG, "listener notice: ${e.message}") }
                return@launch
            }

            ensureUsernameClaimed(uid, profile.username)
            val email = fbUser?.email.orEmpty().ifBlank { profile.email }
            // No @username on the profile yet: try to get one now (see claimMissingUsername). This runs
            // every time the app opens with a signed-in account, so a claim that failed once - no
            // network at that moment, the server still waking up - is no longer lost for good.
            val username = if (profile.username.isBlank()) claimMissingUsername(uid, email, profile.fullName) else profile.username
            val resolved = profile.copy(
                fullName = profile.fullName.ifBlank { fbUser?.displayName.orEmpty() },
                username = username,
                email = email
            )
            _userProfile.value = resolved
            try {
                val base = local ?: User(id = uid)
                repository.updateCurrentUser(
                    base.copy(
                        displayName = resolved.fullName.ifBlank { base.displayName },
                        username = resolved.username.ifBlank { base.username },
                        email = email,
                        avatarUrl = resolved.profilePicUrl.ifBlank { base.avatarUrl },
                        coverUrl = resolved.coverUrl.ifBlank { base.coverUrl },
                        bio = resolved.bio.ifBlank { base.bio }
                    )
                )
                repository.startListeningToConversations(uid)
            } catch (e: Exception) {
                Log.w(TAG, "Room & listener update notice: ${e.message}")
            }
        }
    }

    /** People who signed up before usernames were reserved: claim their name once, if it is still free. Never changes it. */
    private suspend fun ensureUsernameClaimed(uid: String, username: String) {
        if (username.isBlank()) return
        try {
            val prefs = getApplication<Application>().getSharedPreferences("salog_auth_prefs", android.content.Context.MODE_PRIVATE)
            if (prefs.getBoolean("username_claimed_$uid", false)) return
            val r = repository.claimUsername(username, auto = false)
            // Done when it worked, or when someone else already owns that name (retrying would never help).
            if (r.isSuccess || r.exceptionOrNull()?.message?.contains("taken") == true) {
                prefs.edit().putBoolean("username_claimed_$uid", true).apply()
            }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { }
    }

    /**
     * Gets an @username for an account whose profile exists but has none, and returns it ("" when it
     * could not be done this time - it is simply tried again the next time the app opens).
     *
     * What is asked for, in order (UsernameCandidates.forAccount): the name the person chose at
     * sign-up if it is still on record - on the server (pending_profiles/{uid}, which the server now
     * writes itself at sign-up) or, failing that, on this phone - then one made from their e-mail
     * address, as first login has always done. The claim goes through the server
     * (repository.claimUsername -> /api/username/claim), which is the ONLY thing that ever writes
     * users/{uid}.username; nothing here writes the profile document, so a name, photo or bio the
     * person has since changed is never touched. auto = true: if the name is taken the server adds
     * digits instead of failing.
     *
     * Which candidate is asked for next, and when to stop, is UsernameCandidates.claimFirstGranted():
     * every candidate in the list is asked for if the server refuses the ones before it - including
     * the last, always-valid "user_<number>" one, which a ".take(3)" here used to drop - and a
     * failure that is not a refusal (no network, server waking up) stops the run instead of moving
     * the person on to a worse name. At most four requests per run, and only when the server has
     * said no three times.
     */
    private suspend fun claimMissingUsername(uid: String, email: String, fullName: String): String {
        return try {
            val prefs = getApplication<Application>().getSharedPreferences("salog_auth_prefs", android.content.Context.MODE_PRIVATE)
            val fs = getFirebaseFirestore()
            val pendingSnap = try {
                withTimeoutOrNull(FIRESTORE_TIMEOUT_MS) { fs?.collection(PENDING_PROFILES_COLLECTION)?.document(uid)?.get()?.await() }
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
            val cloudChosen = if (pendingSnap != null && pendingSnap.exists()) pendingSnap.getString("username") else null
            val localChosen = if (prefs.getString("pending_profile_uid", null) == uid) prefs.getString("pending_profile_username", null) else null
            val chosen = cloudChosen?.ifBlank { null } ?: localChosen

            val claimed = com.example.util.UsernameCandidates.claimFirstGranted(
                candidates = com.example.util.UsernameCandidates.forAccount(chosen, email, fullName, uid),
                // The server's own "no" to one name: 400 (not valid, or reserved) or 409 (taken).
                refused = { e -> (e as? com.example.data.repository.BackendHttpException)?.isRefusal == true }
            ) { candidate ->
                try {
                    repository.claimUsername(candidate, auto = true)
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { Result.failure(e) }
            }
            if (claimed.isNotBlank()) {
                prefs.edit().putBoolean("username_claimed_$uid", true)
                    .remove("pending_profile_uid").remove("pending_profile_name").remove("pending_profile_username").apply()
                try { fs?.collection(PENDING_PROFILES_COLLECTION)?.document(uid)?.delete()?.await() }
                catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {}
            }
            claimed
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Throwable) {
            Log.w(TAG, "Username retry notice: ${e.message}")
            ""
        }
    }

    /** True only when the server answered and there is no profile document (not when the network failed). */
    private suspend fun profileDocReallyMissing(uid: String): Boolean {
        val fs = getFirebaseFirestore() ?: return false
        return try {
            val snap = withTimeoutOrNull(5000L) { fs.collection(USERS_COLLECTION).document(uid).get(com.google.firebase.firestore.Source.SERVER).await() }
            snap != null && !snap.exists()
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { false }
    }

    private suspend fun fetchProfileFromFirestore(uid: String): UserProfile? {
        val fs = getFirebaseFirestore() ?: return null
        return try {
            val snapshot = withTimeoutOrNull(5000L) {
                fs.collection(USERS_COLLECTION).document(uid).get().await()
            }
            if (snapshot != null && snapshot.exists()) {
                val data = snapshot.data
                if (data != null) {
                    UserProfile(
                        userId = (data["userId"] as? String) ?: uid,
                        fullName = ((data["displayName"] as? String)?.ifBlank { null } ?: (data["fullName"] as? String)).orEmpty(),
                        username = (data["username"] as? String) ?: "",
                        email = (data["email"] as? String) ?: "",
                        profilePicUrl = ((data["avatarUrl"] as? String)?.ifBlank { null } ?: (data["profilePicUrl"] as? String)).orEmpty(),
                        createdAt = (data["createdAt"] as? Number)?.toLong() ?: System.currentTimeMillis(),
                        coverUrl = (data["coverUrl"] as? String).orEmpty(),
                        bio = (data["bio"] as? String).orEmpty()
                    )
                } else null
            } else null
        } catch (e: Exception) {
            Log.d(TAG, "Firestore profile fetch notice: ${e.message}")
            null
        }
    }

    private fun formatErrorMessage(e: Throwable, defaultPrefix: String): String {
        val code = (e as? com.google.firebase.auth.FirebaseAuthException)?.errorCode.orEmpty()
        return when {
            e is kotlinx.coroutines.TimeoutCancellationException ->
                "Taking too long. Check your internet connection and try again."
            e is com.google.firebase.FirebaseNetworkException || e is java.net.UnknownHostException || e is java.net.SocketTimeoutException ->
                "No internet connection. Check your network and try again."
            e is com.google.firebase.FirebaseTooManyRequestsException || code == "ERROR_TOO_MANY_REQUESTS" ->
                "Too many attempts. Please wait a few minutes and try again."
            code == "ERROR_USER_DISABLED" ->
                "This account has been suspended by Salog."
            e is com.google.firebase.auth.FirebaseAuthUserCollisionException || code == "ERROR_EMAIL_ALREADY_IN_USE" ->
                "This email already has an account. Log in instead, or use Forgot password."
            e is com.google.firebase.auth.FirebaseAuthWeakPasswordException || code == "ERROR_WEAK_PASSWORD" ->
                "That password is too easy to guess. Use at least 8 characters with letters and numbers."
            e is com.google.firebase.auth.FirebaseAuthInvalidUserException || e is com.google.firebase.auth.FirebaseAuthInvalidCredentialsException ||
                code == "ERROR_INVALID_CREDENTIAL" || code == "ERROR_WRONG_PASSWORD" || code == "ERROR_USER_NOT_FOUND" ->
                "Wrong email or password. Please check and try again."
            !e.localizedMessage.isNullOrBlank() && e is IllegalStateException -> e.localizedMessage!!
            else -> "$defaultPrefix. Please try again."
        }
    }
}

/** A mobile number of any country in one form, or "" when it is not one - the same rule as the server's (functions/phones.js
 *  mobileOf): a Nigerian one as 0 and ten digits ("08031234567"), another country's as + and its code ("+447700900123"). */
internal fun mobileNumber(typed: String): String {
    val raw = typed.trim()
    var d = raw.filter { it.isDigit() }
    // another country's: written with + (or 00) and its country code - kept as + and the digits ("+447700900123")
    val plus = raw.startsWith("+") || raw.startsWith("00")
    if (raw.startsWith("00")) d = d.drop(2)
    if (plus && !d.startsWith("234")) return if (Regex("^[1-9]\\d{6,14}$").matches(d)) "+$d" else ""
    // Nigeria's: a mobile number, kept as 0 and ten digits, however it was typed ("+234 0803..." too)
    if (d.length == 14 && d.startsWith("2340")) d = d.drop(4) else if (d.length == 13 && d.startsWith("234")) d = d.drop(3) else if (d.length == 11 && d.startsWith("0")) d = d.drop(1)
    return if (Regex("^[789][01]\\d{8}$").matches(d)) "0$d" else ""
}

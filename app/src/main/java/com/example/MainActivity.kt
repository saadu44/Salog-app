package com.example

import android.content.Intent
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.example.data.repository.SalogRepository
import com.example.services.OrderNotificationHelper
import com.example.ui.SalogScreen
import com.example.ui.auth.AuthWrapper
import com.example.ui.theme.SalogTheme
import com.google.firebase.FirebaseApp

class MainActivity : ComponentActivity() {
    private var initialDestination by mutableStateOf<SalogScreen?>(null)
    private var initialChatId by mutableStateOf<String?>(null)
    private var initialOrderId by mutableStateOf<String?>(null)
    private var initialProductId by mutableStateOf<String?>(null)
    private var initialPageId by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // If the app crashed last time, show what happened (so it can be fixed). Dismiss clears it.
        try {
            val crashPrefs = getSharedPreferences("salog_crash", MODE_PRIVATE)
            val lastCrash = crashPrefs.getString("last", null)
            val lastCrashAt = crashPrefs.getLong("last_at", 0L)
            crashPrefs.edit().remove("last").remove("last_at").apply()
            // SharedPreferences survive a normal app update (only an uninstall or clearing app
            // data wipes them) - without this check, a crash saved by an OLDER version of the app
            // (from before the phone was last updated to a newer build) could still be sitting here
            // and would pop up looking like a brand new problem on the new version. Only show it if
            // it was saved recently (this run or very shortly before) - anything older is stale and
            // is now just quietly discarded instead.
            val isFresh = lastCrashAt > 0L && (System.currentTimeMillis() - lastCrashAt) < 15 * 60 * 1000L
            if (!lastCrash.isNullOrBlank() && isFresh) {
                window.decorView.post {
                    try {
                        android.app.AlertDialog.Builder(this)
                            .setTitle(com.example.util.tr("Salog stopped last time"))
                            .setMessage(lastCrash.take(1800))
                            .setPositiveButton("OK", null)
                            .show()
                    } catch (_: Throwable) {}
                }
            }
        } catch (_: Throwable) {}
        
        // Android 13+: order alerts need the notification permission. Ask once, only for a signed-in user.
        try {
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                val askLauncher = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { }
                val asked = getSharedPreferences("salog_fcm_prefs", MODE_PRIVATE)
                val signedIn = com.google.firebase.auth.FirebaseAuth.getInstance().currentUser != null
                if (signedIn && !asked.getBoolean("asked_notif_permission", false) &&
                    androidx.core.content.ContextCompat.checkSelfPermission(this, android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    asked.edit().putBoolean("asked_notif_permission", true).apply()
                    window.decorView.post { try { askLauncher.launch(android.Manifest.permission.POST_NOTIFICATIONS) } catch (_: Throwable) {} }
                }
            }
        } catch (_: Throwable) {}

        try {
            enableEdgeToEdge()
        } catch (e: Throwable) {
            Log.w("MainActivity", "enableEdgeToEdge notice: ${e.message}")
        }

        try {
            if (FirebaseApp.getApps(this).isEmpty()) {
                FirebaseApp.initializeApp(this)
            }
        } catch (e: Throwable) {
            Log.e("MainActivity", "Firebase init notice: ${e.message}")
        }

        // App Check: proves requests come from the genuine Salog app (Play Integrity).
        // Harmless until you press "Enforce" in the Firebase console.
        try {
            val appCheck = com.google.firebase.appcheck.FirebaseAppCheck.getInstance()
            if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
                appCheck.installAppCheckProviderFactory(
                    com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory.getInstance()
                )
            } else {
                appCheck.installAppCheckProviderFactory(
                    com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory.getInstance()
                )
            }
        } catch (e: Throwable) {
            Log.w("MainActivity", "AppCheck notice: ${e.message}")
        }

        try {
            handleIntent(intent)
        } catch (e: Throwable) {
            Log.w("MainActivity", "handleIntent notice: ${e.message}")
        }

        val repository = try {
            SalogRepository(applicationContext ?: this)
        } catch (e: Throwable) {
            Log.e("MainActivity", "Repository primary init exception: ${e.message}", e)
            try {
                SalogRepository(this)
            } catch (e2: Throwable) {
                Log.e("MainActivity", "Repository secondary init fallback notice: ${e2.message}", e2)
                com.example.data.local.AppDatabase.getDatabase(this)
                SalogRepository(this)
            }
        }

        // light, dark or as the phone is set: the person's own choice in Settings (25 Dec 2026)
        com.example.ui.theme.SalogLook.load(this)
        // the phone's language unless another is chosen (Salog's Settings, or the phone's Settings > Apps > Salog)
        com.example.util.SalogLanguage.sync(this)

        setContent {
            val isDarkMode = com.example.ui.theme.SalogLook.dark()
            // Arabic is read from right to left: the screens are laid out so (as the Store's)
            androidx.compose.runtime.CompositionLocalProvider(
                androidx.compose.ui.platform.LocalLayoutDirection provides
                    if (com.salog.store.T.rtl) androidx.compose.ui.unit.LayoutDirection.Rtl else androidx.compose.ui.unit.LayoutDirection.Ltr
            ) {
            SalogTheme(darkTheme = isDarkMode) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    // the layer what must cover the whole screen is drawn on, in this window (storecore ui/Overlay.kt):
                    // the list of countries at sign-up and in "Add your phone number"
                    com.salog.store.ui.OverlayHost {
                        AuthWrapper(
                            repository = repository,
                            isDarkMode = isDarkMode,
                            initialScreen = initialDestination,
                            initialOrderId = initialOrderId,
                            initialChatConversationId = initialChatId,
                            initialProductId = initialProductId,
                            initialPageId = initialPageId,
                            onToggleTheme = {
                                com.example.ui.theme.SalogLook.choose(
                                    this@MainActivity,
                                    if (com.example.ui.theme.SalogLook.mode == com.example.ui.theme.SalogLook.DARK) com.example.ui.theme.SalogLook.LIGHT else com.example.ui.theme.SalogLook.DARK
                                )
                            }
                        )
                    }
                }
            }
            }
        }
    }

    // the phone's settings changed while the app was open - its language for Salog among them (Android 13+): follow it
    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        try { com.example.util.SalogLanguage.sync(this) } catch (_: Throwable) { }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        try {
            handleIntent(intent)
        } catch (e: Throwable) {
            Log.w("MainActivity", "handleIntent onNewIntent notice: ${e.message}")
        }
    }

    private fun handleIntent(intent: Intent?) {
        try {
            // A shared product, page or video link (salog://product/<id>, salog://page/<id>, salog://video/<id>) opens straight to it.
            val data = intent?.data
            if (data != null && data.scheme == "salog") {
                val id = data.lastPathSegment?.takeIf { it.isNotBlank() }
                if (id != null && data.host == "post") {
                    com.example.ui.videos.VideoLaunch.pendingPostLink.value = id    // MainApp fetches the post and opens it
                    return
                } else if (id != null && data.host == "video") {
                    com.example.ui.videos.VideoLaunch.pendingLink.value = id    // MainApp fetches the video and opens the Videos tab on it
                    return
                } else if (id != null && data.host == "product") {
                    initialDestination = SalogScreen.PRODUCT_DETAIL
                    initialProductId = id
                    return
                } else if (id != null && data.host == "page") {
                    initialDestination = SalogScreen.GROUPS_PAGES
                    initialPageId = id
                    return
                }
            }
            val dest = intent?.getStringExtra(OrderNotificationHelper.EXTRA_DESTINATION)
            val orderId = intent?.getStringExtra(OrderNotificationHelper.EXTRA_ORDER_ID)
            if (dest == com.example.services.ChatNotifier.DESTINATION_CHAT) {
                initialDestination = SalogScreen.CHAT
                initialChatId = intent?.getStringExtra(com.example.services.ChatNotifier.EXTRA_CONVERSATION_ID)
            } else if (dest == OrderNotificationHelper.DESTINATION_ORDER_CENTER) {
                initialDestination = SalogScreen.ORDER_CENTER
                initialOrderId = orderId
            } else if (dest == com.example.services.SocialNotifier.DESTINATION_NOTIFICATIONS) {
                initialDestination = SalogScreen.NOTIFICATIONS
            }
        } catch (e: Throwable) {
            Log.w("MainActivity", "handleIntent parse notice: ${e.message}")
        }
    }
}

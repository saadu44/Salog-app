package com.example

import android.app.Application
import android.util.Log
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.disk.DiskCache
import coil.memory.MemoryCache
import coil.request.CachePolicy
import com.example.di.databaseModule
import com.example.services.OrderNotificationHelper
import com.example.services.OrderRealtimeManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.koin.android.ext.koin.androidContext
import org.koin.core.context.startKoin

class SalogApplication : Application(), ImageLoaderFactory {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    override fun onCreate() {
        super.onCreate()

        // Known Compose framework error ("measure is called on a deactivated node"): the list is re-measured on the next frame,
        // so instead of closing the whole app we log it and keep going. Any other error, or the same one many times in a row, still stops the app.
        try {
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                var recent = 0
                var windowStart = android.os.SystemClock.uptimeMillis()
                while (true) {
                    try {
                        android.os.Looper.loop()
                    } catch (e: Throwable) {
                        val known = e is IllegalArgumentException && (e.message ?: "").contains("deactivated node")
                        val now = android.os.SystemClock.uptimeMillis()
                        if (now - windowStart > 5_000L) { windowStart = now; recent = 0 }
                        recent++
                        if (!known || recent > 5) throw e
                        Log.w("SalogApplication", "Recovered from Compose layout error: ${e.message}")
                    }
                }
            }
        } catch (_: Throwable) {}

        try { com.example.ui.chat.ChatReadStore.init(this) } catch (_: Throwable) {}
        try { com.example.ui.chat.ChatPrefsStore.init(this) } catch (_: Throwable) {}
        try { com.example.data.identity.ActiveIdentityStore.init(this) } catch (_: Throwable) {}
        try { com.example.ui.components.AuthorAvatarCache.init(this) } catch (_: Throwable) {}
        try { com.example.ui.chat.VoicePlayback.appContext = applicationContext } catch (_: Throwable) {}

        // "Online / last seen": while any screen of the app is open, tell Firebase every minute that this person is here.
        try {
            var started = 0
            var beat: kotlinx.coroutines.Job? = null
            registerActivityLifecycleCallbacks(object : android.app.Application.ActivityLifecycleCallbacks {
                override fun onActivityStarted(activity: android.app.Activity) {
                    started++
                    if (started == 1) {
                        beat = appScope.launch {
                            while (true) {
                                val uid = try { com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid.orEmpty() } catch (_: Throwable) { "" }
                                com.example.data.sync.ChatPresence.heartbeat(uid)
                                kotlinx.coroutines.delay(60_000L)
                            }
                        }
                    }
                }
                override fun onActivityStopped(activity: android.app.Activity) {
                    started = (started - 1).coerceAtLeast(0)
                    if (started == 0) {
                        beat?.cancel(); beat = null
                        val uid = try { com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid.orEmpty() } catch (_: Throwable) { "" }
                        appScope.launch { com.example.data.sync.ChatPresence.heartbeat(uid) }
                    }
                }
                override fun onActivityCreated(activity: android.app.Activity, savedInstanceState: android.os.Bundle?) {}
                override fun onActivityResumed(activity: android.app.Activity) {}
                override fun onActivityPaused(activity: android.app.Activity) {}
                override fun onActivitySaveInstanceState(activity: android.app.Activity, outState: android.os.Bundle) {}
                override fun onActivityDestroyed(activity: android.app.Activity) {}
            })
        } catch (_: Throwable) {}

        // Global safety net for unhandled background thread exceptions to prevent startup crashes
        try {
            val defaultHandler = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
                Log.e("SalogApplication", "Uncaught exception on thread ${thread.name}: ${throwable.message}", throwable)
                // An error that escaped from a coroutine (a background job started from the screen) is delivered here
                // by kotlinx.coroutines, and the main thread is still healthy: report it and keep the app running.
                // Only a real failure of the screen itself (drawing, a tap handler) must still end the app.
                val fromCoroutine = try {
                    Thread.currentThread().stackTrace.any { it.className.contains("CoroutineExceptionHandler") || it.methodName == "handleCoroutineException" }
                } catch (_: Throwable) { false }
                val fatalMemory = throwable is OutOfMemoryError || throwable is StackOverflowError
                val isActuallyFatal = thread == android.os.Looper.getMainLooper().thread && (!fromCoroutine || fatalMemory)
                if (isActuallyFatal) {
                    // Keep the last crash on the phone so the next launch can show what went wrong (read by
                    // MainActivity) - only here, where the app is truly about to stop. This used to run for
                    // EVERY uncaught exception, including the swallowed, non-fatal ones below (e.g. "no internet
                    // right now" on a background network call) - so a person could see a scary "Salog stopped
                    // last time" dialog on next launch for something that, by design, never actually stopped it.
                    try {
                        val sw = java.io.StringWriter(); throwable.printStackTrace(java.io.PrintWriter(sw))
                        getSharedPreferences("salog_crash", MODE_PRIVATE).edit()
                            .putString("last", "Thread: ${thread.name}\n" + sw.toString().take(3500))
                            .putLong("last_at", System.currentTimeMillis())
                            .commit()
                    } catch (_: Throwable) {}
                    defaultHandler?.uncaughtException(thread, throwable)
                } else {
                    Log.w("SalogApplication", "Safely handled non-fatal background thread exception without crashing app: ${throwable.message}")
                    // Still report it so we can see it in Crashlytics (as non-fatal)
                    try { com.google.firebase.crashlytics.FirebaseCrashlytics.getInstance().recordException(throwable) } catch (_: Throwable) {}
                }
            }
        } catch (e: Throwable) {
            Log.w("SalogApplication", "Exception handler setup notice: ${e.message}")
        }

        try {
            if (org.koin.core.context.GlobalContext.getOrNull() == null) {
                startKoin {
                    androidContext(this@SalogApplication)
                    modules(databaseModule)
                }
            }
        } catch (e: Throwable) {
            Log.w("SalogApplication", "Koin setup notice: ${e.message}")
        }

        // Standard Firebase auto-initialization from google-services.json
        try {
            if (com.google.firebase.FirebaseApp.getApps(this).isEmpty()) {
                com.google.firebase.FirebaseApp.initializeApp(this)
            }
        } catch (e: Throwable) {
            Log.d("SalogApplication", "Firebase auto-init check: ${e.message}")
        }

        // Crashlytics: tag crash reports with the account id only (no email/name) so we can trace a problem
        try {
            val crash = com.google.firebase.crashlytics.FirebaseCrashlytics.getInstance()
            crash.setCrashlyticsCollectionEnabled(true)
            com.google.firebase.auth.FirebaseAuth.getInstance().addAuthStateListener { fa ->
                try { crash.setUserId(fa.currentUser?.uid ?: "") } catch (_: Throwable) {}
                if (fa.currentUser != null) com.example.services.PushRegistrar.sync(this@SalogApplication)
            }
        } catch (e: Throwable) {
            Log.w("SalogApplication", "Crashlytics setup notice: ${e.message}")
        }

        // Initialize Android notification channel and FCM real-time listener for order alerts
        try {
            OrderNotificationHelper.createNotificationChannel(this)
            OrderRealtimeManager.initialize(this, appScope)
        } catch (e: Throwable) {
            Log.w("SalogApplication", "Notification initialization notice: ${e.message}")
        }
    }

    override fun newImageLoader(): ImageLoader {
        return try {
            ImageLoader.Builder(this)
                .components {
                    // Old accounts / posts store a stock photo of a stranger as the "no profile picture" placeholder.
                    // Never show a real person's face as someone else's avatar: show a neutral silhouette instead.
                    add(coil.map.Mapper<String, android.graphics.drawable.Drawable> { data, _ ->
                        if (data.contains("photo-1534528741775-53994a69daeb") || data.contains("picsum.photos/seed/page"))
                            androidx.core.content.ContextCompat.getDrawable(this@SalogApplication, R.drawable.default_avatar)
                        else null
                    })
                }
                // Pictures are kept on the phone for 2 weeks: the server's own "do not keep" hints made the same photo download
                // again and again. (Every uploaded photo has its own web address, so a kept copy never goes out of date.)
                .okHttpClient {
                    okhttp3.OkHttpClient.Builder()
                        .addNetworkInterceptor { chain ->
                            val resp = chain.proceed(chain.request())
                            if (resp.isSuccessful) resp.newBuilder().removeHeader("Pragma").header("Cache-Control", "public, max-age=1209600").build() else resp
                        }
                        .build()
                }
                .crossfade(true)
                .allowHardware(true)
                .memoryCachePolicy(CachePolicy.ENABLED)
                .diskCachePolicy(CachePolicy.ENABLED)
                .memoryCache {
                    MemoryCache.Builder(this)
                        .maxSizePercent(0.25)
                        .build()
                }
                .diskCache {
                    try {
                        DiskCache.Builder()
                            .directory(cacheDir.resolve("salog_image_cache"))
                            .maxSizeBytes(300L * 1024 * 1024)
                            .build()
                    } catch (e: Throwable) {
                        null
                    }
                }
                .build()
        } catch (e: Throwable) {
            Log.w("SalogApplication", "ImageLoader fallback notice: ${e.message}")
            ImageLoader.Builder(this).build()
        }
    }
}

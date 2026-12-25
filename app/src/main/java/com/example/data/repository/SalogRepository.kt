package com.example.data.repository

import com.example.util.firestoreFlow
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.example.data.local.AppDatabase
import com.example.data.model.*
import com.example.data.payment.*
import com.example.services.OrderNotificationEvent
import com.example.services.OrderRealtimeManager
import com.example.util.CurrencyUtils
import com.example.util.OwnershipUtils
import com.google.firebase.auth.EmailAuthProvider
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import com.example.util.safeFlow
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.SupervisorJob
import com.google.android.gms.tasks.Task
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.delay
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.tasks.await
import com.example.data.sync.toPost
import org.json.JSONObject
import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlin.coroutines.resume

class SalogRepository(context: Context) {
    private val context: Context = context.applicationContext
    private val db = AppDatabase.getDatabase(context.applicationContext)
    val userDao = db.userDao()
    val postDao = db.postDao()
    val commentDao = db.commentDao()
    val productDao = db.productDao()
    val orderDao = db.orderDao()
    val addressDao = db.addressDao()
    val chatDao = db.chatDao()
    val notificationDao = db.notificationDao()
    val communityDao = db.communityDao()

    val backendBaseUrl: String = com.example.data.network.BackendConfig.BASE_URL

    private val ioScope = CoroutineScope(
        SupervisorJob() + Dispatchers.IO +
            CoroutineExceptionHandler { _, t ->
                android.util.Log.w("SalogRepository", "Background task failed: ${t.message}")
            }
    )

    // Last Paystack public key we got from the server, applied instantly at startup so checkout never
    // waits on warmUpBackend's network call before it can read PaystackConfig.publicKey.
    private val configPrefs = context.getSharedPreferences("salog_app_config", Context.MODE_PRIVATE)
    init {
        configPrefs.getString("paystack_public_key", null)?.let {
            com.example.data.payment.PaystackConfig.applyRemote(it)
        }
    }

    private fun firebaseUid(): String = try {
        FirebaseAuth.getInstance().currentUser?.uid?.trim().orEmpty()
    } catch (e: Throwable) {
        ""
    }

    private suspend fun getFirebaseIdToken(): String? = withTimeoutOrNull(10_000L) {
        try {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        } catch (_: Throwable) {
            null
        }
    }

    /** Turns network exceptions into a message a person understands. */
    private fun friendlyNetworkError(e: Exception): Exception = when (e) {
        is java.net.UnknownHostException, is java.net.ConnectException, is java.net.SocketTimeoutException, is javax.net.ssl.SSLException ->
            java.io.IOException("Cannot reach Salog right now. Check your internet connection and try again.")
        else -> e
    }

    @Volatile private var backendAwake = false

    /** Asks the server to give this person the @username. auto=true adds digits if it was just taken. Returns the final name. */
    suspend fun claimUsername(username: String, auto: Boolean): Result<String> =
        callRenderBackend("/api/username/claim", method = "POST",
            bodyJson = JSONObject().put("username", username).put("auto", auto))
            .mapCatching { it.getString("username") }

    /** true / false, or null when the server could not be reached (then the caller should not block the person). */
    suspend fun isUsernameAvailable(username: String): Boolean? = withContext(Dispatchers.IO) {
        try {
            val q = java.net.URLEncoder.encode(username, "UTF-8")
            val conn = (URL("$backendBaseUrl/api/username/available?u=$q").openConnection() as HttpURLConnection).apply {
                connectTimeout = 20000; readTimeout = 40000
            }
            try {
                if (conn.responseCode !in 200..299) return@withContext null
                val j = JSONObject(conn.inputStream.bufferedReader().use(BufferedReader::readText))
                if (!j.optBoolean("valid", true)) false else j.optBoolean("available", true)
            } finally { conn.disconnect() }
        } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
    }

    /** Creates the account on the server (Admin SDK) instead of calling Firebase Auth directly from the
     *  phone - the only way an admin's "pause new accounts" switch can actually stop a signup no matter
     *  which build of the app is asking, since the server decides before any account exists at all. No
     *  Firebase session exists yet at this point, so (like isUsernameAvailable above) this cannot go
     *  through callRenderBackend, which requires one. On success the caller signs in with the same
     *  email/password right after; everything past that point (verification email, saving the chosen
     *  name/username) is unchanged. */
    suspend fun serverSignUp(fullName: String, username: String, email: String, password: String, phone: String, country: String = ""): Result<Unit> =
        withContext(Dispatchers.IO) {
            try {
                val body = JSONObject().put("fullName", fullName).put("username", username).put("email", email).put("password", password).put("phone", phone).also { if (country.isNotBlank()) it.put("country", country) }
                val conn = (URL("$backendBaseUrl/api/auth/signup").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    setRequestProperty("Content-Type", "application/json")
                    connectTimeout = 20000; readTimeout = 45000
                    doOutput = true
                }
                try {
                    conn.outputStream.use { os -> os.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    val code = conn.responseCode
                    if (code in 200..299) {
                        Result.success(Unit)
                    } else {
                        val errText = conn.errorStream?.bufferedReader()?.use(BufferedReader::readText)
                        val errJson = errText?.let { runCatching { JSONObject(it) }.getOrNull() }
                        val errorMsg = errJson?.optString("error")?.takeIf { it.isNotBlank() } ?: "Registration failed. Please try again."
                        Result.failure(IllegalStateException(errorMsg))
                    }
                } finally { conn.disconnect() }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { Result.failure(friendlyNetworkError(e)) }
        }

    /**
     * A call to the server made before anyone is signed in (25 Dec 2026: signing in with WhatsApp, which has no session
     * yet - like serverSignUp above). The answer as JSON, or the server's own message as the failure.
     */
    suspend fun callPublicBackend(path: String, method: String = "POST", bodyJson: JSONObject? = null): Result<JSONObject> =
        withContext(Dispatchers.IO) {
            try {
                val conn = (URL("$backendBaseUrl$path").openConnection() as HttpURLConnection).apply {
                    requestMethod = method
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("X-Lang", com.salog.store.T.lang)
                    connectTimeout = 20000; readTimeout = 45000
                    if (bodyJson != null && method == "POST") doOutput = true
                }
                try {
                    if (bodyJson != null && method == "POST") conn.outputStream.use { os -> os.write(bodyJson.toString().toByteArray(Charsets.UTF_8)) }
                    val code = conn.responseCode
                    if (code in 200..299) {
                        backendAwake = true
                        Result.success(runCatching { JSONObject(conn.inputStream.bufferedReader().use(BufferedReader::readText)) }.getOrDefault(JSONObject()))
                    } else {
                        val errJson = conn.errorStream?.bufferedReader()?.use(BufferedReader::readText)?.let { runCatching { JSONObject(it) }.getOrNull() }
                        Result.failure(IllegalStateException(errJson?.optString("error")?.takeIf { it.isNotBlank() } ?: "Something went wrong (error $code). Please try again."))
                    }
                } finally { conn.disconnect() }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { Result.failure(friendlyNetworkError(e)) }
        }

    /** Shared by warmUpBackend() and refreshPaystackPublicKeyQuick(): reads paystackPublicKey out of an
     *  already-successful /api/config response body and, if it looks real, applies it and caches it for
     *  the next cold start. */
    private fun applyPaystackPublicKeyFrom(body: String) {
        try {
            val key = JSONObject(body).optString("paystackPublicKey", "")
            if (key.isNotBlank() && com.example.data.payment.PaystackConfig.applyRemote(key)) {
                configPrefs.edit().putString("paystack_public_key", key).apply()
            }
        } catch (_: Exception) { }
    }

    /** Wakes the server while the person is still looking at the first screen, so the first real request is not slow. */
    fun warmUpBackend() {
        if (backendAwake) return
        ioScope.launch {
            try {
                val conn = (URL("$backendBaseUrl/api/config").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 45000; readTimeout = 45000
                }
                if (conn.responseCode in 200..299) {
                    backendAwake = true
                    // Pick up the admin panel's current Paystack public key (test or live), if it changed.
                    applyPaystackPublicKeyFrom(conn.inputStream.bufferedReader().use(BufferedReader::readText))
                }
                conn.disconnect()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) { }
        }
    }

    /** Best-effort, short-timeout refresh of the Paystack public key. Checkout screens call this right
     *  before they become interactive, so checkout always opens with whatever key the admin panel
     *  currently has set - whether this is the very first request of a fresh app launch (before
     *  warmUpBackend's own longer-timeout call would have returned) or the app has simply been open or
     *  backgrounded for a while since its last check. Never throws and never blocks longer than
     *  [timeoutMs]: on any failure or timeout it just leaves PaystackConfig as it already was (either the
     *  last key fetched this session, the one cached on disk from a previous launch, or the built-in
     *  test-mode default) - which is safe, because Paystack itself rejects a payment attempt whose public
     *  and secret key belong to different modes rather than silently accepting it. */
    suspend fun refreshPaystackPublicKeyQuick(timeoutMs: Long = 4000L) {
        withTimeoutOrNull(timeoutMs) {
            try {
                val conn = (URL("$backendBaseUrl/api/config").openConnection() as HttpURLConnection).apply {
                    connectTimeout = timeoutMs.toInt(); readTimeout = timeoutMs.toInt()
                }
                try {
                    if (conn.responseCode in 200..299) {
                        backendAwake = true
                        applyPaystackPublicKeyFrom(conn.inputStream.bufferedReader().use(BufferedReader::readText))
                    }
                } finally { conn.disconnect() }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) { }
        }
    }

    suspend fun callRenderBackend(
        path: String,
        method: String = "POST",
        bodyJson: JSONObject? = null
    ): Result<JSONObject> = withContext(Dispatchers.IO) {
        var token = try { getFirebaseIdToken() } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
        if (token.isNullOrBlank()) {
            return@withContext Result.failure(IllegalStateException("Session expired. Please sign in again."))
        }
        var tokenRenewed = false
        val fullUrl = if (path.startsWith("http")) path else "$backendBaseUrl$path"
        val hasBody = bodyJson != null && (method == "POST" || method == "PUT")
        // A sleeping server needs up to ~40s to wake. Reading is safe to repeat; a write is repeated only when the connection
        // itself never opened (so nothing could have been processed twice).
        var attempt = 0
        while (true) {
            attempt++
            var neverConnected = false
            try {
                val conn = (URL(fullUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = method
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer $token")
                    // the app's language: the parts of the server that speak several (Salog Store's answers) answer in it
                    setRequestProperty("X-Lang", com.salog.store.T.lang)
                    connectTimeout = 20000
                    readTimeout = if (method == "GET") 30000 else 45000
                    if (hasBody) doOutput = true
                }
                try {
                    neverConnected = true
                    val askedAt = System.currentTimeMillis()
                    conn.connect()
                    neverConnected = false
                    if (hasBody) conn.outputStream.use { os -> os.write(bodyJson.toString().toByteArray(Charsets.UTF_8)) }
                    val code = conn.responseCode
                    // every reply says what time the server has: see ServerClock
                    try { com.example.util.ServerClock.learn(conn.getHeaderFieldDate("Date", 0L), askedAt, System.currentTimeMillis()) } catch (_: Throwable) {}
                    return@withContext if (code in 200..299) {
                        backendAwake = true
                        val respText = conn.inputStream.bufferedReader().use(BufferedReader::readText)
                        Result.success(runCatching { JSONObject(respText) }.getOrDefault(JSONObject().put("ok", true)))
                    } else {
                        val errText = conn.errorStream?.bufferedReader()?.use(BufferedReader::readText)
                        val errJson = errText?.let { runCatching { JSONObject(it) }.getOrNull() }
                        // The server did not accept who I am: the token this phone holds is out of date (it is
                        // kept for up to an hour - and still says "e-mail not verified" for that long after the
                        // address was verified, or belongs to a sign-in that has since been ended elsewhere).
                        // Nothing was done with the request, so it is asked once more with a token fetched now.
                        // Until 28 November 2026 every call simply failed until the hour ran out.
                        val staleToken = code == 401 || (code == 403 && errJson?.optString("error") == "email_not_verified")
                        if (staleToken && !tokenRenewed) {
                            tokenRenewed = true
                            val fresh = withTimeoutOrNull(10_000L) {
                                try { FirebaseAuth.getInstance().currentUser?.getIdToken(true)?.await()?.token } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
                            }
                            if (!fresh.isNullOrBlank() && fresh != token) { token = fresh; attempt = 0; continue }
                        }
                        val errorMsg = errJson?.optString("error") ?: errJson?.optString("message") ?: "Something went wrong (error $code). Please try again."
                        // Still an IllegalStateException with the same message; it now also carries
                        // the HTTP status (see BackendHttpException for who needs it and why).
                        Result.failure(BackendHttpException(code, errorMsg))
                    }
                } finally {
                    conn.disconnect()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val canRetry = attempt < 2 && (method == "GET" || neverConnected) && e is java.io.IOException
                if (!canRetry) return@withContext Result.failure(friendlyNetworkError(e))
            }
        }
        @Suppress("UNREACHABLE_CODE")
        Result.failure(IllegalStateException("unreachable"))
    }

    /** A voice message's stored address is either an old public one (played directly, unchanged) or
     *  a bare private-bucket key (see the big comment on /api/audio/upload-url in index.js) that is
     *  never itself fetchable - this is the only way to turn the second kind into something
     *  MediaPlayer can actually open: the server re-checks (again, server-side, never trusting this
     *  call alone) that the signed-in person is really in [conversationId] before handing back a
     *  short-lived signed URL. Returns null on any failure (network, not a member, message gone) -
     *  VoiceBubble's tap handler simply does nothing rather than crash on a null. */
    suspend fun getVoicePlaybackUrl(conversationId: String, messageId: String, kind: String = "dm"): String? {
        val enc = { s: String -> java.net.URLEncoder.encode(s, "UTF-8") }
        val path = "/api/audio/playback-url?chatId=${enc(conversationId)}&messageId=${enc(messageId)}&kind=${enc(kind)}"
        val res = callRenderBackend(path, "GET")
        return res.getOrNull()?.optString("playbackUrl")?.takeIf { it.isNotBlank() }
    }

    /** Re-proves the signed-in person's password with Firebase itself (the password is never sent to
     *  our own server) right before a sensitive, irreversible action - today only account deletion.
     *  Firebase's reauthenticate() records a fresh auth_time; forcing a token refresh right after
     *  makes the very next callRenderBackend() call (which reads the SDK's own cached token) actually
     *  carry that fresh auth_time, which /api/account/delete now requires to be recent. Found by a
     *  security audit asking what stops a stolen/unlocked phone from deleting the real owner's
     *  account - a thief would also need the account's password, not just the open app, to get past
     *  this. */
    suspend fun reauthenticateWithPassword(password: String): Result<Unit> = withContext(Dispatchers.IO) {
        try {
            val user = FirebaseAuth.getInstance().currentUser
                ?: return@withContext Result.failure(IllegalStateException("Session expired. Please sign in again."))
            val email = user.email
                ?: return@withContext Result.failure(IllegalStateException("This account has no password to confirm with."))
            val credential = EmailAuthProvider.getCredential(email, password)
            awaitOrTimeout(user.reauthenticate(credential))
            awaitOrTimeout(user.getIdToken(true))
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(IllegalStateException(com.example.util.friendlyError(e, "Incorrect password. Please try again.")))
        }
    }

    private suspend fun <T> awaitOrTimeout(task: Task<T>, timeoutMs: Long = 20_000L): T =
        try {
            withTimeout(timeoutMs) { task.await() }
        } catch (e: TimeoutCancellationException) {
            throw java.io.IOException("Request timed out. Please check your connection and try again.")
        }

    /** Last reason an order action failed; shown in toasts to help diagnose. */
    @Volatile var lastActionError: String = ""

    private val stockMutex = Mutex()

    val firestoreSyncHelper: com.example.data.sync.FirestoreSyncHelper =
        runCatching { org.koin.core.context.GlobalContext.getOrNull()?.get<com.example.data.sync.FirestoreSyncHelper>() }.getOrNull()
            ?: com.example.data.sync.FirestoreSyncHelper(postDao, orderDao, productDao, commentDao)

    val firestoreChatManager: com.example.data.sync.FirestoreChatManager =
        runCatching { org.koin.core.context.GlobalContext.getOrNull()?.get<com.example.data.sync.FirestoreChatManager>() }.getOrNull()
            ?: com.example.data.sync.FirestoreChatManager(chatDao)

    val firestoreSyncStatus = firestoreSyncHelper.syncStatus
    val isFirestoreRealtimeActive = firestoreSyncHelper.isRealtimeActive
    val isChatRealtimeActive = firestoreChatManager.isRealtimeActive

    // --- Remote App Settings / Home Configuration ---
    private val _homeConfig = MutableStateFlow(HomeConfig())
    val homeConfig: StateFlow<HomeConfig> = _homeConfig.asStateFlow()
    private val _homeConfigLoaded = MutableStateFlow(false)
    private var homeConfigListener: com.google.firebase.firestore.ListenerRegistration? = null

    fun startListeningToHomeConfig() {
        if (homeConfigListener != null) return
        try {
            val fs = FirebaseFirestore.getInstance()
            homeConfigListener = fs.collection("app_settings")
                .document("home_config")
                .addSnapshotListener { snapshot, error ->
try {
                    if (error != null) {
                        android.util.Log.w("SalogRepository", "Notice listening to app_settings/home_config: ${error.message}")
                        return@addSnapshotListener
                    }
                    _homeConfigLoaded.value = true
                    if (snapshot != null && snapshot.exists()) {
                        val parsed = HomeConfig.fromMap(snapshot.data)
                        _homeConfig.value = parsed
                    } else {
                        _homeConfig.value = HomeConfig()
                    }
                
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "Failed to attach home_config listener: ${e.message}")
        }
    }

    fun stopListeningToHomeConfig() {
        homeConfigListener?.remove()
        homeConfigListener = null
    }

    suspend fun updateRemoteHomeConfig(config: HomeConfig): Result<Unit> = withContext(Dispatchers.IO) {
        try {
            val fs = FirebaseFirestore.getInstance()
            val map = mapOf(
                "nuna_kasuwa" to config.nunaKasuwa,
                "nuna_videos" to config.nunaVideos,
                "nuna_chat" to config.nunaChat,
                "nuna_profile" to config.nunaProfile,
                "nuna_create_post" to config.nunaCreatePost,
                "maintenance_mode" to config.maintenanceMode,
                "banner_text" to config.bannerText
            )
            fs.collection("app_settings").document("home_config")
                .set(map, SetOptions.merge())
                .let { task -> awaitOrTimeout(task, 10_000L) }
            _homeConfig.value = config
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    // --- User Interest Telemetry ---
    val userInterests: java.util.concurrent.ConcurrentHashMap<String, Double> =
        java.util.concurrent.ConcurrentHashMap<String, Double>().apply {
            put(com.example.util.ContentCategoryDetector.CATEGORY_MARKETPLACE, 1.0)
            put(com.example.util.ContentCategoryDetector.CATEGORY_TECHNOLOGY, 1.0)
            put(com.example.util.ContentCategoryDetector.CATEGORY_GENERAL_COMMUNITY, 1.0)
        }

    private val _userInterestsFlow = MutableStateFlow<Map<String, Double>>(userInterests.toMap())
    val userInterestsFlow: StateFlow<Map<String, Double>> = _userInterestsFlow.asStateFlow()

    val consumedPostIds: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** Authors this person engages with (id -> strength). Filled from the server-computed profile. */
    val authorAffinity: java.util.concurrent.ConcurrentHashMap<String, Double> = java.util.concurrent.ConcurrentHashMap()

    private val recommendationScope = ioScope
    private val signalQueue = java.util.concurrent.ConcurrentLinkedQueue<JSONObject>()
    @Volatile private var signalFlushJob: kotlinx.coroutines.Job? = null

    /**
     * A tap, a long look or a skip. Updates the on-phone interests at once (so the next refresh already feels it)
     * and queues the event for the server, which keeps the long-term profile.
     */
    fun recordEngagementSignal(postId: String, category: String, signalType: String, score: Double) {
        val targetCategory = if (category.isNotBlank()) category else com.example.util.ContentCategoryDetector.CATEGORY_GENERAL_COMMUNITY
        if (signalType == "LIKE" || signalType == "DWELL") consumedPostIds.add(postId)
        synchronized(userInterests) {
            val current = userInterests.getOrDefault(targetCategory, 1.0)
            userInterests[targetCategory] = maxOf(0.1, current + score)
            _userInterestsFlow.value = userInterests.toMap()
        }
        recommendationScope.launch {
            val post = try { postDao.getPostById(postId).firstOrNull() } catch (_: Throwable) { null }
            trackSignal(signalType, "POST", postId, targetCategory, post?.tags ?: emptyList(), post?.authorId ?: "")
        }
    }

    /** Seconds spent on a short video; the server turns it into "liked it" or "swiped away". */
    fun trackVideoWatch(post: Post, watchedMs: Long, durationMs: Long = 0L) {
        if (watchedMs <= 0L) return
        trackSignal("VIDEO_WATCH", "POST", post.id, post.category, post.tags, post.authorId, watchedMs, durationMs, post.productId)
    }

    /**
     * Counts this video as watched by this person (once - the server de-duplicates by uid, see
     * POST /api/video/:postId/watched). Fire-and-forget: a dropped view is not worth retrying or
     * showing an error for, the same way a missed engagement signal is not.
     */
    fun recordVideoView(postId: String) {
        if (postId.isBlank()) return
        recommendationScope.launch {
            try { callRenderBackend("/api/video/${java.net.URLEncoder.encode(postId, "UTF-8")}/watched") }
            catch (e: CancellationException) { throw e }
            catch (_: Throwable) { /* ignored on purpose, see above */ }
        }
    }

    fun trackProductView(product: Product) {
        // Same local-interest mechanism that powers Home's "For You" ranking (userInterests),
        // extended to product categories: actually opening a product is a stronger, deliberate
        // signal than a passive feed dwell, so it nudges that category up for this phone right
        // away — the Marketplace grid reads this to show more of what a person actually looks at.
        val categoryKey = product.category.trim().lowercase()
        if (categoryKey.isNotBlank()) {
            synchronized(userInterests) {
                val current = userInterests.getOrDefault(categoryKey, 1.0)
                userInterests[categoryKey] = maxOf(0.1, current + 4.0)
                _userInterestsFlow.value = userInterests.toMap()
            }
        }
        trackSignal("PRODUCT_VIEW", "PRODUCT", product.id, product.category, emptyList(), product.sellerId)
    }

    /** A viewer tapped Buy on a product video: counted in the seller's video results. */
    fun trackProductVideoBuy(product: Product) =
        trackSignal("PV_BUY", "PRODUCT", product.id, product.category, emptyList(), product.sellerId, 0L, 0L, product.id)

    class AdResult(
        val productId: String, val title: String, val views: Int, val finishes: Int,
        val buyTaps: Int, val sold: Int
    )

    /** The seller's product videos with their results (from the server). "likes"/"comments" were
     *  removed from here: they always read as 0 since nothing in this app ever creates the feed
     *  post they were read from for a product video, so they reported fake data as if measured. */
    suspend fun sellerAdResults(): Result<List<AdResult>> {
        val j = callRenderBackend("/api/seller/ad-results", method = "GET").getOrElse { return Result.failure(it) }
        val arr = j.optJSONArray("items") ?: return Result.success(emptyList())
        val out = ArrayList<AdResult>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(AdResult(o.optString("productId"), o.optString("title"), o.optInt("views"), o.optInt("finishes"),
                o.optInt("buyTaps"), o.optInt("sold")))
        }
        return Result.success(out)
    }

    fun trackSignal(type: String, targetType: String, targetId: String, category: String = "", tags: List<String> = emptyList(), authorId: String = "", valueMs: Long = 0L, durationMs: Long = 0L, productId: String = "") {
        if (targetId.isBlank() || firebaseUid().isBlank()) return
        if (signalQueue.size >= 200) signalQueue.poll()
        signalQueue.add(JSONObject().apply {
            put("type", type); put("targetType", targetType); put("targetId", targetId)
            put("category", category); put("authorId", authorId); put("valueMs", valueMs); put("durationMs", durationMs)
            if (productId.isNotBlank()) put("productId", productId)
            put("tags", org.json.JSONArray(tags.take(8)))
        })
        if (signalQueue.size >= 20) {
            recommendationScope.launch { flushSignals() }
        } else if (signalFlushJob?.isActive != true) {
            signalFlushJob = recommendationScope.launch { delay(15_000L); flushSignals() }
        }
    }

    /** Sends the queued events to the server in one request (cheap on data and battery). */
    suspend fun flushSignals() {
        val batch = ArrayList<JSONObject>()
        while (batch.size < 50) batch.add(signalQueue.poll() ?: break)
        if (batch.isEmpty()) return
        val result = callRenderBackend("/api/signals", method = "POST", bodyJson = JSONObject().put("events", org.json.JSONArray(batch)))
        if (result.isFailure) batch.forEach { if (signalQueue.size < 200) signalQueue.add(it) }   // try again with the next batch
    }

    // --- Server-chosen feed: the server scores many recent posts/products for this person ---
    private val _serverFeedScores = MutableStateFlow<Map<String, Double>>(emptyMap())
    val serverFeedScores: StateFlow<Map<String, Double>> = _serverFeedScores.asStateFlow()
    private val _serverProductScores = MutableStateFlow<Map<String, Double>>(emptyMap())
    val serverProductScores: StateFlow<Map<String, Double>> = _serverProductScores.asStateFlow()

    private fun parseFeedItems(j: JSONObject): Map<String, Double> {
        val arr = j.optJSONArray("items") ?: return emptyMap()
        val out = LinkedHashMap<String, Double>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optString("id"); if (id.isNotBlank()) out[id] = o.optDouble("score", 0.0)
        }
        return out
    }

    /** Asks the server which posts fit this person; downloads the ones the phone does not have yet. Returns true if new posts arrived. */
    suspend fun refreshServerFeed(seen: Set<String>): Boolean {
        val ex = seen.filter { it.length in 1..200 && !it.startsWith("feed_") }.toList().takeLast(250).joinToString(",")
        val j = callRenderBackend("/api/feed/for-you?exclude=" + java.net.URLEncoder.encode(ex, "UTF-8"), method = "GET").getOrNull() ?: return false
        val scores = parseFeedItems(j)
        if (scores.isEmpty()) return false
        _serverFeedScores.value = scores
        return try {
            val have = postDao.getExistingPostIds(scores.keys.toList()).toSet()
            val missing = scores.keys.filter { it !in have }.take(12)
            if (missing.isEmpty()) false else {
                val got = firestoreSyncHelper.fetchPostsByIds(missing)
                if (got > 0) _feedLimit.value = _feedLimit.value + minOf(got + 5, 40)
                got > 0
            }
        } catch (e: CancellationException) { throw e } catch (e: Throwable) { false }
    }

    /**
     * The next best posts for this person, chosen by the server (not just "older"), skipping everything already on screen.
     * Returns their ids in the server's order; empty when the server has nothing more or cannot be reached.
     */
    suspend fun loadMoreForYou(exclude: Set<String>): List<String> {
        val ex = exclude.filter { it.length in 1..200 && !it.startsWith("feed_") }.toList().takeLast(300).joinToString(",")
        val j = callRenderBackend("/api/feed/for-you?exclude=" + java.net.URLEncoder.encode(ex, "UTF-8"), method = "GET").getOrNull() ?: return emptyList()
        val scores = parseFeedItems(j)
        if (scores.isEmpty()) return emptyList()
        _serverFeedScores.value = _serverFeedScores.value + scores
        return try {
            val have0 = postDao.getExistingPostIds(scores.keys.toList()).toSet()
            val missing = scores.keys.filter { it !in have0 }
            if (missing.isNotEmpty()) {
                val got = firestoreSyncHelper.fetchPostsByIds(missing.take(24))
                if (got > 0) _feedLimit.value = _feedLimit.value + minOf(got + 5, 60)
            }
            // Only hand back ids that are actually on the phone now - the server can return more
            // ids (up to 30, see pickDiverse in functions/index.js) than the fetch above downloads
            // in one go (capped at 24). Returning every scored id regardless used to make the caller
            // (HomeScreen's "have" set) treat an un-downloaded id as already handled forever, so any
            // post beyond the 24-fetch cap silently never appeared and was never offered again for
            // the rest of the session. Same fix as refreshServerVideos() above: re-check existence
            // after the fetch and only claim what is actually resolvable.
            val have = if (missing.isEmpty()) have0 else postDao.getExistingPostIds(scores.keys.toList()).toSet()
            scores.keys.filter { it in have }
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { emptyList() }
    }

    // --- Home tabs (Following / Popular / Pages): the server finds the posts, the phone downloads the missing ones ---
    private val _tabFeedIds = MutableStateFlow<Map<String, List<String>>>(emptyMap())
    val tabFeedIds: StateFlow<Map<String, List<String>>> = _tabFeedIds.asStateFlow()

    /** tab = "Following" | "Popular" | "Pages". Returns true when the list for this tab changed. */
    /**
     * Posts deleted on the server (for example by the admin) while this phone was closed would stay in its local copy forever.
     * Asks the server which of the phone's posts are gone and removes them. Very new posts are left alone (they may not be uploaded yet).
     */
    suspend fun purgeDeletedPosts() {
        try {
            val ids = postDao.getOlderPostIds(System.currentTimeMillis() - 30 * 60_000L)
            if (ids.isEmpty()) return
            val j = callRenderBackend("/api/posts/missing", method = "POST", bodyJson = JSONObject().put("ids", org.json.JSONArray(ids))).getOrNull() ?: return
            val arr = j.optJSONArray("missing") ?: return
            for (i in 0 until arr.length()) { val id = arr.optString(i); if (id.isNotBlank()) postDao.deletePost(id) }
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { }
    }

    // --- Hidden / reported posts (kept on this phone, shared between the main feed and the post-detail
    // screen) ---
    // Same SharedPreferences file/key the old per-screen FeedHiddenStore used, so posts a person
    // already hid keep staying hidden after this change. Living here (like followedIds/savedIds
    // above) instead of as HomeScreen's own rememberSaveable means "Not interested" / "Report" from
    // the post-detail screen now hides a post immediately too, the same as "Hide Post" already did
    // from the main feed's own card menu - previously those two screens each kept a private copy, so
    // reporting or saying "not interested" to a post from its detail screen only nudged its future
    // ranking score down (the post could still reappear in the feed right where it was) instead of
    // removing it the way the main feed's own "Hide Post" / "Report" already did.
    private val hiddenPostPrefs = context.getSharedPreferences("salog_feed_hidden", Context.MODE_PRIVATE)
    private val _hiddenPostIds = MutableStateFlow<Set<String>>(
        try { hiddenPostPrefs.getString("ids", "").orEmpty().split(',').filter { it.isNotBlank() }.toSet() } catch (_: Throwable) { emptySet() }
    )
    val hiddenPostIds: StateFlow<Set<String>> = _hiddenPostIds.asStateFlow()

    fun hidePost(postId: String) {
        if (postId.isBlank() || postId in _hiddenPostIds.value) return
        val updated = _hiddenPostIds.value + postId
        _hiddenPostIds.value = updated
        try {
            hiddenPostPrefs.edit().putString("ids", updated.toList().takeLast(500).joinToString(",")).apply()
        } catch (_: Throwable) {}
    }

    // --- Saved posts (bookmark) ---
    private val _savedIds = MutableStateFlow<Set<String>>(emptySet())
    val savedIds: StateFlow<Set<String>> = _savedIds.asStateFlow()

    /** Loads which posts this person saved (so the bookmark icons are right). Returns the ids, newest save first. */
    suspend fun loadSavedIds(): List<String>? {
        val j = callRenderBackend("/api/saved/posts", method = "GET").getOrNull() ?: return null
        val ids = parseFeedItems(j).keys.toList()
        _savedIds.value = ids.toSet()
        return ids
    }

    /** Saves or un-saves a post. The icon changes at once; if the server says no, it changes back. Returns false when it failed. */
    suspend fun setPostSaved(postId: String, saved: Boolean): Boolean {
        val before = _savedIds.value
        _savedIds.value = if (saved) before + postId else before - postId
        val body = JSONObject().put("postId", postId).put("saved", saved)
        val ok = callRenderBackend("/api/saved/posts", method = "POST", bodyJson = body).isSuccess
        if (!ok) _savedIds.value = if (saved) _savedIds.value - postId else _savedIds.value + postId
        return ok
    }

    /** Whether the tab's list CHANGED. A list that could not be fetched has not changed - see [loadServerTab]. */
    suspend fun refreshServerTab(tab: String, followedIds: Set<String>): Boolean = fetchServerTab(tab, followedIds) == true

    /**
     * Whether the tab's list could be HAD from the server, changed or not - what a screen needs to tell
     * "nothing here" from "could not load" (29 November 2026: Home called a tab it could not load empty).
     */
    suspend fun loadServerTab(tab: String, followedIds: Set<String>): Boolean = fetchServerTab(tab, followedIds) != null

    /** true: fetched and different; false: fetched (or nothing to ask) and the same; null: could not be fetched. */
    private suspend fun fetchServerTab(tab: String, followedIds: Set<String>): Boolean? {
        val key = tab.lowercase()
        if (key == "saved") {
            val ids = loadSavedIds() ?: return null
            val have = if (ids.isEmpty()) emptySet() else postDao.getExistingPostIds(ids).toSet()
            val missing = ids.filter { it !in have }
            if (missing.isNotEmpty()) firestoreSyncHelper.fetchPostsByIds(missing)
            val changed = _tabFeedIds.value[tab] != ids
            _tabFeedIds.value = _tabFeedIds.value + (tab to ids)
            return changed
        }
        if (key !in setOf("following", "popular", "pages")) return false
        return try {
            val path = StringBuilder("/api/feed/tab?tab=").append(key)
            if (key == "following") {
                if (followedIds.isEmpty()) { _tabFeedIds.value = _tabFeedIds.value + (tab to emptyList()); return false }
                path.append("&authors=").append(java.net.URLEncoder.encode(followedIds.take(150).joinToString(","), "UTF-8"))
            }
            val j = callRenderBackend(path.toString(), method = "GET").getOrNull() ?: return null
            val ids = parseFeedItems(j).keys.toList()
            val have = if (ids.isEmpty()) emptySet() else postDao.getExistingPostIds(ids).toSet()
            val missing = ids.filter { it !in have }
            if (missing.isNotEmpty()) firestoreSyncHelper.fetchPostsByIds(missing)
            val changed = _tabFeedIds.value[tab] != ids
            _tabFeedIds.value = _tabFeedIds.value + (tab to ids)
            changed
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
    }

    /**
     * Brings one person's newest posts onto this phone (GET /api/users/<id>/posts) for their profile, and
     * says how many posts they have in all; null when it could not be asked. A profile reads its posts
     * from what the phone holds, and the phone keeps only the newest few posts of everybody together -
     * so until 28 November 2026 a profile, one's own included, showed a handful of posts or none.
     */
    suspend fun refreshAuthorPosts(authorId: String): Int? {
        if (authorId.isBlank() || authorId in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) return null
        return try {
            val j = callRenderBackend("/api/users/${java.net.URLEncoder.encode(authorId, "UTF-8")}/posts", method = "GET").getOrNull() ?: return null
            val ids = parseFeedItems(j).keys.toList()
            val have = if (ids.isEmpty()) emptySet() else postDao.getExistingPostIds(ids).toSet()
            val missing = ids.filter { it !in have }
            if (missing.isNotEmpty()) firestoreSyncHelper.fetchPostsByIds(missing)
            j.optInt("total", ids.size)
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
    }

    // --- Trending now ---
    private val _trending = MutableStateFlow<List<com.example.data.model.TrendingTopic>>(emptyList())
    val trending: StateFlow<List<com.example.data.model.TrendingTopic>> = _trending.asStateFlow()

    suspend fun refreshTrending() {
        val j = callRenderBackend("/api/trending", method = "GET").getOrNull() ?: return
        val arr = j.optJSONArray("items") ?: return
        val out = ArrayList<com.example.data.model.TrendingTopic>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val kind = o.optString("kind"); val key = o.optString("key")
            if (key.isBlank()) continue
            val label = if (kind == "tag") key else com.example.util.ContentCategoryDetector.formatCategoryLabel(key).substringBefore(" /")
            out.add(com.example.data.model.TrendingTopic(kind, key, label, o.optInt("posts")))
        }
        _trending.value = out
    }

    /** Opens one trending topic: the server finds its posts, the phone downloads the missing ones. */
    suspend fun refreshServerTopic(topic: com.example.data.model.TrendingTopic): Boolean = fetchServerTopic(topic) == true

    /** Whether the topic's posts could be had from the server - as [loadServerTab]. */
    suspend fun loadServerTopic(topic: com.example.data.model.TrendingTopic): Boolean = fetchServerTopic(topic) != null

    private suspend fun fetchServerTopic(topic: com.example.data.model.TrendingTopic): Boolean? = try {
        val path = "/api/feed/tab?tab=topic&kind=${topic.kind}&t=" + java.net.URLEncoder.encode(topic.key, "UTF-8")
        val j = callRenderBackend(path, method = "GET").getOrNull()
        if (j == null) null else {
            val ids = parseFeedItems(j).keys.toList()
            val have = if (ids.isEmpty()) emptySet() else postDao.getExistingPostIds(ids).toSet()
            val missing = ids.filter { it !in have }
            if (missing.isNotEmpty()) firestoreSyncHelper.fetchPostsByIds(missing)
            val changed = _tabFeedIds.value[topic.tabName] != ids
            _tabFeedIds.value = _tabFeedIds.value + (topic.tabName to ids)
            changed
        }
    } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }

    // --- Videos tab: the server picks and orders the videos for this person ---
    private val _videoFeedIds = MutableStateFlow<List<String>>(emptyList())
    val videoFeedIds: StateFlow<List<String>> = _videoFeedIds.asStateFlow()
    private val videoFeedBusy = java.util.concurrent.atomic.AtomicBoolean(false)

    /** People the server suggests for me (shared interests, active, popular). Null when the server cannot answer. */
    suspend fun suggestedPeople(): List<Pair<com.example.data.model.User, String>>? = try {
        val ex = _followedIds.value.filter { it.length in 1..200 }.take(300).joinToString(",")
        val j = callRenderBackend("/api/feed/people?exclude=" + java.net.URLEncoder.encode(ex, "UTF-8"), method = "GET").getOrNull()
        val arr = j?.optJSONArray("items")
        if (arr == null) null else (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id"); if (id.isBlank()) return@mapNotNull null
            com.example.data.model.User(
                id = id, username = o.optString("username"), displayName = o.optString("name"),
                avatarUrl = o.optString("avatar"), bio = o.optString("bio"), isVerified = o.optBoolean("verified"), followersCount = o.optInt("followers", 0)
            ) to o.optString("why")
        }
    } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }

    fun clearVideoFeed() { _videoFeedIds.value = emptyList() }

    /** A post by its id - the phone's own copy, or fetched now if it holds none (a shared link). null: no such post, or it could not be had. */
    suspend fun fetchPost(id: String): Post? = try {
        postDao.getPostById(id).firstOrNull() ?: run { firestoreSyncHelper.fetchPostsByIds(listOf(id)); postDao.getPostById(id).firstOrNull() }
    } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }

    /** A video post by its id - the phone's own copy, or fetched now if it holds none (a shared link). null: no such video, or it could not be had. */
    suspend fun fetchVideoPost(id: String): Post? = try {
        val isVideo = { p: Post -> p.mediaType.equals("VIDEO", ignoreCase = true) && p.mediaUrlsJson.isNotEmpty() }
        postDao.getPostById(id).firstOrNull()?.takeIf(isVideo) ?: run {
            firestoreSyncHelper.fetchPostsByIds(listOf(id))
            postDao.getPostById(id).firstOrNull()?.takeIf(isVideo)
        }
    } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }

    fun postsByIds(ids: List<String>): Flow<List<Post>> = postDao.getPostsByIds(ids).safeFlow()

    /**
     * Asks the server for the next batch of videos. reset=true starts the list again (first open, or tab change);
     * reset=false adds new ones at the end. followingIds != null means "only these people" (the Following tab).
     * Videos the phone does not have yet are downloaded first. Returns true if the list got new videos.
     */
    suspend fun refreshServerVideos(seen: Set<String>, followingIds: Set<String>?, reset: Boolean): Boolean {
        if (followingIds != null && followingIds.isEmpty()) { if (reset) _videoFeedIds.value = emptyList(); return false }   // follows nobody: nothing to show
        if (!videoFeedBusy.compareAndSet(false, true)) return false
        try {
            val current = if (reset) emptyList() else _videoFeedIds.value
            val ex = (current + seen).distinct().filter { it.length in 1..200 }.take(300).joinToString(",")
            val path = StringBuilder("/api/feed/videos?exclude=").append(java.net.URLEncoder.encode(ex, "UTF-8"))
            if (followingIds != null) path.append("&authors=").append(java.net.URLEncoder.encode(followingIds.take(100).joinToString(","), "UTF-8"))
            val j = callRenderBackend(path.toString(), method = "GET").getOrNull() ?: return false
            val ids = parseFeedItems(j).keys.toList()
            if (ids.isEmpty() && reset) { _videoFeedIds.value = emptyList(); return false }
            if (!reset && current.isNotEmpty() && ids.none { it !in current }) {
                // Everything the server knows is already in the list: start over from the beginning so scrolling never stops.
                _videoFeedIds.value = current + current.take(20)
                return true
            }
            val have0 = postDao.getExistingPostIds(ids).toSet()
            val missing = ids.filter { it !in have0 }
            if (missing.isNotEmpty()) firestoreSyncHelper.fetchPostsByIds(missing)
            // Only count a video as "shown" once its post is actually on the phone. The server can name a video
            // the download did not (yet) succeed for - one network blip is enough - and silently adding it anyway
            // meant it sat forever in this list pointing at nothing (VideosScreen's byId lookup drops it, nothing
            // ever looks at it again), so that one video simply never appeared, with no retry and no sign of why.
            // Leaving it out here means it is not marked as excluded either, so the very next request can offer
            // it again and give the download a fresh try instead of giving up on that video for good.
            val have = if (missing.isEmpty()) have0 else postDao.getExistingPostIds(ids).toSet()
            val resolvable = ids.filter { it in have }
            val added = resolvable.filter { it !in current }
            _videoFeedIds.value = current + added
            return added.isNotEmpty()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            return false
        } finally {
            videoFeedBusy.set(false)
        }
    }

    suspend fun refreshServerProductFeed() {
        val j = callRenderBackend("/api/feed/products", method = "GET").getOrNull() ?: return
        val scores = parseFeedItems(j)
        if (scores.isNotEmpty()) _serverProductScores.value = scores
    }

    // The marketplace as the server orders it, without the listings of sellers who may not sell (see
    // com.example.util.MarketOrder). null until it has been fetched, and whenever it could not be.
    private val _marketOrder = MutableStateFlow<com.example.util.MarketOrder?>(null)
    val marketOrder: StateFlow<com.example.util.MarketOrder?> = _marketOrder.asStateFlow()
    private val marketSeed = java.util.UUID.randomUUID().toString().take(12)
    // 20 pages of 30 = 600 listings: more than a phone holds (the admin's product limit is at most 500)
    private val MARKET_PAGES_MOST = 20

    /**
     * Asks the server for the marketplace's list (POST /api/market/browse), every page of it up to
     * [MARKET_PAGES_MOST] pages. Any failure - offline, a 503, a server without the route - leaves
     * [marketOrder] at null: the screen then shows what it always did, and nothing is hidden on a guess.
     */
    suspend fun refreshMarketOrder(force: Boolean = true) {
        // Screens other than the marketplace ask without force: a list fetched in the last two
        // minutes is still good enough for them, and asking again costs the server a page per 30 listings.
        if (!force && _marketOrder.value != null && System.currentTimeMillis() - (_marketOrder.value?.fetchedAtMs ?: 0L) < 120_000L) return
        loadMarket(com.example.util.MarketQuery(), forGrid = false)
    }

    /**
     * The marketplace grid's list for [query] - the server's search when there are words, its
     * browse otherwise, with the order and the filters asked for - published to [marketView] PAGE BY
     * PAGE as each arrives (complete = false until the last), so the first listings show at once.
     * The default list (no words, no filter) also becomes [marketOrder] once it is whole.
     * A failure: [marketView] null for that query (the grid then falls back to what the phone holds);
     * for the default list [marketOrder] null too, as before.
     */
    // forGrid = false: only [marketOrder] is wanted (another screen asking), the grid's view is left alone.
    suspend fun loadMarket(query: com.example.util.MarketQuery, forGrid: Boolean = true) {
        val fetchedAt = System.currentTimeMillis()
        val tag = query.tag
        if (forGrid) marketWanted = tag
        // Coming back to the marketplace (another tab and back) within a minute: the list it has is
        // fresh enough - asking again would cost up to 20 requests for the same answer.
        val had = _marketView.value
        if (forGrid && had != null && had.tag == tag && had.complete && fetchedAt - had.fetchedAtMs < 60_000L) return
        val stillWanted = { !forGrid || marketWanted == tag }
        val ids = ArrayList<String>()
        val info = HashMap<String, MarketItemInfo>()
        var cursor = ""
        val words = query.q.trim().isNotEmpty()
        // a search answered with close matches (see MarketOrder.near): said by its first page
        var near = false
        var meant = ""
        try {
            for (page in 0 until (if (query.isDefault) MARKET_PAGES_MOST else MARKET_QUERY_PAGES_MOST)) {
                val body = JSONObject().put("limit", 30)
                if (words) body.put("q", query.q.trim()) else body.put("seed", marketSeed)
                if (query.sort != "best") body.put("sort", query.sort)
                if (query.category.isNotBlank()) body.put("category", query.category)
                if (query.shop.isNotBlank()) body.put("shop", query.shop)
                query.priceMin?.let { body.put("priceMin", it) }
                query.priceMax?.let { body.put("priceMax", it) }
                if (query.state.isNotBlank()) body.put("state", query.state)
                if (cursor.isNotEmpty()) body.put("cursor", cursor)
                val j = callRenderBackend(if (words) "/api/market/search" else "/api/market/browse", method = "POST", bodyJson = body).getOrNull()
                if (j == null || !j.has("items")) {
                    if (stillWanted() && forGrid) _marketView.value = null
                    if (query.isDefault) _marketOrder.value = null
                    return
                }
                if (page == 0 && words && j.optBoolean("near", false)) {
                    near = true
                    val m = j.optJSONArray("meant")
                    if (m != null) meant = (0 until m.length()).map { m.optString(it).trim() }.filter { it.isNotEmpty() }.distinct().joinToString(" ").take(120)
                }
                val arr = j.optJSONArray("items")
                val pageIds = ArrayList<String>()
                if (arr != null) for (i in 0 until arr.length()) {
                    val it = arr.optJSONObject(i) ?: continue
                    val id = it.optString("id").takeIf { s -> s.isNotBlank() } ?: continue
                    pageIds.add(id)
                    info[id] = MarketItemInfo(it.optString("thumb", ""), it.optBoolean("sellerTrusted", false))
                }
                ids.addAll(pageIds)
                cursor = j.optString("next", "")
                // listings the server names that the phone does not hold (older than its newest few hundred): read them in
                val missing = pageIds.distinct().filter { productDao.getProductSnapshot(it) == null }
                if (missing.isNotEmpty()) firestoreSyncHelper.fetchProductsIntoRoom(missing)
                if (!stillWanted()) return
                _marketItemInfo.value = _marketItemInfo.value + info
                if (forGrid) _marketView.value = com.example.util.MarketOrder(ids.toList(), fetchedAt, tag, complete = cursor.isEmpty(), near = near, meant = meant)
                if (cursor.isEmpty()) break
            }
            if (forGrid && stillWanted()) _marketView.value = _marketView.value?.copy(complete = true)
            // complete = false when the list went on beyond the pages asked for: it then does not name
            // every listing buyers may see, and the other screens must not hide what it leaves out
            // (see forBuyers) - the grid shows it as it is.
            if (query.isDefault) _marketOrder.value = com.example.util.MarketOrder(ids, fetchedAt, complete = cursor.isEmpty())
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            if (forGrid && stillWanted()) _marketView.value = null
            if (query.isDefault) _marketOrder.value = null
        }
    }

    /**
     * id -> "pending" / "rejected" for my own shop's listings (or the Page's, [pageId]) that buyers do
     * not see yet: GET /api/market/mine, every page of it. Approved ones are left out. null = could not ask.
     */
    suspend fun myListingReviewStates(pageId: String?): Map<String, String>? = try {
        val out = HashMap<String, String>()
        var cursor = ""
        for (page in 0 until 40) {
            val q = StringBuilder("/api/market/mine?limit=30")
            if (!pageId.isNullOrBlank()) q.append("&page=").append(java.net.URLEncoder.encode(pageId, "UTF-8"))
            if (cursor.isNotEmpty()) q.append("&cursor=").append(java.net.URLEncoder.encode(cursor, "UTF-8"))
            val j = callRenderBackend(q.toString(), method = "GET").getOrNull() ?: return null
            val arr = j.optJSONArray("items") ?: return null
            for (i in 0 until arr.length()) {
                val it = arr.optJSONObject(i) ?: continue
                val s = it.optString("reviewState", "")
                if (s == "pending" || s == "rejected") out[it.optString("id")] = s
            }
            cursor = j.optString("next", "")
            if (cursor.isEmpty()) break
        }
        out
    } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }

    /**
     * The categories that have something buyers may see, fullest first (GET /api/market/categories) -
     * across every listing, not only the ones this phone holds, and without those of sellers who may
     * not sell. null = could not ask.
     */
    suspend fun fetchMarketCategories(): List<String>? = try {
        callRenderBackend("/api/market/categories", method = "GET").getOrNull()?.optJSONArray("categories")?.let { arr ->
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.optString("name")?.trim()?.takeIf { n -> n.isNotBlank() } }
        }
    } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }

    /** May buyers see this listing now: "shown", "hidden", "unknown" (GET /api/market/listing/:id); null when it could not be asked. */
    suspend fun listingStatus(productId: String): String? = try {
        callRenderBackend("/api/market/listing/" + java.net.URLEncoder.encode(productId, "UTF-8"), method = "GET").getOrNull()
            ?.optString("state", "")?.takeIf { it == "shown" || it == "hidden" || it == "unknown" }
    } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }

    /** What the server's list said of a listing beyond its id: its small photo, and whether its seller is trusted. */
    data class MarketItemInfo(val thumb: String, val sellerTrusted: Boolean)
    private val _marketItemInfo = MutableStateFlow<Map<String, MarketItemInfo>>(emptyMap())
    val marketItemInfo: StateFlow<Map<String, MarketItemInfo>> = _marketItemInfo.asStateFlow()
    private val _marketView = MutableStateFlow<com.example.util.MarketOrder?>(null)
    /** The marketplace grid's list for the query it asked for last (see [loadMarket]); its tag says which query. */
    val marketView: StateFlow<com.example.util.MarketOrder?> = _marketView.asStateFlow()
    @Volatile private var marketWanted = ""
    // a search or a filtered list: 10 pages of 30
    private val MARKET_QUERY_PAGES_MOST = 10

    // ---- Saved listings (the wish-list): POST/GET /api/wishlist on the server ----
    private val _savedListings = MutableStateFlow<Set<String>>(emptySet())
    /** Ids of the listings this person keeps; the server tells them when one gets cheaper or comes back in stock. */
    val savedListings: StateFlow<Set<String>> = _savedListings.asStateFlow()
    /** In the order they were kept, newest first. */
    private val _savedOrder = MutableStateFlow<List<String>>(emptyList())
    val savedOrder: StateFlow<List<String>> = _savedOrder.asStateFlow()

    // ---- "Not interested": the listing leaves my marketplace (the server leaves it out of every list of mine) ----
    private val _hiddenListings = MutableStateFlow<Set<String>>(emptySet())
    /** Listings I said "not interested" about on this phone - hidden at once, before the server's next list. */
    val hiddenListings: StateFlow<Set<String>> = _hiddenListings.asStateFlow()

    /** POST /api/market/not-interested ([undo] shows it again). false = it did not work (see lastActionError); nothing is hidden then. */
    suspend fun setNotInterested(productId: String, undo: Boolean = false): Boolean {
        val was = _hiddenListings.value
        _hiddenListings.value = if (undo) was - productId else was + productId
        val r = callRenderBackend("/api/market/not-interested", "POST", JSONObject().put("productId", productId).put("undo", undo))
        if (r.isFailure) {
            _hiddenListings.value = was
            lastActionError = com.example.util.friendlyError(r.exceptionOrNull(), "Could not do that. Check your internet and try again.")
            return false
        }
        return true
    }

    suspend fun loadSavedListings() {
        val j = callRenderBackend("/api/wishlist", method = "GET").getOrNull() ?: return
        val arr = j.optJSONArray("items") ?: return
        val ids = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotBlank() } }
        _savedOrder.value = ids
        _savedListings.value = ids.toSet()
        val missing = ids.filter { productDao.getProductSnapshot(it) == null }
        if (missing.isNotEmpty()) try { firestoreSyncHelper.fetchProductsIntoRoom(missing) } catch (e: CancellationException) { throw e } catch (_: Throwable) { }
    }

    /** Keeps or lets go of a listing. Shown at once; put back as it was if the server refuses. false = it did not work (see lastActionError). */
    suspend fun setListingSaved(productId: String, on: Boolean): Boolean {
        val wasSet = _savedListings.value
        val wasOrder = _savedOrder.value
        _savedListings.value = if (on) wasSet + productId else wasSet - productId
        _savedOrder.value = if (on) listOf(productId) + wasOrder.filter { it != productId } else wasOrder.filter { it != productId }
        val r = callRenderBackend("/api/wishlist", "POST", JSONObject().put("productId", productId).put("on", on))
        if (r.isFailure) {
            _savedListings.value = wasSet
            _savedOrder.value = wasOrder
            lastActionError = com.example.util.friendlyError(r.exceptionOrNull(), "Could not save this. Check your internet and try again.")
            return false
        }
        return true
    }

    /** Every listing of one shop (a person's own, or a Page's), however old - see FirestoreSyncHelper.refreshShopListings. */
    suspend fun refreshShopListings(sellerId: String?, pageId: String?): Boolean =
        try { firestoreSyncHelper.refreshShopListings(sellerId, pageId) } catch (e: CancellationException) { throw e } catch (_: Throwable) { false }

    /** Ids of products that look like [productId] (same category, similar price), best first. */
    suspend fun fetchSimilarProductIds(productId: String): List<String> =
        callRenderBackend("/api/products/$productId/similar", method = "GET").getOrNull()?.let { parseFeedItems(it).keys.toList() } ?: emptyList()

    /** true = this person already picked interests (on any phone), false = not yet, null = could not find out (offline). */
    suspend fun hasPickedInterests(): Boolean? = withContext(Dispatchers.IO) {
        try {
            val uid = firebaseUid()
            if (uid.isBlank()) return@withContext null
            val doc = withTimeoutOrNull(10_000L) {
                FirebaseFirestore.getInstance().collection("users").document(uid)
                    .collection("interest_profile").document("profile").get().await()
            } ?: return@withContext null
            doc.getBoolean("picked") == true
        } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
    }

    suspend fun loadInterestProfileFromFirestore() {
        withContext(Dispatchers.IO) {
            try {
                val uid = firebaseUid()
                if (uid.isBlank()) return@withContext
                val fs = FirebaseFirestore.getInstance()
                val doc = withTimeoutOrNull(10_000L) {
                    fs.collection("users").document(uid)
                        .collection("interest_profile").document("profile").get().await()
                } ?: return@withContext
                (doc.get("authors") as? Map<*, *>)?.forEach { (k, v) ->
                    val id = k?.toString() ?: return@forEach
                    authorAffinity[id] = (v as? Number)?.toDouble() ?: return@forEach
                }
                val profileMap = HashMap<Any?, Any?>().apply {
                    (doc.get("scores") as? Map<*, *>)?.let { putAll(it) }
                    (doc.get("tags") as? Map<*, *>)?.let { putAll(it) }      // hashtags and keywords count like categories
                }
                if (profileMap.isNotEmpty()) {
                    synchronized(userInterests) {
                        profileMap.forEach { (k, v) ->
                            val cat = k?.toString() ?: return@forEach
                            val sc = (v as? Number)?.toDouble() ?: 1.0
                            val localScore = userInterests[cat]
                            userInterests[cat] = if (localScore == null) sc else maxOf(localScore, sc)
                        }
                        _userInterestsFlow.value = userInterests.toMap()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.d("SalogRepository", "Offline notice: ${e.message}")
            }
            Unit
        }
    }

    suspend fun syncFeed(filter: String? = null): Result<Int> {
        return try {
            resetFeedPagination()
            pruneOldPostsCache(keepCount = 60) // refresh = start a clean, small feed window
            val before = postDao.getPostCount()
            syncFreshPostsSinceLastSession()
            val after = postDao.getPostCount()
            Result.success((after - before).coerceAtLeast(0))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    // --- Session Tracking ---
    private val sessionPrefs = context.getSharedPreferences("salog_session_prefs", Context.MODE_PRIVATE)

    fun isNetworkConnected(): Boolean {
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val network = cm?.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(network) ?: return false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        } catch (e: Throwable) {
            false
        }
    }

    fun getLastSessionTimestamp(): Long =
        sessionPrefs.getLong("last_session_timestamp", 0L)

    fun recordSessionTimestamp(): Long {
        val now = System.currentTimeMillis()
        sessionPrefs.edit().putLong("last_session_timestamp", now).apply()
        return now
    }

    suspend fun syncFreshPostsSinceLastSession(): Result<Int> = withContext(Dispatchers.IO) {
        if (!isNetworkConnected()) return@withContext Result.success(0)
        try {
            val lastSession = getLastSessionTimestamp()
            val result = firestoreSyncHelper.fetchFreshPosts(sinceTimestamp = lastSession, limit = 15L)
            if (result.isSuccess) {
                recordSessionTimestamp()
                val freshPosts = result.getOrDefault(emptyList())
                Result.success(freshPosts.size)
            } else {
                Result.success(0)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            Result.success(0)
        }
    }

    suspend fun pruneOldPostsCache(keepCount: Int = 300): Int = withContext(Dispatchers.IO) {
        try {
            postDao.pruneOldPosts(keepCount)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            0
        }
    }

    // --- Follow store ---
    private val followPrefs = context.getSharedPreferences("salog_follow_prefs", Context.MODE_PRIVATE)
    private val _followedIds = MutableStateFlow<Set<String>>(
        followPrefs.getStringSet("followed_ids", emptySet())?.toSet() ?: emptySet()
    )
    val followedIds: StateFlow<Set<String>> = _followedIds.asStateFlow()

    private fun replaceFollowedIds(ids: Set<String>) {
        _followedIds.value = ids
        followPrefs.edit().putStringSet("followed_ids", ids).apply()
    }

    private fun setFollowed(id: String, follow: Boolean) {
        if (id.isBlank()) return
        replaceFollowedIds(if (follow) _followedIds.value + id else _followedIds.value - id)
        // Remember what the server still has to be told (works offline too); the sync below sends it
        if (follow) putFollowSet("pending_remove", followSet("pending_remove") - id)
        else { putFollowSet("pending_remove", followSet("pending_remove") + id); putFollowSet("synced_ids", followSet("synced_ids") - id) }
        scheduleFollowSync()
    }

    // --- Follows live on the server too (survive reinstall / new phone, real follower counts) ---
    private fun followSet(key: String): Set<String> = followPrefs.getStringSet(key, emptySet())?.toSet() ?: emptySet()
    private fun putFollowSet(key: String, v: Set<String>) { followPrefs.edit().putStringSet(key, v).apply() }
    private val followSyncMutex = Mutex()
    private var followSyncJob: kotlinx.coroutines.Job? = null

    fun scheduleFollowSync() {
        followSyncJob?.cancel()
        followSyncJob = ioScope.launch { delay(1500); try { syncFollows() } catch (e: CancellationException) { throw e } catch (_: Throwable) {} }
    }

    /** Tells the server what changed here, and takes back everything the server knows I follow (a new phone gets its follows back). */
    suspend fun syncFollows() = followSyncMutex.withLock {
        if (firebaseUid().isBlank()) return@withLock
        val localAtSend = _followedIds.value
        val pending = followSet("pending_remove")
        val synced = followSet("synced_ids")
        val toAddAll = localAtSend - synced - pending
        val add = toAddAll.take(200)
        val remove = pending.take(200)
        val body = JSONObject().put("add", org.json.JSONArray(add)).put("remove", org.json.JSONArray(remove))
        val j = callRenderBackend("/api/follows/sync", method = "POST", bodyJson = body).getOrNull() ?: return@withLock
        val arr = j.optJSONArray("ids") ?: return@withLock
        val server = (0 until arr.length()).map { arr.getString(it) }.toSet()
        val stillPending = pending - remove.toSet()
        putFollowSet("synced_ids", server)
        putFollowSet("pending_remove", stillPending)
        val followedMeanwhile = _followedIds.value - localAtSend
        val unfollowedMeanwhile = localAtSend - _followedIds.value
        replaceFollowedIds((server + followedMeanwhile + (toAddAll - add.toSet())) - unfollowedMeanwhile - stillPending)
    }

    // --- Users & Live Firestore Profile Sync ---
    val currentUser: Flow<User?> = userDao.getCurrentUser().safeFlow()

    suspend fun syncUserProfileFromFirestore(targetUid: String? = null): User? = withContext(Dispatchers.IO) {
        val uid = targetUid?.takeIf { it.isNotBlank() } ?: firebaseUid()
        if (uid.isBlank() || uid in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) return@withContext null

        try {
            val isSelf = uid == firebaseUid()
            // The main profile doc and (for your own profile) the private sub-document don't depend
            // on each other, so both reads are fired off together (coroutineScope + async) instead
            // of the private one waiting for the public one to fully finish first - on a slow
            // connection that used to double the wait for exactly the profile fetch that runs right
            // after logging in.
            val (doc, privDoc) = coroutineScope {
                val docDeferred = async {
                    withTimeoutOrNull(10_000L) {
                        FirebaseFirestore.getInstance().collection("users").document(uid).get().await()
                    }
                }
                val privDeferred = if (isSelf) {
                    async {
                        try {
                            withTimeoutOrNull(10_000L) {
                                FirebaseFirestore.getInstance().collection("users").document(uid)
                                    .collection("private").document("profile").get().await()
                            }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Throwable) {
                            null
                        }
                    }
                } else null
                Pair(docDeferred.await(), privDeferred?.await())
            }
            if (doc != null && doc.exists()) {
                val data = doc.data ?: emptyMap()
                val priv: Map<String, Any?> = privDoc?.data ?: emptyMap()
                val dispName = data["displayName"]?.toString()?.ifBlank { null }
                    ?: data["name"]?.toString()?.ifBlank { null }
                    ?: "Salog Member"
                val uName = resolveSyncedUsername(data)
                val mail = (priv["email"] ?: if (isSelf) data["email"] else null)?.toString().orEmpty()
                val avatar = data["avatarUrl"]?.toString()?.ifBlank { null }
                    ?: data["avatar"]?.toString()?.ifBlank { null }
                    ?: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=400&q=85"
                val bName = (priv["bankName"] ?: if (isSelf) data["bankName"] else null)?.toString().orEmpty()
                val accNo = (priv["accountNumber"] ?: if (isSelf) data["accountNumber"] else null)?.toString().orEmpty()
                val accName = (priv["accountName"] ?: if (isSelf) data["accountName"] else null)?.toString().orEmpty()
                val giglStId = (priv["giglStationId"] ?: if (isSelf) data["giglStationId"] else null)?.toString().orEmpty()
                val giglStName = (priv["giglStationName"] ?: if (isSelf) data["giglStationName"] else null)?.toString().orEmpty()
                val giglStateNm = (priv["giglStateName"] ?: if (isSelf) data["giglStateName"] else null)?.toString().orEmpty()
                val giglPickupMd = (priv["giglPickupMode"] ?: if (isSelf) data["giglPickupMode"] else null)?.toString().orEmpty()
                val giglHomeAddrJson = (priv["giglHomeAddressJson"] ?: if (isSelf) data["giglHomeAddressJson"] else null)?.toString().orEmpty()
                val giglContactPh = (priv["giglContactPhone"] ?: if (isSelf) data["giglContactPhone"] else null)?.toString().orEmpty()
                val isSeller = (data["isSeller"] as? Boolean) ?: false

                val syncedUser = User(
                    id = uid,
                    displayName = dispName,
                    username = uName,
                    email = mail,
                    avatarUrl = avatar,
                    coverUrl = data["coverUrl"]?.toString().orEmpty(),
                    bio = data["bio"]?.toString().orEmpty(),
                    isVerified = (data["isVerified"] as? Boolean) ?: false,
                    isSeller = isSeller,
                    bankName = bName,
                    accountNumber = accNo,
                    accountName = accName,
                    giglStationId = giglStId,
                    giglStationName = giglStName,
                    giglStateName = giglStateNm,
                    giglPickupMode = giglPickupMd,
                    giglHomeAddressJson = giglHomeAddrJson,
                    giglContactPhone = giglContactPh,
                    followersCount = ((data["followersCount"] as? Number)?.toInt() ?: 0).coerceAtLeast(0),
                    followingCount = ((data["followingCount"] as? Number)?.toInt() ?: 0).coerceAtLeast(0)
                )

                // Viewing ANOTHER user's profile must never replace the logged-in user locally.
                if (isSelf) {
                userDao.clearUsers()
                userDao.insertUser(syncedUser)

                val prefs = context.getSharedPreferences("salog_auth_prefs", Context.MODE_PRIVATE)
                prefs.edit()
                    .putString("authenticated_user_id", uid)
                    .putString("authenticated_display_name", dispName)
                    .putString("authenticated_username", uName)
                    .putString("authenticated_email", mail)
                    .putString("authenticated_avatar", avatar)
                    .apply()
                }

                return@withContext syncedUser
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "syncUserProfileFromFirestore notice: ${e.message}")
        }
        null
    }

    suspend fun getActiveUser(): User {
        val roomUser = currentUser.firstOrNull()
        val authUser = try {
            FirebaseAuth.getInstance().currentUser
        } catch (e: Throwable) { null }
        val authUid = authUser?.uid?.trim().orEmpty()
        val prefs = try {
            context.getSharedPreferences("salog_auth_prefs", Context.MODE_PRIVATE)
        } catch (e: Throwable) { null }
        val prefsUid = prefs?.getString("authenticated_user_id", null)?.trim().orEmpty()

        val resolvedUid = when {
            authUid.isNotBlank() && authUid !in OwnershipUtils.INSECURE_PLACEHOLDER_IDS -> authUid
            roomUser != null && roomUser.id.isNotBlank() && roomUser.id !in OwnershipUtils.INSECURE_PLACEHOLDER_IDS -> roomUser.id
            prefsUid.isNotBlank() && prefsUid !in OwnershipUtils.INSECURE_PLACEHOLDER_IDS -> prefsUid
            else -> roomUser?.id.orEmpty()
        }

        if (roomUser != null && roomUser.id == resolvedUid && resolvedUid.isNotBlank() &&
            roomUser.username.isNotBlank() && roomUser.displayName != "Salog Member") {
            return roomUser
        }

        if (resolvedUid.isNotBlank() && isNetworkConnected()) {
            val remoteUser = syncUserProfileFromFirestore(resolvedUid)
            if (remoteUser != null) {
                return remoteUser
            }
        }

        val name = authUser?.displayName?.ifBlank { null }
            ?: prefs?.getString("authenticated_display_name", null)?.ifBlank { null }
            ?: roomUser?.displayName?.takeIf { it != "Salog Member" }
            ?: "Salog Member"
        val username = resolveFallbackUsername(
            prefs?.getString("authenticated_username", null),
            roomUser?.username
        )
        val email = authUser?.email
            ?: prefs?.getString("authenticated_email", null)
            ?: roomUser?.email.orEmpty()
        val avatar = prefs?.getString("authenticated_avatar", null)?.ifBlank { null }
            ?: roomUser?.avatarUrl?.ifBlank { null }
            ?: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=400&q=85"

        val effectiveUser = User(
            id = resolvedUid,
            displayName = name,
            username = username,
            email = email,
            avatarUrl = avatar,
            coverUrl = roomUser?.takeIf { it.id == resolvedUid }?.coverUrl.orEmpty(),
            bio = roomUser?.takeIf { it.id == resolvedUid }?.bio.orEmpty(),
            isVerified = false
        )

        if (resolvedUid.isNotBlank()) {
            try {
                userDao.insertUser(effectiveUser)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                android.util.Log.w("SalogRepository", "Failed to cache active user: ${e.message}")
            }
        }

        return effectiveUser
    }

    suspend fun updateCurrentUser(updated: User) {
        userDao.clearUsers()
        userDao.insertUser(updated)
        com.example.ui.components.AuthorAvatarCache.put(updated.id, updated.avatarUrl)
        if (updated.id.isNotBlank() && updated.id !in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) {
            ioScope.launch {
                try {
                    val fs = FirebaseFirestore.getInstance()
                    val userRef = fs.collection("users").document(updated.id)
                    // users/{uid} is WORLD-READABLE: keep only public fields there and
                    // scrub the legacy public copies of email / bank details.
                    // Only REAL values are sent: an empty field (e.g. before the profile is loaded, or offline)
                    // must never wipe what is already stored on the server.
                    val publicMap = hashMapOf<String, Any>(
                        "email" to com.google.firebase.firestore.FieldValue.delete(),
                        "bankName" to com.google.firebase.firestore.FieldValue.delete(),
                        "accountNumber" to com.google.firebase.firestore.FieldValue.delete(),
                        "accountName" to com.google.firebase.firestore.FieldValue.delete()
                    )
                    if (updated.isSeller) publicMap["isSeller"] = true
                    // /api/auth/signup blocks a reserved/impersonation name ("Salog Support", "Admin")
                    // at sign-up, but this function is the general-purpose Firestore sync used by every
                    // profile edit afterwards, and Firestore's own rule for this field only checks size,
                    // not content - so without this, an already-verified person could rename themselves
                    // to "Admin" today from the ordinary Edit Profile screen. Skipping the field here
                    // (not the whole sync) just means that one edit silently doesn't take effect, the
                    // same way an edit made while offline doesn't wipe what's already saved. Found by an
                    // account-takeover audit.
                    if (updated.displayName.isNotBlank() && !com.example.util.ReservedNames.hasReservedWord(updated.displayName)) publicMap["displayName"] = updated.displayName
                    // username is deliberately NEVER written here. The server's claim transaction
                    // (claimUsername() -> /api/username/claim) is the only place allowed to set it, and
                    // it already writes users/{uid}.username itself (Admin SDK) the moment a claim
                    // succeeds. Syncing updated.username through this general-purpose function too - with
                    // no way to know whether that value was ever actually claimed by this uid - is
                    // exactly how an unclaimed or stale local username could silently overwrite a real
                    // owner's confirmed one; firestore.rules' ownsUsername() now blocks it server-side as
                    // well. Local Room/UI state above (userDao.insertUser) is unaffected: it still shows
                    // whatever username is already in `updated`. Security audit (2026-11-25): username
                    // ownership & duplicate-username fix.
                    if (updated.avatarUrl.isNotBlank()) publicMap["avatarUrl"] = updated.avatarUrl
                    if (updated.coverUrl.isNotBlank() && !(updated.coverUrl.startsWith("data:") && updated.coverUrl.length > 500_000)) publicMap["coverUrl"] = updated.coverUrl
                    if (updated.bio.isNotBlank()) publicMap["bio"] = updated.bio
                    userRef.set(publicMap, SetOptions.merge()).await()
                    // users/{uid}/private/profile is readable ONLY by the owner (see rules).
                    val privateMap = hashMapOf<String, Any>()
                    if (updated.email.isNotBlank()) privateMap["email"] = updated.email
                    if (updated.bankName.isNotBlank()) privateMap["bankName"] = updated.bankName
                    if (updated.accountNumber.isNotBlank()) privateMap["accountNumber"] = updated.accountNumber
                    if (updated.accountName.isNotBlank()) privateMap["accountName"] = updated.accountName
                    if (updated.giglStationId.isNotBlank()) privateMap["giglStationId"] = updated.giglStationId
                    if (updated.giglStationName.isNotBlank()) privateMap["giglStationName"] = updated.giglStationName
                    if (updated.giglStateName.isNotBlank()) privateMap["giglStateName"] = updated.giglStateName
                    if (updated.giglPickupMode.isNotBlank()) privateMap["giglPickupMode"] = updated.giglPickupMode
                    if (updated.giglHomeAddressJson.isNotBlank()) privateMap["giglHomeAddressJson"] = updated.giglHomeAddressJson
                    if (updated.giglContactPhone.isNotBlank()) privateMap["giglContactPhone"] = updated.giglContactPhone
                    if (privateMap.isEmpty()) return@launch
                    userRef.collection("private").document("profile")
                        .set(privateMap, SetOptions.merge()).await()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    android.util.Log.w("SalogRepository", "Failed to sync user to Firestore: ${e.message}")
                }
            }
        }
        try {
            firestoreChatManager.startListeningToConversations(updated.id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "Listener notice: ${e.message}")
        }
    }

    suspend fun clearUserSession() {
        signalFlushJob?.cancel()
        signalQueue.clear()
        authorAffinity.clear()
        _serverFeedScores.value = emptyMap()
        _serverProductScores.value = emptyMap()
        _marketOrder.value = null
        _marketView.value = null
        _marketItemInfo.value = emptyMap()
        _savedListings.value = emptySet()
        _savedOrder.value = emptyList()
        _hiddenListings.value = emptySet()
        _videoFeedIds.value = emptyList()
        _tabFeedIds.value = emptyMap()
        _savedIds.value = emptySet()
        _trending.value = emptyList()
        _hiddenPostIds.value = emptySet()
        try { hiddenPostPrefs.edit().clear().apply() } catch (_: Throwable) {}
        // Everything saved for the person who signs out (chats, orders, addresses, notifications) leaves this phone,
        // so the next person who logs in here never sees it.
        try { com.example.services.OrderRealtimeManager.clearUserSession() } catch (_: Throwable) {}
        // Without this, the just-signed-out person's live chat listeners (still filtered to their own
        // uid/conversation) stay attached and can keep writing their conversations and messages back
        // into Room even after clearAllTables() below just wiped it - so the next person to sign in on
        // this phone would see a stranger's chat thread in their own inbox.
        try { firestoreChatManager.detachConversationsListener() } catch (_: Throwable) {}
        try { firestoreChatManager.detachMessagesListener() } catch (_: Throwable) {}
        try { com.example.data.repository.PageChatDiagnostics.clear() } catch (_: Throwable) {}
        // Same leftover-singleton risk as the chat listeners just above: this person's own private
        // block list (used to filter Groups, Home, Chat, Profile, Marketplace, Videos, and to decide
        // whether to even show a push notification) otherwise stays loaded for whoever signs in next.
        try { com.example.data.groups.BlockList.clear() } catch (_: Throwable) {}
        // ensurePagesSync()'s listener no-ops while pagesSyncJob looks active, so without this it
        // survives a sign-out untouched - clearAllTables() just below then wipes the Room "pages"
        // table underneath it, and because nothing restarts the listener on the next sign-in, that
        // table can stay empty until some unrelated write elsewhere happens to touch the pages
        // collection. Cancelling and clearing it here means the very next ensurePagesSync() call -
        // fired from several screens' LaunchedEffect(Unit) (Marketplace, Profile, Groups&Pages,
        // Create Post), so it happens again very soon after any sign-in - starts a fresh one.
        pagesSyncJob?.cancel(); pagesSyncJob = null
        keptPageIds.clear()   // (the pages kept for the person leaving are not the next person's)
        try { kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { db.clearAllTables() } } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Throwable) { userDao.clearUsers() }
        replaceFollowedIds(emptySet())
        _likedCommentIds.value = emptySet()
        commentLikePrefs.edit().clear().apply()
        followSyncJob?.cancel()
        putFollowSet("synced_ids", emptySet()); putFollowSet("pending_remove", emptySet())
        consumedPostIds.clear()
        synchronized(userInterests) {
            userInterests.clear()
            userInterests[com.example.util.ContentCategoryDetector.CATEGORY_MARKETPLACE] = 1.0
            userInterests[com.example.util.ContentCategoryDetector.CATEGORY_TECHNOLOGY] = 1.0
            userInterests[com.example.util.ContentCategoryDetector.CATEGORY_GENERAL_COMMUNITY] = 1.0
            _userInterestsFlow.value = userInterests.toMap()
        }
    }

    // --- Posts ---
    // Seeded from HomeConfig's own default (not a separate "15") so there is one source of truth;
    // by construction time the remote app_settings/home_config read hasn't landed yet anyway - the
    // admin's real value takes effect from the next resetFeedPagination() (pull-to-refresh) onward.
    private val _feedLimit = MutableStateFlow(HomeConfig().feedPageSize)
    @OptIn(ExperimentalCoroutinesApi::class)
    val allPosts: Flow<List<Post>> = _feedLimit.flatMapLatest { limit ->
        postDao.getPostsWithLimit(limit).safeFlow()
    }

    private val _isPaginating = MutableStateFlow(false)
    val isPaginating: StateFlow<Boolean> = _isPaginating.asStateFlow()

    private val _canLoadMore = MutableStateFlow(true)
    val canLoadMore: StateFlow<Boolean> = _canLoadMore.asStateFlow()

    suspend fun loadMorePosts(batchSize: Int = 10) {
        if (!_canLoadMore.value) return
        if (!_isPaginating.compareAndSet(false, true)) return
        try {
            val currentLimit = _feedLimit.value
            val localCount = postDao.getPostCount()
            if (currentLimit + batchSize <= localCount) {
                _feedLimit.value = currentLimit + batchSize
                // Show cached posts instantly, and quietly download the NEXT page in the background
                // so it is already on the phone when the user scrolls there (like Facebook/X).
                if (localCount - (currentLimit + batchSize) < batchSize * 2) prefetchOlderPosts(batchSize)
            } else {
                if (currentLimit < localCount) {
                    _feedLimit.value = localCount
                }
                val oldestTimestamp = postDao.getOldestPostTimestamp() ?: 0L
                val result = firestoreSyncHelper.fetchMoreRemotePosts(beforeTimestamp = oldestTimestamp, limit = batchSize.toLong())
                if (result.isSuccess) {
                    val fetched = result.getOrDefault(0)
                    if (fetched == 0) {
                        if (_feedLimit.value >= localCount) _canLoadMore.value = false
                    } else {
                        _feedLimit.value = maxOf(_feedLimit.value, currentLimit) + fetched
                        prefetchOlderPosts(batchSize) // have the next page ready before it is needed
                    }
                } else {
                    if (_feedLimit.value >= localCount) _canLoadMore.value = false
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "loadMorePosts notice: ${e.message}")
        } finally {
            _isPaginating.value = false
        }
    }

    private val prefetching = java.util.concurrent.atomic.AtomicBoolean(false)

    private fun prefetchOlderPosts(batchSize: Int) {
        if (!isNetworkConnected()) return
        if (!prefetching.compareAndSet(false, true)) return
        ioScope.launch {
            try {
                val oldest = postDao.getOldestPostTimestamp() ?: 0L
                firestoreSyncHelper.fetchMoreRemotePosts(beforeTimestamp = oldest, limit = batchSize.toLong())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
            } finally {
                prefetching.set(false)
            }
        }
    }

    fun resetFeedPagination() {
        _feedLimit.value = homeConfig.value.feedPageSize
        _canLoadMore.value = true
    }

    fun getPostById(id: String): Flow<Post?> = postDao.observePostGuarded(id).safeFlow()

    fun getCommentsForPost(postId: String): Flow<List<Comment>> {
        if (postId.isNotBlank()) {
            ioScope.launch {
                try {
                    firestoreSyncHelper.fetchCommentsForPost(postId)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    android.util.Log.d("SalogRepository", "fetchComments notice: ${e.message}")
                }
            }
        }
        return commentDao.getCommentsForPost(postId).safeFlow()
    }

    suspend fun syncCommentsForPost(postId: String): List<Comment> {
        val result = firestoreSyncHelper.fetchCommentsForPost(postId)
        return result.getOrElse { emptyList() }
    }

    fun startListeningToComments(postId: String, scope: CoroutineScope): com.google.firebase.firestore.ListenerRegistration? {
        return firestoreSyncHelper.listenToCommentsForPost(postId, scope)
    }

    suspend fun deleteComment(comment: Comment): Boolean {
        val currentUserId = getCurrentUserId().ifBlank { getActiveUser().id }
        val post = postDao.getPostById(comment.postId).firstOrNull()
        val isCommentOwner = OwnershipUtils.isStrictOwner(currentUserId, comment.authorId)
        val isPostOwner = post != null && canManagePost(currentUserId, post)
        if (!isCommentOwner && !isPostOwner) return false
        // Deleting a top comment takes its replies with it
        val replies = if (comment.parentId.isBlank()) commentDao.getCommentsForPost(comment.postId).firstOrNull().orEmpty().filter { it.parentId == comment.id } else emptyList()
        commentDao.deleteComment(comment.id)
        if (replies.isNotEmpty()) commentDao.deleteReplies(comment.id)
        if (post != null) postDao.updatePost(post.copy(commentsCount = maxOf(0, post.commentsCount - 1 - replies.size)))
        // The real delete - and the post's commentsCount (and a reply's parent's own repliesCount) -
        // all happen together on the server (see /api/comments/delete). firestore.rules has no rule
        // letting a bare commentsCount-only update through from the client the way likes' likeBumpOk
        // does, so writing it straight to Firestore here (as this used to) always silently failed to
        // correct the count, even though the comment document itself did get removed - every post
        // that ever had a comment deleted stayed stuck showing too many comments, forever.
        val body = JSONObject().put("postId", comment.postId).put("commentId", comment.id)
        val result = callRenderBackend("/api/comments/delete", method = "POST", bodyJson = body)
        if (result.isFailure) {
            // The server said no (or could not be reached) - put back what the optimistic local
            // delete above assumed would happen, so this phone does not show a comment as gone
            // when, in fact, it never actually left Firestore.
            commentDao.insertComment(comment)
            replies.forEach { commentDao.insertComment(it) }
            if (post != null) postDao.updatePost(post)
            return false
        }
        return true
    }

    suspend fun createPost(
        content: String,
        mediaUrls: String = "",
        mediaType: String = "TEXT",
        isPagePost: Boolean = false,
        pageId: String? = null,
        pageName: String? = null,
        authorUid: String? = null,
        category: String? = null,
        tags: List<String>? = null
    ): Boolean {
        // true: the post is saved on this phone and on its way to everyone. false: it was not made at
        // all (nobody signed in, or a Page the person may not post as) - the caller says so, and takes
        // down what it had put up for it. (Until 28 November 2026 nothing was returned, and the
        // screen said "published" either way.)
        if (content.isBlank() && mediaUrls.isBlank()) return false
        val user = getActiveUser()
        val currentUserId = getCurrentUserId().ifBlank { OwnershipUtils.resolveCurrentUid(user) }
        if (currentUserId.isBlank()) return false
        if (!authorUid.isNullOrBlank() && !OwnershipUtils.isStrictOwner(currentUserId, authorUid)) {
            android.util.Log.w("SalogRepository", "createPost: authorUid does not match signed-in user; ignoring it")
        }

        var pageAvatar = ""
        if (isPagePost) {
            if (pageId.isNullOrBlank()) return false
            val page = communityDao.getAllPages().firstOrNull()?.firstOrNull { it.id == pageId } ?: return false
            // One fresh read instead of comparing against this cached copy's ownerId - the page
            // picker that got us here already requires this page to be in that same cache, so this
            // isn't about a sync timing gap; it's that "owner, admin, or editor" is PageService's
            // call to make in one place, not re-derived here from a locally-held ownerId.
            if (!com.example.data.pages.PageService.isOnTeam(pageId, currentUserId)) return false
            pageAvatar = page.avatarUrl
        }
        val authorId = if (isPagePost && pageId != null) pageId else currentUserId

        val classification = com.example.util.ContentCategoryDetector.detect(content)
        val finalCategory = category?.takeIf { it.isNotBlank() } ?: classification.category
        val finalTags = tags?.takeIf { it.isNotEmpty() } ?: classification.tags

        val post = Post(
            id = "post_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(8)}",
            authorId = authorId,
            authorName = if (isPagePost && pageName != null) pageName else user.displayName,
            authorUsername = if (isPagePost) "page" else user.username,
            authorAvatar = if (isPagePost) pageAvatar else user.avatarUrl,
            content = content,
            mediaUrlsJson = mediaUrls,
            mediaType = mediaType,
            likesCount = 0,
            commentsCount = 0,
            viewsCount = 0,
            piTipsTotal = 0.0,
            // the server's time, not this phone's clock (see ServerClock): a post written on a phone set
            // ahead stood on top of the newest posts, for everybody, until the real date caught up with it
            timestamp = com.example.util.ServerClock.now(),
            isLiked = false,
            isPagePost = isPagePost,
            pageId = pageId,
            pageName = pageName,
            category = finalCategory,
            tags = finalTags
        )
        postDao.insertPost(post)
        ioScope.launch {
            val saved = firestoreSyncHelper.syncPostToFirestore(post, currentUserId)
            // a page post: tell the followers (the server limits this to once per 30 minutes per page)
            if (isPagePost && pageId != null && saved.isSuccess) {
                callRenderBackend("/api/pages/${java.net.URLEncoder.encode(pageId, "UTF-8")}/notify-post", "POST", JSONObject().put("postId", post.id))
            }
        }
        return true
    }

    // A post's like write (below) is a direct Firestore batch with no existence check of its own -
    // unlike toggleCommentLike()'s server-side transaction, which safely no-ops a repeat "like" for
    // the same person. Firestore's own rules (likeBumpOk) do reject a second concurrent +1 against
    // the same post, but by then the optimistic UI has already moved; the rejection's catch block
    // would revert the phone's display to "not liked" even though the first tap's like really did
    // go through. A rapid double-tap on the like button - before the first call has even reached the
    // network and the post's own isLiked has refreshed - used to trigger exactly that. Serializing
    // per post id below so a second tap, while the first is still in flight, is simply ignored.
    private val likeTogglesInFlight = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    suspend fun toggleLikePost(post: Post) {
        if (!likeTogglesInFlight.add(post.id)) return
        try {
            val currentUid = try {
                FirebaseAuth.getInstance().currentUser?.uid?.trim()
            } catch (e: Throwable) { null }
            if (currentUid.isNullOrBlank()) return

            val newIsLiked = !post.isLiked
            val newLikesCount = if (newIsLiked) post.likesCount + 1 else maxOf(0, post.likesCount - 1)
            val optimisticPost = post.copy(isLiked = newIsLiked, likesCount = newLikesCount)

            postDao.updatePost(optimisticPost)

            // Liking "as a Page" (see ActiveIdentityStore) only changes WHOSE name shows on this same
            // like - the doc is still keyed by currentUid (one like per real person per post, as always).
            // Never trusted on the client's say-so alone: firestore.rules re-checks isPageTeamMember.
            val asPage = resolveActivePage()
            val user = if (asPage == null) getActiveUser() else null

            val committed = try {
                withContext(Dispatchers.IO) {
                    val firestore = FirebaseFirestore.getInstance()
                    val postRef = firestore.collection("posts").document(post.id)
                    val likeDocRef = postRef.collection("likes").document(currentUid)
                    val batch = firestore.batch()

                    if (newIsLiked) {
                        val likeData: MutableMap<String, Any?> = mutableMapOf(
                            "timestamp" to com.google.firebase.firestore.FieldValue.serverTimestamp(),
                            "isPage" to (asPage != null)
                        )
                        if (asPage != null) {
                            likeData["pageId"] = asPage.id
                            likeData["name"] = asPage.name
                            likeData["avatar"] = asPage.avatarUrl
                        } else {
                            likeData["name"] = user?.displayName?.ifBlank { user.username.ifBlank { "Salog Member" } } ?: "Salog Member"
                            likeData["avatar"] = user?.avatarUrl.orEmpty()
                        }
                        batch.set(likeDocRef, likeData)
                        batch.update(postRef, "likesCount", com.google.firebase.firestore.FieldValue.increment(1))
                    } else {
                        batch.delete(likeDocRef)
                        batch.update(postRef, "likesCount", com.google.firebase.firestore.FieldValue.increment(-1))
                    }
                    withTimeoutOrNull(8_000L) { batch.commit().await(); true } ?: false
                }
            } catch (e: CancellationException) {
                withContext(kotlinx.coroutines.NonCancellable) {
                    try { postDao.updatePost(post) } catch (_: Throwable) {}
                }
                throw e
            } catch (e: Throwable) {
                android.util.Log.w("SalogRepository", "toggleLikePost failed: ${e.message}")
                false
            }

            if (!committed) {
                try { postDao.updatePost(post) } catch (_: Throwable) {}
                return
            }

            if (newIsLiked) {
                recordEngagementSignal(postId = post.id, category = post.category, signalType = "LIKE", score = 5.0)
                // Best-effort: tells the post's owner they got a like. The like itself is already safely
                // committed above no matter how this call goes - same "data written straight to
                // Firestore, notification as a separate small call" split already used for chat/group
                // messages (see /api/chat/notify and friends). Launched on its own, not awaited here, so
                // a slow/sleeping backend never delays releasing likeTogglesInFlight below.
                ioScope.launch {
                    try {
                        val notifyBody = JSONObject().put("postId", post.id)
                        if (asPage != null) notifyBody.put("pageId", asPage.id)
                        callRenderBackend("/api/posts/like-notify", method = "POST", bodyJson = notifyBody)
                    } catch (_: Throwable) {}
                }
            }
        } finally {
            likeTogglesInFlight.remove(post.id)
        }
    }

    /** Who liked this post, newest first. A plain one-shot read (likes are not cached in Room);
     *  a like from before this feature shipped has no name/avatar on it, so it falls back to
     *  looking up that person's profile. */
    suspend fun fetchPostLikers(postId: String, limit: Long = 100): List<LikerInfo> = withContext(Dispatchers.IO) {
        try {
            val snap = FirebaseFirestore.getInstance().collection("posts").document(postId).collection("likes")
                .orderBy("timestamp", com.google.firebase.firestore.Query.Direction.DESCENDING)
                .limit(limit).get().await()
            snap.documents.mapNotNull { doc -> likerFromDoc(doc.id, doc.data) }
        } catch (e: CancellationException) { throw e } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "fetchPostLikers failed: ${e.message}")
            emptyList()
        }
    }

    suspend fun fetchCommentLikers(postId: String, commentId: String, limit: Long = 100): List<LikerInfo> = withContext(Dispatchers.IO) {
        try {
            // "at", not "timestamp": /api/comments/like (functions/index.js) writes each like doc as
            // {at, isPage, pageId, name, avatar} - there is no "timestamp" field on these documents at
            // all. orderBy() silently drops every document missing the field it orders by, so this
            // query returned an empty list 100% of the time regardless of how many people actually
            // liked the comment - the "Likes" sheet opened from a comment always said "No likes yet."
            val snap = FirebaseFirestore.getInstance().collection("posts").document(postId)
                .collection("comments").document(commentId).collection("likes")
                .orderBy("at", com.google.firebase.firestore.Query.Direction.DESCENDING)
                .limit(limit).get().await()
            snap.documents.mapNotNull { doc -> likerFromDoc(doc.id, doc.data) }
        } catch (e: CancellationException) { throw e } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "fetchCommentLikers failed: ${e.message}")
            emptyList()
        }
    }

    private suspend fun likerFromDoc(id: String, data: Map<String, Any?>?): LikerInfo? {
        if (data == null) return null
        val name = (data["name"] as? String)?.trim().orEmpty()
        if (name.isNotBlank()) {
            return LikerInfo(
                id = id,
                name = name,
                avatar = (data["avatar"] as? String).orEmpty(),
                isPage = data["isPage"] == true
            )
        }
        // Legacy like (written before this field existed) - id is always a uid for those, never a pageId.
        return try {
            val u = userDao.getUserSnapshot(id)
            LikerInfo(id = id, name = u?.displayName?.ifBlank { u.username } ?: "Salog Member", avatar = u?.avatarUrl.orEmpty(), isPage = false)
        } catch (e: CancellationException) { throw e } catch (_: Throwable) {
            LikerInfo(id = id, name = "Salog Member", avatar = "", isPage = false)
        }
    }

    // Comments I liked (kept on this phone; the count itself lives on the server)
    private val commentLikePrefs = context.getSharedPreferences("salog_comment_likes", Context.MODE_PRIVATE)
    private val _likedCommentIds = MutableStateFlow<Set<String>>(commentLikePrefs.getStringSet("ids", emptySet())?.toSet() ?: emptySet())
    val likedCommentIds: StateFlow<Set<String>> = _likedCommentIds.asStateFlow()

    /**
     * Sends a comment, or a reply when [replyTo] is given. It appears at once on this phone, the server checks and counts it
     * and tells the person being answered. On failure it is taken back and the reason is returned, so nothing is lost silently.
     */
    suspend fun addComment(postId: String, content: String, replyTo: Comment? = null): Result<Comment> {
        if (postId.isBlank() || content.isBlank()) return Result.failure(IllegalArgumentException("Write something first"))
        val user = getActiveUser()
        val currentUserId = getCurrentUserId().ifBlank { user.id.ifBlank { OwnershipUtils.resolveCurrentUid(user) } }
        // Same "acting as a Page" overlay as chat (see ActiveIdentityStore / SalogRepository.sendChatMessage):
        // authorId below stays the real uid; this is only a label, and the server re-checks it owns
        // asPage before trusting it (never the client-sent name/avatar).
        val asPage = resolveActivePage()
        val comment = Comment(
            id = "comment_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(8)}",
            postId = postId,
            authorId = currentUserId,
            authorName = user.displayName.ifBlank { user.username.ifBlank { "Salog Member" } },
            authorAvatar = user.avatarUrl,
            content = content.trim().take(1000),
            timestamp = System.currentTimeMillis(),
            parentId = replyTo?.let { it.parentId.ifBlank { it.id } } ?: "",
            replyToId = replyTo?.authorId.orEmpty(),
            replyToName = (replyTo?.authorPageName?.takeIf { it.isNotBlank() } ?: replyTo?.authorName).orEmpty(),
            authorPageId = asPage?.id.orEmpty(),
            authorPageName = asPage?.name.orEmpty(),
            authorPageAvatar = asPage?.avatarUrl.orEmpty()
        )
        commentDao.insertComment(comment)
        val post = postDao.getPostById(postId).firstOrNull()
        if (post != null) postDao.updatePost(post.copy(commentsCount = post.commentsCount + 1))
        val body = JSONObject().put("id", comment.id).put("postId", postId).put("text", comment.content)
        if (replyTo != null) body.put("parentId", replyTo.id)
        if (asPage != null) body.put("pageId", asPage.id)
        val result = callRenderBackend("/api/comments", method = "POST", bodyJson = body)
        if (result.isFailure) {
            commentDao.deleteComment(comment.id)
            if (post != null) postDao.getPostById(postId).firstOrNull()?.let { postDao.updatePost(it.copy(commentsCount = maxOf(0, it.commentsCount - 1))) }
            return Result.failure(result.exceptionOrNull() ?: IllegalStateException("Could not send"))
        }
        if (post != null) trackSignal("COMMENT", "POST", post.id, post.category, post.tags, post.authorId)
        return Result.success(comment)
    }

    // Same missing-reentrancy-guard risk that toggleLikePost had (see its own comment above): two
    // rapid taps on a comment's heart, before the first tap's network round trip has resolved, both
    // read _likedCommentIds before either has written back, so a failure on the earlier tap can revert
    // the heart to a state that disagrees with the later, still-successful tap - or, if both taps fail
    // (eg. a brief connection drop), the heart can settle on "liked" even though neither like ever
    // reached the server. Guarding per comment id the same way makes a second tap, while the first is
    // still in flight, simply ignored instead of racing it.
    private val commentLikeTogglesInFlight = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** Like / unlike a comment: shown at once, confirmed by the server, taken back if the server says no. */
    suspend fun toggleCommentLike(comment: Comment) {
        if (!commentLikeTogglesInFlight.add(comment.id)) return
        try {
            val wasLiked = comment.id in _likedCommentIds.value
            val nowLiked = !wasLiked
            val base = commentDao.getCommentById(comment.id)?.likesCount ?: comment.likesCount
            fun setLocal(liked: Boolean, count: Int) {
                val ids = if (liked) _likedCommentIds.value + comment.id else _likedCommentIds.value - comment.id
                _likedCommentIds.value = ids
                commentLikePrefs.edit().putStringSet("ids", ids).apply()
                ioScope.launch { try { commentDao.setLikesCount(comment.id, count.coerceAtLeast(0)) } catch (e: CancellationException) { throw e } catch (_: Throwable) {} }
            }
            setLocal(nowLiked, base + if (nowLiked) 1 else -1)
            // Same "as a Page" overlay as the comment itself - see ActiveIdentityStore. The server
            // re-checks pageId against the real signed-in person's team membership before trusting it.
            val asPage = resolveActivePage()
            val body = JSONObject().put("postId", comment.postId).put("commentId", comment.id).put("like", nowLiked)
            if (asPage != null) body.put("pageId", asPage.id)
            val r = callRenderBackend("/api/comments/like", method = "POST", bodyJson = body)
            val server = r.getOrNull()
            if (r.isFailure || server == null) setLocal(wasLiked, base)
            else if (server.has("likesCount")) commentDao.setLikesCount(comment.id, server.optInt("likesCount"))
        } finally {
            commentLikeTogglesInFlight.remove(comment.id)
        }
    }


    // --- Products & Marketplace ---
    // Every flow below that can show someone ELSE's listing filters out people on my own block list
    // (BlockList.ids - see that file) right here, so a blocked seller's products disappear from
    // marketplace browsing, the Home strip, search, a shop view and a product's own detail screen
    // all at once, instead of needing the same check copied into every screen that reads from here
    // (MarketplaceScreen's grid already had its own copy of this exact check before this change; it
    // still works, just redundantly now, on top of this one).
    // This is a client-side convenience, not the hard guarantee - a modified app could still read
    // Firestore directly and see everything. The real guarantee that two blocked people truly
    // cannot buy from each other, whatever happens on screen, is enforced server-side at checkout
    // instead (isBlockedPair in functions/index.js). A products/{id} Firestore rule can't do this
    // job for the FEED: Firestore requires a list query's rule to be provable from the query's own
    // where()/orderBy() clauses alone (confirmed against Firestore's "Securely query data" docs
    // before relying on this), and a per-document block check never is, so a rule like that would
    // reject the WHOLE marketplace feed for EVERY user, blocked or not - not just hide one seller
    // from one blocker. Found by a security audit.
    val allProducts: Flow<List<Product>> = combine(productDao.getAllProducts().safeFlow(), com.example.data.groups.BlockList.ids) { products, blocked ->
        if (blocked.isEmpty()) products else products.filter { it.sellerId !in blocked }
    }

    /**
     * [flow] as buyers may see it: without the listings the server's marketplace list left out -
     * sellers who are banned or have selling switched off, Pages whose owner is banned (see
     * com.example.util.MarketOrder). While that list is not known, [flow] as it is.
     * Not for the views a shop's own people use to manage their listings.
     */
    // A listing newer than the list shows only if it is my own: anyone else's may still be waiting
    // for the admin (a new seller's first listings), and appears once the server's list names it.
    fun forBuyers(flow: Flow<List<Product>>): Flow<List<Product>> =
        combine(flow, marketOrder) { products, order ->
            val me = firebaseUid()
            // only a list that names EVERY listing buyers may see can say what to leave out
            com.example.util.MarketOrder.allowed(products, order?.takeIf { it.complete }, { it.id }, { it.createdAt }, { me.isNotBlank() && it.sellerId == me })
        }

    /** [allProducts] as buyers may see it - Home's shop strip, product videos. */
    val productsForBuyers: Flow<List<Product>> = forBuyers(allProducts)

    // Paginated view of the same products table, for the Marketplace browsing grid specifically
    // (other screens — related products, the Home marketplace strip, product videos — keep using
    // the unbounded allProducts above, unchanged). Mirrors the allPosts/_feedLimit pattern used
    // for the Home feed. "Loading more" never needs a network call here: everything up to the
    // admin's product limit is already mirrored into Room by startProductsSync, so this is purely
    // about how much of what's already on the phone is shown at once.
    private val _productFeedLimit = MutableStateFlow(20)
    @OptIn(ExperimentalCoroutinesApi::class)
    val productsFeed: Flow<List<Product>> = _productFeedLimit.flatMapLatest { limit ->
        combine(productDao.getProductsWithLimit(limit).safeFlow(), com.example.data.groups.BlockList.ids) { products, blocked ->
            if (blocked.isEmpty()) products else products.filter { it.sellerId !in blocked }
        }
    }

    private val _canLoadMoreProducts = MutableStateFlow(true)
    val canLoadMoreProducts: StateFlow<Boolean> = _canLoadMoreProducts.asStateFlow()

    suspend fun loadMoreProducts(batchSize: Int = 20) {
        try {
            val localCount = productDao.getProductCount()
            val newLimit = _productFeedLimit.value + batchSize
            if (newLimit >= localCount) {
                _productFeedLimit.value = maxOf(_productFeedLimit.value, localCount)
                _canLoadMoreProducts.value = false
            } else {
                _productFeedLimit.value = newLimit
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "loadMoreProducts notice: ${e.message}")
        }
    }

    fun resetProductPagination() {
        _productFeedLimit.value = 20
        _canLoadMoreProducts.value = true
    }

    /**
     * After the person changed their name or picture: has the server write them onto their listings
     * (POST /api/products/restamp-seller) - orders, their notifications and the marketplace's search
     * take the seller's name from the listing. In the background; if it fails the listings keep the
     * old name until the next change, or until a listing is saved.
     */
    fun restampMyListingsLater() {
        ioScope.launch {
            try { callRenderBackend("/api/products/restamp-seller", method = "POST", bodyJson = JSONObject()) } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        }
    }

    /** The listing as Firestore has it now (see FirestoreSyncHelper.refreshProduct): true there, false gone, null unknown. */
    suspend fun refreshProduct(id: String): Boolean? = try { firestoreSyncHelper.refreshProduct(id) } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }

    fun getProductById(id: String): Flow<Product?> =
        combine(productDao.getProductById(id).safeFlow(), com.example.data.groups.BlockList.ids) { product, blocked ->
            if (product != null && product.sellerId in blocked) null else product
        }

    fun getProductsByPersonalShop(sellerId: String): Flow<List<Product>> =
        combine(productDao.getProductsByPersonalShop(sellerId).safeFlow(), com.example.data.groups.BlockList.ids) { products, blocked ->
            if (blocked.isEmpty()) products else products.filter { it.sellerId !in blocked }
        }

    suspend fun getCurrentUserId(): String {
        val fbUid = firebaseUid()
        if (fbUid.isNotBlank() && fbUid.lowercase() !in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) return fbUid
        val user = currentUser.firstOrNull()
        val fromRoom = OwnershipUtils.resolveCurrentUid(user)
        if (fromRoom.isNotBlank() && fromRoom.lowercase() !in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) return fromRoom
        return fbUid.ifBlank { fromRoom }
    }

    private suspend fun canManagePost(currentUserId: String, post: Post): Boolean {
        if (OwnershipUtils.isStrictOwner(currentUserId, post.authorId)) return true
        if (post.isPagePost) {
            val pageId = post.pageId ?: post.authorId
            // One fresh, authoritative read (owner, admin, or editor) instead of needing this
            // exact page already sitting in the local Room cache just to read its ownerId - this
            // used to wrongly deny even the real owner a delete/edit if their own page hadn't
            // synced to this device yet.
            return com.example.data.pages.PageService.isOnTeam(pageId, currentUserId)
        }
        return false
    }

    suspend fun isUserOwner(ownerId: String?): Boolean {
        val currentId = getCurrentUserId()
        return OwnershipUtils.isStrictOwner(currentId, ownerId)
    }

    suspend fun deletePost(postId: String): Boolean {
        val currentUserId = getCurrentUserId()
        val post = postDao.getPostById(postId).firstOrNull()
        if (post == null || !canManagePost(currentUserId, post)) return false
        postDao.deletePost(postId)
        try { firestoreSyncHelper.deletePostFromFirestore(postId, currentUserId) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
        // Free the video file in cloud storage too (best effort; the server only allows deleting your own)
        com.example.util.Base64ImageHelper.parseMediaUrls(post.mediaUrlsJson)
            .filter { it.startsWith("http", ignoreCase = true) && it.contains("/images/") }
            .forEach { u -> ioScope.launch { com.example.data.media.VideoUploader.deleteRemote(this@SalogRepository, u) } }
        if (post.mediaType.equals("VIDEO", ignoreCase = true)) {
            val videoUrl = com.example.util.Base64ImageHelper.parseMediaUrls(post.mediaUrlsJson)
                .firstOrNull { it.startsWith("http", ignoreCase = true) && it.contains("/videos/") }
            if (videoUrl != null) ioScope.launch { com.example.data.media.VideoUploader.deleteRemote(this@SalogRepository, videoUrl) }
        }
        return true
    }

    suspend fun updatePost(post: Post): Boolean {
        val currentUserId = getCurrentUserId()
        val existing = postDao.getPostById(post.id).firstOrNull()
        if (existing == null || !canManagePost(currentUserId, existing)) return false
        // Who this post is by (the person, or a Page) is fixed at creation and can never move via
        // edit, no matter what the caller sends - same lock as updateProduct()/listings, pinned
        // here at the data layer rather than left to whichever "Edit Post" dialog called this, so a
        // post can never end up displaying as one Page's while never actually having been posted as it.
        val safePost = post.copy(authorId = existing.authorId, isPagePost = existing.isPagePost, pageId = existing.pageId)
        postDao.updatePost(safePost)
        try { firestoreSyncHelper.syncPostToFirestore(safePost, currentUserId) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
        return true
    }

    suspend fun reportPost(post: Post, reason: String = "inappropriate"): Boolean {
        val reporterId = getCurrentUserId()
        if (reporterId.isBlank() || OwnershipUtils.isStrictOwner(reporterId, post.authorId)) return false
        return try {
            val fs = FirebaseFirestore.getInstance()
            val data = hashMapOf<String, Any>(
                "postId" to post.id,
                "postAuthorId" to post.authorId,
                "reporterId" to reporterId,
                "reason" to reason,
                "contentPreview" to post.content.take(200),
                "createdAt" to System.currentTimeMillis()
            )
            withTimeoutOrNull(8000L) {
                suspendCancellableCoroutine<Boolean> { cont ->
                    fs.collection("reports").document("${post.id}_$reporterId").set(data)
                        .addOnSuccessListener { if (cont.isActive) cont.resume(true) }
                        .addOnFailureListener { if (cont.isActive) cont.resume(false) }
                }
            } ?: true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            false
        }
    }

    /** Reports one message from a 1-to-1 chat (isPageChat = false) or a Page's shared inbox
     *  (isPageChat = true). Same direct write as reportPost/GroupService.report - the admin page
     *  reads it from the shared "reports" collection, keyed so the same person reporting the same
     *  message twice just overwrites (firestore.rules refuses an update, so a genuine duplicate tap
     *  quietly does nothing rather than erroring). [preview] should already be a safe fallback
     *  (e.g. "📷 Photo") when the message itself has no text, same as the chat list's own previews. */
    suspend fun reportChatMessage(chatId: String, messageId: String, senderId: String, preview: String, reason: String, isPageChat: Boolean = false): Boolean {
        val reporterId = getCurrentUserId()
        if (reporterId.isBlank() || reporterId == senderId) return false
        return try {
            val fs = FirebaseFirestore.getInstance()
            val kind = if (isPageChat) "PAGE_CHAT_MESSAGE" else "DM_MESSAGE"
            val key = "${if (isPageChat) "pgchat" else "dm"}_${chatId}_${messageId}"
            val data = hashMapOf<String, Any>(
                "postId" to key,
                "postAuthorId" to senderId,
                "reporterId" to reporterId,
                "reason" to reason,
                "contentPreview" to preview.take(200),
                "createdAt" to System.currentTimeMillis(),
                "kind" to kind,
                "chatId" to chatId,
                "targetId" to messageId
            )
            withTimeoutOrNull(8000L) {
                suspendCancellableCoroutine<Boolean> { cont ->
                    fs.collection("reports").document("${key}_$reporterId").set(data)
                        .addOnSuccessListener { if (cont.isActive) cont.resume(true) }
                        .addOnFailureListener { if (cont.isActive) cont.resume(false) }
                }
            } ?: true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            false
        }
    }

    /** Reports one comment under a post (the comments on Home, a profile, Videos - a group's have
     *  GroupService.report). Saved with the other reports, keyed "cmt_<post>_<comment>" (kind
     *  POST_COMMENT, the post in parentId and the comment in targetId - firestore.rules checks that
     *  comment is really there), so the same person reporting it twice just does nothing the second
     *  time (an update is refused). The admin page shows its words and can delete it with its replies
     *  (/api/admin/comments/delete). Not one's own comment. */
    suspend fun reportComment(comment: Comment, reason: String): Boolean {
        val reporterId = getCurrentUserId()
        if (reporterId.isBlank() || comment.id.isBlank() || comment.postId.isBlank() || OwnershipUtils.isStrictOwner(reporterId, comment.authorId)) return false
        return try {
            val key = "cmt_${comment.postId}_${comment.id}"
            val data = hashMapOf<String, Any>(
                "postId" to key,
                "kind" to "POST_COMMENT",
                "parentId" to comment.postId,
                "targetId" to comment.id,
                "postAuthorId" to comment.authorId,
                "reporterId" to reporterId,
                "reason" to reason.take(60),
                "contentPreview" to comment.content.take(200),
                "createdAt" to System.currentTimeMillis()
            )
            withTimeoutOrNull(8000L) {
                suspendCancellableCoroutine<Boolean> { cont ->
                    FirebaseFirestore.getInstance().collection("reports").document("${key}_$reporterId").set(data)
                        .addOnSuccessListener { if (cont.isActive) cont.resume(true) }
                        .addOnFailureListener { if (cont.isActive) cont.resume(false) }
                }
            } ?: true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            false
        }
    }

    /** A buyer reports a listing. Saved with the other reports (the id starts with "product_"). */
    suspend fun reportProduct(product: com.example.data.model.Product, reason: String = "inappropriate"): Boolean {
        val reporterId = getCurrentUserId()
        if (reporterId.isBlank() || OwnershipUtils.isStrictOwner(reporterId, product.sellerId)) return false
        // A page's own admin/editor reporting their own team's listing is pointless noise for
        // moderation - the whole team, not just the literal owner, is blocked from reporting it.
        val pageId = product.pageId
        if (!pageId.isNullOrBlank() && com.example.data.pages.PageService.isOnTeam(pageId, reporterId)) return false
        return try {
            val key = "product_${product.id}"
            val data = hashMapOf<String, Any>(
                "postId" to key,
                "productId" to product.id,
                "postAuthorId" to product.sellerId,
                "reporterId" to reporterId,
                "reason" to reason,
                "contentPreview" to product.title.take(200),
                "createdAt" to System.currentTimeMillis()
            )
            withTimeoutOrNull(8000L) {
                suspendCancellableCoroutine<Boolean> { cont ->
                    FirebaseFirestore.getInstance().collection("reports").document("${key}_$reporterId").set(data)
                        .addOnSuccessListener { if (cont.isActive) cont.resume(true) }
                        .addOnFailureListener { if (cont.isActive) cont.resume(false) }
                }
            } ?: false
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            false
        }
    }

    fun getProductsByPageShop(pageId: String): Flow<List<Product>> =
        combine(productDao.getProductsByPageShop(pageId).safeFlow(), com.example.data.groups.BlockList.ids) { products, blocked ->
            if (blocked.isEmpty()) products else products.filter { it.sellerId !in blocked }
        }

    /** After a listing was saved: "pending" when it waits for the admin before buyers see it (a new seller's first listings). */
    @Volatile var lastSaveReviewState: String = ""

    /**
     * Saves a listing through the server (POST /api/products/save), which checks every field and
     * sets what the phone must not: the time it was made, the seller, their name and picture.
     * Answers the server's result - including a refusal, which is final. Answers null when the
     * server could not be asked at all (no connection, a server error): the caller then says so.
     * There is no other way to write a listing: firestore.rules lets only the server write them
     * (Phase C in design/marketplace-catalog.md).
     */
    private val LISTING_SERVER_UNREACHABLE = "Could not reach Salog to save this listing. Check your internet and try again."

    private suspend fun saveListing(product: Product): Result<Unit>? {
        val body = JSONObject()
        for ((k, v) in product.toFirestoreMap()) if (v != null) body.put(k, v)
        // the small copy of the first photo, when this phone made one as it uploaded it (ImageUploader);
        // otherwise none is sent and the listing keeps the one it has (unless its first photo changed)
        com.example.util.Base64ImageHelper.parseMediaUrls(product.imageUrlsJson).firstOrNull()
            ?.let { com.example.data.media.ImageUploader.smallCopyOf(it) }?.let { body.put("thumbUrl", it) }
        lastSaveReviewState = ""
        val r = try { callRenderBackend("/api/products/save", method = "POST", bodyJson = body) } catch (e: CancellationException) { throw e } catch (_: Throwable) { return null }
        if (r.isSuccess) { lastSaveReviewState = r.getOrNull()?.optString("reviewState", "").orEmpty(); return Result.success(Unit) }
        val e = r.exceptionOrNull()
        return if (e is BackendHttpException && e.status in 400..499 && e.status != 404) Result.failure(e) else null
    }

    suspend fun addProduct(product: Product): Boolean {
        val currentUserId = getCurrentUserId()
        if (currentUserId.isBlank() || currentUserId.lowercase() in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) {
            lastActionError = "Please sign in again."
            return false
        }
        val pageId = product.pageId
        val productToSave = if (pageId.isNullOrBlank()) {
            // A personal (non-Page) listing: sellerId must always be whoever is actually creating it.
            product.copy(sellerId = currentUserId)
        } else {
            // Selling "as" a Page (ProductUploadDialog / SellerDashboardScreen's "Sell as" picker
            // already set product.sellerId = that page's ownerId for exactly this reason - see the
            // comment at those call sites). firestore.rules' /products create rule requires sellerId
            // to equal the page's real ownerId, and only an owner or admin may create a listing for
            // the page at all (PageService.canManageBusiness, matching rules' isPageOwnerOrAdmin).
            // Re-derive both from Firestore instead of trusting the caller, same as every other
            // PageService-gated action - this used to unconditionally overwrite sellerId with
            // currentUserId here, which silently broke every admin's (non-owner's) attempt to list
            // a product for a page they help run: the rule rejected the write every time.
            val (role, ownerId) = com.example.data.pages.PageService.roleAndOwner(pageId, currentUserId)
            if (!com.example.data.pages.PageService.canManageBusiness(role) || ownerId.isBlank()) {
                lastActionError = "You do not have permission to list a product for this page."
                return false
            }
            product.copy(sellerId = ownerId)
        }
        // Server copy first: if Firestore refuses, the product must NOT look listed locally
        // while nobody else can actually see it. Captures the real Result (not just a Boolean)
        // so a rejection's actual cause - a permissions rule, a bad field, real network loss,
        // whatever it is - reaches lastActionError instead of being silently discarded; a plain
        // "check your connection" message for every possible failure made a real, reproducible
        // rules bug (see noPageId() in firestore.rules) look like a flaky network for a long time.
        val syncResult = try {
            // A Page's listing: owner-or-admin was established just above (roleAndOwner). A personal one: false.
            saveListing(productToSave) ?: Result.failure(IllegalStateException(LISTING_SERVER_UNREACHABLE))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
        if (syncResult.isFailure) {
            lastActionError = com.example.util.friendlyError(syncResult.exceptionOrNull(), "Please check your connection and try again.")
            return false
        }
        productDao.insertProduct(productToSave)
        syncProductVideoPost(productToSave, currentUserId)
        return true
    }

    /** The video post that advertises a product: one per product, so it can be found, changed and removed with it. */
    private fun productVideoPostId(productId: String) = "pv_$productId"

    private suspend fun syncProductVideoPost(product: Product, uid: String) {
        try {
            val postId = productVideoPostId(product.id)
            val existing = postDao.getPostById(postId).firstOrNull()
            val url = product.videoUrl.trim()
            // A paused listing's ad must stop circulating too: the Buy card already disappears from
            // it once the product drops out of the buyer-facing feed (see Product.isActive / the
            // Deactivate Listing feature), but without this the video itself would keep autoplaying
            // in the Videos tab regardless, with nothing telling anyone it is for something nobody
            // can actually buy right now. Treating "paused" exactly like "no video" reuses the same
            // delete-and-let-it-be-recreated path already below.
            if (url.isBlank() || !product.isActive) { if (existing != null) deletePost(postId); return }
            val user = getActiveUser()
            val caption = buildString {
                append(product.title)
                append("\n").append(com.example.util.CurrencyUtils.formatNgn(product.priceNgn))
                if (product.description.isNotBlank()) append("\n").append(product.description.take(160))
            }
            val sameVideo = existing != null && com.example.util.Base64ImageHelper.parseMediaUrls(existing.mediaUrlsJson).firstOrNull() == url
            if (existing != null && !sameVideo) { deletePost(postId) }   // the old video file is removed with it
            // A page-shop product's ad is attributed to the PAGE itself, exactly like "post as page"
            // in createPost() above - never to whichever teammate happened to save the product.
            // Two reasons: the Videos tab then shows the shop's own name and photo instead of one
            // editor's personal profile, and - just as important - syncPostToFirestore and
            // deletePostFromFirestore both already special-case isPagePost for exactly this (see
            // their own comments: a page post is authorized by the team check, never by comparing
            // authorId to whoever is currently calling). Leaving isPagePost false, as before, made
            // every one of those checks reject any teammate except whoever first created this post.
            // If the page has not synced to this phone yet, skip this round rather than guess - the
            // next product save (almost immediately, since the page is what's being sold under)
            // tries again.
            val pageId = if (product.isPageShop) product.pageId?.takeIf { it.isNotBlank() } else null
            val page = pageId?.let { pid -> communityDao.getAllPages().firstOrNull()?.firstOrNull { it.id == pid } }
            if (pageId != null && page == null) return
            val post = (if (sameVideo) existing else null)?.copy(content = caption)
                ?: Post(
                    id = postId, authorId = pageId ?: uid,
                    authorName = page?.name ?: user.displayName,
                    authorUsername = if (pageId != null) "page" else user.username,
                    authorAvatar = page?.avatarUrl ?: user.avatarUrl,
                    content = caption, mediaUrlsJson = url, mediaType = "VIDEO",
                    timestamp = com.example.util.ServerClock.now(), category = "marketplace",
                    tags = listOf("#" + product.category.lowercase().replace(Regex("[^a-z0-9]"), "")).filter { it.length > 1 },
                    productId = product.id,
                    isPagePost = pageId != null, pageId = pageId, pageName = page?.name
                )
            postDao.insertPost(post)
            firestoreSyncHelper.syncPostToFirestore(post, uid)
        } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
    }

    suspend fun updateProduct(product: Product): Boolean {
        val currentUserId = getCurrentUserId()
        val existing = productDao.getProductSnapshot(product.id) ?: return false
        // Whoever's uid the listing's sellerId already resolves to (the page's owner, for a Page
        // listing - see addProduct above) may edit it, OR any CURRENT owner/admin of that page -
        // matching firestore.rules' /products update rule exactly (resource.data.sellerId ==
        // request.auth.uid || isPageOwnerOrAdmin(pageId)), instead of only the literal sellerId
        // match this used to require, which silently blocked every admin from ever editing a page
        // listing they didn't personally create.
        val pageId = existing.pageId
        val runsPage = !pageId.isNullOrBlank() && com.example.data.pages.PageService.canManageBusiness(com.example.data.pages.PageService.roleOf(pageId, currentUserId))
        val allowed = OwnershipUtils.isStrictOwner(currentUserId, existing.sellerId) || runsPage
        if (!allowed) {
            lastActionError = "You do not have permission to edit this listing."
            return false
        }
        // Who this listing belongs to (sellerId, and whether/which Page it's under) is fixed at
        // creation and can never move via edit, no matter what the caller sends - pinned here at
        // the data layer, not just left to the "Sell as" UI's own good behaviour, so a listing can
        // never end up displaying as one Page's shop while actually owned by someone else (the bug
        // the AddEditProductDialog/ProductUploadDialog fix closed at the UI layer).
        val safeProduct = product.copy(sellerId = existing.sellerId, isPageShop = existing.isPageShop, pageId = existing.pageId)
        // Server copy first: if Firestore refuses, the seller must NOT see the change locally
        // while everyone else still sees the old listing. See addProduct() above for why the
        // real Result (not a collapsed Boolean) is kept - the same "every failure looks like a
        // network problem" trap applied here too.
        val syncResult = try {
            // (an admin of the Page was allowed just above, and then refused inside this call - it compared
            // the caller with sellerId alone, which on a Page's listing is the owner. See ListingRules.mayWrite.)
            saveListing(safeProduct) ?: Result.failure(IllegalStateException(LISTING_SERVER_UNREACHABLE))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
        if (syncResult.isFailure) {
            lastActionError = com.example.util.friendlyError(syncResult.exceptionOrNull(), "Please check your connection and try again.")
            return false
        }
        productDao.updateProduct(safeProduct)
        syncProductVideoPost(safeProduct, currentUserId)
        return true
    }

    suspend fun deleteProduct(productId: String): Boolean {
        val currentUserId = getCurrentUserId()
        val product = productDao.getProductSnapshot(productId) ?: return false
        // Same owner-or-page-admin allowance as updateProduct above (matches firestore.rules'
        // /products delete rule, which also accepts isPageOwnerOrAdmin).
        val pageId = product.pageId
        val runsPage = !pageId.isNullOrBlank() && com.example.data.pages.PageService.canManageBusiness(com.example.data.pages.PageService.roleOf(pageId, currentUserId))
        val allowed = OwnershipUtils.isStrictOwner(currentUserId, product.sellerId) || runsPage
        if (!allowed) return false
        if (orderDao.getActiveOrdersCountForProduct(productId) > 0) return false
        // Through the server (firestore.rules lets no phone delete a listing): it makes the same
        // checks, and also removes the listing's reviews, the wish-lists holding it and its photos
        // in our storage. Server first: the listing must NOT disappear from this device while it
        // stays live for everyone else.
        val r = try {
            callRenderBackend("/api/products/${java.net.URLEncoder.encode(productId, "UTF-8")}/delete", method = "POST", bodyJson = JSONObject())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
        if (r.isFailure) {
            lastActionError = com.example.util.friendlyError(r.exceptionOrNull(), "Could not delete this listing. Check your internet and try again.")
            return false
        }
        productDao.deleteProduct(productId)
        if (product.videoUrl.isNotBlank()) try { deletePost(productVideoPostId(productId)) } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        return true
    }

    // --- Orders & Escrow Order Flow ---
    @OptIn(ExperimentalCoroutinesApi::class)
    val buyerOrders: Flow<List<Order>> = currentUser.flatMapLatest { user ->
        val uid = OwnershipUtils.resolveCurrentUid(user).ifBlank { user?.id.orEmpty() }
        if (uid.isNotBlank()) orderDao.getOrdersForBuyer(uid).safeFlow() else kotlinx.coroutines.flow.flowOf(emptyList())
    }
    @OptIn(ExperimentalCoroutinesApi::class)
    val sellerOrders: Flow<List<Order>> = currentUser.flatMapLatest { user ->
        val uid = OwnershipUtils.resolveCurrentUid(user).ifBlank { user?.id.orEmpty() }
        if (uid.isNotBlank()) orderDao.getOrdersForSeller(uid).safeFlow() else kotlinx.coroutines.flow.flowOf(emptyList())
    }

    /** A single Page's own orders - unlike sellerOrders above (keyed to whoever is signed in),
     *  this is keyed to the Page itself, so it reads the same for the owner and for an admin
     *  "acting as" that Page. Needs syncOrdersFromFirestore(pageId = ...) to have run at least
     *  once, since an admin's own buyer/sellerId queries never pull these particular rows down. */
    fun pageOrders(pageId: String): Flow<List<Order>> = orderDao.getOrdersForPage(pageId).safeFlow()

    fun getOrderById(id: String): Flow<Order?> = orderDao.getOrderById(id).safeFlow()

    private suspend fun restoreStockForOrder(productId: String, quantity: Int) {
        withContext(kotlinx.coroutines.NonCancellable) {
            stockMutex.withLock {
                try {
                    val latest = productDao.getProductSnapshot(productId) ?: return@withLock
                    productDao.updateProduct(
                        latest.copy(
                            stock = latest.stock + quantity,
                            soldCount = (latest.soldCount - quantity).coerceAtLeast(0)
                        )
                    )
                } catch (e: Throwable) {
                    android.util.Log.w("SalogRepository", "Failed to restore stock: ${e.message}")
                }
            }
        }
    }

    /**
     * Seller marks an order shipped -> calls Render Server API (POST /api/orders/:id/ship).
     * A plain order: trackingNumber/carrier are the seller's own typed values, sent as-is - the
     * server repeats the same non-blank check (defense in depth, not the real enforcement).
     * A GIG Logistics order (order.shipViaGigLogistics): trackingNumber/carrier are ignored and sent
     * as nothing at all - the server books a REAL shipment with GIGL itself and chooses the real
     * waybill/carrier (see gigl.js's giglCaptureShipment and /ship's own comment in index.js). Callers
     * (OrderCenterScreen.kt, OrderTransactionDetailModal.kt) are expected to check
     * order.shipViaGigLogistics themselves first and skip asking the seller to type anything in that case.
     */
    suspend fun sellerShipOrder(order: Order, trackingNumber: String, carrier: String = "Courier"): Boolean {
        val uid = getCurrentUserId().ifBlank { getActiveUser().id }
        val latest = orderDao.getOrderSnapshot(order.id) ?: order
        // Same owner-or-admin-of-the-Page check as acceptOrderWithReview - /ship enforces this for
        // real now (unlike before Task D, when a direct Firestore write was the only enforcement);
        // this just fails fast with a clean `false` instead of a network round-trip the server
        // would reject anyway.
        val authorized = OwnershipUtils.isStrictOwner(uid, latest.sellerId) ||
            (latest.isPageShop && latest.pageId?.let { com.example.data.pages.PageService.roleOf(it, uid) } == "ADMIN")
        if (!authorized) {
            lastActionError = "Only the seller of this order can mark it as shipped."
            return false
        }

        val payload = JSONObject()
        if (!latest.shipViaGigLogistics) {
            val tracking = trackingNumber.trim()
            val carrierClean = carrier.trim().take(64)
            // Both call sites already disable their submit button/toast-reject on a blank field for
            // a non-GIGL order, so this never fires through the real UI today - but this is still the
            // last line of defense before the network call, and should not rely solely on callers.
            if (tracking.isBlank() || tracking.length > 64 || carrierClean.isBlank()) {
                lastActionError = "Please enter a tracking number and carrier."
                return false
            }
            payload.put("trackingNumber", tracking)
            payload.put("carrier", carrierClean)
        }
        // Else: a GIGL order sends neither field - see this function's own doc comment above.

        val result = callRenderBackend("/api/orders/${order.id}/ship", method = "POST", bodyJson = payload)
        // Always resync regardless of apparent success/failure: a slow real GIGL booking can succeed
        // server-side even after the client sees a timeout (see /ship's own SHIPPING-claim comment
        // in index.js), and the next read must show the real state, not a guess.
        syncOrdersFromFirestore(uid)
        if (result.isFailure) {
            android.util.Log.w("SalogRepository", "sellerShipOrder failed: ${result.exceptionOrNull()?.message}")
            lastActionError = com.example.util.friendlyError(result.exceptionOrNull(), "Could not mark the order as shipped. Please try again.")
            return false
        }

        // The server always echoes back the real trackingNumber/carrier it saved (its own typed
        // value for a plain order, the real GIGL waybill/"GIG Logistics" for a GIGL one) - read
        // those back rather than assuming the locally-typed args describe what actually happened.
        val resp = result.getOrNull()
        val realTracking = resp?.optString("trackingNumber").orEmpty().ifBlank { trackingNumber.trim() }
        val realCarrier = resp?.optString("carrier").orEmpty().ifBlank { carrier.trim() }

        ioScope.launch { callRenderBackend("/api/orders/${order.id}/notify-status", "POST", JSONObject()) }   // push to the buyer
        ioScope.launch {
            OrderRealtimeManager.processOrderStatusChange(
                context = context,
                event = OrderNotificationEvent(
                    orderId = latest.id,
                    orderNumber = latest.orderNumber,
                    productTitle = latest.productTitle,
                    status = OrderStatus.SHIPPED,
                    escrowStatus = latest.escrowStatus,
                    trackingNumber = realTracking,
                    carrier = realCarrier,
                    title = "Order Shipped",
                    message = "Your order #${latest.orderNumber} has shipped via $realCarrier ($realTracking)."
                ),
                showSystemNotification = false   // the seller did this themselves; the BUYER is notified by the server
            )
        }
        return true
    }

    /**
     * Live GIG Logistics tracking for a GIGL-shipped order (GET /api/orders/:id/track) - either
     * the buyer or the seller (or a Page admin) may call this, same authorization the server
     * itself re-checks. Deliberately on-demand only (see /track's own comment in index.js, no
     * background polling, no cache) - call again whenever a fresh read is wanted, there is
     * nothing here to subscribe to.
     */
    suspend fun getGiglTracking(order: Order): Result<com.example.data.model.GiglTrackingInfo> =
        callRenderBackend("/api/orders/${order.id}/track", method = "GET").mapCatching { j ->
            val a = j.optJSONArray("scans") ?: org.json.JSONArray()
            val scans = (0 until a.length()).map { i ->
                val s = a.getJSONObject(i)
                com.example.data.model.GiglTrackingScan(
                    label = s.optString("label").ifBlank { "Status unavailable" },
                    dateTimeMs = if (s.isNull("dateTimeMs")) null else s.optLong("dateTimeMs")
                )
            }
            com.example.data.model.GiglTrackingInfo(
                waybill = j.optString("waybill"),
                currentStatus = j.optString("currentStatus").ifBlank { "No tracking updates yet." },
                scans = scans
            )
        }

    /**
     * Deprecated: "delivered" is no longer written from the device. The buyer confirms delivery
     * through the escrow server (buyerConfirmDelivery), which is the only place that moves money.
     * Pushing a whole order document from the client is rejected by the security rules.
     */
    @Suppress("UNUSED_PARAMETER")
    suspend fun markOrderDelivered(order: Order) {
        android.util.Log.i("SalogRepository", "markOrderDelivered ignored: server controls order state")
    }

    /**
     * Buyer confirms delivery -> calls Render Server API
     * The server releases Escrow atomically to vendor wallet via Firebase Admin SDK.
     */
    suspend fun buyerConfirmDelivery(order: Order, onProgress: (String) -> Unit = {}): Boolean {
        val currentUserId = getCurrentUserId().ifBlank { getActiveUser().id }
        if (!OwnershipUtils.isStrictOwner(currentUserId, order.buyerId)) return false

        onProgress("Connecting to Salog Buyer Protection...")

        val result = callRenderBackend("/api/orders/${order.id}/confirm-delivery", method = "POST")
        if (result.isFailure) {
            android.util.Log.e("SalogRepository", "Confirm delivery error: ${result.exceptionOrNull()?.message}")
            return false
        }

        // Server is the source of truth: pull the real order state instead of guessing it locally.
        syncOrdersFromFirestore(currentUserId)
        return true
    }

    /**
     * Raise order dispute -> calls Render Server API
     * Escrow is frozen server-side and an audit dispute document is created.
     */
    suspend fun raiseOrderDispute(order: Order, reason: String, evidenceText: String = "", evidenceUrls: List<String> = emptyList(), onProgress: (String) -> Unit = {}): Boolean {
        val currentUserId = getCurrentUserId().ifBlank { getActiveUser().id }
        if (!OwnershipUtils.isStrictOwner(currentUserId, order.buyerId)) return false

        onProgress("Holding the payment securely...")

        val payload = JSONObject().apply {
            put("reason", reason.trim())
            if (evidenceText.isNotBlank()) put("evidenceText", evidenceText.trim())
            put("evidenceUrls", org.json.JSONArray(evidenceUrls.take(3)))
        }

        val result = callRenderBackend("/api/orders/${order.id}/dispute", method = "POST", bodyJson = payload)
        if (result.isFailure) {
            android.util.Log.e("SalogRepository", "Raise dispute error: ${result.exceptionOrNull()?.message}")
            return false
        }

        syncOrdersFromFirestore(currentUserId)
        return true
    }

    suspend fun raiseEscrowDispute(order: Order, reason: String, photoUrls: List<String> = emptyList(), onProgress: (String) -> Unit): Boolean {
        return raiseOrderDispute(order, reason, evidenceUrls = photoUrls, onProgress = onProgress)
    }

    // ---------------- Customer support ----------------
    suspend fun createSupportTicket(topic: String, text: String, orderId: String, photoUrls: List<String>): Result<String> {
        val payload = JSONObject().apply {
            put("topic", topic); put("text", text.trim()); put("orderId", orderId)
            put("evidenceUrls", org.json.JSONArray(photoUrls.take(3)))
        }
        return callRenderBackend("/api/support/tickets", method = "POST", bodyJson = payload).mapCatching { it.getString("id") }
    }

    suspend fun listSupportTickets(): Result<List<com.example.data.model.SupportTicket>> =
        callRenderBackend("/api/support/tickets", method = "GET").mapCatching { j ->
            val a = j.optJSONArray("tickets") ?: org.json.JSONArray()
            (0 until a.length()).map { parseSupportTicket(a.getJSONObject(it)) }
        }

    suspend fun fetchSupportThread(id: String): Result<com.example.data.model.SupportThread> =
        callRenderBackend("/api/support/tickets/$id", method = "GET").mapCatching { j ->
            val arr = j.optJSONArray("messages") ?: org.json.JSONArray()
            val msgs = (0 until arr.length()).map { i ->
                val m = arr.getJSONObject(i)
                val u = m.optJSONArray("urls") ?: org.json.JSONArray()
                com.example.data.model.DisputeMessage(m.optString("id"), m.optString("role"), m.optString("text"), (0 until u.length()).map { u.getString(it) }, m.optLong("at"))
            }
            com.example.data.model.SupportThread(parseSupportTicket(j.getJSONObject("ticket")), msgs)
        }

    suspend fun sendSupportMessage(id: String, text: String, photoUrls: List<String>): Boolean {
        val payload = JSONObject().apply {
            put("text", text.trim()); put("evidenceUrls", org.json.JSONArray(photoUrls.take(3)))
        }
        return callRenderBackend("/api/support/tickets/$id/message", method = "POST", bodyJson = payload).isSuccess
    }

    private fun parseSupportTicket(o: JSONObject) = com.example.data.model.SupportTicket(
        id = o.optString("id"), topic = o.optString("topic"), status = o.optString("status"),
        lastMessageText = o.optString("lastMessageText"), lastMessageAt = o.optLong("lastMessageAt"),
        lastMessageRole = o.optString("lastMessageRole"), createdAt = o.optLong("createdAt")
    )

    /** Reads the dispute thread (complaint, status, messages) through the server. */
    suspend fun fetchDisputeThread(order: Order): Result<com.example.data.model.DisputeThread> {
        val r = callRenderBackend("/api/orders/${order.id}/dispute", method = "GET")
        return r.mapCatching { j ->
            val arr = j.optJSONArray("messages") ?: org.json.JSONArray()
            val msgs = (0 until arr.length()).map { i ->
                val m = arr.getJSONObject(i)
                val u = m.optJSONArray("urls") ?: org.json.JSONArray()
                com.example.data.model.DisputeMessage(
                    id = m.optString("id"), role = m.optString("role"), text = m.optString("text"),
                    urls = (0 until u.length()).map { u.getString(it) }, at = m.optLong("at")
                )
            }
            val ev = j.optJSONArray("evidenceUrls") ?: org.json.JSONArray()
            com.example.data.model.DisputeThread(
                status = j.optString("status"), reason = j.optString("reason"),
                evidenceUrls = (0 until ev.length()).map { ev.getString(it) },
                resolutionNote = j.optString("resolutionNote"), messages = msgs
            )
        }
    }

    /** Dispute chat: the buyer or the seller writes to the thread that Salog support also reads. */
    suspend fun sendDisputeMessage(order: Order, text: String, photoUrls: List<String>): Boolean {
        val uid = getCurrentUserId().ifBlank { getActiveUser().id }
        // Same owner-or-page-admin allowance as acceptOrderWithReview below - without it, a Page's
        // admin (not its literal owner) could never reply in a dispute over the Page's own order,
        // even once the server route accepts them too.
        val authorized = OwnershipUtils.isStrictOwner(uid, order.sellerId) || OwnershipUtils.isStrictOwner(uid, order.buyerId) ||
            (order.isPageShop && order.pageId?.let { com.example.data.pages.PageService.roleOf(it, uid) } == "ADMIN")
        if (!authorized) {
            lastActionError = "You do not have permission to reply to this dispute."
            return false
        }
        val payload = JSONObject().apply {
            put("text", text.trim())
            put("evidenceUrls", org.json.JSONArray(photoUrls.take(3)))
        }
        val result = callRenderBackend("/api/orders/${order.id}/dispute/message", method = "POST", bodyJson = payload)
        if (result.isFailure) {
            val serverMsg = result.exceptionOrNull()?.message
            android.util.Log.e("SalogRepository", "Dispute message error: $serverMsg")
            // callRenderBackend reads the server's {error,message} JSON body into the exception's
            // message rather than collapsing every non-2xx response into one generic error, and
            // "forbidden" specifically is what the /dispute/message route throws for a genuine
            // permission problem (not this order's buyer/seller/page-admin) - as opposed to a real
            // network/connection failure. Only that specific, cleanly-detectable case gets a
            // distinct message; anything else leaves lastActionError blank so the UI's existing
            // "check your connection" wording is unchanged.
            lastActionError = if (serverMsg == "forbidden") "You do not have permission to reply to this dispute." else ""
            return false
        }
        return true
    }

    suspend fun sellerAcceptOrder(order: Order): Boolean {
        val uid = getCurrentUserId().ifBlank { getActiveUser().id }
        val latest = orderDao.getOrderSnapshot(order.id) ?: order
        // Same owner-or-page-admin allowance as acceptOrderWithReview below - this single-item path
        // used to check isStrictOwner only, so a Page's admin (not its literal owner) saw a working
        // Accept button in Order Center that always failed right here, before ever reaching the
        // server (which, via firestore.rules' /orders update rule, already allows this for an admin).
        val authorized = OwnershipUtils.isStrictOwner(uid, latest.sellerId) ||
            (latest.isPageShop && latest.pageId?.let { com.example.data.pages.PageService.roleOf(it, uid) } == "ADMIN")
        if (!authorized) {
            lastActionError = "Only the seller of this order can accept it."
            return false
        }

        val now = System.currentTimeMillis()
        val ok = try {
            withContext(Dispatchers.IO) {
                awaitOrTimeout(
                    FirebaseFirestore.getInstance().collection("orders").document(order.id).update(
                        mapOf(
                            "status" to OrderStatus.ACCEPTED,
                            "acceptedAt" to now,
                            "updatedAt" to now
                        )
                    )
                )
            }
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "sellerAcceptOrder failed: ${e.message}")
            lastActionError = com.example.util.friendlyError(e, "Please try again.")
            false
        }
        if (!ok) return false
        orderDao.updateOrder(latest.copy(status = OrderStatus.ACCEPTED, acceptedAt = now, updatedAt = now))
        ioScope.launch { callRenderBackend("/api/orders/${order.id}/notify-status", "POST", JSONObject()) }   // push to the buyer
        return true
    }

    /**
     * Cancel order -> calls Render Server API
     * Triggers Paystack refund and inventory restoration.
     */
    suspend fun cancelOrder(order: Order, isInitiatedBySeller: Boolean = false, onProgress: (String) -> Unit = {}): Boolean = withContext(Dispatchers.IO) {
        val currentUserId = getCurrentUserId().ifBlank { getActiveUser().id }
        // Same owner-or-page-admin allowance as acceptOrderWithReview below - the server's own
        // cancelOrder() already accepts a Page's admin (see functions/index.js), so this
        // client-side pre-check must not reject them first.
        val isParty = OwnershipUtils.isStrictOwner(currentUserId, order.buyerId) || OwnershipUtils.isStrictOwner(currentUserId, order.sellerId) ||
            (order.isPageShop && order.pageId?.let { com.example.data.pages.PageService.roleOf(it, currentUserId) } == "ADMIN")
        if (!isParty) return@withContext false

        onProgress("Processing order cancellation & refund...")

        val result = callRenderBackend("/api/orders/${order.id}/cancel", method = "POST")
        if (result.isFailure) {
            android.util.Log.e("SalogRepository", "Cancel order error: ${result.exceptionOrNull()?.message}")
            return@withContext false
        }

        // The server already restored stock and started the Paystack refund; it reports the real
        // escrow state (REFUNDED or REFUND_PENDING). Pull it instead of assuming "REFUNDED".
        syncOrdersFromFirestore(currentUserId)
        true
    }

    /**
     * Accept a multi-item (shopping-cart) order on the Render server, after the seller has reviewed
     * every item in it. Pass the productIds of any item the seller can no longer provide: that item's
     * share of the payment is refunded to the buyer at once and its stock restored, and the order is
     * accepted with whatever remains. If every item is removed, the whole order is cancelled and refunded.
     * A plain single-item order has nothing to review, so it keeps using sellerAcceptOrder() directly.
     */
    suspend fun acceptOrderWithReview(order: Order, removeProductIds: List<String> = emptyList()): Boolean = withContext(Dispatchers.IO) {
        val currentUserId = getCurrentUserId().ifBlank { getActiveUser().id }
        // The literal seller (order.sellerId is always the Page's owner for a Page order - see
        // firestore.rules' /products create rule) OR an admin of that Page, who can now run
        // Sell/Orders for it too (canManagePageBusiness in MainApp.kt). Without this second
        // branch an admin would see the Accept button in Order Center but it would always fail
        // right here, before even reaching the server.
        val authorized = OwnershipUtils.isStrictOwner(currentUserId, order.sellerId) ||
            (order.isPageShop && order.pageId?.let { com.example.data.pages.PageService.roleOf(it, currentUserId) } == "ADMIN")
        if (!authorized) {
            lastActionError = "Only the seller of this order can accept it."
            return@withContext false
        }
        val payload = JSONObject().apply { put("removeProductIds", org.json.JSONArray(removeProductIds)) }
        val result = callRenderBackend("/api/orders/${order.id}/accept", method = "POST", bodyJson = payload)
        // Always pull the real state after trying, whether this call reports success or failure: the server
        // may have already applied the change (a slow reply, a retry) and the screen must never be left
        // showing a stale status just because this particular response looked like a failure.
        syncOrdersFromFirestore(currentUserId)
        if (result.isFailure) {
            android.util.Log.e("SalogRepository", "Accept-with-review error: ${result.exceptionOrNull()?.message}")
            lastActionError = com.example.util.friendlyError(result.exceptionOrNull(), "Please try again.")
            return@withContext false
        }
        true
    }

    /** GIG Logistics' Nigeria branch list (normalized server-side - see functions/gigl.js
     *  normalizeStation), for the seller's "pick your pickup station" setting and, once it lands,
     *  the buyer's delivery-station picker at checkout. Any signed-in user may call this - nothing
     *  in GIGL's own branch list is sensitive. */
    suspend fun getGiglStations(): Result<List<GiglStation>> {
        val j = callRenderBackend("/api/gigl/stations", method = "GET").getOrElse { return Result.failure(it) }
        val arr = j.optJSONArray("stations") ?: return Result.success(emptyList())
        val out = ArrayList<GiglStation>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optString("id"); val name = o.optString("name")
            if (id.isBlank() || name.isBlank()) continue
            // org.json's optString() turns a JSON null into the literal text "null" (it calls
            // toString() on the JSONObject.NULL sentinel) - isNull() is the correct check, since a
            // station the server couldn't match a state for must become "" here, not a fake "null" state.
            val stateNm = if (o.isNull("stateName")) "" else o.optString("stateName")
            out.add(GiglStation(id = id, name = name, stateName = stateNm))
        }
        return Result.success(out)
    }

    /** GIG Logistics' own catalog of standard box/package sizes (functions/gigl.js
     *  giglGetPackageTypes), for the seller's optional "pick a standard box size" alternative to
     *  typing a plain weight when listing a GIGL-enabled product (see Product.giglBoxLengthCm
     *  etc. and GiglPackageTypePickerDialog). Any signed-in user may call this - nothing in it is
     *  sensitive, same as getGiglStations() above. */
    suspend fun getGiglPackageTypes(): Result<List<GiglPackageType>> {
        val j = callRenderBackend("/api/gigl/package-types", method = "GET").getOrElse { return Result.failure(it) }
        val arr = j.optJSONArray("types") ?: return Result.success(emptyList())
        val out = ArrayList<GiglPackageType>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val description = o.optString("description")
            val lengthCm = o.optDouble("lengthCm", 0.0)
            val heightCm = o.optDouble("heightCm", 0.0)
            val widthCm = o.optDouble("widthCm", 0.0)
            val weightKg = o.optDouble("weightKg", 0.0)
            if (description.isBlank() || lengthCm <= 0.0 || heightCm <= 0.0 || widthCm <= 0.0) continue
            out.add(GiglPackageType(description, lengthCm, heightCm, widthCm, weightKg.takeIf { it > 0.0 } ?: 1.0))
        }
        return Result.success(out)
    }

    /** Live, non-binding GIGL delivery price for ONE product, fetched right after the buyer picks
     *  their delivery branch so they see the real cost before paying - NOT a binding quote: the
     *  server computes the authoritative price again at /api/orders/initialize, and its own
     *  "price has changed" check is still the final word if GIGL's live price moved in between.
     *  Only call this when product.shipViaGigLogistics is true. */
    suspend fun quoteGiglDelivery(
        productId: String,
        quantity: Int,
        buyerGiglStationId: String,
        buyerGiglStationName: String,
        buyerGiglStateName: String,
        // "" (default) = today's only mode, a branch; "HOME" = deliver to buyerHomeAddress instead
        // (see quoteGiglDelivery's own comment in functions/index.js) - buyerHomeAddress is simply
        // the buyer's already-chosen DeliveryAddress.toFormattedString(), never a new address UI.
        buyerGiglPickupMode: String = "",
        buyerHomeAddress: String = ""
    ): Result<Double> {
        val body = JSONObject()
            .put("productId", productId).put("quantity", quantity)
            .put("buyerGiglStationId", buyerGiglStationId)
            .put("buyerGiglStationName", buyerGiglStationName)
            .put("buyerGiglStateName", buyerGiglStateName)
        if (buyerGiglPickupMode.isNotBlank()) body.put("buyerGiglPickupMode", buyerGiglPickupMode)
        if (buyerHomeAddress.isNotBlank()) body.put("deliveryAddress", buyerHomeAddress)
        return callRenderBackend("/api/gigl/quote", "POST", body).mapCatching { it.getDouble("deliveryFeeNgn") }
    }

    /** Same as [quoteGiglDelivery] above but for a whole cart - one combined price for the whole
     *  parcel, matching how /api/orders/cart-initialize prices it for real (see that route's own
     *  comment: everything in one cart ships together in one GIGL shipment). */
    suspend fun quoteGiglCartDelivery(
        items: List<Triple<String, Int, String>>,
        buyerGiglStationId: String,
        buyerGiglStationName: String,
        buyerGiglStateName: String,
        buyerGiglPickupMode: String = "",
        buyerHomeAddress: String = ""
    ): Result<Double> {
        val arr = org.json.JSONArray()
        items.forEach { (productId, qty, _) -> arr.put(JSONObject().put("productId", productId).put("quantity", qty)) }
        val body = JSONObject()
            .put("items", arr)
            .put("buyerGiglStationId", buyerGiglStationId)
            .put("buyerGiglStationName", buyerGiglStationName)
            .put("buyerGiglStateName", buyerGiglStateName)
        if (buyerGiglPickupMode.isNotBlank()) body.put("buyerGiglPickupMode", buyerGiglPickupMode)
        if (buyerHomeAddress.isNotBlank()) body.put("deliveryAddress", buyerHomeAddress)
        return callRenderBackend("/api/gigl/cart-quote", "POST", body).mapCatching { it.getDouble("deliveryFeeNgn") }
    }

    /** Verifies a Nigerian bank account on the escrow server (Paystack) and returns the real account holder name. */
    suspend fun resolveBankAccount(accountNumber: String, bankCode: String): Result<String> {
        val acc = accountNumber.trim()
        val code = bankCode.trim()
        if (!Regex("^\\d{10}$").matches(acc) || !Regex("^\\d{3,6}$").matches(code)) {
            return Result.failure(IllegalArgumentException("Invalid account number or bank"))
        }
        return callRenderBackend("/api/banks/resolve?account_number=$acc&bank_code=$code", method = "GET")
            .mapCatching { it.getString("accountName") }
    }

    suspend fun requestVendorPayout(sellerId: String, sellerName: String, amountNgn: Double, bankName: String, accountNumber: String, accountName: String, bankCode: String = ""): Result<PayoutRequest> = withContext(Dispatchers.IO) {
        val currentUserId = getCurrentUserId().ifBlank { getActiveUser().id }
        if (!OwnershipUtils.isStrictOwner(currentUserId, sellerId)) return@withContext Result.failure(SecurityException("Permission denied"))
        if (amountNgn.isNaN() || amountNgn.isInfinite() || amountNgn <= 0.0) return@withContext Result.failure(IllegalArgumentException("Invalid amount"))
        if (bankName.isBlank() || accountNumber.isBlank() || accountName.isBlank()) return@withContext Result.failure(IllegalArgumentException("Required fields missing"))
        if (!Regex("^\\d{10}$").matches(accountNumber.trim())) return@withContext Result.failure(IllegalArgumentException("Account number must be 10 digits"))
        // Never guess the bank: a wrong code can resolve the SAME number to a stranger's account.
        if (!Regex("^\\d{3,6}$").matches(bankCode.trim())) return@withContext Result.failure(IllegalArgumentException("Please select your bank from the list"))

        val payload = JSONObject().apply {
            put("sellerId", sellerId)
            put("amountNgn", amountNgn)
            put("bankName", bankName)
            put("accountNumber", accountNumber.trim())
            put("accountName", accountName)
            put("bankCode", bankCode.trim())
        }

        val result = callRenderBackend("/api/payouts/instant-transfer", method = "POST", bodyJson = payload)
        if (result.isSuccess) {
            val json = result.getOrThrow()
            val payoutId = json.optString("payoutId", "PAYOUT-${System.currentTimeMillis()}")
            val payoutRequest = PayoutRequest(
                id = payoutId,
                sellerId = sellerId,
                sellerName = sellerName,
                amountNgn = amountNgn,
                bankName = bankName,
                accountNumber = accountNumber,
                accountName = accountName,
                status = "PROCESSING",
                requestedAt = System.currentTimeMillis()
            )
            Result.success(payoutRequest)
        } else {
            Result.failure(result.exceptionOrNull() ?: Exception("Transfer request failed"))
        }
    }

    /**
     * Admin dispute resolution is performed ONLY by the escrow server, which checks the caller's
     * admin claim, moves the money atomically and updates the order + dispute documents.
     * The client no longer writes disputes/orders/wallets or updates local state on its own.
     */
    suspend fun adminResolveDispute(dispute: Dispute, releaseToSeller: Boolean, adminNote: String): Boolean = withContext(Dispatchers.IO) {
        val payload = JSONObject().apply {
            put("releaseToSeller", releaseToSeller)
            put("note", adminNote.take(1000))
        }
        val result = callRenderBackend("/api/admin/orders/${dispute.orderId}/resolve-dispute", bodyJson = payload)
        if (result.isFailure) {
            android.util.Log.w("SalogRepository", "adminResolveDispute failed: ${result.exceptionOrNull()?.message}")
            return@withContext false
        }
        true
    }

    /**
     * Payouts are paid automatically by the server (Paystack Transfers) and their status is
     * updated by the transfer webhook. A device can never mark a payout as PAID.
     */
    @Suppress("UNUSED_PARAMETER")
    suspend fun adminProcessPayout(payout: PayoutRequest, approve: Boolean, adminNote: String): Boolean = withContext(Dispatchers.IO) {
        android.util.Log.w("SalogRepository", "adminProcessPayout ignored: payout status is server-controlled")
        false
    }

    // --- Vendor Wallet & Admin Live Streams ---
    fun getVendorWallet(sellerId: String): Flow<VendorWallet?> = firestoreFlow {
        if (sellerId.isBlank()) {
            trySend(null)
            close()
            return@firestoreFlow
        }
        val fs = FirebaseFirestore.getInstance()
        val listener = fs.collection("vendor_wallets").document(sellerId)
            .addSnapshotListener { snapshot, error ->
try {
                if (error != null) return@addSnapshotListener
                if (snapshot != null && snapshot.exists()) {
                    trySend(VendorWallet.fromMap(sellerId, snapshot.data ?: emptyMap()))
                } else {
                    trySend(VendorWallet(sellerId = sellerId))
                }
            
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
        awaitClose { listener.remove() }
    }

    fun getPayoutRequestsForSeller(sellerId: String): Flow<List<PayoutRequest>> = firestoreFlow {
        if (sellerId.isBlank()) {
            trySend(emptyList())
            close()
            return@firestoreFlow
        }
        val fs = FirebaseFirestore.getInstance()
        val listener = fs.collection("payout_requests")
            .whereEqualTo("sellerId", sellerId)
            .addSnapshotListener { snapshot, error ->
try {
                if (error != null) return@addSnapshotListener
                val list = snapshot?.documents?.mapNotNull { PayoutRequest.fromMap(it.data ?: emptyMap()) } ?: emptyList()
                trySend(list.sortedByDescending { it.requestedAt })
            
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
        awaitClose { listener.remove() }
    }

    fun getAllDisputes(): Flow<List<Dispute>> = firestoreFlow {
        val fs = FirebaseFirestore.getInstance()
        val listener = fs.collection("disputes")
            .addSnapshotListener { snapshot, error ->
try {
                if (error != null) return@addSnapshotListener
                val list = snapshot?.documents?.mapNotNull { Dispute.fromMap(it.data ?: emptyMap()) } ?: emptyList()
                trySend(list.sortedByDescending { it.createdAt })
            
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
        awaitClose { listener.remove() }
    }

    fun getAllPayoutRequests(): Flow<List<PayoutRequest>> = firestoreFlow {
        val fs = FirebaseFirestore.getInstance()
        val listener = fs.collection("payout_requests")
            .addSnapshotListener { snapshot, error ->
try {
                if (error != null) return@addSnapshotListener
                val list = snapshot?.documents?.mapNotNull { PayoutRequest.fromMap(it.data ?: emptyMap()) } ?: emptyList()
                trySend(list.sortedByDescending { it.requestedAt })
            
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
        awaitClose { listener.remove() }
    }

    // Orders are server-managed: PULL the real state, never push a client copy (rules reject it).
    @Suppress("UNUSED_PARAMETER")
    suspend fun syncOrderWithFirestore(order: Order): Result<Unit> {
        return syncOrdersFromFirestore().map { }
    }

    suspend fun refreshOrdersFromFirestore(): Result<Pair<Int, Int>> {
        return firestoreSyncHelper.pullRemoteUpdates()
    }

    // --- Automatic Order Restoration from Firestore ---
    private val ordersSyncAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    /** When this phone last read ALL of a person's orders (see OrderSync). */
    private val orderSyncPrefs by lazy { context.getSharedPreferences("salog_order_sync", Context.MODE_PRIVATE) }

    /**
     * Downloads my orders. The live order listeners already keep them current, so this is only a safety net:
     * startup calls pass [minIntervalMs] so the same orders are not read again and again, and it no longer re-reads posts.
     */
    suspend fun syncOrdersFromFirestore(uid: String? = null, minIntervalMs: Long = 0L, pageId: String? = null): Result<Int> = withContext(Dispatchers.IO) {
        val targetUid = uid?.takeIf { it.isNotBlank() } ?: getCurrentUserId()
        if (targetUid.isBlank() || targetUid in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) {
            return@withContext Result.success(0)
        }
        val nowMs = System.currentTimeMillis()
        if (minIntervalMs > 0 && nowMs - (ordersSyncAt[targetUid] ?: 0L) < minIntervalMs) return@withContext Result.success(0)
        ordersSyncAt[targetUid] = nowMs
        try {

            val fs = FirebaseFirestore.getInstance()
            // An admin "acting as" a Page is neither the buyer nor the seller on that Page's own
            // orders - the seller on an order is always the real OWNER's uid (money never belongs
            // to a Page - see pageOrders below), so without this third query an admin's phone
            // would never even download the Page's orders to show locally: the two queries above
            // are keyed to the signed-in person, and an admin signed in under their own uid is a
            // stranger to every field on an order that belongs to someone else's Page.
            val targetPageId = pageId?.takeIf { it.isNotBlank() }
            // Weak networks are slow: give each request 25 s, and tell the caller if one of them did
            // not answer. The buyer/seller/page queries don't depend on each other at all, so they
            // are fired off together (coroutineScope + async) instead of one after another - waiting
            // for the whole buyer query to finish before even starting the seller query used to
            // double (or with a Page, triple) how long "my orders" took to show up.
            // Everything, or only the newest and what is unfinished: see OrderSync. Everything is read
            // the first time on this phone and then once a day; it was read every time.
            val fullKey = "full_${targetUid}_${targetPageId.orEmpty()}"
            // ...and whenever this phone holds none of the person's orders (a new sign-in on a phone whose
            // orders were cleared at sign-out: the day has not passed, but there is nothing here).
            val holdsSome = orderDao.getAllOrdersSnapshot().any { it.buyerId == targetUid || it.sellerId == targetUid || (targetPageId != null && it.pageId == targetPageId) }
            val full = !holdsSome || com.example.util.OrderSync.needsFull(orderSyncPrefs.getLong(fullKey, 0L), nowMs)
            // One role's orders. The newest need an index (orders: buyerId / sellerId / pageId,
            // createdAt); if Firestore refuses that query, all of them are read, as before.
            suspend fun ordersWhere(field: String, value: String): com.google.firebase.firestore.QuerySnapshot? = withTimeoutOrNull(25_000L) {
                val all = fs.collection("orders").whereEqualTo(field, value)
                if (full) all.get().await()
                else try {
                    all.orderBy("createdAt", com.google.firebase.firestore.Query.Direction.DESCENDING).limit(com.example.util.OrderSync.RECENT).get().await()
                } catch (e: CancellationException) { throw e } catch (_: Throwable) { all.get().await() }
            }
            val (buyerSnapshot, sellerSnapshot, pageSnapshot) = coroutineScope {
                val buyerDeferred = async { ordersWhere("buyerId", targetUid) }
                val sellerDeferred = async { ordersWhere("sellerId", targetUid) }
                val pageDeferred = if (targetPageId != null) async { ordersWhere("pageId", targetPageId) } else null
                Triple(buyerDeferred.await(), sellerDeferred.await(), pageDeferred?.await())
            }

            val docs = (buyerSnapshot?.documents.orEmpty() + sellerSnapshot?.documents.orEmpty() + pageSnapshot?.documents.orEmpty()).distinctBy { it.id }
            var restoredCount = 0
            for (doc in docs) {
                val data = doc.data ?: continue
                val parsedOrder = parseOrderFromFirestore(doc.id, data)
                if (parsedOrder != null) {
                    orderDao.insertOrder(parsedOrder)
                    restoredCount++
                }
            }
            val timedOut = buyerSnapshot == null || sellerSnapshot == null || (targetPageId != null && pageSnapshot == null)
            if (!full && !timedOut) {
                // Older orders this phone holds that are not finished: each is read by itself, so a
                // change to one of them (shipped, refunded, a dispute decided) is not missed for
                // having fallen out of the newest.
                val mine = orderDao.getAllOrdersSnapshot().filter { it.buyerId == targetUid || it.sellerId == targetUid || (targetPageId != null && it.pageId == targetPageId) }
                val oneByOne = com.example.util.OrderSync.toReadOneByOne(mine.map { it.id to it.escrowStatus }, docs.map { it.id }.toSet())
                for (id in oneByOne) {
                    val doc = try { withTimeoutOrNull(10_000L) { fs.collection("orders").document(id).get().await() } }
                              catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
                    val data = doc?.data ?: continue
                    parseOrderFromFirestore(doc.id, data)?.let { orderDao.insertOrder(it); restoredCount++ }
                }
            }
            if (timedOut) {
                ordersSyncAt.remove(targetUid)   // so the next try is not skipped
                Result.failure(java.io.IOException("Orders request timed out"))
            } else {
                if (full) orderSyncPrefs.edit().putLong(fullKey, nowMs).apply()
                Result.success(restoredCount)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "syncOrdersFromFirestore notice: ${e.message}")
            Result.failure(e)
        }
    }

    private fun parseOrderFromFirestore(docId: String, data: Map<String, Any?>): Order? {
        return try {
            val num = data["orderNumber"]?.toString() ?: docId
            val pId = data["productId"]?.toString().orEmpty()
            val pTitle = data["productTitle"]?.toString().orEmpty()
            val pImg = data["productImage"]?.toString().orEmpty()
            val uPrice = (data["unitPriceNgn"] as? Number)?.toDouble()
                ?: ((data["unitPricePi"] as? Number)?.toDouble() ?: 0.0)
            val qty = (data["quantity"] as? Number)?.toInt() ?: 1
            val delFee = (data["deliveryFeeNgn"] as? Number)?.toDouble() ?: 0.0
            val escFee = (data["escrowFeeNgn"] as? Number)?.toDouble() ?: 0.0
            val tot = (data["totalNgn"] as? Number)?.toDouble() ?: 0.0
            val bId = data["buyerId"]?.toString().orEmpty()
            val bName = data["buyerName"]?.toString().orEmpty()
            val bEmail = data["buyerEmail"]?.toString().orEmpty()
            val bPhone = data["buyerPhone"]?.toString().orEmpty()
            val sId = data["sellerId"]?.toString().orEmpty()
            val sName = data["sellerName"]?.toString().orEmpty()
            val isPage = (data["isPageShop"] as? Boolean) ?: false
            val pageId = data["pageId"]?.toString()
            val pageName = data["pageName"]?.toString()
            val addr = data["deliveryAddress"]?.toString().orEmpty()
            val stat = data["status"]?.toString() ?: OrderStatus.PAID_PENDING_ACCEPTANCE
            val pRef = data["paystackReference"]?.toString().orEmpty()
            val pMethod = data["paymentMethod"]?.toString() ?: "CARD"
            val cAt = (data["createdAt"] as? Number)?.toLong() ?: System.currentTimeMillis()
            val uAt = (data["updatedAt"] as? Number)?.toLong() ?: cAt
            val acceptedAtMs = (data["acceptedAt"] as? Number)?.toLong()
            val shippedAtMs = (data["shippedAt"] as? Number)?.toLong()
            val escStat = data["escrowStatus"]?.toString() ?: EscrowStatus.LOCKED
            val trackNo = data["trackingNumber"]?.toString().orEmpty()
            val carr = data["carrier"]?.toString().orEmpty()
            val dispReason = data["disputeReason"]?.toString()
            val dispTime = (data["disputeTimestamp"] as? Number)?.toLong()
            val itemsJsonStr = data["itemsJson"]?.toString().orEmpty()
            val shipViaGigl = (data["shipViaGigLogistics"] as? Boolean) ?: false
            val sellerGiglMode = data["sellerGiglPickupMode"]?.toString().orEmpty().ifBlank { "BRANCH" }
            val sellerGiglStation = data["sellerGiglStationName"]?.toString().orEmpty()
            val sellerGiglState = data["sellerGiglStateName"]?.toString().orEmpty()

            Order(
                id = docId,
                orderNumber = num,
                productId = pId,
                productTitle = pTitle,
                productImage = pImg,
                unitPriceNgn = uPrice,
                quantity = qty,
                deliveryFeeNgn = delFee,
                escrowFeeNgn = escFee,
                totalNgn = tot,
                buyerId = bId,
                buyerName = bName,
                buyerEmail = bEmail,
                buyerPhone = bPhone,
                sellerId = sId,
                sellerName = sName,
                isPageShop = isPage,
                pageId = pageId,
                pageName = pageName,
                deliveryAddress = addr,
                status = stat,
                paystackReference = pRef,
                paymentMethod = pMethod,
                createdAt = cAt,
                updatedAt = uAt,
                acceptedAt = acceptedAtMs,
                shippedAt = shippedAtMs,
                escrowStatus = escStat,
                trackingNumber = trackNo,
                carrier = carr,
                disputeReason = dispReason,
                disputeTimestamp = dispTime,
                itemsJson = itemsJsonStr,
                shipViaGigLogistics = shipViaGigl,
                sellerGiglPickupMode = sellerGiglMode,
                sellerGiglStationName = sellerGiglStation,
                sellerGiglStateName = sellerGiglState
            )
        } catch (_: Throwable) {
            null
        }
    }

    suspend fun getOrderTimelineFromFirestore(orderId: String): com.example.data.model.FirestoreTimelineResult {
        val localOrder = orderDao.getOrderSnapshot(orderId)
        return firestoreSyncHelper.fetchOrderTimelineDirectlyFromFirestore(orderId, localOrder)
    }

    suspend fun recordOrderTimelineEvent(event: com.example.data.model.OrderTimelineEntry): Result<Unit> {
        return firestoreSyncHelper.recordOrderTimelineEventToFirestore(event)
    }

    // --- Addresses ---
    val allAddresses: Flow<List<DeliveryAddress>> = addressDao.getAllAddresses().safeFlow()
    val defaultAddress: Flow<DeliveryAddress?> = addressDao.getDefaultAddress().safeFlow()

    suspend fun addAddress(address: DeliveryAddress) {
        if (address.isDefault) addressDao.resetDefaultsExcept(address.id)
        addressDao.insertAddress(address)
        // Back the address up under the user's own account so it survives a cleared/reinstalled
        // app - before this, an address lived ONLY in this device's local database, so clearing
        // the app's storage or reinstalling it silently erased every saved address for good.
        try {
            val uid = getCurrentUserId().ifBlank { getActiveUser().id }
            if (uid.isNotBlank()) {
                withTimeoutOrNull(8_000L) {
                    FirebaseFirestore.getInstance().collection("users").document(uid)
                        .collection("private").document("address_${address.id}")
                        .set(
                            mapOf(
                                "id" to address.id,
                                "recipientName" to address.recipientName,
                                "phone" to address.phone,
                                "street" to address.street,
                                "city" to address.city,
                                "state" to address.state,
                                "postalCode" to address.postalCode,
                                "country" to address.country,
                                "isDefault" to address.isDefault
                            )
                        ).await()
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            // Best-effort: the address is already saved locally; the next sync retries the backup.
        }
    }

    suspend fun deleteAddress(id: String) {
        addressDao.deleteAddress(id)
        try {
            val uid = getCurrentUserId().ifBlank { getActiveUser().id }
            if (uid.isNotBlank()) {
                withTimeoutOrNull(8_000L) {
                    FirebaseFirestore.getInstance().collection("users").document(uid)
                        .collection("private").document("address_$id")
                        .delete().await()
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {}
    }

    /**
     * Pulls any addresses backed up under this account back into the local database. Called once
     * per sign-in (see init {} below) so that a cleared/reinstalled app - or a fresh device -
     * recovers the user's saved delivery addresses instead of leaving them to re-type everything.
     */
    suspend fun syncAddressesFromCloud(targetUid: String? = null) = withContext(Dispatchers.IO) {
        val uid = targetUid?.takeIf { it.isNotBlank() } ?: getCurrentUserId().ifBlank { getActiveUser().id }
        if (uid.isBlank()) return@withContext
        try {
            val snap = withTimeoutOrNull(10_000L) {
                FirebaseFirestore.getInstance().collection("users").document(uid)
                    .collection("private").get().await()
            } ?: return@withContext
            for (doc in snap.documents) {
                if (!doc.id.startsWith("address_")) continue
                val data = doc.data ?: continue
                val id = data["id"]?.toString()?.ifBlank { null } ?: continue
                val isDefault = (data["isDefault"] as? Boolean) ?: false
                if (isDefault) addressDao.resetDefaultsExcept(id)
                addressDao.insertAddress(
                    DeliveryAddress(
                        id = id,
                        recipientName = data["recipientName"]?.toString().orEmpty(),
                        phone = data["phone"]?.toString().orEmpty(),
                        street = data["street"]?.toString().orEmpty(),
                        city = data["city"]?.toString().orEmpty(),
                        state = data["state"]?.toString().orEmpty(),
                        postalCode = data["postalCode"]?.toString().orEmpty(),
                        country = data["country"]?.toString()?.ifBlank { null } ?: "Nigeria",
                        isDefault = isDefault
                    )
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {}
    }

    // --- Chat & Messages ---
    val conversations: Flow<List<Conversation>> = chatDao.getConversations().safeFlow()

    fun getDeterministicConversationId(userA: String, userB: String): String =
        com.example.data.model.getDeterministicConversationId(userA, userB)

    fun startListeningToConversations(userId: String? = null) {
        firestoreChatManager.startListeningToConversations(userId)
    }

    /** Finds people to start a chat with or follow: a reliable @username match (see
     *  GET /api/users/search - a username is already stored lowercase everywhere, so the server can
     *  find the exact account no matter how many people have signed up) plus a smaller, best-effort
     *  name/bio match on the side. Used to be a flat fetch-50-users-then-filter-on-the-phone with no
     *  query ever reaching Firestore, which could only "find" someone who happened to be in that same
     *  arbitrary batch of 50 - on any app with more than 50 people, searching for a real person by
     *  name routinely came back empty. */
    suspend fun getRegisteredUsers(query: String = ""): List<User> {
        return try {
            val encoded = java.net.URLEncoder.encode(query, "UTF-8")
            val r = callRenderBackend("/api/users/search?q=$encoded", method = "GET")
            val arr = r.getOrNull()?.optJSONArray("users") ?: return emptyList()
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val id = o.optString("id")
                if (id.isBlank() || id in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) return@mapNotNull null
                User(
                    id = id,
                    displayName = o.optString("displayName").ifBlank { "Salog Member" },
                    username = o.optString("username").ifBlank { "member" },
                    avatarUrl = o.optString("avatarUrl"),
                    bio = o.optString("bio"),
                    coverUrl = o.optString("coverUrl"),
                    isVerified = o.optBoolean("isVerified", false)
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            emptyList()
        }
    }

    /** Finds posts by their text, author, hashtag, category or tag (GET /api/posts/search) - the
     *  destination behind the Home top-bar search icon. Scoped server-side to the newest batch of
     *  posts (the same shared cache the main feeds already use), not the whole history, so a
     *  years-old post nobody has engaged with lately may not surface - a disclosed trade-off that
     *  keeps this fast enough to call as the person types, not a bug. Carries no media (the server
     *  never reads that column for this, on purpose - see the endpoint), so mediaUrlsJson is always
     *  empty here; tapping a result opens the real PostDetailScreen for the full post either way. */
    suspend fun searchPosts(query: String): List<Post> {
        return try {
            val encoded = java.net.URLEncoder.encode(query, "UTF-8")
            val r = callRenderBackend("/api/posts/search?q=$encoded", method = "GET")
            val arr = r.getOrNull()?.optJSONArray("posts") ?: return emptyList()
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val id = o.optString("id")
                val authorId = o.optString("authorId")
                if (id.isBlank() || authorId in OwnershipUtils.INSECURE_PLACEHOLDER_IDS) return@mapNotNull null
                val tagsArr = o.optJSONArray("tags")
                // A post this phone already holds is shown as held: with its photos, and with whether I liked
                // it. The server's copy below has neither (no media, never liked) - and a like made on that
                // bare copy was then SAVED over the held post, taking its photos off this phone.
                val held = try { postDao.getPostById(id).firstOrNull() } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
                held ?: Post(
                    id = id,
                    authorId = authorId,
                    authorName = o.optString("authorName").ifBlank { "Salog Member" },
                    authorUsername = o.optString("authorUsername").ifBlank { "member" },
                    authorAvatar = o.optString("authorAvatar"),
                    content = o.optString("content"),
                    mediaUrlsJson = "",
                    mediaType = o.optString("mediaType").ifBlank { "TEXT" },
                    likesCount = o.optInt("likesCount", 0),
                    commentsCount = o.optInt("commentsCount", 0),
                    timestamp = o.optLong("timestamp", 0L),
                    isPagePost = o.optBoolean("isPagePost", false),
                    pageId = o.optString("pageId").ifBlank { null },
                    category = o.optString("category").ifBlank { "general_community" },
                    tags = if (tagsArr == null) emptyList() else (0 until tagsArr.length()).map { j -> tagsArr.optString(j) }
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            emptyList()
        }
    }

    suspend fun getOrCreateDirectConversation(peerUser: User): Conversation {
        val user = getActiveUser()
        return firestoreChatManager.getOrCreateDirectConversation(currentUser = user, peerUser = peerUser)
    }

    suspend fun insertChatMessageLocally(message: ChatMessage) {
        chatDao.insertMessage(message)
    }

    suspend fun syncConversationMessages(conversationId: String) {
        try {
            chatDao.purgeSyntheticMessages()
            chatDao.purgePreviewMessages()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) { }
        firestoreChatManager.syncConversationMessagesFromFirestore(conversationId)
    }

    fun getMessagesForConversation(convId: String): Flow<List<ChatMessage>> {
        return chatDao.getMessages(convId.trim()).safeFlow()
    }

    suspend fun deleteChatMessage(conversationId: String, message: ChatMessage) {
        firestoreChatManager.deleteMessage(conversationId, message)
        // The message is taken back: its photo, video or recording goes too. Until 28 November 2026 only
        // the message forgot the address - the file itself stayed in storage, open to anyone who had kept
        // the address. (Mine only: the server removes a file from its uploader's own folder and no other.)
        com.example.data.media.ImageUploader.deleteQuietly(this, message.mediaUrl)
    }

    suspend fun markChatRead(conversationId: String, myUid: String) {
        firestoreChatManager.markIncomingRead(conversationId, myUid)
    }

    fun attachChatConversationListener(conversationId: String) {
        firestoreChatManager.attachMessagesListener(conversationId)
    }

    fun detachChatConversationListener() {
        firestoreChatManager.detachMessagesListener()
    }

    /** Fetches one page of a conversation's history older than [beforeTimestamp]. See
     *  FirestoreChatManager.loadOlderMessages for details. Returns how many were found. */
    suspend fun loadOlderChatMessages(conversationId: String, beforeTimestamp: Long): Int {
        return firestoreChatManager.loadOlderMessages(conversationId, beforeTimestamp)
    }

    suspend fun getConversationById(id: String): Conversation? {
        return chatDao.getConversationById(id.trim())
    }

    fun getConversationByIdFlow(id: String): Flow<Conversation?> {
        return chatDao.getConversationByIdFlow(id.trim()).safeFlow()
    }

    /** The Page this phone is currently "acting as" (see ActiveIdentityStore), or null for Personal.
     *  Only returns a page the signed-in person actually still owns or is on the team of - if the
     *  stored id is stale (page deleted, ownership moved on) this quietly resolves to null/Personal
     *  rather than mis-attributing a message to a page they no longer run. */
    suspend fun resolveActivePage(): SalogPage? {
        val pageId = com.example.data.identity.ActiveIdentityStore.activePageId() ?: return null
        val page = communityDao.getAllPages().firstOrNull()?.firstOrNull { it.id == pageId } ?: return null
        val uid = try { getCurrentUserId() } catch (e: CancellationException) { throw e } catch (_: Throwable) { "" }
        if (uid.isBlank()) return null
        val onTeam = page.ownerId == uid || com.example.data.pages.PageService.teamPageIds(uid).contains(page.id)
        return if (onTeam) page else null
    }

    fun setActiveIdentity(pageId: String?) {
        com.example.data.identity.ActiveIdentityStore.setActivePageId(pageId)
    }

    suspend fun sendChatMessage(
        conversationId: String,
        text: String,
        mediaUrl: String = "",
        messageType: String = MessageType.TEXT,
        voiceDurationSec: Int = 0,
        piAmount: Double = 0.0,
        offerPricePi: Double = 0.0,
        originalPricePi: Double = 0.0,
        offerStatus: String = "PENDING",
        relatedOrderId: String = "",
        replyToId: String = "",
        replyToName: String = "",
        replyToText: String = ""
    ): ChatMessage {
        val sender = getActiveUser()
        val sent = firestoreChatManager.sendMessage(
            conversationId = conversationId,
            sender = sender,
            text = text,
            mediaUrl = mediaUrl,
            messageType = messageType,
            voiceDurationSec = voiceDurationSec,
            piAmount = piAmount,
            offerPricePi = offerPricePi,
            originalPricePi = originalPricePi,
            offerStatus = offerStatus,
            relatedOrderId = relatedOrderId,
            replyToId = replyToId,
            replyToName = replyToName,
            replyToText = replyToText,
            asPage = resolveActivePage()
        )
        com.example.services.ChatPush.notify(conversationId)
        return sent
    }

    suspend fun sendPriceOffer(conversationId: String, offerPricePi: Double, originalPricePi: Double, note: String = ""): ChatMessage {
        val buyer = getActiveUser()
        val sent = firestoreChatManager.sendPriceOffer(conversationId = conversationId, buyer = buyer, offerPricePi = offerPricePi, originalPricePi = originalPricePi, note = note, asPage = resolveActivePage())
        com.example.services.ChatPush.notify(conversationId)
        return sent
    }

    suspend fun respondToPriceOffer(conversationId: String, offerMessage: ChatMessage, accept: Boolean): ChatMessage {
        val responder = getActiveUser()
        val sent = firestoreChatManager.respondToOffer(conversationId = conversationId, offerMessage = offerMessage, responder = responder, accept = accept, asPage = resolveActivePage())
        com.example.services.ChatPush.notify(conversationId)
        return sent
    }

    /** Takes back an agreed price (either person can). The server stops applying it, then this phone follows. */
    suspend fun withdrawAgreedPrice(conversationId: String) {
        val r = callRenderBackend("/api/deals/withdraw", bodyJson = JSONObject().put("conversationId", conversationId))
        if (r.isFailure) throw IllegalStateException(r.exceptionOrNull()?.message ?: "Could not cancel the price. Please try again.")
        firestoreChatManager.markAgreementWithdrawnLocally(conversationId)
    }

    suspend fun endDeal(conversationId: String) = firestoreChatManager.endDeal(conversationId)
    suspend fun reopenDeal(conversationId: String) = firestoreChatManager.reopenDeal(conversationId)

    suspend fun startProductInquiry(product: Product, initialOfferPi: Double? = null, initialNote: String? = null): Conversation {
        val user = getActiveUser()
        val conv = firestoreChatManager.startProductInquiry(product = product, buyer = user, initialOfferPi = initialOfferPi, initialNote = initialNote)
        com.example.services.ChatPush.notify(conv.id)   // the seller's phone is alerted about the new inquiry / offer
        return conv
    }

    suspend fun startOrderInquiry(order: Order, initialNote: String = "Inquiry regarding Order #${order.orderNumber}"): Conversation {
        val user = getActiveUser()
        val conv = firestoreChatManager.startOrderInquiry(order = order, currentUser = user, initialNote = initialNote)
        com.example.services.ChatPush.notify(conv.id)
        return conv
    }

    // --- Notifications ---
    val allNotifications: Flow<List<NotificationItem>> = notificationDao.getAllNotifications().safeFlow()

    suspend fun markAllNotificationsAsRead() {
        notificationDao.markAllAsRead()
    }

    suspend fun markNotificationAsRead(id: String) {
        notificationDao.markAsRead(id)
    }

    /** Pulls recent notification history kept on the server (GET /api/notifications/sync) and fills in
     *  only the rows this phone doesn't already have - a reinstall, a cleared app, or a new phone used
     *  to show an empty Notification Center forever, since that list used to live only in this one
     *  local database with no backup anywhere. Never touches a row already here, so it can't clobber
     *  that row's real isRead state (insertNotification below is REPLACE-on-conflict, not a merge). */
    suspend fun syncNotificationHistory() {
        try {
            val result = callRenderBackend("/api/notifications/sync", method = "GET")
            val obj = result.getOrNull() ?: return
            val items = obj.optJSONArray("items") ?: return
            val existingIds = notificationDao.getAllIds().toSet()
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                val id = item.optString("id")
                if (id.isBlank() || id in existingIds) continue
                notificationDao.insertNotification(
                    NotificationItem(
                        id = id,
                        title = item.optString("title"),
                        message = item.optString("body"),
                        type = item.optString("type").ifBlank { NotificationType.COMMENT },
                        relatedId = item.optString("relatedId").ifBlank { null },
                        timestamp = item.optLong("ts", System.currentTimeMillis()),
                        isRead = true // backfilled history, not a live arrival - never show it as "new"
                    )
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            // best-effort: a failed sync just leaves local history as it was
        }
    }

    // --- Community ---
    val allPages: Flow<List<SalogPage>> = communityDao.getAllPages().safeFlow()
    /** Real community groups from Firestore (the same for everybody), shaped like the old list so older screens keep working.
     *  Re-attaches with a new limit whenever the admin changes groups_list_limit (app_settings/home_config) -
     *  same live-reactive pattern as allPosts/_feedLimit just above, not a one-time read. */
    @OptIn(ExperimentalCoroutinesApi::class)
    val allGroups: Flow<List<SalogGroup>> = homeConfig.map { it.groupsListLimit }.distinctUntilChanged()
        .flatMapLatest { limit ->
            // GroupService.groupsFlow now needs myUid up front (see its own doc comment) - it uses it
            // only to resolve each group's isMember(myUid) cheaply, from the viewer's own small
            // reverse index, instead of a memberIds field that no longer lives on the group document
            // at all (see firestore.rules: a private group's roster must not be readable by just
            // anyone - see GroupService.toGroupSummary for the full reasoning).
            val uid = try { getCurrentUserId() } catch (e: CancellationException) { throw e } catch (_: Throwable) { "" }
            com.example.data.groups.GroupService.groupsFlow(limit.toLong(), uid).map { list ->
                list.map { g ->
                    SalogGroup(
                        id = g.id, name = g.name, description = g.description, memberCount = g.membersCount,
                        avatarUrl = g.avatarUrl, coverUrl = g.coverUrl, isJoined = g.isMember(uid), category = g.category
                    )
                }
            }
        }
        .safeFlow()
    val activeLiveStreams: Flow<List<LiveStream>> = communityDao.getActiveLiveStreams().safeFlow()

    private var pagesSyncJob: kotlinx.coroutines.Job? = null

    /** Keeps the pages on this phone equal to the real pages online. Safe to call many times. */
    fun ensurePagesSync() {
        if (pagesSyncJob?.isActive == true) return
        pagesSyncJob = ioScope.launch {
            try {
                var mineLooked = false
                com.example.data.pages.PageService.pagesFlow().collect { list ->
                    val ids = list.map { it.id }
                    if (ids.isEmpty()) communityDao.deleteAllPages() else {
                        val known = communityDao.getAllPages().firstOrNull().orEmpty().associateBy { it.id }
                        communityDao.insertPages(list.map { p -> known[p.id]?.let { p.copy(followersCount = it.followersCount) } ?: p })
                        // (what is kept on purpose stays: see keptPageIds)
                        communityDao.deletePagesNotIn(ids + keptPageIds)
                    }
                    // once per start of this list: my own pages that are not among the newest
                    if (!mineLooked) { mineLooked = true; try { keepMyPages(ids.toSet()) } catch (e: CancellationException) { throw e } catch (_: Throwable) {} }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                android.util.Log.w("SalogRepository", "pages sync: ${e.message}")
            }
        }
    }

    /** Creates a real page. Returns its id, or throws PageException with a plain message. */
    suspend fun createPage(name: String, handle: String, category: String, bio: String, avatarUrl: String = "", coverUrl: String = "", whatsapp: String = "", city: String = "", hours: String = ""): String {
        val uid = getCurrentUserId()
        if (uid.isBlank()) throw com.example.data.pages.PageService.PageException("Please sign in first.")
        val cleanedHandle = com.example.data.pages.PageService.cleanHandle(handle)
        if (name.trim().length < 2) throw com.example.data.pages.PageService.PageException("Write the page name (at least 2 letters).")
        if (!com.example.data.pages.PageService.handleOk(cleanedHandle)) throw com.example.data.pages.PageService.PageException("The handle must be 3 to 30 letters, numbers, dots or underscores, with no spaces.")
        // the server creates the page (it enforces the limit per person, reserved names and a unique handle)
        val r = callRenderBackend("/api/pages/create", "POST", JSONObject()
            .put("name", name.trim()).put("handle", cleanedHandle).put("category", category).put("bio", bio.trim())
            .put("avatarUrl", avatarUrl).put("coverUrl", coverUrl).put("whatsapp", whatsapp).put("city", city).put("hours", hours))
        val id = r.getOrElse { throw com.example.data.pages.PageService.PageException(com.example.util.friendlyError(it, "The page could not be created. Try again.")) }.optString("id")
        ensurePagesSync()
        return id
    }

    private fun pageUrl(pageId: String, tail: String) = "/api/pages/${java.net.URLEncoder.encode(pageId, "UTF-8")}/$tail"

    private fun <T> Result<T>.orPageError(fallback: String): T =
        getOrElse { throw com.example.data.pages.PageService.PageException(com.example.util.friendlyError(it, fallback)) }

    /** Saves page changes on the server. Returns true when the page lost its blue tick because the name changed. */
    suspend fun updatePage(page: SalogPage, name: String, category: String, bio: String, avatarUrl: String, coverUrl: String, whatsapp: String = "", city: String = "", hours: String = ""): Boolean {
        if (name.trim().length < 2) throw com.example.data.pages.PageService.PageException("Write the page name (at least 2 letters).")
        val r = callRenderBackend(pageUrl(page.id, "update"), "POST", JSONObject()
            .put("name", name.trim()).put("category", category).put("bio", bio.trim())
            .put("avatarUrl", avatarUrl).put("coverUrl", coverUrl).put("whatsapp", whatsapp).put("city", city).put("hours", hours))
            .orPageError("The change could not be saved. Try again.")
        return r.optBoolean("lostTick", false)
    }

    suspend fun deletePage(page: SalogPage, confirmHandle: String) {
        callRenderBackend(pageUrl(page.id, "delete"), "POST", JSONObject().put("confirmHandle", confirmHandle)).orPageError("The page could not be deleted. Try again.")
        communityDao.deletePageById(page.id)
    }

    suspend fun pageSetPinned(pageId: String, postId: String): Result<JSONObject> =
        callRenderBackend(pageUrl(pageId, "update"), "POST", JSONObject().put("pinnedPostId", postId))

    suspend fun pageSetHidden(pageId: String, hidden: Boolean): Result<JSONObject> =
        callRenderBackend(pageUrl(pageId, "update"), "POST", JSONObject().put("isHidden", hidden))

    /** Asks another person to take over the page. They must accept (pageTransferAccept) before
     *  anything actually changes - this only starts the request. */
    suspend fun pageTransfer(pageId: String, username: String, confirmHandle: String): Result<JSONObject> =
        callRenderBackend(pageUrl(pageId, "transfer"), "POST", JSONObject().put("username", username).put("confirmHandle", confirmHandle))

    /** Is a transfer of this page (started by its owner) still waiting on someone else's answer? */
    suspend fun pageTransferStatus(pageId: String): Result<JSONObject> = callRenderBackend(pageUrl(pageId, "transfer"), "GET")

    /** Owner only: withdraws a transfer request before the other person has answered it. */
    suspend fun pageTransferCancel(pageId: String): Result<JSONObject> =
        callRenderBackend(pageUrl(pageId, "transfer/cancel"), "POST")

    /** Every page someone currently wants to give me. */
    suspend fun incomingPageTransfers(): Result<JSONObject> = callRenderBackend("/api/page-transfers/incoming", "GET")

    /** Accepts a page given to me - this is the step that actually moves it into my hands. */
    suspend fun pageTransferAccept(pageId: String): Result<JSONObject> =
        callRenderBackend("/api/page-transfers/${java.net.URLEncoder.encode(pageId, "UTF-8")}/accept", "POST")

    /** Declines a page given to me - it stays exactly where it was. */
    suspend fun pageTransferDecline(pageId: String): Result<JSONObject> =
        callRenderBackend("/api/page-transfers/${java.net.URLEncoder.encode(pageId, "UTF-8")}/decline", "POST")

    suspend fun pageActivity(pageId: String): Result<JSONObject> = callRenderBackend(pageUrl(pageId, "activity"), "GET")

    // --- Blue tick (the server decides everything; the app only asks and shows) ---
    suspend fun verificationStatus(kind: String, id: String): Result<JSONObject> =
        callRenderBackend("/api/verification/status?kind=${java.net.URLEncoder.encode(kind, "UTF-8")}&id=${java.net.URLEncoder.encode(id, "UTF-8")}", "GET")

    suspend fun verificationApply(kind: String, id: String, details: String): Result<JSONObject> =
        callRenderBackend("/api/verification/apply", "POST", JSONObject().put("kind", kind).put("id", id).put("details", details))

    suspend fun verificationPay(kind: String, id: String): Result<JSONObject> =
        callRenderBackend("/api/verification/pay", "POST", JSONObject().put("kind", kind).put("id", id))

    /** A person tells Salog a page looks fake or harmful. Returns true when it was sent. */
    suspend fun reportPage(page: SalogPage, reason: String): Boolean {
        val reporterId = getCurrentUserId()
        if (reporterId.isBlank() || reporterId == page.ownerId) return false
        return try {
            val key = "page_${page.id}"
            val data = hashMapOf<String, Any>(
                "postId" to key, "pageId" to page.id, "postAuthorId" to page.ownerId, "reporterId" to reporterId,
                "reason" to reason.take(60), "contentPreview" to "${page.name} (@${page.handle})".take(200),
                "createdAt" to System.currentTimeMillis()
            )
            withTimeoutOrNull(8000L) {
                suspendCancellableCoroutine<Boolean> { cont ->
                    FirebaseFirestore.getInstance().collection("reports").document("${key}_$reporterId").set(data)
                        .addOnSuccessListener { if (cont.isActive) cont.resume(true) }
                        .addOnFailureListener { if (cont.isActive) cont.resume(false) }
                }
            } ?: false
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            false
        }
    }

    /** Starts paying for several products from one page's shop in a single Paystack charge. */
    /** [items] is (productId, quantity, variant) - variant is "" for a plain product. */
    // buyerGiglStationId etc. are only non-blank when at least one cart line's product has
    // shipViaGigLogistics = true (see PageCartSheet) - the server re-checks this itself and rejects
    // the request if a GIGL line has no station, so a client bug can never silently create an
    // undeliverable order.
    suspend fun initCartOrder(
        items: List<Triple<String, Int, String>>,
        deliveryAddress: String,
        deliveryState: String,
        buyerPhone: String,
        buyerGiglStationId: String = "",
        buyerGiglStationName: String = "",
        buyerGiglStateName: String = "",
        // "" (default) = today's only mode, a branch; "HOME" = deliver to the deliveryAddress
        // above instead (already sent on every order, GIGL or not - no new field to collect).
        buyerGiglPickupMode: String = ""
    ): Result<JSONObject> {
        val arr = org.json.JSONArray()
        items.forEach { (productId, qty, variant) -> arr.put(JSONObject().put("productId", productId).put("quantity", qty).put("variant", variant)) }
        val body = JSONObject().put("items", arr).put("deliveryAddress", deliveryAddress).put("deliveryState", deliveryState).put("buyerPhone", buyerPhone)
        if (buyerGiglStationId.isNotBlank()) {
            body.put("buyerGiglStationId", buyerGiglStationId)
            body.put("buyerGiglStationName", buyerGiglStationName)
            body.put("buyerGiglStateName", buyerGiglStateName)
        }
        if (buyerGiglPickupMode.isNotBlank()) body.put("buyerGiglPickupMode", buyerGiglPickupMode)
        return callRenderBackend("/api/orders/cart-initialize", "POST", body)
    }

    /**
     * After paying, the app waits for the order doc to appear in Firestore (written by the server's
     * Paystack webhook). If that wait times out, call this ONCE to find out why: the server may have
     * already refunded the payment instead of creating an order (item sold out, price already used,
     * checkout session expired) - a state that will NEVER produce an order no matter how long we wait.
     */
    suspend fun checkoutStatus(reference: String): Result<JSONObject> {
        val encoded = java.net.URLEncoder.encode(reference, "UTF-8")
        return callRenderBackend("/api/orders/checkout-status?reference=$encoded", "GET")
    }

    suspend fun pageTeam(pageId: String): Result<JSONObject> = callRenderBackend(pageUrl(pageId, "team"), "GET")

    suspend fun pageTeamAdd(pageId: String, username: String, role: String): Result<JSONObject> =
        callRenderBackend(pageUrl(pageId, "team"), "POST", JSONObject().put("action", "add").put("username", username).put("role", role))

    suspend fun pageTeamRemove(pageId: String, uid: String): Result<JSONObject> =
        callRenderBackend(pageUrl(pageId, "team"), "POST", JSONObject().put("action", "remove").put("uid", uid))

    suspend fun pageTeamSetRole(pageId: String, uid: String, role: String): Result<JSONObject> =
        callRenderBackend(pageUrl(pageId, "team"), "POST", JSONObject().put("action", "setrole").put("uid", uid).put("role", role))

    // --- A Page's own DM inbox (pageConversations) -------------------------------------------
    // Separate from the normal chat above: a Page can be run by several people (owner + editors +
    // admins), all sharing ONE inbox, so a page thread cannot be modelled as "one of two fixed
    // participantIds" the way getOrCreateDirectConversation's chats are. Not cached in Room - read
    // live via callbackFlow, the same pattern already used for vendor wallets/disputes below.

    /** Opens (or fetches) the visitor's own thread with a Page. Any owner/editor/admin of that
     *  page can see and reply to it afterwards - see observePageInbox. */
    suspend fun startPageChat(page: SalogPage): PageConversation = withContext(Dispatchers.IO) {
        val uid = getCurrentUserId()
        if (uid.isBlank()) throw IllegalStateException("Please sign in first.")
        val pgConvId = getPageConversationId(page.id, uid)
        val fs = FirebaseFirestore.getInstance()
        val doc = fs.collection("pageConversations").document(pgConvId)
        val existing = try { doc.get().await() } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
        if (existing != null && existing.exists()) {
            return@withContext PageConversation.fromMap(pgConvId, existing.data ?: emptyMap())
        }
        val visitor = getActiveUser()
        val conv = PageConversation(
            id = pgConvId,
            pageId = page.id,
            pageName = page.name,
            // (the rules hold both pictures to 600 letters: an inline one made the whole conversation refused)
            pageAvatar = com.example.data.model.messageAvatar(page.avatarUrl),
            visitorId = uid,
            visitorName = visitor.displayName.ifBlank { "Salog Member" }.take(120),
            visitorAvatar = com.example.data.model.messageAvatar(visitor.avatarUrl)
        )
        try {
            doc.set(conv.toMap()).await()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            throw IllegalStateException(com.example.util.friendlyError(e, "Could not open the chat. Try again."))
        }
        conv
    }

    /** Live view of one Page DM thread's header info (names/avatars/unread) - lets the detail
     *  screen stay a thin function of just a pgConvId, same spirit as getVendorWallet below. */
    fun observePageConversation(pgConvId: String): Flow<PageConversation?> = firestoreFlow {
        if (pgConvId.isBlank()) {
            trySend(null)
            close()
            return@firestoreFlow
        }
        val fs = FirebaseFirestore.getInstance()
        val listener = fs.collection("pageConversations").document(pgConvId)
            .addSnapshotListener { snapshot, error ->
                try {
                    if (error != null) { android.util.Log.w("SalogListener", "observePageConversation($pgConvId): ${error.message}"); PageChatDiagnostics.report("observePageConversation", error.message); return@addSnapshotListener }
                    PageChatDiagnostics.clear()
                    trySend(if (snapshot != null && snapshot.exists()) PageConversation.fromMap(pgConvId, snapshot.data ?: emptyMap()) else null)
                } catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
            }
        awaitClose { listener.remove() }
    }

    /** Live list of every visitor thread for one Page - its shared inbox. Meaningful only for
     *  someone who actually runs that page (firestore.rules checks this on read too). */
    fun observePageInbox(pageId: String): Flow<List<PageConversation>> = firestoreFlow {
        if (pageId.isBlank()) {
            trySend(emptyList())
            close()
            return@firestoreFlow
        }
        val listener = listenToPageThreads("pageId", pageId, "observePageInbox") { trySend(it) }
        awaitClose { listener.remove() }
    }

    /** How many of the most recently active Page threads a live list follows. */
    private val pageThreadsLimit = 500L

    /** The registration of a listener that may be replaced by another while it is in use. */
    private class Replaceable(@Volatile var current: com.google.firebase.firestore.ListenerRegistration? = null) {
        fun remove() { current?.remove(); current = null }
    }

    /**
     * The Page threads whose [field] is [value] - a Page's inbox, or one person's threads with Pages -
     * the [pageThreadsLimit] most recently active of them, live. Every thread used to be listened to,
     * however many a Page had (29 November 2026). A thread that gets a new message becomes one of the
     * most recent, so an unanswered one is never out of sight; one older than those is back in the
     * list when either side writes in it.
     * "Most recent" needs an index (pageConversations: pageId / visitorId, lastMessageTimestamp); if
     * Firestore refuses the query for want of it, all of them are listened to, as before.
     */
    private fun listenToPageThreads(field: String, value: String, name: String, onList: (List<PageConversation>) -> Unit): Replaceable {
        val all = FirebaseFirestore.getInstance().collection("pageConversations").whereEqualTo(field, value)
        val held = Replaceable()
        fun listenTo(query: com.google.firebase.firestore.Query, newestOnly: Boolean): com.google.firebase.firestore.ListenerRegistration =
            query.addSnapshotListener { snapshot, error ->
                try {
                    if (error != null) {
                        android.util.Log.w("SalogListener", "$name($value): ${error.message}")
                        if (newestOnly && error.code == com.google.firebase.firestore.FirebaseFirestoreException.Code.FAILED_PRECONDITION) { held.current = listenTo(all, false); return@addSnapshotListener }
                        PageChatDiagnostics.report(name, error.message); return@addSnapshotListener
                    }
                    PageChatDiagnostics.clear()
                    val list = snapshot?.documents?.mapNotNull { d -> d.data?.let { PageConversation.fromMap(d.id, it) } } ?: emptyList()
                    onList(list.sortedByDescending { it.lastMessageTimestamp })
                } catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
            }
        held.current = listenTo(all.orderBy("lastMessageTimestamp", com.google.firebase.firestore.Query.Direction.DESCENDING).limit(pageThreadsLimit), true)
        return held
    }

    /** Live list of every Page thread I (the signed-in person) am the VISITOR on, across every Page
     *  I've ever messaged - the mirror image of observePageInbox above, but from the other side of
     *  the counter. Lets ChatScreen merge these into the normal Chat tab list, instead of a visitor
     *  having to remember which Page's own profile to go back to just to find the thread again. */
    fun observeMyPageConversations(visitorUid: String): Flow<List<PageConversation>> = firestoreFlow {
        if (visitorUid.isBlank()) {
            trySend(emptyList())
            close()
            return@firestoreFlow
        }
        val listener = listenToPageThreads("visitorId", visitorUid, "observeMyPageConversations") { trySend(it) }
        awaitClose { listener.remove() }
    }

    /** Live messages in one Page DM thread, oldest first. */
    fun observePageConversationMessages(pgConvId: String): Flow<List<ChatMessage>> = firestoreFlow {
        if (pgConvId.isBlank()) {
            trySend(emptyList())
            close()
            return@firestoreFlow
        }
        val fs = FirebaseFirestore.getInstance()
        val listener = fs.collection("pageConversations").document(pgConvId).collection("messages")
            .orderBy("timestamp")
            .addSnapshotListener { snapshot, error ->
                try {
                    if (error != null) { android.util.Log.w("SalogListener", "observePageConversationMessages($pgConvId): ${error.message}"); PageChatDiagnostics.report("observePageConversationMessages", error.message); return@addSnapshotListener }
                    PageChatDiagnostics.clear()
                    val list = snapshot?.documents?.mapNotNull { d -> d.data?.let { ChatMessage.fromMap(it, fallbackId = d.id, fallbackConvId = pgConvId) } } ?: emptyList()
                    trySend(list)
                } catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
            }
        awaitClose { listener.remove() }
    }

    /** Sends a message into a Page's DM thread. [asPageTeam] = true when sent from the Page's own
     *  shared inbox, false when sent by the visitor. senderId is always the real signed-in uid -
     *  firestore.rules re-checks asPageTeam server-side (isPageTeamMember), so nobody can fake
     *  which side of the thread a message came from. */
    suspend fun sendPageChatMessage(
        pgConvId: String,
        asPageTeam: Boolean,
        text: String,
        mediaUrl: String = "",
        messageType: String = MessageType.TEXT,
        voiceDurationSec: Int = 0,
        replyToId: String = "",
        replyToName: String = "",
        replyToText: String = ""
    ): ChatMessage = withContext(Dispatchers.IO) {
        val sender = getActiveUser()
        if (sender.id.isBlank()) throw IllegalStateException("Please sign in first.")
        val fs = FirebaseFirestore.getInstance()
        val msgId = UUID.randomUUID().toString()
        val timestamp = com.example.util.ServerClock.now()   // the server's time, so messages from two phones stand in the order they were sent
        // When the team replies "as" the Page, the message must show the PAGE's name/photo, never
        // whichever real person typed it - that's the whole point of a shared Page inbox (same as
        // Instagram/Facebook). senderId below still stays the real uid (needed for permissions and
        // for "may I delete this"), but senderName/senderAvatar must never be the real person's: the
        // visitor's own client can read this document's fields directly, so hiding the real name only
        // in the UI (as before) still left it sitting in the data itself. On any lookup failure this
        // falls back to a generic "Page" label - never to the real sender's name/photo.
        var displayName = sender.displayName
        var displayAvatar = com.example.data.model.messageAvatar(sender.avatarUrl)
        if (asPageTeam) {
            displayName = "Page"
            displayAvatar = ""
            try {
                val pageId = pgConvId.removePrefix("pgconv_").substringBeforeLast("_")
                if (pageId.isNotBlank()) {
                    val pageDoc = fs.collection("pages").document(pageId).get().await()
                    if (pageDoc.exists()) {
                        displayName = pageDoc.getString("name")?.takeIf { it.isNotBlank() } ?: displayName
                        displayAvatar = pageDoc.getString("avatarUrl").orEmpty()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) { /* keep the generic "Page" fallback above - never the real sender's name/photo */ }
        }
        val message = ChatMessage(
            id = msgId,
            conversationId = pgConvId,
            senderId = sender.id,
            senderName = displayName,
            senderAvatar = displayAvatar,
            senderIsPage = asPageTeam,
            messageText = text,
            mediaUrl = mediaUrl,
            messageType = messageType,
            voiceDurationSec = voiceDurationSec,
            timestamp = timestamp,
            isRead = false,
            replyToId = replyToId,
            replyToName = replyToName,
            replyToText = replyToText
        )
        fs.collection("pageConversations").document(pgConvId).collection("messages").document(msgId)
            .set(message.toMap()).await()

        val preview = when {
            messageType == MessageType.VOICE && mediaUrl.isNotBlank() -> "🎤 Voice message"
            messageType == MessageType.VIDEO && mediaUrl.isNotBlank() -> "🎬 Video"
            mediaUrl.isNotBlank() -> "📷 Photo"
            else -> text.take(200)   // one line of the inbox: not the whole message again, in a document every row reads
        }
        val updates = mutableMapOf<String, Any?>(
            "lastMessage" to preview,
            "lastMessageTimestamp" to timestamp,
            "lastSenderIsPage" to asPageTeam
        )
        // Sending implies you've seen everything up to now, so my own side's unread clears too.
        if (asPageTeam) {
            updates["unreadForVisitor"] = FieldValue.increment(1)
            updates["unreadForPage"] = 0
        } else {
            updates["unreadForPage"] = FieldValue.increment(1)
            updates["unreadForVisitor"] = 0
        }
        try {
            fs.collection("pageConversations").document(pgConvId).update(updates).await()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "sendPageChatMessage conv update: ${e.message}")
        }
        // Unlike every other chat type here (sendMessage, offers, group chat - see their own
        // ChatPush calls just below/above), this one had no push at all: the other side only ever
        // found out by happening to have the thread open. Same best-effort, fire-and-forget call.
        com.example.services.ChatPush.notifyPage(pgConvId)
        message
    }

    /** The person opened the thread: mark whatever the OTHER side sent as read, and zero my own
     *  unread counter. [asPageTeam] = true when opened from the Page's inbox, false from the
     *  visitor's side. */
    suspend fun markPageConversationRead(pgConvId: String, asPageTeam: Boolean) = withContext(Dispatchers.IO) {
        if (pgConvId.isBlank()) return@withContext
        val fs = FirebaseFirestore.getInstance()
        try {
            fs.collection("pageConversations").document(pgConvId)
                .update(if (asPageTeam) "unreadForPage" else "unreadForVisitor", 0).await()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "markPageConversationRead: ${e.message}")
        }
        try {
            val col = fs.collection("pageConversations").document(pgConvId).collection("messages")
            val unread = col.whereEqualTo("isRead", false).get().await().documents
                .filter { (it.getBoolean("senderIsPage") ?: false) != asPageTeam }
                .take(400)
            if (unread.isEmpty()) return@withContext
            val batch = fs.batch()
            unread.forEach { batch.update(it.reference, "isRead", true) }
            batch.commit().await()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "markPageConversationRead messages: ${e.message}")
        }
    }

    /** Takes back one message in a Page DM thread (soft delete, same as personal chat). */
    suspend fun deletePageChatMessage(pgConvId: String, message: ChatMessage) = withContext(Dispatchers.IO) {
        val fs = FirebaseFirestore.getInstance()
        val ref = fs.collection("pageConversations").document(pgConvId).collection("messages").document(message.id)
        ref.update(mapOf("deleted" to true, "messageText" to "", "mediaUrl" to "")).await()
        try {
            val convRef = fs.collection("pageConversations").document(pgConvId)
            val snap = convRef.get().await()
            if ((snap.getLong("lastMessageTimestamp") ?: 0L) == message.timestamp) {
                convRef.update("lastMessage", "🚫 Message deleted").await()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "deletePageChatMessage preview: ${e.message}")
        }
    }

    /** Downloads the newest posts of one page so its Posts tab shows what everybody sees. */
    /**
     * Brings a page's newest posts onto this phone and says how many it has in all (null: not known).
     * The server names the newest (GET /api/pages/<id>/posts) and the phone fetches the ones it lacks.
     * Until 28 November 2026 this asked Firestore for "40 posts of this page" with no order - the 40
     * whose ids sort first, not the newest - so a page with more did not show its latest posts. That
     * older read is still what happens when the server cannot be reached.
     */
    suspend fun loadPagePosts(pageId: String): Int? {
        try {
            val j = callRenderBackend("/api/pages/${java.net.URLEncoder.encode(pageId, "UTF-8")}/posts", method = "GET").getOrNull()
            if (j != null) {
                val ids = parseFeedItems(j).keys.toList()
                val have = if (ids.isEmpty()) emptySet() else postDao.getExistingPostIds(ids).toSet()
                val missing = ids.filter { it !in have }
                if (missing.isNotEmpty()) firestoreSyncHelper.fetchPostsByIds(missing)
                return j.optInt("total", ids.size)
            }
        } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        try {
            val docs = withContext(Dispatchers.IO) {
                // The server could not be asked: the page's 40 newest, straight from Firestore (index posts:
                // pageId, timestamp). Without the index the query is refused, and any 40 are taken as before.
                val ofPage = FirebaseFirestore.getInstance().collection("posts").whereEqualTo("pageId", pageId)
                try { ofPage.orderBy("timestamp", com.google.firebase.firestore.Query.Direction.DESCENDING).limit(40).get().await().documents }
                catch (e: CancellationException) { throw e }
                catch (_: Throwable) { ofPage.limit(40).get().await().documents }
            }
            val existing = postDao.getPostsByPage(pageId).firstOrNull().orEmpty().associateBy { it.id }
            docs.mapNotNull { it.toPost() }.forEach { p ->
                val old = existing[p.id]
                postDao.insertPost(if (old != null) p.copy(isLiked = old.isLiked) else p)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "loadPagePosts: ${e.message}")
        }
        return null
    }

    // Pages kept on this phone although they are not among the newest pages the live list holds: the
    // ones I own or help run, and any page opened by its id (a shared link, a post's author). The live
    // list is the newest 200 pages and everything else was removed from the phone on each update of it -
    // so once there are more pages than that, an older page could not be opened at all, and its own
    // owner did not find it under "My pages" or in the account switcher (28 November 2026).
    private val keptPageIds = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** A page by its id: the phone's copy, or fetched now (and then kept). null: there is no such page, or it could not be had. */
    suspend fun pageById(pageId: String): SalogPage? {
        if (pageId.isBlank()) return null
        return try {
            communityDao.getAllPages().firstOrNull().orEmpty().firstOrNull { it.id == pageId }
                ?: com.example.data.pages.PageService.fetch(pageId)?.also { keptPageIds.add(it.id); communityDao.insertPage(it) }
        } catch (e: CancellationException) { throw e } catch (_: Throwable) { null }
    }

    private suspend fun keepMyPages(heldIds: Set<String>) {
        val uid = getCurrentUserId()
        if (uid.isBlank()) return
        for (id in com.example.data.pages.PageService.managedPageIds(uid)) {
            if (id in heldIds || id in keptPageIds) continue
            com.example.data.pages.PageService.fetch(id)?.let { keptPageIds.add(it.id); communityDao.insertPage(it) }
        }
    }

    /** Who is writing in a group (name and photo are saved with what they write). Carries the
     *  same "acting as a Page" overlay already used for chat/comments (see ActiveIdentityStore
     *  and resolveActivePage): id/name/avatarUrl below stay the real member - membership itself
     *  is never Page-attributed - but a page/post/comment sent through GroupService's write
     *  functions is tagged too, so it can show as the Page the same way everywhere else does. */
    suspend fun groupAuthor(): com.example.data.groups.GroupAuthor {
        val user = getActiveUser()
        val uid = getCurrentUserId()
        // Only a normal web address is saved inside messages (never a huge inline picture)
        val avatar = user.avatarUrl.takeIf { it.startsWith("https://") && it.length <= 600 } ?: ""
        val asPage = resolveActivePage()
        return com.example.data.groups.GroupAuthor(
            id = uid,
            name = user.displayName.ifBlank { user.username }.ifBlank { "Salog member" }.take(80),
            avatarUrl = avatar,
            pageId = asPage?.id.orEmpty(),
            pageName = asPage?.name.orEmpty(),
            pageAvatar = asPage?.avatarUrl.orEmpty()
        )
    }

    suspend fun createGroup(name: String, description: String, category: String, isPrivate: Boolean = false, avatarUrl: String = ""): String {
        return com.example.data.groups.GroupService.create(groupAuthor(), name, description, category, isPrivate, avatarUrl)
    }

    /** Join (public groups) or leave. Private groups are joined by asking the admins, inside the group page. */
    suspend fun toggleJoinGroup(group: SalogGroup) {
        val uid = getCurrentUserId()
        if (uid.isBlank()) return
        try {
            if (group.isJoined) com.example.data.groups.GroupService.leave(group.id, uid)
            else com.example.data.groups.GroupService.join(group.id, uid)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "toggleJoinGroup: ${e.message}")
        }
    }

    /** Follow or unfollow a page. The follower number is counted online by the page screen. */
    suspend fun toggleFollowPage(page: SalogPage, follow: Boolean = true) {
        if ((page.id in _followedIds.value) == follow) return
        val uid = getCurrentUserId()
        if (uid.isBlank() || uid == page.ownerId) return
        setFollowed(page.id, follow)
        try {
            if (follow) com.example.data.pages.PageService.follow(page.id, uid) else com.example.data.pages.PageService.unfollow(page.id, uid)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            android.util.Log.w("SalogRepository", "toggleFollowPage: ${e.message}")
        }
    }

    suspend fun toggleFollowUser(targetUserId: String, follow: Boolean = true): Boolean {
        val selfId = getCurrentUserId()
        if (targetUserId.isBlank() || (selfId.isNotBlank() && targetUserId == selfId)) return false
        if ((targetUserId in _followedIds.value) == follow) return true
        setFollowed(targetUserId, follow)
        if (follow) trackSignal("FOLLOW", "POST", targetUserId, "", emptyList(), targetUserId)
        return try {
            val user = getActiveUser()
            val newFollowing = if (follow) (user.followingCount + 1).coerceAtLeast(0) else (user.followingCount - 1).coerceAtLeast(0)
            val updatedUser = user.copy(followingCount = newFollowing)
            userDao.updateUser(updatedUser)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            true
        }
    }

    suspend fun startLiveStream(title: String, category: String): LiveStream {
        val user = getActiveUser()
        val stream = LiveStream(
            id = "live_${System.currentTimeMillis()}",
            broadcasterId = user.id,
            broadcasterName = user.displayName,
            broadcasterAvatar = user.avatarUrl,
            title = title,
            category = category,
            viewerCount = 0,
            isLive = true,
            piGiftsTotal = 0.0,
            previewThumbnail = ""
        )
        communityDao.insertLiveStream(stream)
        return stream
    }


    private val isDebuggableBuild: Boolean
        get() = (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0

    private var authStateListener: FirebaseAuth.AuthStateListener? = null

    fun close() {
        stopListeningToHomeConfig()
        signalFlushJob?.cancel()
        try {
            authStateListener?.let { FirebaseAuth.getInstance().removeAuthStateListener(it) }
        } catch (_: Throwable) {}
        authStateListener = null
        ioScope.cancel()
    }

    init {
        startListeningToHomeConfig()
        warmUpBackend()

        val repoScope = ioScope
        repoScope.launch {
            // demo data seeding removed: real data only
            try { firestoreSyncHelper.startRealtimeSync(repoScope) } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
            try { syncFreshPostsSinceLastSession() } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
            try { firestoreChatManager.startRealtimeSync(repoScope) } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
            try { pruneOldPostsCache(keepCount = 60) } catch (e: CancellationException) { throw e } catch (_: Throwable) {}

            // Marketplace products: wait briefly for the remote limit, then keep ONE live copy in Room.
            launch {
                try {
                    withTimeoutOrNull(3_000L) { _homeConfigLoaded.first { it } }
                    homeConfig.map { it.productLimit }.distinctUntilChanged().collect { limit ->
                        firestoreSyncHelper.startProductsSync(repoScope, limit)
                    }
                } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
            }

            try {
                val fbUid = firebaseUid()
                if (fbUid.isNotBlank()) {
                    syncUserProfileFromFirestore(fbUid)
                    scheduleFollowSync()
                    firestoreSyncHelper.startOrdersRealtimeSync(repoScope, fbUid)
                    // Independent reads: fetched at the same time instead of one after another (see
                    // the matching note on the AuthStateListener callback below, which runs this same
                    // batch at the moment someone actually logs in).
                    coroutineScope {
                        val addressesDeferred = async { syncAddressesFromCloud(fbUid) }
                        val ordersDeferred = async { syncOrdersFromFirestore(fbUid, minIntervalMs = 120_000L) }
                        val interestsDeferred = async { loadInterestProfileFromFirestore() }
                        addressesDeferred.await(); ordersDeferred.await(); interestsDeferred.await()
                    }
                }
                val active = getActiveUser()
                if (active.id.isNotBlank()) {
                    userDao.insertUser(active)
                    firestoreChatManager.startListeningToConversations(active.id)
                    syncOrdersFromFirestore(active.id, minIntervalMs = 120_000L)
                }
            } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        }

        try {
            val listener = FirebaseAuth.AuthStateListener { authState ->
                val fbUser = authState.currentUser
                if (fbUser != null && fbUser.uid.isNotBlank()) {
                    repoScope.launch(Dispatchers.IO) {
                        try {
                            // Kept first (not parallelized): it writes the fresh profile into Room,
                            // which is what lets getActiveUser() just below return at once from the
                            // local copy instead of making its own extra trip to fetch the same thing.
                            syncUserProfileFromFirestore(fbUser.uid)
                            scheduleFollowSync()
                            firestoreSyncHelper.startOrdersRealtimeSync(repoScope, fbUser.uid)
                            val active = getActiveUser()
                            if (active.id.isNotBlank()) {
                                userDao.insertUser(active)
                                firestoreChatManager.startListeningToConversations(active.id)
                            }
                            // Addresses, interests, and orders don't depend on each other or on
                            // anything above, so they are fetched at the same time instead of one
                            // after another. Queued one after another (as this used to run), these
                            // were a main reason the app felt slow right after logging in on a weak
                            // connection - up to three separate network round trips, back to back,
                            // for data that could just as well arrive together.
                            coroutineScope {
                                val addressesDeferred = async { syncAddressesFromCloud(fbUser.uid) }
                                val interestsDeferred = async { loadInterestProfileFromFirestore() }
                                val ordersDeferred = async {
                                    if (active.id.isNotBlank()) syncOrdersFromFirestore(active.id, minIntervalMs = 120_000L) else null
                                }
                                addressesDeferred.await(); interestsDeferred.await(); ordersDeferred.await()
                            }
                        } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
                    }
                }
            }
            authStateListener = listener
            FirebaseAuth.getInstance().addAuthStateListener(listener)
        } catch (_: Throwable) { }
    }
}

// --- Pure username-fallback helpers (security/correctness audit, 2026-11-25) ---
// Extracted out of syncUserProfileFromFirestore()/getActiveUser() so they can actually be
// unit-tested, the same way PageServiceTest covers PageService's resolveRole(): every call site in
// this file that touches FirebaseFirestore.getInstance() is shadowed out in Robolectric tests (see
// ShadowFirebaseFirestore's own doc comment, app/src/test/.../shadows), so only logic pulled out
// like this is ever actually exercised by a real, executed test in this repo - everything still
// inside syncUserProfileFromFirestore()/getActiveUser() themselves can only be verified by manual
// code trace, never by a test that actually runs.
//
// Both return "" (never a word that could pass for a real handle, like "member") when nothing
// usable was found. A username is only ever truly assigned by the server's claim transaction
// (claimUsername() -> /api/username/claim); everywhere else in this app already treats "" as "no
// username yet" (firestore.rules' create/update rules, DiscoverUsersSheet's own "@" + ifBlank{},
// ProfileScreen's "viewing someone else" fallback). "member" never had that status - it was just a
// word that happened to look like a real one, with nothing stopping it from later being offered as
// a genuine, claimable candidate (see AuthViewModel.login()'s own "keep the existing username"
// logic) or a person missing that it was never actually theirs. Found because it was being written
// into Room/SharedPreferences as if it were a real claimed value, every single time the app
// started, for any account whose first claim attempt had failed and was never retried.

/** The username to cache for a profile whose Firestore users/{uid} document exists, given its raw
 *  field map. Used by syncUserProfileFromFirestore(). */
fun resolveSyncedUsername(data: Map<String, Any?>): String {
    return data["username"]?.toString()?.ifBlank { null }
        ?: data["userName"]?.toString()?.ifBlank { null }
        ?: data["handle"]?.toString()?.ifBlank { null }
        ?: ""
}

/** The username getActiveUser() falls back to when no definitely-fresh Room cache is available.
 *  [roomUsername] is also excluded when it is the literal old "member" placeholder, so a device
 *  that already has that word cached locally from before this fix stops showing it immediately,
 *  rather than waiting for the next successful Firestore re-sync to clear it. */
fun resolveFallbackUsername(prefsUsername: String?, roomUsername: String?): String {
    return prefsUsername?.ifBlank { null }
        ?: roomUsername?.takeIf { it.isNotBlank() && it != "member" }
        ?: ""
}

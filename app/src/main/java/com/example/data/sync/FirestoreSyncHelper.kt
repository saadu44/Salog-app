package com.example.data.sync

import android.util.Log
import com.example.data.local.CommentDao
import com.example.data.local.OrderDao
import com.example.data.local.PostDao
import com.example.data.local.ProductDao
import com.example.data.model.Comment
import com.example.data.model.EscrowStatus
import com.example.data.model.Order
import com.example.data.model.OrderStatus
import com.example.data.model.OrderTimelineEntry
import com.example.data.model.FirestoreTimelineResult
import com.example.data.model.Post
import com.example.data.model.Product
import com.google.firebase.firestore.DocumentChange
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.SetOptions
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import com.example.util.OwnershipUtils
import java.util.UUID

sealed class FirestoreSyncStatus {
    object Idle : FirestoreSyncStatus()
    object Syncing : FirestoreSyncStatus()
    data class Active(val listeningCollections: List<String>, val timestamp: Long = System.currentTimeMillis()) : FirestoreSyncStatus()
    data class Success(val message: String, val timestamp: Long = System.currentTimeMillis()) : FirestoreSyncStatus()
    data class Error(val message: String, val timestamp: Long = System.currentTimeMillis()) : FirestoreSyncStatus()
}

/**
 * FirestoreSyncHelper provides bidirectional real-time synchronization between the local
 * Room SQLite database and Cloud Firestore for user posts, marketplace orders, and product listings.
 *
 * Architecture:
 * 1. UI observes Room Flow (via PostDao, OrderDao, ProductDao, and CommentDao) for instant offline reads and latency-free updates.
 * 2. FirestoreSnapshotListener listens for real-time remote mutations on "posts", "orders", "products", and "comments"
 *    collections and mirrors them directly into Room.
 * 3. Local modifications (post creation, comments, likes, tips, new orders, shipment updates, escrow status changes, new products)
 *    are seamlessly pushed to Firestore collections via coroutine-backed write helpers.
 * 4. Fault-tolerant: Operates gracefully when offline, automatically queueing or catching network errors.
 */
class FirestoreSyncHelper(
    private val postDao: PostDao,
    private val orderDao: OrderDao,
    private val productDao: ProductDao? = null,
    private val commentDao: CommentDao? = null,
    private val customFirestore: FirebaseFirestore? = null
) {
    companion object {
        private const val TAG = "FirestoreSyncHelper"
        const val COLLECTION_POSTS = "posts"
        const val COLLECTION_ORDERS = "orders"
        const val COLLECTION_PRODUCTS = "products"
        const val COLLECTION_COMMENTS = "comments"
        const val SUBCOLLECTION_COMMENTS = "comments"
        const val SUBCOLLECTION_ORDER_TIMELINE = "timeline"
        /** How many of a person's newest orders, in each role, the live listener follows. */
        const val LIVE_ORDERS = 100L
    }

    private val firestore: FirebaseFirestore? by lazy {
        customFirestore ?: run {
            try {
                FirebaseFirestore.getInstance()
            } catch (e: Throwable) {
                Log.w(TAG, "FirebaseFirestore instance not ready or unconfigured: ${e.message}")
                null
            }
        }
    }

    private var postsListenerRegistration: ListenerRegistration? = null
    private var ordersListenerRegistration: ListenerRegistration? = null
    private var sellerOrdersListenerRegistration: ListenerRegistration? = null
    private var ordersListenerUid: String? = null
    private var productsListenerRegistration: ListenerRegistration? = null

    @Volatile
    var lastVisiblePostDoc: DocumentSnapshot? = null

    private val _syncStatus = MutableStateFlow<FirestoreSyncStatus>(FirestoreSyncStatus.Idle)
    val syncStatus: StateFlow<FirestoreSyncStatus> = _syncStatus.asStateFlow()

    private val _isRealtimeActive = MutableStateFlow(false)
    val isRealtimeActive: StateFlow<Boolean> = _isRealtimeActive.asStateFlow()

    private val _lastSyncTimestamp = MutableStateFlow(0L)
    val lastSyncTimestamp: StateFlow<Long> = _lastSyncTimestamp.asStateFlow()

    /**
     * Starts listening to real-time changes from Firestore for user posts and marketplace orders.
     * Updates from Firestore are automatically applied to the local Room database, which in turn
     * triggers Room Flows and re-renders Jetpack Compose screens in real time.
     */
    fun startRealtimeSync(scope: CoroutineScope) {
        val fs = firestore
        if (fs == null) {
            val msg = "The server is not reachable. Working offline."
            _syncStatus.value = FirestoreSyncStatus.Idle
            Log.i(TAG, msg)
            return
        }

        // Avoid duplicate listener attachments
        if (_isRealtimeActive.value) {
            Log.d(TAG, "Real-time sync listeners are already active.")
            return
        }

        try {
            // 1. Listen for real-time updates on "posts" (initial query strictly 15 items for instant cold start)
            postsListenerRegistration = fs.collection(COLLECTION_POSTS)
                .orderBy("timestamp", Query.Direction.DESCENDING)
                .limit(15)
                .addSnapshotListener { snapshot, error ->
try {
                    if (error != null) {
                        Log.i(TAG, "Posts real-time listener notice (offline/mock): ${error.message}")
                        _syncStatus.value = FirestoreSyncStatus.Idle
                        return@addSnapshotListener
                    }

                    if (snapshot != null) {
                        scope.launch(Dispatchers.IO) {
                            try {
                                val liked = postDao.getLikedPostIds().toSet()
                                for (docChange in snapshot.documentChanges) {
                                    val post = docChange.document.toPost()?.let { if (it.id in liked) it.copy(isLiked = true) else it }
                                    when (docChange.type) {
                                        DocumentChange.Type.ADDED,
                                        DocumentChange.Type.MODIFIED -> {
                                            if (post != null) {
                                                postDao.insertPost(post)
                                                Log.d(TAG, "Room updated with Firestore post: ${post.id}")
                                            }
                                        }
                                        DocumentChange.Type.REMOVED -> {
                                            postDao.deletePost(docChange.document.id)
                                            Log.d(TAG, "Room removed post from Firestore: ${docChange.document.id}")
                                        }
                                    }
                                }
                                val now = System.currentTimeMillis()
                                _lastSyncTimestamp.value = now
                            } catch (e: Exception) {
                                Log.e(TAG, "Failed to apply post document change to Room", e)
                            }
                        }
                    }
                
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}

            // 2. Orders: only the logged-in user's own orders (as buyer and as seller).
            //    The security rules do not allow listing every order in the database.
            val myUid = try {
                com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid.orEmpty()
            } catch (_: Throwable) { "" }
            if (myUid.isNotBlank()) startOrdersRealtimeSync(scope, myUid)

            // 3. Products are synced by startProductsSync() (limit comes from app_settings)

            _isRealtimeActive.value = true
            _syncStatus.value = FirestoreSyncStatus.Active(listOf(COLLECTION_POSTS, COLLECTION_ORDERS, COLLECTION_PRODUCTS))
            Log.i(TAG, "Real-time Room-Firestore synchronization successfully established for posts, orders, and products.")

        } catch (e: Exception) {
            Log.e(TAG, "Failed to initialize Firestore snapshot listeners", e)
            _syncStatus.value = FirestoreSyncStatus.Error("Sync initialization failed: ${e.localizedMessage}")
        }
    }

    private var productsListenerLimit: Int = -1

    /**
     * Keeps the newest [limit] marketplace products mirrored in Room (the phone's own copy).
     * The screens read from Room, so this is the ONLY live products read. Safe to call again:
     * it only re-attaches when the limit really changed.
     */
    fun startProductsSync(scope: CoroutineScope, limit: Int) {
        val fs = firestore ?: return
        if (productsListenerRegistration != null && productsListenerLimit == limit) return
        productsListenerRegistration?.remove()
        productsListenerRegistration = null
        productsListenerLimit = limit
        try {
            val pDao = productDao
            if (pDao != null) {
                productsListenerRegistration = fs.collection(COLLECTION_PRODUCTS)
                    .orderBy("createdAt", Query.Direction.DESCENDING)
                    .limit(limit.toLong())
                    .addSnapshotListener { snapshot, error ->
try {
                        if (error != null) {
                            Log.i(TAG, "Products real-time listener notice (offline/mock): ${error.message}")
                            return@addSnapshotListener
                        }

                        if (snapshot != null) {
                            scope.launch(Dispatchers.IO) {
                                try {
                                    // Collected and written as one batch (insertProducts, a List
                                    // parameter, which Room runs as a single transaction) instead
                                    // of one DB write per product. On first sync — or whenever the
                                    // admin raises the product limit — this snapshot can carry many
                                    // products as "ADDED" changes at once; writing them one at a
                                    // time fired a separate update to every screen observing
                                    // allProducts/productsFeed per product instead of once for the
                                    // whole page, the same needless-reflow issue already fixed for
                                    // chat messages.
                                    val toUpsert = ArrayList<com.example.data.model.Product>()
                                    for (docChange in snapshot.documentChanges) {
                                        when (docChange.type) {
                                            DocumentChange.Type.ADDED,
                                            DocumentChange.Type.MODIFIED -> {
                                                docChange.document.toProduct()?.let { toUpsert.add(it) }
                                            }
                                            DocumentChange.Type.REMOVED -> {
                                                pDao.deleteProduct(docChange.document.id)
                                                Log.d(TAG, "Room removed product from Firestore: ${docChange.document.id}")
                                            }
                                        }
                                    }
                                    if (toUpsert.isNotEmpty()) {
                                        pDao.insertProducts(toUpsert)
                                        Log.d(TAG, "Room updated with ${toUpsert.size} Firestore product(s) in one batch")
                                    }
                                    val now = System.currentTimeMillis()
                                    _lastSyncTimestamp.value = now
                                } catch (e: Exception) {
                                    Log.e(TAG, "Failed to apply product document change to Room", e)
                                }
                            }
                        }
                    
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start products sync", e)
        }
    }

    /**
     * Listens to the orders where [uid] is the buyer or the seller and mirrors them into Room.
     * Safe to call again after login / account switch.
     */
    fun startOrdersRealtimeSync(scope: CoroutineScope, uid: String) {
        val fs = firestore ?: return
        if (uid.isBlank()) return
        if (ordersListenerUid == uid && ordersListenerRegistration != null) return
        stopOrdersRealtimeSync()
        ordersListenerUid = uid
        ordersListenerRegistration = listenToRecentOrders(fs, "buyerId", uid, scope) { ordersListenerRegistration = it }
        sellerOrdersListenerRegistration = listenToRecentOrders(fs, "sellerId", uid, scope) { sellerOrdersListenerRegistration = it }
    }

    /**
     * The live listener follows the newest [LIVE_ORDERS] orders of [uid] in one role, not every order
     * the person ever had: it used to read all of them each time it started, which for a busy seller
     * is thousands of documents on every launch (28 November 2026). Older orders are still downloaded
     * by SalogRepository.syncOrdersFromFirestore, which reads them all.
     * "Newest" needs an index (orders: buyerId / sellerId, createdAt - firestore.indexes.json). If
     * Firestore refuses the query for want of it, the old listener on every order takes its place.
     */
    private fun listenToRecentOrders(fs: FirebaseFirestore, field: String, uid: String, scope: CoroutineScope, replaceWith: (ListenerRegistration) -> Unit): ListenerRegistration {
        val all = fs.collection(COLLECTION_ORDERS).whereEqualTo(field, uid)
        return listenToOrders(all.orderBy("createdAt", Query.Direction.DESCENDING).limit(LIVE_ORDERS), scope) { error ->
            if (error.code == com.google.firebase.firestore.FirebaseFirestoreException.Code.FAILED_PRECONDITION && ordersListenerUid == uid) {
                Log.w(TAG, "Orders ($field): the newest-first query was refused, listening to all of them instead")
                replaceWith(listenToOrders(all, scope))
            }
        }
    }

    fun stopOrdersRealtimeSync() {
        ordersListenerRegistration?.remove()
        ordersListenerRegistration = null
        sellerOrdersListenerRegistration?.remove()
        sellerOrdersListenerRegistration = null
        ordersListenerUid = null
    }

    private fun listenToOrders(query: Query, scope: CoroutineScope, onRefused: ((com.google.firebase.firestore.FirebaseFirestoreException) -> Unit)? = null): ListenerRegistration =
        query.addSnapshotListener { snapshot, error ->
try {
            if (error != null) {
                Log.i(TAG, "Orders real-time listener notice: ${error.message}")
                onRefused?.invoke(error)
                return@addSnapshotListener
            }
            if (snapshot == null) return@addSnapshotListener
            scope.launch(Dispatchers.IO) {
                try {
                    for (docChange in snapshot.documentChanges) {
                        if (docChange.type == DocumentChange.Type.REMOVED) continue
                        val order = docChange.document.toOrder() ?: continue
                        orderDao.insertOrder(order)
                        Log.d(TAG, "Room updated with Firestore order: ${order.id} status=${order.status}")
                    }
                    _lastSyncTimestamp.value = System.currentTimeMillis()
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to apply order document change to Room", e)
                }
            }
        
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}

    /**
     * Stops and unregisters real-time listeners.
     */
    fun stopRealtimeSync() {
        postsListenerRegistration?.remove()
        postsListenerRegistration = null
        stopOrdersRealtimeSync()
        productsListenerRegistration?.remove()
        productsListenerRegistration = null
        _isRealtimeActive.value = false
        _syncStatus.value = FirestoreSyncStatus.Idle
        Log.i(TAG, "Real-time Room-Firestore listeners unregistered.")
    }

    /**
     * Uploads or updates a Post to Firestore with ownership verification.
     */
    suspend fun syncPostToFirestore(post: Post, callerUserId: String? = null): Result<Unit> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        if (callerUserId != null && !post.isPagePost && !OwnershipUtils.isStrictOwner(callerUserId, post.authorId)) {   // a page post is checked by the server rules (owner or team)
            val err = "Ownership Violation: Caller $callerUserId is not authorized to sync post ${post.id} authored by ${post.authorId}"
            Log.e(TAG, err)
            return@withContext Result.failure(SecurityException(err))
        }
        try {
            val map = post.toFirestoreMap()
            fs.collection(COLLECTION_POSTS)
                .document(post.id)
                .set(map, SetOptions.merge())
                .await()
            _lastSyncTimestamp.value = System.currentTimeMillis()
            Log.d(TAG, "Synced post to Firestore: ${post.id}")
            Result.success(Unit)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to sync post ${post.id} to Firestore: ${e.message}")
            Result.failure(e)
        }
    }

    /**
     * Deletes a Post from Firestore with ownership verification.
     */
    suspend fun deletePostFromFirestore(postId: String, callerUserId: String? = null): Result<Unit> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        try {
            if (callerUserId != null) {
                val doc = fs.collection(COLLECTION_POSTS).document(postId).get().await()
                // A page post's authorId is the PAGE's id, never a real uid (see createPost), so it
                // can never equal callerUserId even for the page's own owner - checked by the server
                // rules instead (owner/admin/editor), same carve-out syncPostToFirestore already
                // makes above. Without this, deleting a page's post always "succeeds" locally
                // (Room has no such check) while silently never actually deleting it from Firestore.
                if (doc.getBoolean("isPagePost") != true) {
                    val authorId = doc.getString("authorId")
                    if (!OwnershipUtils.isStrictOwner(callerUserId, authorId)) {
                        val err = "Ownership Violation: Caller '$callerUserId' is not authorized to delete post $postId (authorId='$authorId')"
                        Log.e(TAG, err)
                        return@withContext Result.failure(SecurityException(err))
                    }
                }
            }
            fs.collection(COLLECTION_POSTS)
                .document(postId)
                .delete()
                .await()
            _lastSyncTimestamp.value = System.currentTimeMillis()
            Log.d(TAG, "Deleted post from Firestore: $postId")
            Result.success(Unit)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to delete post $postId from Firestore: ${e.message}")
            Result.failure(e)
        }
    }

    /**
     * One-shot fetch of all comments for a specific post from Cloud Firestore into Room.
     * Guarantees that any user opening the comments sheet sees all comments in real time.
     */
    suspend fun fetchCommentsForPost(postId: String): Result<List<Comment>> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        if (postId.isBlank()) return@withContext Result.success(emptyList())
        try {
            // 1. Fetch from subcollection /posts/{postId}/comments
            val subSnapshot = fs.collection(COLLECTION_POSTS)
                .document(postId)
                .collection(SUBCOLLECTION_COMMENTS)
                .orderBy("timestamp", Query.Direction.ASCENDING)
                .get()
                .await()
            val list = subSnapshot.documents.mapNotNull { it.toComment() }

            if (list.isNotEmpty() && commentDao != null) {
                commentDao.insertComments(list)
                Log.d(TAG, "Fetched ${list.size} comments for post $postId from Firestore into Room")
            }
            Result.success(list)
        } catch (e: Exception) {
            Log.w(TAG, "fetchCommentsForPost notice for post $postId: ${e.message}")
            Result.failure(e)
        }
    }

    /**
     * Attaches a real-time Firestore SnapshotListener for comments of a specific post.
     * When any user posts a comment, it is instantly written into the local Room DB.
     */
    fun listenToCommentsForPost(postId: String, scope: CoroutineScope): ListenerRegistration? {
        val fs = firestore ?: return null
        if (postId.isBlank()) return null
        return try {
            fs.collection(COLLECTION_POSTS)
                .document(postId)
                .collection(SUBCOLLECTION_COMMENTS)
                .orderBy("timestamp", Query.Direction.ASCENDING)
                .addSnapshotListener { snapshot, error ->
try {
                    if (error != null) {
                        Log.i(TAG, "Comments realtime listener notice: ${error.message}")
                        return@addSnapshotListener
                    }
                    if (snapshot != null) {
                        scope.launch(Dispatchers.IO) {
                            try {
                                val toInsert = mutableListOf<Comment>()
                                for (change in snapshot.documentChanges) {
                                    val comment = change.document.toComment()
                                    when (change.type) {
                                        DocumentChange.Type.ADDED,
                                        DocumentChange.Type.MODIFIED -> {
                                            if (comment != null) toInsert.add(comment)
                                        }
                                        DocumentChange.Type.REMOVED -> {
                                            commentDao?.deleteComment(change.document.id)
                                        }
                                    }
                                }
                                if (toInsert.isNotEmpty() && commentDao != null) {
                                    commentDao.insertComments(toInsert)
                                }
                            } catch (e: Exception) {
                                Log.w(TAG, "Failed to apply comment changes to Room: ${e.message}")
                            }
                        }
                    }
                
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
        } catch (e: Exception) {
            Log.w(TAG, "listenToCommentsForPost error: ${e.message}")
            null
        }
    }

    /**
     * Uploads or updates a marketplace Order to Firestore.
     */
    @Suppress("UNUSED_PARAMETER")
    suspend fun syncOrderToFirestore(order: Order): Result<Unit> = withContext(Dispatchers.IO) {
        // Orders are created and changed by the escrow server (money is involved) and by the
        // seller's accept/ship actions. The device never pushes a whole order document.
        Log.d(TAG, "syncOrderToFirestore skipped: orders are server-managed")
        Result.success(Unit)
    }

    /**
     * Records an immutable OrderTimelineEntry in Firestore under /orders/{orderId}/timeline/{eventId}
     */
    @Suppress("UNUSED_PARAMETER")
    suspend fun recordOrderTimelineEventToFirestore(event: OrderTimelineEntry): Result<Unit> = withContext(Dispatchers.IO) {
        // Timeline entries are written by the escrow server so history cannot be forged from a phone.
        Result.success(Unit)
    }

    /**
     * Fetches the complete Order History timeline directly from Firestore for full transparency.
     * Queries both the Order document and its 'timeline' subcollection.
     */
    suspend fun fetchOrderTimelineDirectlyFromFirestore(
        orderId: String,
        fallbackOrder: Order? = null
    ): FirestoreTimelineResult = withContext(Dispatchers.IO) {
        val startTime = System.currentTimeMillis()
        val fs = firestore
        val docPath = "$COLLECTION_ORDERS/$orderId"

        if (fs == null) {
            val synthesized = fallbackOrder?.let { synthesizeTimelineFromOrder(it) } ?: emptyList()
            return@withContext FirestoreTimelineResult(
                orderId = orderId,
                entries = synthesized,
                documentPath = docPath,
                isFromCache = true,
                hasPendingWrites = false,
                latencyMs = System.currentTimeMillis() - startTime,
                isCloudReachable = false,
                rawDocumentMap = fallbackOrder?.toFirestoreMap() ?: emptyMap(),
                errorMessage = "You are offline. Showing the history saved on this phone."
            )
        }

        try {
            // 1. Fetch live parent Order document
            val orderDoc = fs.collection(COLLECTION_ORDERS).document(orderId).get().await()
            val isFromCache = orderDoc.metadata.isFromCache()
            val hasPendingWrites = orderDoc.metadata.hasPendingWrites()
            val rawData = orderDoc.data ?: fallbackOrder?.toFirestoreMap() ?: emptyMap()
            val currentOrder = orderDoc.toOrder() ?: fallbackOrder

            // 2. Query timeline subcollection ordered chronologically
            val subcollectionSnapshot = fs.collection(COLLECTION_ORDERS)
                .document(orderId)
                .collection(SUBCOLLECTION_ORDER_TIMELINE)
                .orderBy("timestamp", Query.Direction.ASCENDING)
                .get()
                .await()

            val fetchedEntries = mutableListOf<OrderTimelineEntry>()
            for (doc in subcollectionSnapshot.documents) {
                try {
                    val entry = OrderTimelineEntry(
                        id = doc.getString("id") ?: doc.id,
                        orderId = doc.getString("orderId") ?: orderId,
                        status = doc.getString("status") ?: OrderStatus.PAID_PENDING_ACCEPTANCE,
                        escrowStatus = doc.getString("escrowStatus") ?: EscrowStatus.LOCKED,
                        title = doc.getString("title") ?: "Order Lifecycle Event",
                        description = doc.getString("description") ?: "",
                        timestamp = doc.getLong("timestamp") ?: System.currentTimeMillis(),
                        actorName = doc.getString("actorName") ?: "Salog Buyer Protection",
                        actorRole = doc.getString("actorRole") ?: "ESCROW_VAULT",
                        txHash = doc.getString("txHash"),
                        trackingNumber = doc.getString("trackingNumber"),
                        carrier = doc.getString("carrier"),
                        note = doc.getString("note"),
                        blockHeight = doc.getLong("blockHeight"),
                        rawCloudJson = doc.data?.toString(),
                        isVerifiedCloud = !isFromCache
                    )
                    fetchedEntries.add(entry)
                } catch (e: Exception) {
                    Log.w(TAG, "Error parsing timeline doc ${doc.id}: ${e.message}")
                }
            }

            // 3. If subcollection has no records yet, synthesize from order and persist
            val finalEntries = if (fetchedEntries.isEmpty() && currentOrder != null) {
                synthesizeTimelineFromOrder(currentOrder)
            } else {
                fetchedEntries
            }

            val latency = System.currentTimeMillis() - startTime
            FirestoreTimelineResult(
                orderId = orderId,
                entries = finalEntries,
                documentPath = docPath,
                isFromCache = isFromCache,
                hasPendingWrites = hasPendingWrites,
                latencyMs = latency,
                isCloudReachable = true,
                rawDocumentMap = rawData
            )
        } catch (e: Exception) {
            Log.w(TAG, "Exception fetching timeline directly from Firestore for $orderId: ${e.message}")
            val synthesized = fallbackOrder?.let { synthesizeTimelineFromOrder(it) } ?: emptyList()
            FirestoreTimelineResult(
                orderId = orderId,
                entries = synthesized,
                documentPath = docPath,
                isFromCache = true,
                hasPendingWrites = false,
                latencyMs = System.currentTimeMillis() - startTime,
                isCloudReachable = false,
                rawDocumentMap = fallbackOrder?.toFirestoreMap() ?: emptyMap(),
                errorMessage = "Cloud fetch note: ${e.localizedMessage ?: "Network unreachable"}. Showing local verified state."
            )
        }
    }

    /**
     * Synthesizes chronological status change milestones from an Order.
     */
    fun synthesizeTimelineFromOrder(order: Order): List<OrderTimelineEntry> {
        val list = mutableListOf<OrderTimelineEntry>()
        val baseTime = order.createdAt

        // Step 1: Initial Escrow Deposit
        list.add(
            OrderTimelineEntry(
                id = "${order.id}_step_1_deposit",
                orderId = order.id,
                status = OrderStatus.PAID_PENDING_ACCEPTANCE,
                escrowStatus = EscrowStatus.LOCKED,
                title = "Payment Authorized & Protected",
                description = "Buyer (${order.buyerName}) paid ₦${"%.2f".format(java.util.Locale.US, order.totalNgn)}. The money is held safely by Salog buyer protection until delivery is confirmed.",
                timestamp = baseTime,
                actorName = order.buyerName.ifEmpty { "Buyer" },
                actorRole = "BUYER",
                txHash = order.paystackReference.ifEmpty { null },
                note = "Payment verified."
            )
        )

        // Step 2: Seller Acceptance (if accepted, shipped, completed, or disputed)
        if (order.status in listOf(OrderStatus.ACCEPTED, OrderStatus.SHIPPED, OrderStatus.COMPLETED, OrderStatus.DISPUTED)) {
            val acceptTime = if (order.status == OrderStatus.ACCEPTED) order.updatedAt else baseTime + 1800000L
            list.add(
                OrderTimelineEntry(
                    id = "${order.id}_step_2_accepted",
                    orderId = order.id,
                    status = OrderStatus.ACCEPTED,
                    escrowStatus = EscrowStatus.LOCKED,
                    title = "Seller Accepted Order",
                    description = "Seller (${order.sellerName}) accepted order #${order.orderNumber} and initialized packaging & fulfillment.",
                    timestamp = acceptTime,
                    actorName = order.sellerName.ifEmpty { "Seller Store" },
                    actorRole = "SELLER",
                    note = null
                )
            )
        }

        // Step 3: Shipped / Dispatched (if shipped, completed, or disputed with tracking)
        if (order.status in listOf(OrderStatus.SHIPPED, OrderStatus.COMPLETED) || order.trackingNumber.isNotEmpty()) {
            val shipTime = if (order.status == OrderStatus.SHIPPED) order.updatedAt else baseTime + 7200000L
            list.add(
                OrderTimelineEntry(
                    id = "${order.id}_step_3_shipped",
                    orderId = order.id,
                    status = OrderStatus.SHIPPED,
                    escrowStatus = EscrowStatus.LOCKED,
                    title = "Package Dispatched with Carrier",
                    description = "Package handed over to carrier '${order.carrier}'. Live tracking assigned: ${order.trackingNumber}.",
                    timestamp = shipTime,
                    actorName = order.carrier,
                    actorRole = "CARRIER",
                    trackingNumber = order.trackingNumber,
                    carrier = order.carrier,
                    note = "Destination: ${order.deliveryAddress}"
                )
            )
        }

        // Step 4: Dispute Opened (if disputed)
        if (order.status == OrderStatus.DISPUTED || order.escrowStatus == EscrowStatus.DISPUTED) {
            val disputeTime = order.disputeTimestamp ?: order.updatedAt
            list.add(
                OrderTimelineEntry(
                    id = "${order.id}_step_dispute",
                    orderId = order.id,
                    status = OrderStatus.DISPUTED,
                    escrowStatus = EscrowStatus.DISPUTED,
                    title = "Buyer Protection Dispute Opened & Payment On Hold",
                    description = "Dispute raised: '${order.disputeReason ?: "Item issue under review"}'. The money is frozen until Salog reviews the case.",
                    timestamp = disputeTime,
                    actorName = "Salog Support",
                    actorRole = "MEDIATOR",
                    note = null
                )
            )
        }

        // Step 5: Completed / Escrow Released
        if (order.status == OrderStatus.COMPLETED) {
            list.add(
                OrderTimelineEntry(
                    id = "${order.id}_step_4_completed",
                    orderId = order.id,
                    status = OrderStatus.COMPLETED,
                    escrowStatus = EscrowStatus.RELEASED,
                    title = "Delivery Confirmed & Payment Released",
                    description = "Buyer (${order.buyerName}) confirmed receipt. The money was released to the seller.",
                    timestamp = order.updatedAt,
                    actorName = "Salog Buyer Protection",
                    actorRole = "ESCROW_VAULT",
                    note = null
                )
            )
        }

        // Step 6: Cancelled / Escrow Refunded
        if (order.status == OrderStatus.CANCELLED) {
            list.add(
                OrderTimelineEntry(
                    id = "${order.id}_step_cancelled",
                    orderId = order.id,
                    status = OrderStatus.CANCELLED,
                    escrowStatus = EscrowStatus.REFUNDED,
                    title = "Order Cancelled & Payment Refunded",
                    description = "Order #${order.orderNumber} was cancelled. The money is being returned to the buyer (₦${"%.2f".format(java.util.Locale.US, order.totalNgn)}).",
                    timestamp = order.updatedAt,
                    actorName = "Salog Buyer Protection",
                    actorRole = "ESCROW_VAULT",
                    note = null
                )
            )
        }

        return list.sortedBy { it.timestamp }
    }

    private fun createTimelineEntryForCurrentOrderState(order: Order): OrderTimelineEntry {
        val eventId = "${order.id}_${order.status}_${System.currentTimeMillis()}"
        return when (order.status) {
            OrderStatus.PAID_PENDING_ACCEPTANCE -> OrderTimelineEntry(
                id = eventId,
                orderId = order.id,
                status = order.status,
                escrowStatus = order.escrowStatus,
                title = "Payment Authorized & Protected",
                description = "Payment of ₦${"%.2f".format(java.util.Locale.US, order.totalNgn)} is held safely by Salog buyer protection.",
                timestamp = order.createdAt,
                actorName = order.buyerName.ifEmpty { "Buyer" },
                actorRole = "BUYER",
                txHash = order.paystackReference.ifEmpty { null }
            )
            OrderStatus.ACCEPTED -> OrderTimelineEntry(
                id = eventId,
                orderId = order.id,
                status = order.status,
                escrowStatus = order.escrowStatus,
                title = "Seller Accepted Order",
                description = "Seller (${order.sellerName}) accepted order #${order.orderNumber}.",
                timestamp = order.updatedAt,
                actorName = order.sellerName.ifEmpty { "Seller" },
                actorRole = "SELLER"
            )
            OrderStatus.SHIPPED -> OrderTimelineEntry(
                id = eventId,
                orderId = order.id,
                status = order.status,
                escrowStatus = order.escrowStatus,
                title = "Dispatched with Carrier",
                description = "Handed to ${order.carrier} with tracking: ${order.trackingNumber}",
                timestamp = order.updatedAt,
                actorName = order.carrier,
                actorRole = "CARRIER",
                trackingNumber = order.trackingNumber,
                carrier = order.carrier
            )
            OrderStatus.COMPLETED -> OrderTimelineEntry(
                id = eventId,
                orderId = order.id,
                status = order.status,
                escrowStatus = order.escrowStatus,
                title = "Delivery Confirmed & Payment Released",
                description = "Money released to the seller after delivery was confirmed.",
                timestamp = order.updatedAt,
                actorName = "Salog Buyer Protection",
                actorRole = "ESCROW_VAULT"
            )
            OrderStatus.DISPUTED -> OrderTimelineEntry(
                id = eventId,
                orderId = order.id,
                status = order.status,
                escrowStatus = order.escrowStatus,
                title = "Buyer Protection Dispute Opened",
                description = "Dispute registered: ${order.disputeReason ?: "Under mediation"}",
                timestamp = order.disputeTimestamp ?: order.updatedAt,
                actorName = "Salog Support",
                actorRole = "MEDIATOR"
            )
            OrderStatus.CANCELLED -> OrderTimelineEntry(
                id = eventId,
                orderId = order.id,
                status = order.status,
                escrowStatus = order.escrowStatus,
                title = "Order Cancelled & Payment Refunded",
                description = "Money is being returned to the buyer.",
                timestamp = order.updatedAt,
                actorName = "Salog Buyer Protection",
                actorRole = "ESCROW_VAULT"
            )
            else -> OrderTimelineEntry(
                id = eventId,
                orderId = order.id,
                status = order.status,
                escrowStatus = order.escrowStatus,
                title = "Order Updated",
                description = "Order status updated to ${order.status}",
                timestamp = order.updatedAt,
                actorName = "System",
                actorRole = "ESCROW_VAULT"
            )
        }
    }

    /**
     * Uploads or updates a marketplace Product listing to Firestore with ownership verification.
     */
    suspend fun syncProductToFirestore(product: Product, callerUserId: String? = null, callerRunsPage: Boolean = false): Result<Unit> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        // [callerRunsPage]: the repository has established that the caller is the owner or an admin
        // of this listing's Page. Without it a Page admin was always refused here - a Page's listing
        // carries the OWNER's uid as sellerId (see ListingRules.mayWrite).
        if (callerUserId != null && !com.example.util.ListingRules.mayWrite(callerUserId, product.sellerId, product.pageId, callerRunsPage, OwnershipUtils.INSECURE_PLACEHOLDER_IDS)) {
            val err = "Ownership Violation: Caller '$callerUserId' is not authorized to modify product ${product.id} (sellerId='${product.sellerId}')"
            Log.e(TAG, err)
            return@withContext Result.failure(SecurityException(err))
        }
        try {
            val map = product.toFirestoreMap()
            fs.collection(COLLECTION_PRODUCTS)
                .document(product.id)
                .set(map, SetOptions.merge())
                .await()
            _lastSyncTimestamp.value = System.currentTimeMillis()
            Log.d(TAG, "Synced product to Firestore: ${product.id} - ${product.title} (${product.priceNgn})")
            Result.success(Unit)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to sync product ${product.id} to Firestore: ${e.message}")
            Result.failure(e)
        }
    }

    /**
     * Reads these listings from Firestore into the phone's store - the ones the server's marketplace
     * list names that the phone does not hold. The phone's live query holds only the newest few
     * hundred listings; before this, an older listing could never be shown at all (defect D1 in
     * design/marketplace-catalog.md). 30 at a time (Firestore's most for one "in" query).
     * Answers how many were read; a failure leaves the store as it was.
     */
    suspend fun fetchProductsIntoRoom(ids: List<String>): Int = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext 0
        val pDao = productDao ?: return@withContext 0
        var n = 0
        try {
            for (part in ids.distinct().chunked(30)) {
                val snap = fs.collection(COLLECTION_PRODUCTS).whereIn(com.google.firebase.firestore.FieldPath.documentId(), part).get().await()
                val found = snap.documents.mapNotNull { it.toProduct() }
                if (found.isNotEmpty()) pDao.insertProducts(found)
                n += found.size
            }
        } catch (e: Exception) {
            Log.w(TAG, "Could not read listings by id: ${e.message}")
        }
        n
    }

    /**
     * Reads ONE listing as Firestore has it now into the phone's store - a product page opened from
     * a notification, a link or a saved list, whose listing the phone does not hold (it keeps the
     * newest few hundred live), or holds an old copy of (a price changed since). true = it is there
     * now; false = Firestore no longer has it (and neither does the store, from now); null = could
     * not be read (offline): the store is left as it was.
     */
    suspend fun refreshProduct(id: String): Boolean? = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext null
        val pDao = productDao ?: return@withContext null
        try {
            val doc = fs.collection(COLLECTION_PRODUCTS).document(id).get().await()
            val p = if (doc.exists()) doc.toProduct() else null
            if (p != null) { pDao.insertProducts(listOf(p)); true } else { pDao.deleteProduct(id); false }
        } catch (e: Exception) {
            Log.w(TAG, "Could not read listing $id: ${e.message}")
            null
        }
    }

    /**
     * Reads EVERY listing of one shop - a person's own ([sellerId], not those of a Page they own) or
     * a Page's ([pageId]) - into the phone's store, and takes out of the store that shop's listings
     * Firestore no longer has. So a shop's page, and the seller's own list of their listings, are
     * complete however old a listing is (defect D1). Answers false if it could not be read.
     */
    suspend fun refreshShopListings(sellerId: String?, pageId: String?): Boolean = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext false
        val pDao = productDao ?: return@withContext false
        try {
            val q = if (!pageId.isNullOrBlank()) fs.collection(COLLECTION_PRODUCTS).whereEqualTo("pageId", pageId)
                    else if (!sellerId.isNullOrBlank()) fs.collection(COLLECTION_PRODUCTS).whereEqualTo("sellerId", sellerId)
                    else return@withContext false
            val docs = q.limit(1000).get().await().documents
            val found = docs.mapNotNull { it.toProduct() }.filter { if (!pageId.isNullOrBlank()) it.isPageShop else !it.isPageShop }
            if (found.isNotEmpty()) pDao.insertProducts(found)
            if (docs.size < 1000) {   // the whole shop was read: what the store holds beyond it is gone from Firestore
                val have = found.map { it.id }.toHashSet()
                val held = if (!pageId.isNullOrBlank()) pDao.getProductsByPageShop(pageId).first() else pDao.getProductsByPersonalShop(sellerId!!).first()
                for (p in held) if (p.id !in have) pDao.deleteProduct(p.id)
            }
            true
        } catch (e: Exception) {
            Log.w(TAG, "Could not read a shop's listings: ${e.message}")
            false
        }
    }

    /**
     * Deletes a marketplace Product from Firestore with ownership verification.
     */
    suspend fun deleteProductFromFirestore(productId: String, callerUserId: String? = null, callerRunsPage: Boolean = false): Result<Unit> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        try {
            if (callerUserId != null) {
                val doc = fs.collection(COLLECTION_PRODUCTS).document(productId).get().await()
                val sellerId = doc.getString("sellerId")
                // The Page is read from the server's copy of the listing, not from what this phone holds.
                if (!com.example.util.ListingRules.mayWrite(callerUserId, sellerId, doc.getString("pageId"), callerRunsPage, OwnershipUtils.INSECURE_PLACEHOLDER_IDS)) {
                    val err = "Ownership Violation: Caller '$callerUserId' is not authorized to delete product $productId (sellerId='$sellerId')"
                    Log.e(TAG, err)
                    return@withContext Result.failure(SecurityException(err))
                }
            }
            fs.collection(COLLECTION_PRODUCTS)
                .document(productId)
                .delete()
                .await()
            _lastSyncTimestamp.value = System.currentTimeMillis()
            Log.d(TAG, "Deleted product from Firestore: $productId")
            Result.success(Unit)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to delete product $productId from Firestore: ${e.message}")
            Result.failure(e)
        }
    }

    // (A function that read the WHOLE products collection in one go, and one further down that wrote
    // every listing held on this phone back to Firestore, stood here. Nothing called either; both were
    // removed on 26 November 2026 so that nothing ever does - see design/marketplace-catalog.md.)

    /**
     * Pushes all local Room posts to Firestore in a batch/parallel write.
     */
    suspend fun pushAllLocalPostsToFirestore(): Result<Int> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        _syncStatus.value = FirestoreSyncStatus.Syncing
        try {
            val localPosts = postDao.getAllPostsSnapshot()
            var count = 0
            for (post in localPosts) {
                fs.collection(COLLECTION_POSTS)
                    .document(post.id)
                    .set(post.toFirestoreMap(), SetOptions.merge())
                    .await()
                count++
            }
            _lastSyncTimestamp.value = System.currentTimeMillis()
            _syncStatus.value = FirestoreSyncStatus.Success("Synced $count posts")
            Result.success(count)
        } catch (e: Exception) {
            Log.w(TAG, "Error pushing local posts to Firestore", e)
            _syncStatus.value = FirestoreSyncStatus.Error("Failed to push posts: ${e.message}")
            Result.failure(e)
        }
    }

    /**
     * Pushes all local Room orders to Firestore.
     */
    suspend fun pushAllLocalOrdersToFirestore(): Result<Int> = withContext(Dispatchers.IO) {
        // Orders are server-managed: pull instead of push.
        Result.success(0)
    }

    /** Whether THIS phone liked a post is private; a fresh copy from the server must not wipe it. */
    private suspend fun keepLocalLikes(posts: List<Post>): List<Post> {
        val liked = try { postDao.getLikedPostIds().toSet() } catch (_: Throwable) { emptySet() }
        if (liked.isEmpty()) return posts
        return posts.map { if (it.id in liked) it.copy(isLiked = true) else it }
    }

    /**
     * Manual one-off fetch from Firestore into Room for initial load or manual refresh.
     * Limits initial query to 25 posts to prevent bulk download overhead.
     */
    suspend fun pullRemoteUpdates(): Result<Pair<Int, Int>> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        _syncStatus.value = FirestoreSyncStatus.Syncing
        try {
            val postsSnapshot = fs.collection(COLLECTION_POSTS)
                .orderBy("timestamp", Query.Direction.DESCENDING)
                .limit(15)
                .get().await()
            val posts = postsSnapshot.documents.mapNotNull { it.toPost() }
            if (posts.isNotEmpty()) {
                postDao.insertPosts(keepLocalLikes(posts))
            }

            var ordersCount = 0
            val myUid = try {
                com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid.orEmpty()
            } catch (_: Throwable) { "" }
            if (myUid.isNotBlank()) {
                try {
                    val asBuyer = fs.collection(COLLECTION_ORDERS).whereEqualTo("buyerId", myUid).get().await().documents
                    val asSeller = fs.collection(COLLECTION_ORDERS).whereEqualTo("sellerId", myUid).get().await().documents
                    for (doc in (asBuyer + asSeller).distinctBy { it.id }) {
                        doc.toOrder()?.let { order ->
                            orderDao.insertOrder(order)
                            ordersCount++
                        }
                    }
                } catch (e: Throwable) {
                    Log.d(TAG, "Orders pull notice: ${e.message}")
                }
            }

            // Products are kept fresh by startProductsSync(); no extra 300-document read here.
            val productsCount = 0

            val now = System.currentTimeMillis()
            _lastSyncTimestamp.value = now
            _syncStatus.value = FirestoreSyncStatus.Success("Pulled ${posts.size} posts, $ordersCount orders, and $productsCount products")
            Result.success(Pair(posts.size, ordersCount))
        } catch (e: Exception) {
            Log.w(TAG, "Error pulling remote updates from Firestore", e)
            _syncStatus.value = FirestoreSyncStatus.Error("Pull failed: ${e.message}")
            Result.failure(e)
        }
    }

    /**
     * Lazily fetches the next page of 10 items using document cursor (startAfter)
     * for seamless infinite scroll pagination.
     */
    suspend fun fetchMoreRemotePosts(beforeTimestamp: Long = 0L, limit: Long = 10L): Result<Int> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        try {
            val baseQuery = fs.collection(COLLECTION_POSTS)
                .orderBy("timestamp", Query.Direction.DESCENDING)

            // Always continue strictly OLDER than the oldest post we hold locally.
            // (A shared cursor was overwritten by realtime/fresh syncs and made paging repeat itself.)
            val pageQuery = if (beforeTimestamp > 0L) {
                baseQuery.startAfter(beforeTimestamp).limit(limit)
            } else {
                baseQuery.limit(limit)
            }

            val snapshot = pageQuery.get().await()
            val posts = snapshot.documents.mapNotNull { it.toPost() }
            if (posts.isNotEmpty()) {
                postDao.insertPosts(keepLocalLikes(posts))
            }
            Result.success(posts.size)
        } catch (e: Exception) {
            Log.d(TAG, "fetchMoreRemotePosts notice: ${e.message}")
            Result.failure(e)
        }
    }

    /** Downloads specific posts by id (the ones the server picked for this person) and stores them on the phone. */
    suspend fun fetchPostsByIds(ids: List<String>): Int = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext 0
        var stored = 0
        // Each group of 10 is fetched on its own: one group hitting a network blip used to abort every
        // later group too (a single try/catch around the whole loop), so one bad id could silently wipe
        // out a whole batch of otherwise-fine videos/posts requested in the same call.
        for (chunk in ids.distinct().chunked(10)) {
            try {
                val snap = fs.collection(COLLECTION_POSTS)
                    .whereIn(com.google.firebase.firestore.FieldPath.documentId(), chunk).get().await()
                val posts = snap.documents.mapNotNull { it.toPost() }
                if (posts.isNotEmpty()) { postDao.insertPosts(keepLocalLikes(posts)); stored += posts.size }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.d(TAG, "fetchPostsByIds notice: ${e.message}")
            }
        }
        stored
    }

    /**
     * Prioritizes querying fresh posts created since [sinceTimestamp] (last session).
     * Newly fetched posts land cleanly at the top of the feed without bloating local storage.
     * Offline-first: Falls back gracefully if network is unavailable.
     */
    suspend fun fetchFreshPosts(sinceTimestamp: Long, limit: Long = 15L): Result<List<Post>> = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext Result.failure(IllegalStateException("Could not reach the server. Check your internet and try again."))
        try {
            val baseQuery = fs.collection(COLLECTION_POSTS)
                .orderBy("timestamp", Query.Direction.DESCENDING)

            val freshQuery = if (sinceTimestamp > 0L) {
                baseQuery.whereGreaterThan("timestamp", sinceTimestamp).limit(limit)
            } else {
                baseQuery.limit(limit)
            }

            val snapshot = freshQuery.get().await()
            val posts = snapshot.documents.mapNotNull { it.toPost() }
            if (posts.isNotEmpty()) {
                postDao.insertPosts(keepLocalLikes(posts))
            }
            Log.d(TAG, "Freshness query: retrieved ${posts.size} fresh posts since timestamp $sinceTimestamp")
            Result.success(posts)
        } catch (e: Exception) {
            Log.i(TAG, "fetchFreshPosts notice (offline fallback active): ${e.message}")
            Result.failure(e)
        }
    }
}

// -------------------------------------------------------------
// Mapping Extensions between Room Data Classes and Firestore
// -------------------------------------------------------------

fun Post.toFirestoreMap(): Map<String, Any?> = mapOf(
    "id" to id,
    "authorId" to authorId,
    "authorName" to authorName,
    "authorUsername" to authorUsername,
    "authorAvatar" to authorAvatar,
    "content" to content,
    "mediaUrlsJson" to mediaUrlsJson,
    "mediaType" to mediaType,
    "timestamp" to timestamp,
    "isPagePost" to isPagePost,
    "pageId" to pageId,
    "pageName" to pageName,
    "category" to category,
    "tags" to tags,
    "productId" to productId
)

fun DocumentSnapshot.toPost(): Post? {
    val docId = id.ifBlank { getString("id") ?: return null }
    return try {
        @Suppress("UNCHECKED_CAST")
        val rawTags = (get("tags") as? List<*>)?.mapNotNull { it?.toString() } ?: emptyList()
        Post(
            id = docId,
            authorId = getString("authorId") ?: "",
            authorName = getString("authorName") ?: "Salog Member",
            authorUsername = getString("authorUsername") ?: "user",
            authorAvatar = getString("authorAvatar") ?: "",
            content = getString("content") ?: "",
            mediaUrlsJson = getString("mediaUrlsJson") ?: "",
            mediaType = getString("mediaType") ?: "TEXT",
            likesCount = getLong("likesCount")?.toInt() ?: 0,
            commentsCount = getLong("commentsCount")?.toInt() ?: 0,
            viewsCount = getLong("viewsCount")?.toInt() ?: 0,
            piTipsTotal = getDouble("piTipsTotal") ?: 0.0,
            timestamp = getLong("timestamp") ?: System.currentTimeMillis(),
            isLiked = false, // like state is per-phone; kept locally by keepLocalLikes()
            isPagePost = getBoolean("isPagePost") ?: false,
            pageId = getString("pageId"),
            pageName = getString("pageName"),
            category = getString("category") ?: "general_community",
            tags = rawTags,
            productId = getString("productId") ?: ""
        )
    } catch (e: Exception) {
        Log.w("FirestoreSyncHelper", "Error converting document to Post: ${e.message}")
        null
    }
}

fun DocumentSnapshot.toOrder(): Order? {
    val docId = id.ifBlank { getString("id") ?: return null }
    return try {
        val total = getDouble("totalNgn") ?: 0.0
        val unitPrice = getDouble("unitPriceNgn") ?: getDouble("unitPricePi") ?: 0.0
        // No delivery fee recorded on the order = 0, the way parseOrderFromFirestore() in
        // SalogRepository already reads it. This used to fill in 1,500 - an amount nobody was
        // charged - which then showed on the order as its delivery fee.
        val deliveryFee = getDouble("deliveryFeeNgn") ?: getDouble("deliveryFeePi") ?: 0.0
        val escrowFee = getDouble("escrowFeeNgn") ?: getDouble("escrowFeePi") ?: 0.0
        val email = getString("buyerEmail") ?: getString("buyerPiWallet") ?: ""
        val ref = getString("paystackReference") ?: getString("txHash") ?: ""
        Order(
            id = docId,
            orderNumber = getString("orderNumber") ?: docId,
            productId = getString("productId") ?: "",
            productTitle = getString("productTitle") ?: "",
            productImage = getString("productImage") ?: "",
            unitPriceNgn = unitPrice,
            quantity = getLong("quantity")?.toInt() ?: 1,
            variant = getString("variant") ?: "",
            deliveryFeeNgn = deliveryFee,
            escrowFeeNgn = escrowFee,
            totalNgn = total,
            buyerId = getString("buyerId") ?: "",
            buyerName = getString("buyerName") ?: "",
            buyerEmail = email,
            buyerPhone = getString("buyerPhone") ?: "",
            sellerId = getString("sellerId") ?: "",
            sellerName = getString("sellerName") ?: "",
            isPageShop = getBoolean("isPageShop") ?: false,
            pageId = getString("pageId"),
            pageName = getString("pageName"),
            deliveryAddress = getString("deliveryAddress") ?: "",
            status = getString("status") ?: OrderStatus.PAID,
            paystackReference = ref,
            paymentMethod = getString("paymentMethod") ?: "CARD",
            trackingNumber = getString("trackingNumber") ?: "",
            carrier = getString("carrier") ?: "Courier",
            createdAt = getLong("createdAt") ?: System.currentTimeMillis(),
            updatedAt = getLong("updatedAt") ?: System.currentTimeMillis(),
            acceptedAt = getLong("acceptedAt"),
            shippedAt = getLong("shippedAt"),
            escrowStatus = getString("escrowStatus") ?: EscrowStatus.LOCKED,
            disputeReason = getString("disputeReason"),
            disputeTimestamp = getLong("disputeTimestamp"),
            escrowContractAddress = getString("escrowContractAddress") ?: "PAYSTACK_ESCROW_NGN_VAULT",
            itemsJson = getString("itemsJson") ?: "",
            // Same reasoning as shipViaGigLogistics on toProduct() just below: without this, every
            // order that arrives through this realtime-listener sync path (rather than the pull-based
            // parseOrderFromFirestore() in SalogRepository.kt) would silently fall back to false,
            // quietly putting a GIGL order's Ship dialog back into the manual tracking-number form.
            shipViaGigLogistics = getBoolean("shipViaGigLogistics") ?: false,
            // Same reasoning again - without these, a GIGL order arriving through this realtime path
            // would silently lose which pickup mode/branch was actually booked for it, same class of
            // bug as shipViaGigLogistics just above.
            sellerGiglPickupMode = (getString("sellerGiglPickupMode") ?: "").ifBlank { "BRANCH" },
            sellerGiglStationName = getString("sellerGiglStationName") ?: "",
            sellerGiglStateName = getString("sellerGiglStateName") ?: ""
        )
    } catch (e: Exception) {
        Log.w("FirestoreSyncHelper", "Error converting document to Order: ${e.message}")
        null
    }
}

fun DocumentSnapshot.toProduct(): Product? {
    val docId = id.ifBlank { getString("id") ?: return null }
    return try {
        val price = getDouble("priceNgn") ?: getDouble("pricePi") ?: 0.0
        // No delivery fee on the listing = 0: that is what the server charges for it
        // (Number(p.deliveryFeeNgn) || 0 in functions/index.js). This used to fill in 1,500, so
        // for such a listing the app showed a total 1,500 above the one the server would charge.
        val deliveryFee = getDouble("deliveryFeeNgn") ?: getDouble("deliveryFeePi") ?: 0.0
        Product(
            id = docId,
            title = getString("title") ?: "",
            description = getString("description") ?: "",
            priceNgn = price,
            stock = getLong("stock")?.toInt() ?: 1,
            // Missing here meant this always fell back to the Product() default of true on every
            // sync - Firestore stayed correct, but Room's REPLACE-on-conflict upsert (insertProducts,
            // called below and from the bulk fetch further down) overwrote the previously-correct
            // local row the moment a paused product round-tripped through this listener, so it could
            // silently reappear as "for sale" in buyer-facing Room queries (Daos.kt's isActive = 1
            // filters) even though Firestore and the seller's own toggle still said paused. The
            // backend independently re-checks isActive at checkout (functions/index.js), so this was
            // never a money-safety issue - just the seller's pause looking like it didn't take.
            isActive = getBoolean("isActive") ?: true,
            variantsJson = getString("variantsJson") ?: "",
            imageUrlsJson = getString("imageUrlsJson") ?: "",
            sellerId = getString("sellerId") ?: "",
            sellerName = getString("sellerName") ?: "",
            sellerAvatar = getString("sellerAvatar") ?: "",
            isPageShop = getBoolean("isPageShop") ?: false,
            pageId = getString("pageId"),
            pageName = getString("pageName"),
            category = getString("category") ?: "Electronics",
            deliveryFeeNgn = deliveryFee,
            deliveryDays = getString("deliveryDays") ?: "2-4 business days",
            deliveryZonesJson = getString("deliveryZonesJson") ?: "",
            // Without these two, every product coming through this sync path (the normal
            // marketplace feed, and a seller reopening their own listing after it round-trips
            // through Firestore) would silently fall back to the Product() defaults below
            // (false / 1.0) regardless of what is actually stored - quietly hiding the GIG
            // Logistics picker from buyers and resetting the seller's own toggle on re-open.
            shipViaGigLogistics = getBoolean("shipViaGigLogistics") ?: false,
            weightKg = getDouble("weightKg") ?: 1.0,
            // Absent (null) on every listing saved before this feature existed, and on any GIGL
            // listing that simply uses plain weight - same "missing means off" default as every
            // other optional field read here.
            giglBoxDescription = getString("giglBoxDescription"),
            giglBoxLengthCm = getDouble("giglBoxLengthCm"),
            giglBoxHeightCm = getDouble("giglBoxHeightCm"),
            giglBoxWidthCm = getDouble("giglBoxWidthCm"),
            rating = (getDouble("rating") ?: 0.0).toFloat(),
            reviewsCount = getLong("reviewsCount")?.toInt() ?: 0,
            soldCount = getLong("soldCount")?.toInt() ?: 0,
            createdAt = getLong("createdAt") ?: System.currentTimeMillis(),
            videoUrl = getString("videoUrl") ?: ""
        )
    } catch (e: Exception) {
        Log.w("FirestoreSyncHelper", "Error converting document to Product: ${e.message}")
        null
    }
}

fun Comment.toFirestoreMap(): Map<String, Any?> = mapOf(
    "id" to id,
    "postId" to postId,
    "authorId" to authorId,
    "authorName" to authorName.ifBlank { "Salog Member" },
    "authorAvatar" to authorAvatar,
    "content" to content,
    "timestamp" to timestamp,
    "parentId" to parentId,
    "replyToId" to replyToId,
    "replyToName" to replyToName,
    "likesCount" to likesCount,
    "repliesCount" to repliesCount,
    "authorPageId" to authorPageId,
    "authorPageName" to authorPageName,
    "authorPageAvatar" to authorPageAvatar
)

fun DocumentSnapshot.toComment(): Comment? {
    val docId = id.ifBlank { getString("id") ?: return null }
    val pId = getString("postId") ?: return null
    val body = getString("content") ?: return null
    return try {
        Comment(
            id = docId,
            postId = pId,
            authorId = getString("authorId") ?: "",
            authorName = getString("authorName")?.ifBlank { "Salog Member" } ?: "Salog Member",
            authorAvatar = getString("authorAvatar").orEmpty(),
            content = body,
            timestamp = getLong("timestamp") ?: System.currentTimeMillis(),
            parentId = getString("parentId").orEmpty(),
            replyToId = getString("replyToId").orEmpty(),
            replyToName = getString("replyToName").orEmpty(),
            likesCount = (getLong("likesCount") ?: 0L).toInt().coerceAtLeast(0),
            repliesCount = (getLong("repliesCount") ?: 0L).toInt().coerceAtLeast(0),
            authorPageId = getString("authorPageId").orEmpty(),
            authorPageName = getString("authorPageName").orEmpty(),
            authorPageAvatar = getString("authorPageAvatar").orEmpty()
        )
    } catch (e: Exception) {
        Log.w("FirestoreSyncHelper", "Error converting document to Comment: ${e.message}")
        null
    }
}


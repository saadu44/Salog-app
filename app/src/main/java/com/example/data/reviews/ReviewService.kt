package com.example.data.reviews

import com.example.data.repository.SalogRepository
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await
import org.json.JSONArray
import org.json.JSONObject

/** A real buyer's review of a product. Doc id = the order id (one review per order). */
data class ProductReview(
    val orderId: String,
    val productId: String,
    val buyerId: String,
    val buyerName: String,
    val buyerAvatar: String,
    val sellerId: String,
    val rating: Int,
    val text: String,
    val imageUrls: List<String>,
    val sellerReply: String,
    val createdAt: Long
)

/** An order the signed-in buyer received and has not reviewed yet. */
data class ReviewableOrder(val orderId: String, val productId: String, val productTitle: String, val productImage: String)

/** A seller's reputation across their whole shop, not just one product. */
data class SellerStats(val rating: Float, val reviewsCount: Int, val totalSales: Int)

/** One product's own rating/reviewsCount/soldCount, as already stored on its Firestore doc. */
data class ProductRatingSummary(val rating: Double, val reviewsCount: Int, val soldCount: Int)

/**
 * Rolls up a seller's whole catalog into one reputation figure. Pulled out of [ReviewService.sellerStats]
 * as a plain function (no Firestore involved) so it has a real, fast unit test -- this is the one part of
 * the feature that is pure arithmetic and can be checked without a server or a device.
 */
fun aggregateSellerStats(perProduct: List<ProductRatingSummary>): SellerStats {
    var totalSales = 0
    var reviewsCount = 0
    var weightedRatingSum = 0.0
    for (p in perProduct) {
        totalSales += p.soldCount.coerceAtLeast(0)
        val rc = p.reviewsCount.coerceAtLeast(0)
        if (rc > 0) {
            reviewsCount += rc
            weightedRatingSum += p.rating * rc
        }
    }
    val rating = if (reviewsCount > 0) (weightedRatingSum / reviewsCount).toFloat() else 0f
    return SellerStats(rating, reviewsCount, totalSales)
}

/** Reads reviews straight from Firestore; writes go through the Salog server, which checks the purchase. */
object ReviewService {
    private val db get() = FirebaseFirestore.getInstance()

    fun reviewsFlow(productId: String): Flow<List<ProductReview>> = callbackFlow {
        val reg = db.collection("products").document(productId).collection("reviews")
            .orderBy("createdAt", Query.Direction.DESCENDING).limit(60)
            .addSnapshotListener { snap, _ ->
                val list = snap?.documents?.mapNotNull { d ->
                    try {
                        ProductReview(
                            orderId = d.id,
                            productId = productId,
                            buyerId = d.getString("buyerId") ?: "",
                            buyerName = d.getString("buyerName") ?: "Buyer",
                            buyerAvatar = d.getString("buyerAvatar") ?: "",
                            sellerId = d.getString("sellerId") ?: "",
                            rating = (d.getLong("rating") ?: 0L).toInt().coerceIn(1, 5),
                            text = d.getString("text") ?: "",
                            imageUrls = (d.get("imageUrls") as? List<*>)?.filterIsInstance<String>() ?: emptyList(),
                            sellerReply = d.getString("sellerReply") ?: "",
                            createdAt = d.getLong("createdAt") ?: 0L
                        )
                    } catch (_: Throwable) { null }
                } ?: emptyList()
                trySend(list)
            }
        awaitClose { reg.remove() }
    }

    /** Orders of [productId] this buyer already received (delivery confirmed) and has not reviewed. */
    suspend fun reviewableOrders(productId: String, buyerId: String): List<ReviewableOrder> {
        if (productId.isBlank() || buyerId.isBlank()) return emptyList()
        return try {
            // A cart order names only its FIRST item in productId; the others are in itemsJson - so a
            // buyer's orders are read and the item looked for in both (until 26 November 2026 only a
            // cart order's first item could be reviewed).
            // The buyer's 300 newest orders (index orders: buyerId, createdAt). It was any 300 of them,
            // so someone with more could find a recent purchase missing here and be unable to review
            // it. Without the index the query is refused, and any 300 are read as before.
            val mine = db.collection("orders").whereEqualTo("buyerId", buyerId)
            val orders = (try { mine.orderBy("createdAt", Query.Direction.DESCENDING).limit(300).get().await().documents }
                          catch (e: kotlinx.coroutines.CancellationException) { throw e }
                          catch (_: Throwable) { mine.limit(300).get().await().documents })
                .filter { it.getString("status") == "COMPLETED" && it.getString("escrowStatus") == "RELEASED" }
                .filter { it.getString("productId") == productId || orderHasItem(it.getString("itemsJson").orEmpty(), productId) }
            orders.filter { o ->
                !db.collection("products").document(productId).collection("reviews").document(o.id).get().await().exists()
            }.map {
                ReviewableOrder(it.id, productId, it.getString("productTitle") ?: "", it.getString("productImage") ?: "")
            }
        } catch (_: Throwable) { emptyList() }
    }

    private fun orderHasItem(itemsJson: String, productId: String): Boolean = try {
        if (itemsJson.isBlank()) false else {
            val arr = JSONArray(itemsJson)
            (0 until arr.length()).any { arr.optJSONObject(it)?.optString("productId") == productId }
        }
    } catch (_: Throwable) { false }

    suspend fun hasReview(productId: String, orderId: String): Boolean = try {
        db.collection("products").document(productId).collection("reviews").document(orderId).get().await().exists()
    } catch (_: Throwable) { true }

    /**
     * A seller's overall rating and total sales, rolled up from every product they sell.
     * Each product already keeps its own running average (see /api/reviews on the server),
     * so this just reads all of a seller's products once and combines them -- no separate
     * counter to maintain, nothing that can drift out of sync on its own.
     */
    suspend fun sellerStats(sellerId: String): SellerStats {
        if (sellerId.isBlank()) return SellerStats(0f, 0, 0)
        return try {
            val docs = db.collection("products").whereEqualTo("sellerId", sellerId).limit(500).get().await().documents
            aggregateSellerStats(docs.map { d ->
                ProductRatingSummary(
                    rating = d.getDouble("rating") ?: 0.0,
                    reviewsCount = (d.getLong("reviewsCount") ?: 0L).toInt(),
                    soldCount = (d.getLong("soldCount") ?: 0L).toInt()
                )
            })
        } catch (_: Throwable) {
            SellerStats(0f, 0, 0)
        }
    }

    /** Returns null on success, otherwise a message to show the person. */
    // productId: which item of the order is reviewed (any one of a cart order's items)
    suspend fun submit(repository: SalogRepository, orderId: String, rating: Int, text: String, imageUrls: List<String>, productId: String = ""): String? {
        val body = JSONObject().put("orderId", orderId).put("rating", rating).put("text", text)
            .put("imageUrls", JSONArray(imageUrls))
        if (productId.isNotBlank()) body.put("productId", productId)
        val res = repository.callRenderBackend("/api/reviews", "POST", body)
        return if (res.isSuccess) null else (res.exceptionOrNull()?.message?.takeIf { it.isNotBlank() } ?: "Could not save your review. Check your internet and try again.")
    }

    suspend fun reply(repository: SalogRepository, productId: String, orderId: String, text: String): String? {
        val body = JSONObject().put("productId", productId).put("orderId", orderId).put("text", text)
        val res = repository.callRenderBackend("/api/reviews/reply", "POST", body)
        return if (res.isSuccess) null else (res.exceptionOrNull()?.message?.takeIf { it.isNotBlank() } ?: "Could not save the reply.")
    }
}

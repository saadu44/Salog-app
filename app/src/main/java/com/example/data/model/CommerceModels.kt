package com.example.data.model

import androidx.room.Entity
import androidx.room.PrimaryKey
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

// One line inside a multi-item (shopping-cart) order's itemsJson. A legacy single-item order has none of
// these; its one item is the Order's own top-level productId/productTitle/.../totalNgn fields instead.
data class OrderLineItem(
    val productId: String,
    val productTitle: String,
    val productImage: String,
    val quantity: Int,
    val variant: String = "", // e.g. "Size: M, Color: Blue"; blank = the product has no Size/Color options
    val unitPriceNgn: Double,
    val subtotalNgn: Double,
    val deliveryFeeNgn: Double,
    val escrowFeeNgn: Double,
    val totalNgn: Double,
    // A cart that paid ONE delivery (the dearest line's fee, since 27 November 2026): this line's own
    // fee, and deliveryFeeNgn above is its share of the one delivery. null on older orders.
    val ownDeliveryFeeNgn: Double? = null,
) {
    /** Unique per line even when two lines share a productId (two different variants of one product)
     * - use this, not productId alone, as a LazyColumn/map key for a list of these. */
    val lineKey: String get() = "$productId|$variant"
}

/** Parses an order's itemsJson into its line items. Empty/blank/invalid -> empty list (a legacy single-item order). */
fun parseOrderItems(itemsJson: String?): List<OrderLineItem> {
    if (itemsJson.isNullOrBlank()) return emptyList()
    return try {
        val arr = JSONArray(itemsJson)
        (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            OrderLineItem(
                productId = o.optString("productId"),
                productTitle = o.optString("productTitle"),
                productImage = o.optString("productImage"),
                quantity = o.optInt("quantity", 1),
                variant = o.optString("variant"),
                unitPriceNgn = o.optDouble("unitPriceNgn", 0.0),
                subtotalNgn = o.optDouble("subtotalNgn", 0.0),
                deliveryFeeNgn = o.optDouble("deliveryFeeNgn", 0.0),
                escrowFeeNgn = o.optDouble("escrowFeeNgn", 0.0),
                totalNgn = o.optDouble("totalNgn", 0.0),
                ownDeliveryFeeNgn = if (o.has("ownDeliveryFeeNgn")) o.optDouble("ownDeliveryFeeNgn", 0.0) else null,
            )
        }
    } catch (_: Exception) { emptyList() }
}

/**
 * What a seller keeps of an order if they remove some lines before accepting it - the same rule as
 * POST /api/orders/:id/accept: the lines kept, and of a cart that paid ONE delivery, the dearest
 * delivery fee of the lines kept (never more than was paid); of an older cart, the kept lines' own fees.
 */
fun keptOrderTotalNgn(items: List<OrderLineItem>, kept: List<OrderLineItem>): Double {
    if (kept.isEmpty()) return 0.0
    val goods = kept.sumOf { it.subtotalNgn + it.escrowFeeNgn }
    if (items.all { it.ownDeliveryFeeNgn != null }) {
        val paid = items.sumOf { it.deliveryFeeNgn }
        return goods + minOf(paid, kept.maxOf { it.ownDeliveryFeeNgn ?: 0.0 })
    }
    return goods + kept.sumOf { it.deliveryFeeNgn }
}

// ---------------------------------------------------------------
// VARIANTS (Size, Color, etc). Mirrors functions/index.js's parseVariants()/stockFor() exactly, so a
// product's variantsJson means the same thing on the server and in the app:
// {"attrs":[{"name":"Size","values":["S","M"]},{"name":"Color","values":["Ja","Blue"]}],
//  "stock":{"Size: S, Color: Ja":5,...}}
// The stock map's keys ARE the human-readable line shown to buyer and seller ("Size: S, Color: Ja"),
// built by joining each attribute's chosen value in the order "attrs" lists them (see keyFor) - so it
// never depends on JSON object key order. A product with no variants (blank/invalid variantsJson, or
// an empty "attrs" list) is untouched by any of this: Product.stockFor() falls back to the plain
// top-level `stock` number exactly as before.

/** One attribute group for a product's variants, e.g. name="Size", values=["S","M","L","XL"]. */
data class VariantAttr(val name: String, val values: List<String>)

/** A product's full Size/Color/etc. setup: its attribute groups, the stock count for every
 *  combination, and - optionally - a photo for some Color-type values (value text -> one of the
 *  listing's own photo URLs the seller tagged as "this is what that colour looks like"), so a
 *  buyer sees the actual item instead of a flat colour swatch wherever a photo was provided. */
data class ProductVariants(val attrs: List<VariantAttr>, val stock: Map<String, Int>, val images: Map<String, String> = emptyMap()) {
    /** Builds "Size: S, Color: Ja" from one chosen value per attribute, in this object's attrs order. */
    fun keyFor(chosen: Map<String, String>): String =
        attrs.joinToString(", ") { a -> "${a.name}: ${chosen[a.name] ?: ""}" }

    /** Every valid combination's key, in attrs order - e.g. for building the stock map in the seller's
     * editor, or the list of options to show in the buyer's picker. */
    fun allKeys(): List<String> {
        var combos: List<Map<String, String>> = listOf(emptyMap())
        for (a in attrs) combos = combos.flatMap { prefix -> a.values.map { v -> prefix + (a.name to v) } }
        return combos.map { keyFor(it) }
    }

    /** The live sum across every combination - kept as the product's top-level `stock` so every
     * existing stock>0 filter and listing elsewhere in the app keeps working unmodified. */
    val totalStock: Int get() = stock.values.sum()

    fun toJson(): String = JSONObject().apply {
        put("attrs", JSONArray().apply {
            attrs.forEach { a -> put(JSONObject().apply { put("name", a.name); put("values", JSONArray(a.values)) }) }
        })
        put("stock", JSONObject().apply { stock.forEach { (k, v) -> put(k, v) } })
        if (images.isNotEmpty()) put("images", JSONObject().apply { images.forEach { (k, v) -> put(k, v) } })
    }.toString()
}

/** Parses product.variantsJson. Blank/invalid/no usable attrs -> null (a plain, non-variant product). */
fun parseProductVariants(raw: String?): ProductVariants? {
    if (raw.isNullOrBlank()) return null
    return try {
        val o = JSONObject(raw)
        val attrsArr = o.optJSONArray("attrs") ?: return null
        val attrs = (0 until attrsArr.length()).map { i ->
            val a = attrsArr.getJSONObject(i)
            val valuesArr = a.optJSONArray("values") ?: JSONArray()
            VariantAttr(a.optString("name"), (0 until valuesArr.length()).map { valuesArr.getString(it) })
        }
        if (attrs.isEmpty() || attrs.any { it.name.isBlank() || it.values.isEmpty() }) return null
        val stockObj = o.optJSONObject("stock") ?: return null
        val stock = stockObj.keys().asSequence().associateWith { k -> stockObj.optInt(k, 0) }
        // Absent entirely on every listing saved before this feature existed - optJSONObject
        // returns null for those and images is simply empty, same as any plain product.
        val imagesObj = o.optJSONObject("images")
        val images = imagesObj?.keys()?.asSequence()?.associateWith { k -> imagesObj.optString(k, "") }
            ?.filterValues { it.isNotBlank() } ?: emptyMap()
        ProductVariants(attrs, stock, images)
    } catch (_: Exception) { null }
}

/** How many of [variantKey] (e.g. "Size: M, Color: Blue") are available to buy right now. For a plain,
 * non-variant product [variantKey] is ignored and the product's own top-level stock is returned. */
fun Product.stockFor(variantKey: String): Int {
    val v = parseProductVariants(variantsJson) ?: return stock
    return v.stock[variantKey] ?: 0
}

/** True when this product requires the buyer to choose a Size/Color/etc. option before it can be bought. */
val Product.hasVariants: Boolean get() = parseProductVariants(variantsJson) != null

@Entity(tableName = "products")
data class Product(
    @PrimaryKey val id: String,
    val title: String,
    val description: String = "",
    val priceNgn: Double = 0.0,
    val stock: Int = 1,
    // Size/Color/etc. options, when the seller set any up: see the VARIANTS block below. Blank =
    // a plain product with no options, using `stock` above exactly as before. When set, `stock` is
    // kept as the live sum across every combination, so it still means "is anything left to sell".
    val variantsJson: String = "",
    // Seller-controlled pause, independent of stock: the server (functions/index.js) has refused
    // a purchase of an inactive listing in every order-creation path for a long time already - this
    // field just gives the seller an actual switch for it (see ProductDetailScreen's overflow menu),
    // instead of a check nothing on the client could ever trigger. A buyer-facing product list
    // (ProductDao.getAllProducts/getProductsWithLimit) excludes these; the seller's own listings
    // query (getProductsByPersonalShop/getProductsByPageShop) does not, so they can still find and
    // reactivate it.
    val isActive: Boolean = true,
    val imageUrlsJson: String = "", // Comma-separated or single image URL
    val sellerId: String = "",
    val sellerName: String = "",
    val sellerAvatar: String = "",
    val isPageShop: Boolean = false,
    val pageId: String? = null,
    val pageName: String? = null,
    val category: String = "Electronics",
    val deliveryFeeNgn: Double = 1500.0,
    val deliveryDays: String = "2-4 business days",
    val deliveryZonesJson: String = "", // {"Kano":1500,"*":4000}; empty = one fee for everywhere
    // GIG Logistics real-courier fulfilment (as opposed to the seller arranging delivery themselves,
    // which is what deliveryFeeNgn/deliveryZonesJson above are for). false for every listing until the
    // seller opts in. When true, weightKg below is what GIGL's API prices the shipment on - it must be
    // a real, accurate weight (GIGL rejects a Regular-type shipment item with Weight <= 0).
    val shipViaGigLogistics: Boolean = false,
    val weightKg: Double = 1.0,
    // A seller may instead describe this GIGL listing by a real standard box size (from GIGL's
    // own catalog - see SalogRepository.getGiglPackageTypes()) rather than typing a plain weight.
    // null on every listing that uses plain weight - which is every listing before this feature,
    // and any GIGL listing where the seller simply never opens the box-size picker.
    // functions/index.js only ever uses these three when all are present AND the order is exactly
    // one unit of one such product (see useBoxDims in /api/orders/initialize) - any other shape
    // (bigger quantity, or several different products in one cart) falls back to weightKg alone,
    // same as a listing that never set a box at all. weightKg itself is still always kept in sync
    // with the chosen box's own catalog weight (see ProductUploadDialog/SellerDashboardScreen), so
    // every OTHER calculation that already sums weightKg * quantity keeps working unchanged.
    val giglBoxDescription: String? = null,
    val giglBoxLengthCm: Double? = null,
    val giglBoxHeightCm: Double? = null,
    val giglBoxWidthCm: Double? = null,
    val rating: Float = 0f,
    val reviewsCount: Int = 0,
    val soldCount: Int = 0,
    val createdAt: Long = System.currentTimeMillis(),
    val videoUrl: String = ""         // optional product video (also shown in the Videos tab)
) {
    fun toFirestoreMap(): Map<String, Any?> = mapOf(
        "id" to id,
        "title" to title,
        "description" to description,
        "priceNgn" to priceNgn,
        "pricePi" to priceNgn,
        "stock" to stock,
        "variantsJson" to variantsJson,
        "isActive" to isActive,
        "imageUrlsJson" to imageUrlsJson,
        "sellerId" to sellerId,
        "sellerName" to sellerName,
        "sellerAvatar" to sellerAvatar,
        "isPageShop" to isPageShop,
        // Written as "" rather than raw null for a personal (non-Page) listing: the Firestore
        // SDK writes an explicit null field for a Kotlin null in this map (it does not omit the
        // key), and firestore.rules' /products create/update rules test "no page" by comparing
        // this field to '' - .get('pageId', '') only falls back to that default when the key is
        // ABSENT, not when it is present with value null, so a stored null made every personal
        // listing's create AND edit fail the rule (silently shown in-app as a generic "check your
        // connection" error, with no connection problem at all).
        "pageId" to (pageId ?: ""),
        "pageName" to (pageName ?: ""),
        "category" to category,
        "deliveryFeeNgn" to deliveryFeeNgn,
        "deliveryFeePi" to deliveryFeeNgn,
        "deliveryZonesJson" to deliveryZonesJson,
        "deliveryDays" to deliveryDays,
        "shipViaGigLogistics" to shipViaGigLogistics,
        "weightKg" to weightKg,
        // null is written as an explicit null (same as pageId/pageName above don't do, since
        // THOSE specifically need '' for the firestore.rules noPageId() check) - these four have
        // no such rule depending on them, so a plain null for "no box chosen" is fine as-is.
        "giglBoxDescription" to giglBoxDescription,
        "giglBoxLengthCm" to giglBoxLengthCm,
        "giglBoxHeightCm" to giglBoxHeightCm,
        "giglBoxWidthCm" to giglBoxWidthCm,
        "createdAt" to createdAt,
        "videoUrl" to videoUrl
    )
}

/** One GIG Logistics branch, as normalized server-side (functions/gigl.js normalizeStation) from
 *  GIGL's own station list - the app never sees GIGL's raw field names, only this stable shape.
 *  Used by the seller's "pick your pickup station" setting (SellerDashboardScreen) and, once it
 *  lands, the buyer's delivery-station picker at checkout. id is opaque here - treat it only as a
 *  value to send back to Salog's own server, never parse or compare it as a number. */
data class GiglStation(
    val id: String,
    val name: String,
    val stateName: String = ""
)

/** One standard box/package size from GIGL's own catalog (GET /api/gigl/package-types - see
 *  giglGetPackageTypes in functions/gigl.js), for a seller's optional "pick a standard box size"
 *  alternative to typing a plain weight (see Product.giglBoxLengthCm etc.). Dimensions in cm,
 *  weight in kg - confirmed against a real GIGL response on 2026-11-13. */
data class GiglPackageType(
    val description: String,
    val lengthCm: Double,
    val heightCm: Double,
    val widthCm: Double,
    val weightKg: Double
)

/** One scan event in a GIG Logistics shipment's history (GET /api/orders/:id/track), oldest first -
 *  label is already a clean, human phrase (GIGL's raw status codes like "MAHD" are mapped
 *  server-side in gigl.js's giglStatusLabel, never shown to the person). dateTimeMs is epoch
 *  millis, or null if GIGL's own timestamp for that scan could not be parsed. */
data class GiglTrackingScan(
    val label: String,
    val dateTimeMs: Long?
)

/** Result of a live GIGL tracking refresh for one order - not cached or persisted anywhere
 *  (see the endpoint's own comment in index.js for why this is on-demand only, not a background
 *  poll); fetched fresh every time the person asks to see it. */
data class GiglTrackingInfo(
    val waybill: String,
    val currentStatus: String,
    val scans: List<GiglTrackingScan>
)

object OrderStatus {
    const val PENDING = "PENDING"
    const val PAID = "PAID" // Funds securely held in Paystack Escrow
    const val SHIPPED = "SHIPPED" // Dispatched by vendor
    const val COMPLETED = "COMPLETED" // Buyer confirmed receipt; escrow funds released to vendor available balance
    const val CANCELLED = "CANCELLED" // Cancelled; refunded to buyer
    const val DISPUTED = "DISPUTED" // Buyer opened dispute; escrow frozen

    // Escrow flow states. These MUST match the strings the server and firestore.rules use.
    const val PAID_PENDING_ACCEPTANCE = "PAID_PENDING_ACCEPTANCE"
    const val ACCEPTED = "ACCEPTED"
    const val PENDING_PAYMENT = "PENDING"
}

/** Plain words for a payment status, for screens people read. */
fun paymentStatusLabel(status: String): String = when (status) {
    EscrowStatus.HELD, EscrowStatus.LOCKED -> "Protected"
    "REFUND_PENDING" -> "Refund in progress"
    EscrowStatus.RELEASED -> "Released to seller"
    EscrowStatus.REFUNDED -> "Refunded"
    EscrowStatus.DISPUTED -> "On hold"
    else -> status.replace('_', ' ').lowercase().replaceFirstChar { it.uppercase() }
}

object EscrowStatus {
    // LOCKED is the value the server has always actually written for "funds held" (see
    // functions/index.js - every escrowStatus: 'LOCKED' site); HELD is kept only to still
    // recognize an older record from before the server settled on that name. LOCKED used to be
    // defined as the string "HELD" here ("a synonym for backward compatibility"), which was
    // backwards from reality and a trap for any new code trusting this constant to equal
    // "LOCKED" - every comparison site that needed both values already worked around it with a
    // raw "LOCKED" string literal alongside this constant. Found while reviewing the marketplace.
    const val HELD = "HELD" // Legacy value, from before the server switched to writing LOCKED
    const val LOCKED = "LOCKED" // Funds held securely in Escrow vault - what the server writes today
    const val RELEASED = "RELEASED" // Released to vendor available wallet balance
    const val REFUNDED = "REFUNDED" // Refunded to buyer via Paystack
    const val DISPUTED = "DISPUTED" // Frozen under admin mediation
}

@Entity(tableName = "orders")
data class Order(
    @PrimaryKey val id: String,
    val orderNumber: String,
    val productId: String,
    val productTitle: String,
    val productImage: String,
    val unitPriceNgn: Double,
    val quantity: Int,
    val variant: String = "", // e.g. "Size: M, Color: Blue"; legacy single-item order only (a cart order's
                               // items each carry their own variant inside itemsJson - see OrderLineItem)
    val deliveryFeeNgn: Double,
    val escrowFeeNgn: Double,
    val totalNgn: Double,
    val buyerId: String,
    val buyerName: String,
    val buyerEmail: String = "",
    val buyerPhone: String = "",
    val sellerId: String,
    val sellerName: String,
    val isPageShop: Boolean = false,
    val pageId: String? = null,
    val pageName: String? = null,
    val deliveryAddress: String,
    val status: String = OrderStatus.PAID,
    val paystackReference: String = "",
    val paymentMethod: String = "CARD", // CARD or BANK_TRANSFER
    val trackingNumber: String = "",
    val carrier: String = "Courier",
    val createdAt: Long = System.currentTimeMillis(),
    val updatedAt: Long = System.currentTimeMillis(),
    // The real moment the seller accepted / shipped this order - written to Firestore by
    // sellerAcceptOrder()/sellerShipOrder() (and by the accept-with-review Cloud Function), but
    // null for an order placed before this field existed, or one whose acceptance didn't pass
    // through those code paths. Prefer these over updatedAt (which is overwritten by every later
    // change) when showing a per-step timeline - see TransactionStepperTimeline.
    val acceptedAt: Long? = null,
    val shippedAt: Long? = null,
    val escrowStatus: String = EscrowStatus.LOCKED,
    val disputeReason: String? = null,
    val disputeTimestamp: Long? = null,
    val escrowContractAddress: String = "PAYSTACK_ESCROW_NGN_VAULT",
    // Non-empty only for a multi-item (shopping-cart) order: the full list of items the seller must review
    // before accepting. The top-level productTitle/quantity/totalNgn above are the combined summary.
    val itemsJson: String = "",
    // True only for an order the server snapshotted as GIGL-shipped at checkout (see onChargeSuccess
    // in index.js) - sellerShipOrder() and the ship dialogs (OrderCenterScreen.kt, OrderTransactionDetailModal.kt)
    // read this to skip the manual tracking-number/carrier form: for a GIGL order the server books a
    // real shipment itself and picks the real waybill/carrier (see /api/orders/:id/ship).
    val shipViaGigLogistics: Boolean = false,
    // The seller's pickup mode/branch, AS SNAPSHOTTED ONTO THIS ORDER at checkout time (quoteGiglDelivery
    // in index.js) - deliberately NOT read live from the seller's current profile, because the seller
    // could change their pickup mode/station in their profile after this specific order was already
    // quoted/accepted, and /ship must replay exactly what was booked for THIS order, not whatever the
    // profile says today. Only meaningful when shipViaGigLogistics is true. "BRANCH" (the default) means
    // the seller drops the package off themselves at sellerGiglStationName; "HOME" means a GIGL rider
    // collects from the seller's own registered home address (full address not exposed here - the
    // seller already knows their own address, so the ship dialogs just need to know WHICH mode this
    // order uses to tell them what to expect, not re-display the address itself).
    val sellerGiglPickupMode: String = "BRANCH",
    val sellerGiglStationName: String = "",
    val sellerGiglStateName: String = ""
) {
    val items: List<OrderLineItem> get() = parseOrderItems(itemsJson)
    val isMultiItem: Boolean get() = items.size > 1

    fun toFirestoreMap(): Map<String, Any?> = mapOf(
        "id" to id,
        "orderNumber" to orderNumber,
        "productId" to productId,
        "productTitle" to productTitle,
        "productImage" to productImage,
        "unitPriceNgn" to unitPriceNgn,
        "unitPricePi" to unitPriceNgn,
        "quantity" to quantity,
        "variant" to variant,
        "deliveryFeeNgn" to deliveryFeeNgn,
        "deliveryFeePi" to deliveryFeeNgn,
        "escrowFeeNgn" to escrowFeeNgn,
        "escrowFeePi" to escrowFeeNgn,
        "totalNgn" to totalNgn,
        "buyerId" to buyerId,
        "buyerName" to buyerName,
        "buyerEmail" to buyerEmail,
        "buyerPhone" to buyerPhone,
        "buyerPiWallet" to buyerEmail,
        "sellerId" to sellerId,
        "sellerName" to sellerName,
        "isPageShop" to isPageShop,
        "pageId" to pageId,
        "pageName" to pageName,
        "deliveryAddress" to deliveryAddress,
        "status" to status,
        "paystackReference" to paystackReference,
        "paymentMethod" to paymentMethod,
        "txHash" to paystackReference,
        "trackingNumber" to trackingNumber,
        "carrier" to carrier,
        "createdAt" to createdAt,
        "updatedAt" to updatedAt,
        "acceptedAt" to acceptedAt,
        "shippedAt" to shippedAt,
        "escrowStatus" to escrowStatus,
        "disputeReason" to disputeReason,
        "disputeTimestamp" to disputeTimestamp,
        "escrowContractAddress" to escrowContractAddress,
        "itemsJson" to itemsJson,
        "shipViaGigLogistics" to shipViaGigLogistics,
        "sellerGiglPickupMode" to sellerGiglPickupMode,
        "sellerGiglStationName" to sellerGiglStationName,
        "sellerGiglStateName" to sellerGiglStateName
    )
}

@Entity(tableName = "delivery_addresses")
data class DeliveryAddress(
    @PrimaryKey val id: String,
    val recipientName: String,
    val phone: String,
    val street: String,
    val city: String,
    val state: String,
    val postalCode: String,
    val country: String = "Nigeria",
    val isDefault: Boolean = false
) {
    fun toFormattedString(): String =
        "$recipientName, $street, $city, $state $postalCode, $country (Tel: $phone)"
}

data class OrderTimelineEntry(
    val id: String = UUID.randomUUID().toString(),
    val orderId: String,
    val status: String,
    val escrowStatus: String,
    val title: String,
    val description: String,
    val timestamp: Long = System.currentTimeMillis(),
    val actorName: String,
    val actorRole: String = "ESCROW_VAULT", // BUYER, SELLER, CARRIER, ESCROW_VAULT, ADMIN
    val txHash: String? = null,
    val trackingNumber: String? = null,
    val carrier: String? = null,
    val note: String? = null,
    val blockHeight: Long? = null,
    val rawCloudJson: String? = null,
    val isVerifiedCloud: Boolean = true
)

data class FirestoreTimelineResult(
    val orderId: String,
    val entries: List<OrderTimelineEntry>,
    val documentPath: String,
    val isFromCache: Boolean,
    val hasPendingWrites: Boolean,
    val fetchTimestamp: Long = System.currentTimeMillis(),
    val latencyMs: Long = 0,
    val isCloudReachable: Boolean = true,
    val rawDocumentMap: Map<String, Any?> = emptyMap(),
    val errorMessage: String? = null
)

/**
 * Vendor Wallet Model
 * Separates pending_balance (locked in escrow) and available_balance (released earnings).
 */
data class VendorWallet(
    val sellerId: String = "",
    val sellerName: String = "",
    val pendingBalance: Double = 0.0,
    val availableBalance: Double = 0.0,
    val totalEarned: Double = 0.0,
    val bankName: String = "",
    val accountNumber: String = "",
    val accountName: String = "",
    val updatedAt: Long = System.currentTimeMillis()
) {
    fun toMap(): Map<String, Any> = mapOf(
        "sellerId" to sellerId,
        "sellerName" to sellerName,
        "pendingBalance" to pendingBalance,
        "availableBalance" to availableBalance,
        "totalEarned" to totalEarned,
        "bankName" to bankName,
        "accountNumber" to accountNumber,
        "accountName" to accountName,
        "updatedAt" to updatedAt
    )

    companion object {
        fun fromMap(sellerId: String, map: Map<String, Any?>): VendorWallet {
            return VendorWallet(
                sellerId = sellerId,
                sellerName = map["sellerName"] as? String ?: "",
                pendingBalance = (map["pendingBalance"] as? Number)?.toDouble() ?: 0.0,
                availableBalance = (map["availableBalance"] as? Number)?.toDouble() ?: 0.0,
                totalEarned = (map["totalEarned"] as? Number)?.toDouble() ?: 0.0,
                bankName = map["bankName"] as? String ?: "",
                accountNumber = map["accountNumber"] as? String ?: "",
                accountName = map["accountName"] as? String ?: "",
                updatedAt = (map["updatedAt"] as? Number)?.toLong() ?: System.currentTimeMillis()
            )
        }
    }
}

/**
 * Vendor Payout Request Model
 */
data class PayoutRequest(
    val id: String = UUID.randomUUID().toString(),
    val sellerId: String = "",
    val sellerName: String = "",
    val amountNgn: Double = 0.0,
    val bankName: String = "",
    val accountNumber: String = "",
    val accountName: String = "",
    val status: String = "PENDING", // PENDING, APPROVED, REJECTED, PAID
    val requestedAt: Long = System.currentTimeMillis(),
    val processedAt: Long? = null,
    val adminNote: String? = null
) {
    fun toMap(): Map<String, Any?> = mapOf(
        "id" to id,
        "sellerId" to sellerId,
        "sellerName" to sellerName,
        "amountNgn" to amountNgn,
        "bankName" to bankName,
        "accountNumber" to accountNumber,
        "accountName" to accountName,
        "status" to status,
        "requestedAt" to requestedAt,
        "processedAt" to processedAt,
        "adminNote" to adminNote
    )

    companion object {
        fun fromMap(map: Map<String, Any?>): PayoutRequest {
            return PayoutRequest(
                id = map["id"] as? String ?: UUID.randomUUID().toString(),
                sellerId = map["sellerId"] as? String ?: "",
                sellerName = map["sellerName"] as? String ?: "",
                amountNgn = (map["amountNgn"] as? Number)?.toDouble() ?: 0.0,
                bankName = map["bankName"] as? String ?: "",
                accountNumber = map["accountNumber"] as? String ?: "",
                accountName = map["accountName"] as? String ?: "",
                status = map["status"] as? String ?: "PENDING",
                requestedAt = (map["requestedAt"] as? Number)?.toLong() ?: System.currentTimeMillis(),
                processedAt = (map["processedAt"] as? Number)?.toLong(),
                adminNote = map["adminNote"] as? String
            )
        }
    }
}

/**
 * Escrow Dispute Model for Buyer-Seller Mediation
 */
data class Dispute(
    val id: String = UUID.randomUUID().toString(),
    val orderId: String = "",
    val orderNumber: String = "",
    val productTitle: String = "",
    val buyerId: String = "",
    val buyerName: String = "",
    val sellerId: String = "",
    val sellerName: String = "",
    val amountNgn: Double = 0.0,
    val reason: String = "",
    val evidenceText: String = "",
    val status: String = "OPEN", // OPEN, RESOLVED_REFUNDED, RESOLVED_RELEASED, REJECTED
    val createdAt: Long = System.currentTimeMillis(),
    val resolvedAt: Long? = null,
    val resolutionNote: String? = null
) {
    fun toMap(): Map<String, Any?> = mapOf(
        "id" to id,
        "orderId" to orderId,
        "orderNumber" to orderNumber,
        "productTitle" to productTitle,
        "buyerId" to buyerId,
        "buyerName" to buyerName,
        "sellerId" to sellerId,
        "sellerName" to sellerName,
        "amountNgn" to amountNgn,
        "reason" to reason,
        "evidenceText" to evidenceText,
        "status" to status,
        "createdAt" to createdAt,
        "resolvedAt" to resolvedAt,
        "resolutionNote" to resolutionNote
    )

    companion object {
        fun fromMap(map: Map<String, Any?>): Dispute {
            return Dispute(
                id = map["id"] as? String ?: UUID.randomUUID().toString(),
                orderId = map["orderId"] as? String ?: "",
                orderNumber = map["orderNumber"] as? String ?: "",
                productTitle = map["productTitle"] as? String ?: "",
                buyerId = map["buyerId"] as? String ?: "",
                buyerName = map["buyerName"] as? String ?: "",
                sellerId = map["sellerId"] as? String ?: "",
                sellerName = map["sellerName"] as? String ?: "",
                amountNgn = (map["amountNgn"] as? Number)?.toDouble() ?: 0.0,
                reason = map["reason"] as? String ?: "",
                evidenceText = map["evidenceText"] as? String ?: "",
                status = map["status"] as? String ?: "OPEN",
                createdAt = (map["createdAt"] as? Number)?.toLong() ?: System.currentTimeMillis(),
                resolvedAt = (map["resolvedAt"] as? Number)?.toLong(),
                resolutionNote = map["resolutionNote"] as? String
            )
        }
    }
}


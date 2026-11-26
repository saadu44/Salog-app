package com.example.util

/**
 * What the marketplace grid is asking the server for (POST /api/market/browse, or /search when [q]
 * is set): the words, the order, and the filters. The server does the narrowing and the ordering
 * over EVERY listing, not just the ones this phone holds.
 */
data class MarketQuery(
    val q: String = "",
    /** "best" (the marketplace's own order), "newest", "price_asc", "price_desc", "rating" */
    val sort: String = "best",
    val category: String = "",
    /** "" (all shops), "personal", "pages" */
    val shop: String = "",
    val priceMin: Long? = null,
    val priceMax: Long? = null,
    /** delivered to this state - spelled as DeliveryZones.STATES spells it, as sellers' delivery fees are */
    val state: String = ""
) {
    /** The marketplace's own list: no words, the default order, no filter. */
    val isDefault: Boolean get() = q.isBlank() && sort == "best" && category.isBlank() && shop.isBlank() && priceMin == null && priceMax == null && state.isBlank()
    /** Which request a list answers ("" for the default one) - see MarketOrder.tag. */
    val tag: String get() = if (isDefault) "" else listOf(q.trim().lowercase(), sort, category.lowercase(), shop, priceMin ?: "", priceMax ?: "", state.lowercase()).joinToString("|")
    /** How many filters (not the words, not the order) are on - for the "Filters (2)" button. */
    val filtersOn: Int get() = listOf(priceMin != null || priceMax != null, state.isNotBlank()).count { it }

    companion object {
        val SORTS = listOf("best" to "Recommended", "newest" to "Newest", "price_asc" to "Price: low to high", "price_desc" to "Price: high to low", "rating" to "Best rated")
    }
}

/** The categories a listing can be in. The server accepts exactly these (MARKET_CATEGORIES in functions/index.js). */
object MarketCategories {
    val ALL = listOf(
        "Electronics", "Tech Gadgets", "Phones & Tablets", "Fashion & Apparel", "Beauty & Health", "Home & Living", "Food & Groceries",
        "Handmade & Crafts", "Audio & Sound", "Gaming", "Books & Stationery", "Baby & Kids", "Sports & Outdoors", "Vehicles & Parts", "Digital Goods", "Other"
    )
}

package com.example.data.model

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "users")
data class User(
    @PrimaryKey val id: String = "",
    val username: String = "",
    val displayName: String = "",
    val email: String = "",
    val avatarUrl: String = "",
    val coverUrl: String = "",
    val bio: String = "",
    val role: String = "user", // "user", "admin"
    val bankName: String = "",
    val accountNumber: String = "",
    val accountName: String = "",
    val isSeller: Boolean = false,
    val followersCount: Int = 0,
    val followingCount: Int = 0,
    val isVerified: Boolean = false,
    val joinedDate: String = "September 2026",
    // GIG Logistics pickup branch (set once, in Wallet - not per listing): the branch this seller will
    // personally drop packages off at / where GIGL's rider picks up from. giglStationId is opaque -
    // never parsed as a number, only sent back to Salog's own server exactly as received from
    // /api/gigl/stations. Like bankName/accountNumber/accountName above, stored only in
    // users/{uid}/private/profile (see SalogRepository), never the world-readable public doc.
    val giglStationId: String = "",
    val giglStationName: String = "",
    val giglStateName: String = "",
    // How GIG Logistics should get packages FROM this seller for their GIGL-enabled listings.
    // "" or "BRANCH" (the only mode that existed before this field was added - every existing
    // seller keeps working exactly as before) means they drop packages off at giglStationId
    // themselves. "HOME" means GIGL collects from giglHomeAddressJson instead - only meaningful
    // once that address is actually set; callers must treat HOME with a blank/incomplete address
    // as not-yet-usable, the same way a blank giglStationId is treated today.
    val giglPickupMode: String = "",
    val giglHomeAddressJson: String = "",
    // The phone number GIGL's rider/branch staff actually calls for THIS seller when booking a real
    // shipment (see giglCaptureShipment in gigl.js / POST /api/orders/:id/ship in index.js) - needed
    // because, before this field existed, no phone number was guaranteed to exist for a BRANCH-mode
    // seller at all (a HOME-mode seller's own saved address already has one inside
    // giglHomeAddressJson's own `phone`, used automatically there when this is left blank; see
    // EditGiglHomeAddressDialog in SellerDashboardScreen.kt for where that one is set).
    val giglContactPhone: String = ""
) {
    val isAdmin: Boolean get() = role.equals("admin", ignoreCase = true)
}

/** A seller's home/shop pickup address for GIG Logistics, used only when giglPickupMode is "HOME"
 *  instead of the default branch drop-off. Stored as JSON inside users/{uid}/private/profile -
 *  same private subcollection as bank details and the GIGL station, never the world-readable
 *  public doc (see SalogRepository's user sync). Deliberately a plain JSON blob, not a new Room
 *  entity, since a seller only ever has ONE of these (unlike a buyer's multiple DeliveryAddress
 *  rows) - matches deliveryZonesJson/variantsJson's existing single-field-blob convention. */
data class GiglHomeAddress(
    val contactName: String = "",
    val phone: String = "",
    val street: String = "",
    val city: String = "",
    val state: String = "",
    val postalCode: String = ""
) {
    val isComplete: Boolean get() =
        contactName.isNotBlank() && phone.isNotBlank() && street.isNotBlank() && city.isNotBlank() && state.isNotBlank()

    fun toJson(): String = org.json.JSONObject()
        .put("contactName", contactName).put("phone", phone).put("street", street)
        .put("city", city).put("state", state).put("postalCode", postalCode)
        .toString()

    companion object {
        fun parse(json: String): GiglHomeAddress {
            if (json.isBlank()) return GiglHomeAddress()
            return try {
                val o = org.json.JSONObject(json)
                GiglHomeAddress(
                    contactName = o.optString("contactName"),
                    phone = o.optString("phone"),
                    street = o.optString("street"),
                    city = o.optString("city"),
                    state = o.optString("state"),
                    postalCode = o.optString("postalCode")
                )
            } catch (_: Exception) {
                GiglHomeAddress()
            }
        }
    }
}

@Entity(tableName = "posts")
data class Post(
    @PrimaryKey val id: String,
    val authorId: String,
    val authorName: String,
    val authorUsername: String,
    val authorAvatar: String,
    val content: String,
    val mediaUrlsJson: String = "", // comma-separated or JSON list of image/video URLs
    val mediaType: String = "TEXT", // TEXT, IMAGE, VIDEO, COLLAGE
    val likesCount: Int = 0,
    val commentsCount: Int = 0,
    val viewsCount: Int = 0,
    val piTipsTotal: Double = 0.0,
    val timestamp: Long = System.currentTimeMillis(),
    val isLiked: Boolean = false,
    val isPagePost: Boolean = false,
    val pageId: String? = null,
    val pageName: String? = null,
    val category: String = "general_community",
    val tags: List<String> = emptyList(),
    val productId: String = ""        // set when this video advertises a product: the Videos tab shows a Buy card
)

@Entity(tableName = "comments")
data class Comment(
    @PrimaryKey val id: String,
    val postId: String,
    val authorId: String,
    val authorName: String,
    val authorAvatar: String,
    val content: String,
    val timestamp: Long = System.currentTimeMillis(),
    val parentId: String = "",        // the top comment of the thread; "" for a top comment
    val replyToId: String = "",       // who this answers
    val replyToName: String = "",
    val likesCount: Int = 0,
    val repliesCount: Int = 0,
    /** Set when this comment was written "as" a Page instead of personally. authorId stays the REAL
     *  signed-in person (so deleteComment/ownership checks still key off the real uid) - these three
     *  fields are a cosmetic attribution overlay only, same pattern as ChatMessage.senderPageId, and
     *  checked server-side (functions/index.js) against the page's ownerId/editorIds/adminIds so
     *  nobody can claim a page they don't run. */
    val authorPageId: String = "",
    val authorPageName: String = "",
    val authorPageAvatar: String = ""
)

/** One row in a "Liked by" list (posts or comments) - not a Room entity, fetched live from Firestore. */
data class LikerInfo(
    val id: String,
    val name: String,
    val avatar: String,
    val isPage: Boolean
)

@Entity(tableName = "pages")
data class SalogPage(
    @PrimaryKey val id: String,
    val name: String,
    val handle: String,
    val category: String,
    val bio: String,
    val avatarUrl: String,
    val coverUrl: String,
    val followersCount: Int = 0,
    val ownerId: String,
    val isVerified: Boolean = false
)

@Entity(tableName = "groups")
data class SalogGroup(
    @PrimaryKey val id: String,
    val name: String,
    val description: String,
    val memberCount: Int = 0,
    val avatarUrl: String,
    val coverUrl: String,
    val isJoined: Boolean = false,
    val category: String = "General"
)

@Entity(tableName = "live_streams")
data class LiveStream(
    @PrimaryKey val id: String,
    val broadcasterId: String,
    val broadcasterName: String,
    val broadcasterAvatar: String,
    val title: String,
    val category: String,
    val viewerCount: Int = 1,
    val isLive: Boolean = true,
    val piGiftsTotal: Double = 0.0,
    val previewThumbnail: String = ""
)

/**
 * Real-time remote configuration model synced with Firestore "app_settings/home_config".
 * Handles offline mode gracefully with safe default values:
 * - All feature visibility defaults to true
 * - Maintenance mode defaults to false
 * - bannerText defaults to null
 */
data class HomeConfig(
    val nunaKasuwa: Boolean = true,
    val nunaVideos: Boolean = true,
    val nunaChat: Boolean = true,
    val nunaProfile: Boolean = true,
    val nunaCreatePost: Boolean = true,
    val nunaGroups: Boolean = true,       // admin emergency switch: off hides the whole Groups/Pages screen
    val maintenanceMode: Boolean = false,
    val bannerText: String? = null,
    // Remote controls (change them in Firebase: app_settings/home_config; every phone follows, no app update needed)
    val minVersionCode: Int = 0,          // phones older than this must update (0 = nobody is forced)
    val updateUrl: String = "",           // where "Update now" goes (Play Store / download page)
    val updateMessage: String = "",       // optional custom text on the update screen
    val productLimit: Int = 300,          // how many products the marketplace loads (20..500)
    val groupFeedPerGroup: Int = 6,       // group posts pulled into Home per group (1..12)
    val feedPageSize: Int = 15,           // posts the Home feed shows before "load more" (10..50)
    val groupsListLimit: Int = 150,       // groups loaded in the Groups directory (50..400)
    // The whole app closed by an admin (app_closed): every screen gives way to a closing screen with closedMessage.
    // The server and firestore.rules refuse everyone but admins as well - this screen is what people SEE of it.
    val appClosed: Boolean = false,
    val closedMessage: String = "",
    // New chat messages / new comments paused (chat_paused / comments_paused): the rules and the server refuse them;
    // the phone says so where one would be written, instead of letting it fail.
    val chatPaused: Boolean = false,
    val commentsPaused: Boolean = false
) {
    companion object {
        fun fromMap(data: Map<String, Any?>?): HomeConfig {
            if (data == null) return HomeConfig()

            // Safe parsing supporting String or Boolean for banner_text
            val rawBanner = data["banner_text"]
            val parsedBanner: String? = when (rawBanner) {
                is String -> rawBanner.trim().takeIf { it.isNotBlank() }
                is Boolean -> if (rawBanner) "Announcement: System is operating normally." else null
                else -> null
            }

            return HomeConfig(
                nunaKasuwa = (data["nuna_kasuwa"] as? Boolean)
                    ?: (data["show_marketplace"] as? Boolean)
                    ?: true,
                nunaVideos = (data["nuna_videos"] as? Boolean)
                    ?: (data["show_videos"] as? Boolean)
                    ?: true,
                nunaChat = (data["nuna_chat"] as? Boolean)
                    ?: (data["show_chat"] as? Boolean)
                    ?: true,
                nunaProfile = (data["nuna_profile"] as? Boolean)
                    ?: (data["show_profile"] as? Boolean)
                    ?: true,
                nunaCreatePost = (data["nuna_create_post"] as? Boolean)
                    ?: (data["show_create_post"] as? Boolean)
                    ?: true,
                nunaGroups = (data["nuna_groups"] as? Boolean)
                    ?: true,
                maintenanceMode = (data["maintenance_mode"] as? Boolean)
                    ?: false,
                bannerText = parsedBanner,
                minVersionCode = ((data["min_version_code"] as? Number)?.toInt() ?: 0).coerceAtLeast(0),
                updateUrl = (data["update_url"] as? String)?.trim().orEmpty().takeIf { it.startsWith("https://") } ?: "",
                updateMessage = (data["update_message"] as? String)?.trim().orEmpty().take(300),
                productLimit = ((data["product_limit"] as? Number)?.toInt() ?: 300).coerceIn(20, 500),
                groupFeedPerGroup = ((data["group_feed_per_group"] as? Number)?.toInt() ?: 6).coerceIn(1, 12),
                feedPageSize = ((data["feed_page_size"] as? Number)?.toInt() ?: 15).coerceIn(10, 50),
                groupsListLimit = ((data["groups_list_limit"] as? Number)?.toInt() ?: 150).coerceIn(50, 400),
                appClosed = (data["app_closed"] as? Boolean) ?: false,
                closedMessage = (data["closed_message"] as? String)?.trim().orEmpty().take(300),
                chatPaused = (data["chat_paused"] as? Boolean) ?: false,
                commentsPaused = (data["comments_paused"] as? Boolean) ?: false
            )
        }
    }
}

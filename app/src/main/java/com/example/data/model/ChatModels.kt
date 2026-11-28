package com.example.data.model

import androidx.room.Entity
import androidx.room.PrimaryKey

object MessageType {
    const val TEXT = "TEXT"
    const val IMAGE = "IMAGE"
    const val VIDEO = "VIDEO"
    const val VOICE = "VOICE"
    const val PI_TRANSFER = "PI_TRANSFER"
    const val PRICE_OFFER = "PRICE_OFFER"
    const val OFFER_ACCEPTED = "OFFER_ACCEPTED"
    const val OFFER_REJECTED = "OFFER_REJECTED"
    const val ORDER_INQUIRY = "ORDER_INQUIRY"
}

object NegotiationStatus {
    const val NONE = "NONE"
    const val OFFER_PENDING = "OFFER_PENDING"
    const val ACCEPTED = "ACCEPTED"
    const val REJECTED = "REJECTED"
    const val CLOSED = "CLOSED"      // a deal chat the people finished with: hidden from the lists, messages kept
}


/**
 * A profile picture as it may be copied into a message or a conversation: a normal web address, or
 * nothing. An older account's picture can be the picture itself, stored inline ("data:...", up to half a
 * megabyte). Copied into every message that person sent, it was downloaded again with each one by
 * whoever opened the chat; and a Page conversation (whose rules hold a picture to 600 letters) could not
 * be opened by such an account at all. The screens look the real picture up by who the person is.
 */
fun messageAvatar(url: String?): String = url?.takeIf { it.startsWith("https://") && it.length <= 600 } ?: ""

/**
 * Generates a deterministic conversation ID for 1-on-1 chats between two users.
 * E.g. conv_${min(userA, userB)}_${max(userA, userB)}
 */
fun getDeterministicConversationId(userA: String, userB: String): String {
    val cleanA = userA.trim()
    val cleanB = userB.trim()
    val first = if (cleanA < cleanB) cleanA else cleanB
    val second = if (cleanA < cleanB) cleanB else cleanA
    return "conv_${first}_${second}"
}

/**
 * A deal chat belongs to ONE product: deal_<uidA>_<uidB>_<productId>. The normal chat between the same two
 * people stays separate (conv_<uidA>_<uidB>), so a deal never takes over the whole chat.
 */
fun getDealConversationId(userA: String, userB: String, productId: String): String {
    val a = userA.trim(); val b = userB.trim()
    val first = if (a < b) a else b
    val second = if (a < b) b else a
    return "deal_${first}_${second}_${productId.trim()}"
}

/**
 * Accurately extracts the peer UID from a deterministic conversation ID conv_${min}_${max}
 * without breaking on UIDs that contain underscores.
 */
fun extractPeerUserId(conversationId: String, currentUserId: String): String {
    val uid = currentUserId.trim()
    if (!conversationId.startsWith("conv_") || uid.isBlank()) return ""
    val raw = conversationId.removePrefix("conv_")
    if (raw.startsWith("${uid}_")) {
        return raw.removePrefix("${uid}_").trim()
    }
    if (raw.endsWith("_${uid}")) {
        return raw.removeSuffix("_${uid}").trim()
    }
    // Fallback: check if raw contains "_"
    val idx = raw.indexOf("_${uid}_")
    if (idx != -1) {
        val candidate = raw.replace("_${uid}", "").replace("${uid}_", "")
        if (candidate.isNotBlank()) return candidate
    }
    return ""
}

@Entity(tableName = "chat_messages")
data class ChatMessage(
    @PrimaryKey val id: String,
    val conversationId: String,
    val senderId: String,
    val receiverId: String = "",
    val senderName: String = "",
    val senderAvatar: String = "",
    val messageText: String,
    val mediaUrl: String = "",
    val messageType: String = MessageType.TEXT,
    val voiceDurationSec: Int = 0,
    val piAmount: Double = 0.0,
    val offerPricePi: Double = 0.0,
    val originalPricePi: Double = 0.0,
    val offerStatus: String = "PENDING", // PENDING, ACCEPTED, REJECTED
    val relatedOrderId: String = "",
    val timestamp: Long = System.currentTimeMillis(),
    val isRead: Boolean = true,
    /** The message this one answers (quoted above it). */
    val replyToId: String = "",
    val replyToName: String = "",
    val replyToText: String = "",
    /** The sender took it back: nobody sees the words any more. */
    val isDeleted: Boolean = false,
    /** Set when this message was sent "as" a Page instead of personally. senderId stays the REAL
     *  signed-in person (so permissions/rules still key off the real uid) - these three fields are
     *  a cosmetic attribution overlay only, checked server-side in firestore.rules against that
     *  page's ownerId/editorIds/adminIds so nobody can claim a page they don't run. */
    val senderPageId: String = "",
    val senderPageName: String = "",
    val senderPageAvatar: String = "",
    /** Only meaningful inside a pageConversations/{id}/messages thread (a Page's own DM inbox,
     *  see PageConversation below): true when this message was sent by whichever owner/editor/
     *  admin replied "as" the Page, false when it came from the visitor. senderId above still
     *  stays the REAL uid that typed it - this just says which side of the thread it is on, since
     *  several different real people can all be "the Page" in a shared inbox. Checked server-side
     *  in firestore.rules (isPageTeamMember) same as senderPageId is for personal chat. */
    val senderIsPage: Boolean = false
) {
    fun toMap(): Map<String, Any?> = mapOf(
        "id" to id,
        "conversationId" to conversationId,
        "senderId" to senderId,
        "receiverId" to receiverId,
        "senderName" to senderName,
        "senderAvatar" to senderAvatar,
        "senderPageId" to senderPageId,
        "senderPageName" to senderPageName,
        "senderPageAvatar" to senderPageAvatar,
        "senderIsPage" to senderIsPage,
        "messageText" to messageText,
        "mediaUrl" to mediaUrl,
        "messageType" to messageType,
        "voiceDurationSec" to voiceDurationSec,
        "piAmount" to piAmount,
        "offerPricePi" to offerPricePi,
        "originalPricePi" to originalPricePi,
        "offerStatus" to offerStatus,
        "relatedOrderId" to relatedOrderId,
        "timestamp" to timestamp,
        "isRead" to isRead,
        "replyToId" to replyToId,
        "replyToName" to replyToName,
        "replyToText" to replyToText,
        "deleted" to isDeleted
    )

    companion object {
        fun fromMap(map: Map<String, Any?>, fallbackId: String = "", fallbackConvId: String = ""): ChatMessage {
            val senderId = (map["senderId"] as? String)?.trim() ?: ""
            val resolvedConvId = (map["conversationId"] as? String)?.trim()?.takeIf { it.isNotBlank() }
                ?: fallbackConvId.trim().takeIf { it.isNotBlank() }
                ?: ""

            val parsedTimestamp = when (val t = map["timestamp"]) {
                is Number -> t.toLong()
                is com.google.firebase.Timestamp -> t.toDate().time
                else -> System.currentTimeMillis()
            }

            val text = (map["messageText"] as? String)
                ?: (map["text"] as? String)
                ?: (map["message"] as? String)
                ?: ""

            val resolvedId = (map["id"] as? String)?.trim()?.takeIf { it.isNotBlank() }
                ?: fallbackId.trim().takeIf { it.isNotBlank() }
                ?: "msg_${kotlin.math.abs(resolvedConvId.hashCode())}_${kotlin.math.abs(senderId.hashCode())}_$parsedTimestamp"

            return ChatMessage(
                id = resolvedId,
                conversationId = resolvedConvId,
                senderId = senderId,
                receiverId = (map["receiverId"] as? String)?.trim() ?: "",
                senderName = (map["senderName"] as? String) ?: "",
                senderAvatar = (map["senderAvatar"] as? String) ?: "",
                senderPageId = (map["senderPageId"] as? String) ?: "",
                senderPageName = (map["senderPageName"] as? String) ?: "",
                senderPageAvatar = (map["senderPageAvatar"] as? String) ?: "",
                senderIsPage = map["senderIsPage"] as? Boolean ?: false,
                messageText = text,
                mediaUrl = (map["mediaUrl"] as? String) ?: "",
                messageType = (map["messageType"] as? String) ?: MessageType.TEXT,
                voiceDurationSec = (map["voiceDurationSec"] as? Number)?.toInt() ?: 0,
                piAmount = (map["piAmount"] as? Number)?.toDouble() ?: 0.0,
                offerPricePi = (map["offerPricePi"] as? Number)?.toDouble() ?: 0.0,
                originalPricePi = (map["originalPricePi"] as? Number)?.toDouble() ?: 0.0,
                offerStatus = (map["offerStatus"] as? String) ?: "PENDING",
                relatedOrderId = (map["relatedOrderId"] as? String) ?: "",
                timestamp = parsedTimestamp,
                isRead = map["isRead"] as? Boolean ?: true,
                replyToId = (map["replyToId"] as? String) ?: "",
                replyToName = (map["replyToName"] as? String) ?: "",
                replyToText = (map["replyToText"] as? String) ?: "",
                isDeleted = map["deleted"] as? Boolean ?: false
            )
        }
    }
}

@Entity(tableName = "conversations")
data class Conversation(
    @PrimaryKey val id: String,
    val title: String = "",
    val avatarUrl: String = "",
    val isGroup: Boolean = false,
    val participantIdsJson: String = "", // Comma-separated UIDs
    val lastMessage: String = "",
    val lastMessageTimestamp: Long = System.currentTimeMillis(),
    val lastSenderId: String = "",
    val unreadCount: Int = 0,
    val isSellerInquiry: Boolean = false,
    val relatedProductId: String? = null,
    val productTitle: String? = null,
    val productPricePi: Double? = null,
    val productImage: String? = null,
    val relatedOrderId: String? = null,
    val sellerId: String? = null,
    val sellerName: String? = null,
    // Set when the product/order this deal is about is sold through a Page (see Product.pageId) -
    // sellerId above always stays the real owner's uid. Checked server-side against that product's
    // own pageId (firestore.rules), never trusted from the client alone, same as everywhere else
    // "acting as a Page" shows up. Lets the chat screen know to trust sellerName/avatarUrl (already
    // the Page's own name/photo) instead of live-looking-up the real owner's PERSONAL profile.
    val sellerPageId: String? = null,
    val buyerId: String? = null,
    val buyerName: String? = null,
    val negotiatedPricePi: Double? = null,
    val negotiationStatus: String = NegotiationStatus.NONE,
    val peerId: String = "",
    val peerDisplayName: String = "",
    val peerAvatarUrl: String = "",
    val peerUsername: String = ""
) {
    fun getPeerDisplayName(currentUserId: String): String {
        if (peerId.isNotBlank() && peerId != currentUserId && peerDisplayName.isNotBlank()) {
            return peerDisplayName
        }
        if (isSellerInquiry) {
            if (currentUserId == buyerId && !sellerName.isNullOrBlank()) return sellerName
            if (currentUserId == sellerId && !buyerName.isNullOrBlank()) return buyerName
        }
        if (title.isNotBlank()) return title
        return if (peerUsername.isNotBlank()) "@$peerUsername" else "Salog Member"
    }

    fun getPeerAvatarUrl(currentUserId: String): String {
        if (peerId.isNotBlank() && peerId != currentUserId && peerAvatarUrl.isNotBlank()) {
            return peerAvatarUrl
        }
        if (avatarUrl.isNotBlank()) return avatarUrl
        return ""
    }

    fun getPeerUserId(currentUserId: String): String {
        if (peerId.isNotBlank() && peerId != currentUserId) return peerId
        val list = participantIdsJson.split(",").map { it.trim() }.filter { it.isNotBlank() }
        val other = list.firstOrNull { it != currentUserId }
        if (!other.isNullOrBlank()) return other
        if (isSellerInquiry) {
            if (currentUserId == buyerId && !sellerId.isNullOrBlank()) return sellerId
            if (currentUserId == sellerId && !buyerId.isNullOrBlank()) return buyerId
        }
        val extracted = extractPeerUserId(id, currentUserId)
        if (extracted.isNotBlank()) return extracted
        return ""
    }

    fun toMap(
        currentUser: User? = null,
        peerUser: User? = null,
        existingDetails: Map<String, Map<String, Any?>>? = null
    ): Map<String, Any?> {
        val participantsList = if (currentUser != null && peerUser != null && currentUser.id.isNotBlank() && peerUser.id.isNotBlank()) {
            listOf(currentUser.id, peerUser.id).sorted()
        } else {
            participantIdsJson.split(",").map { it.trim() }.filter { it.isNotEmpty() }.distinct().sorted()
        }
        val participantDetailsMap = mutableMapOf<String, Map<String, Any?>>()
        if (existingDetails != null) {
            participantDetailsMap.putAll(existingDetails)
        }
        if (currentUser != null && currentUser.id.isNotBlank()) {
            participantDetailsMap[currentUser.id] = mapOf(
                "displayName" to currentUser.displayName.ifBlank { "Salog Member" },
                "avatarUrl" to currentUser.avatarUrl,
                "username" to currentUser.username
            )
        }
        if (peerUser != null && peerUser.id.isNotBlank()) {
            participantDetailsMap[peerUser.id] = mapOf(
                "displayName" to peerUser.displayName.ifBlank { "Salog Member" },
                "avatarUrl" to peerUser.avatarUrl,
                "username" to peerUser.username
            )
        } else if (peerId.isNotBlank()) {
            participantDetailsMap[peerId] = mapOf(
                "displayName" to peerDisplayName.ifBlank { "Salog Member" },
                "avatarUrl" to peerAvatarUrl,
                "username" to peerUsername
            )
        }

        return mapOf(
            "id" to id,
            "participantIds" to participantsList,
            "participants" to participantsList, // Dual-key for backwards compatibility
            "participantDetails" to participantDetailsMap,
            "lastMessage" to lastMessage,
            "lastMessageTimestamp" to lastMessageTimestamp,
            "lastSenderId" to lastSenderId,
            "title" to title,
            "avatarUrl" to avatarUrl,
            "isGroup" to isGroup,
            "participantIdsJson" to participantsList.joinToString(","),
            "unreadCount" to unreadCount,
            "isSellerInquiry" to isSellerInquiry,
            "relatedProductId" to relatedProductId,
            "productTitle" to productTitle,
            "productPricePi" to productPricePi,
            "productImage" to productImage,
            "relatedOrderId" to relatedOrderId,
            "sellerId" to sellerId,
            "sellerName" to sellerName,
            "sellerPageId" to sellerPageId,
            "buyerId" to buyerId,
            "buyerName" to buyerName,
            "negotiatedPricePi" to negotiatedPricePi,
            "negotiationStatus" to negotiationStatus
        )
    }

    companion object {
        fun fromMap(map: Map<String, Any?>, currentUserId: String = "", fallbackId: String = ""): Conversation {
            val participantIdsList = (map["participantIds"] as? List<*>)
                ?: (map["participants"] as? List<*>)
            val participantIds = participantIdsList?.mapNotNull { it?.toString()?.trim() }?.filter { it.isNotEmpty() }
                ?: (map["participantIdsJson"] as? String)?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() }
                ?: emptyList()
            val participantsStr = participantIds.joinToString(",")

            val detailsMap = map["participantDetails"] as? Map<*, *>
            val peerId = participantIds.firstOrNull { it != currentUserId && it.isNotBlank() }
                ?: participantIds.firstOrNull { it.isNotBlank() }
                ?: ""

            var peerDisplayName = ""
            var peerAvatarUrl = ""
            var peerUsername = ""

            if (peerId.isNotBlank() && detailsMap != null) {
                val peerDetail = detailsMap[peerId] as? Map<*, *>
                if (peerDetail != null) {
                    peerDisplayName = peerDetail["displayName"] as? String ?: ""
                    peerAvatarUrl = peerDetail["avatarUrl"] as? String ?: ""
                    peerUsername = peerDetail["username"] as? String ?: ""
                }
            }

            val rawTitle = map["title"] as? String ?: ""
            val resolvedTitle = when {
                peerDisplayName.isNotBlank() -> peerDisplayName
                rawTitle.isNotBlank() -> rawTitle
                peerUsername.isNotBlank() -> "@$peerUsername"
                else -> "Salog Member"
            }

            val rawAvatar = map["avatarUrl"] as? String ?: ""
            val resolvedAvatar = when {
                peerAvatarUrl.isNotBlank() -> peerAvatarUrl
                rawAvatar.isNotBlank() -> rawAvatar
                else -> ""
            }

            val resolvedId = (map["id"] as? String)?.trim()?.takeIf { it.isNotBlank() }
                ?: fallbackId.trim().takeIf { it.isNotBlank() }
                ?: ""

            return Conversation(
                id = resolvedId,
                title = resolvedTitle,
                avatarUrl = resolvedAvatar,
                isGroup = map["isGroup"] as? Boolean ?: false,
                participantIdsJson = participantsStr,
                lastMessage = map["lastMessage"] as? String ?: "",
                lastMessageTimestamp = (map["lastMessageTimestamp"] as? Number)?.toLong() ?: System.currentTimeMillis(),
                lastSenderId = map["lastSenderId"] as? String ?: "",
                unreadCount = (map["unreadCount"] as? Number)?.toInt() ?: 0,
                isSellerInquiry = map["isSellerInquiry"] as? Boolean ?: (map["relatedProductId"] != null),
                relatedProductId = map["relatedProductId"] as? String,
                productTitle = map["productTitle"] as? String,
                productPricePi = (map["productPricePi"] as? Number)?.toDouble(),
                productImage = map["productImage"] as? String,
                relatedOrderId = map["relatedOrderId"] as? String,
                sellerId = map["sellerId"] as? String,
                sellerName = map["sellerName"] as? String,
                sellerPageId = map["sellerPageId"] as? String,
                buyerId = map["buyerId"] as? String,
                buyerName = map["buyerName"] as? String,
                negotiatedPricePi = (map["negotiatedPricePi"] as? Number)?.toDouble(),
                negotiationStatus = map["negotiationStatus"] as? String ?: NegotiationStatus.NONE,
                peerId = peerId,
                peerDisplayName = peerDisplayName,
                peerAvatarUrl = peerAvatarUrl,
                peerUsername = peerUsername
            )
        }
    }
}

/**
 * Deterministic id for a Page's own DM thread with one visitor: pgconv_<pageId>_<visitorUid>.
 * Kept in its own collection (not "conversations") because a Page's inbox is shared by however
 * many owners/editors/admins run it, not tied to one fixed uid the way a normal 1-on-1 chat is.
 */
fun getPageConversationId(pageId: String, visitorId: String): String =
    "pgconv_${pageId.trim()}_${visitorId.trim()}"

/**
 * One visitor's DM thread with a Page. Unlike [Conversation], the "other side" (pageId) can be
 * read and replied to by any of that page's owner/editor/admin team, not just one fixed uid -
 * see firestore.rules' isPageTeamMember. Not cached in Room: read live via SalogRepository's
 * callbackFlow functions (observePageInbox / observePageConversationMessages), the same pattern
 * already used for vendor wallets and disputes.
 */
data class PageConversation(
    val id: String,
    val pageId: String,
    val pageName: String = "",
    val pageAvatar: String = "",
    val visitorId: String,
    val visitorName: String = "",
    val visitorAvatar: String = "",
    val lastMessage: String = "",
    val lastMessageTimestamp: Long = System.currentTimeMillis(),
    /** Which side sent the last message - the page's own team, or the visitor. */
    val lastSenderIsPage: Boolean = false,
    /** Unread counters per side. There is no per-team-member read state - the Page's inbox is
     *  shared, so any one team member opening the thread clears it for the whole team, same as a
     *  shared business inbox (Instagram/Facebook Page inbox) works. */
    val unreadForPage: Int = 0,
    val unreadForVisitor: Int = 0,
    val createdAt: Long = System.currentTimeMillis()
) {
    fun toMap(): Map<String, Any?> = mapOf(
        "id" to id,
        "pageId" to pageId,
        "pageName" to pageName,
        "pageAvatar" to pageAvatar,
        "visitorId" to visitorId,
        "visitorName" to visitorName,
        "visitorAvatar" to visitorAvatar,
        "lastMessage" to lastMessage,
        "lastMessageTimestamp" to lastMessageTimestamp,
        "lastSenderIsPage" to lastSenderIsPage,
        "unreadForPage" to unreadForPage,
        "unreadForVisitor" to unreadForVisitor,
        "createdAt" to createdAt
    )

    companion object {
        fun fromMap(id: String, map: Map<String, Any?>): PageConversation = PageConversation(
            id = id,
            pageId = (map["pageId"] as? String) ?: "",
            pageName = (map["pageName"] as? String) ?: "",
            pageAvatar = (map["pageAvatar"] as? String) ?: "",
            visitorId = (map["visitorId"] as? String) ?: "",
            visitorName = (map["visitorName"] as? String) ?: "",
            visitorAvatar = (map["visitorAvatar"] as? String) ?: "",
            lastMessage = (map["lastMessage"] as? String) ?: "",
            lastMessageTimestamp = (map["lastMessageTimestamp"] as? Number)?.toLong() ?: System.currentTimeMillis(),
            lastSenderIsPage = map["lastSenderIsPage"] as? Boolean ?: false,
            unreadForPage = (map["unreadForPage"] as? Number)?.toInt() ?: 0,
            unreadForVisitor = (map["unreadForVisitor"] as? Number)?.toInt() ?: 0,
            createdAt = (map["createdAt"] as? Number)?.toLong() ?: System.currentTimeMillis()
        )
    }
}

object NotificationType {
    const val LIKE = "LIKE"
    const val COMMENT = "COMMENT"
    const val REPLY = "REPLY"
    const val FOLLOW = "FOLLOW"
    const val MESSAGE = "MESSAGE"
    const val ORDER_NEW = "ORDER_NEW"
    const val ORDER_ACCEPTED = "ORDER_ACCEPTED"
    const val ORDER_SHIPPED = "ORDER_SHIPPED"
    const val ORDER_COMPLETED = "ORDER_COMPLETED"
    const val ORDER_CANCELLED = "ORDER_CANCELLED"
    const val ORDER_DISPUTED = "ORDER_DISPUTED"
    const val ESCROW_RELEASED = "ESCROW_RELEASED"
    const val SYSTEM_ALERT = "SYSTEM_ALERT"
    /** A plain message from Salog (blue tick, page team, a Page you follow posted); relatedId = a post, or nothing. */
    const val INFO = "INFO"
    const val PI_GIFT = "PI_GIFT"
    const val PRICE_OFFER = "PRICE_OFFER"
    /** A listing I keep got cheaper or came back in stock; relatedId = the listing. */
    const val WISHLIST = "WISHLIST"
    /** The admin approved or turned down my listing; relatedId = the listing. */
    const val LISTING_REVIEW = "LISTING_REVIEW"
}

@Entity(tableName = "notifications")
data class NotificationItem(
    @PrimaryKey val id: String,
    val title: String,
    val message: String,
    val type: String,
    val relatedId: String? = null,
    val timestamp: Long = System.currentTimeMillis(),
    val isRead: Boolean = false
)

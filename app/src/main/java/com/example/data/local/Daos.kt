package com.example.data.local

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Update
import com.example.data.model.*
import kotlinx.coroutines.flow.Flow

@Dao
interface UserDao {
    @Query("SELECT * FROM users WHERE id = :id LIMIT 1")
    fun getUserById(id: String): Flow<User?>

    /**
     * WARNING: the users table also caches OTHER users (insertUsers), so this returns an
     * arbitrary row. Prefer getUserById(authUid) / getUserSnapshot(authUid) with the logged in uid.
     */
    @Query("SELECT * FROM users LIMIT 1")
    fun getCurrentUser(): Flow<User?>

    @Query("SELECT * FROM users WHERE id = :id LIMIT 1")
    suspend fun getUserSnapshot(id: String): User?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertUser(user: User)

    @Update
    suspend fun updateUser(user: User)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertUsers(users: List<User>)

    @Query("SELECT * FROM users WHERE id != :currentUserId")
    fun getAllOtherUsers(currentUserId: String): Flow<List<User>>

    @Query("DELETE FROM users")
    suspend fun clearUsers()
}

// Feed columns with a safety guard: a single huge value (old posts that carried big in-post photos) must never
// overflow the 2 MB database cursor window and crash the app. Oversized media is simply left out of the feed row.
private const val FEED_POST_COLS =
    "id, authorId, authorName, authorUsername, " +
    "CASE WHEN length(authorAvatar) > 60000 THEN '' ELSE authorAvatar END AS authorAvatar, " +
    "CASE WHEN length(content) > 20000 THEN substr(content, 1, 20000) ELSE content END AS content, " +
    "CASE WHEN length(mediaUrlsJson) > 30000 THEN '' ELSE mediaUrlsJson END AS mediaUrlsJson, " +
    "mediaType, likesCount, commentsCount, viewsCount, piTipsTotal, timestamp, isLiked, isPagePost, pageId, pageName, category, tags, productId"

@Dao
interface PostDao {
    @Query("SELECT " + FEED_POST_COLS + " FROM posts ORDER BY timestamp DESC")
    fun getAllPosts(): Flow<List<Post>>

    @Query("SELECT " + FEED_POST_COLS + " FROM posts ORDER BY timestamp DESC LIMIT :limit")
    fun getPostsWithLimit(limit: Int): Flow<List<Post>>

    @Query("SELECT " + FEED_POST_COLS + " FROM posts WHERE timestamp < :beforeTimestamp ORDER BY timestamp DESC LIMIT :limit")
    suspend fun getPostsBefore(beforeTimestamp: Long, limit: Int): List<Post>

    @Query("SELECT " + FEED_POST_COLS + " FROM posts WHERE authorId = :authorId ORDER BY timestamp DESC")
    fun getPostsByAuthor(authorId: String): Flow<List<Post>>

    @Query("SELECT " + FEED_POST_COLS + " FROM posts WHERE pageId = :pageId ORDER BY timestamp DESC")
    fun getPostsByPage(pageId: String): Flow<List<Post>>

    @Query("SELECT * FROM posts WHERE id = :id LIMIT 1")
    fun getPostById(id: String): Flow<Post?>

    // Read-only (screen) version with the oversize guard; write paths keep using getPostById so nothing is truncated on save.
    @Query("SELECT " + FEED_POST_COLS + " FROM posts WHERE id = :id LIMIT 1")
    fun observePostGuarded(id: String): Flow<Post?>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertPost(post: Post)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertPosts(posts: List<Post>)

    @Update
    suspend fun updatePost(post: Post)

    @Query("SELECT id FROM posts WHERE id IN (:ids)")
    suspend fun getExistingPostIds(ids: List<String>): List<String>

    @Query("SELECT " + FEED_POST_COLS + " FROM posts WHERE id IN (:ids)")
    fun getPostsByIds(ids: List<String>): Flow<List<Post>>

    @Query("SELECT id FROM posts WHERE isLiked = 1")
    suspend fun getLikedPostIds(): List<String>

    @Query("SELECT * FROM posts ORDER BY timestamp DESC")
    suspend fun getAllPostsSnapshot(): List<Post>

    @Query("SELECT MIN(timestamp) FROM posts")
    suspend fun getOldestPostTimestamp(): Long?

    @Query("DELETE FROM posts WHERE id = :id")
    suspend fun deletePost(id: String)

    @Query("SELECT id FROM posts WHERE timestamp < :olderThan AND id NOT LIKE 'feed\\_%' ESCAPE '\\' ORDER BY timestamp DESC LIMIT 300")
    suspend fun getOlderPostIds(olderThan: Long): List<String>

    @Query("DELETE FROM posts WHERE id NOT IN (SELECT id FROM posts ORDER BY timestamp DESC LIMIT :keepCount)")
    suspend fun pruneOldPosts(keepCount: Int = 35): Int

    @Query("SELECT COUNT(*) FROM posts")
    suspend fun getPostCount(): Int
}

@Dao
interface CommentDao {
    @Query("SELECT * FROM comments WHERE postId = :postId ORDER BY timestamp ASC")
    fun getCommentsForPost(postId: String): Flow<List<Comment>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertComment(comment: Comment)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertComments(comments: List<Comment>)

    @Query("DELETE FROM comments WHERE id = :id")
    suspend fun deleteComment(id: String)

    @Query("DELETE FROM comments WHERE postId = :postId")
    suspend fun deleteCommentsForPost(postId: String)

    @Query("DELETE FROM comments WHERE parentId = :parentId")
    suspend fun deleteReplies(parentId: String)

    @Query("UPDATE comments SET likesCount = :count WHERE id = :id")
    suspend fun setLikesCount(id: String, count: Int)

    @Query("SELECT * FROM comments WHERE id = :id LIMIT 1")
    suspend fun getCommentById(id: String): Comment?
}

@Dao
interface ProductDao {
    // isActive = 1 only: this is the general "what's for sale" stream every buyer-facing screen
    // reads (Marketplace, Home's marketplace strip, related/similar products, product videos) - a
    // listing the seller paused (ProductDetailScreen's Deactivate control) must disappear from all
    // of them at once from this one place, not get patched into each screen separately. The
    // seller's OWN management views (getProductsByPersonalShop/getProductsByPageShop below) and a
    // direct by-id lookup (getProductById) deliberately do NOT filter, so a seller can still find
    // and reactivate their own paused listing, and an existing buyer can still open/review one they
    // already bought.
    @Query("SELECT * FROM products WHERE isActive = 1 ORDER BY createdAt DESC")
    fun getAllProducts(): Flow<List<Product>>

    // Marketplace browsing pagination: show a first page instantly, then raise the limit as the
    // person scrolls. Everything up to the admin-configured product limit is already mirrored
    // into this table by FirestoreSyncHelper.startProductsSync, so "loading more" here is just
    // raising how much of what's already on the phone is displayed — no extra network fetch needed.
    @Query("SELECT * FROM products WHERE isActive = 1 ORDER BY createdAt DESC LIMIT :limit")
    fun getProductsWithLimit(limit: Int): Flow<List<Product>>

    @Query("SELECT COUNT(*) FROM products")
    suspend fun getProductCount(): Int

    @Query("SELECT * FROM products WHERE sellerId = :sellerId AND isPageShop = 0 ORDER BY createdAt DESC")
    fun getProductsByPersonalShop(sellerId: String): Flow<List<Product>>

    @Query("SELECT * FROM products WHERE pageId = :pageId AND isPageShop = 1 ORDER BY createdAt DESC")
    fun getProductsByPageShop(pageId: String): Flow<List<Product>>

    @Query("SELECT * FROM products WHERE id = :id LIMIT 1")
    fun getProductById(id: String): Flow<Product?>

    @Query("SELECT * FROM products WHERE id = :id LIMIT 1")
    suspend fun getProductSnapshot(id: String): Product?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertProduct(product: Product)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertProducts(products: List<Product>)

    @Update
    suspend fun updateProduct(product: Product)

    @Query("SELECT * FROM products ORDER BY createdAt DESC")
    suspend fun getAllProductsSnapshot(): List<Product>

    @Query("DELETE FROM products WHERE id = :id")
    suspend fun deleteProduct(id: String)
}

@Dao
interface OrderDao {
    @Query("SELECT * FROM orders WHERE buyerId = :buyerId ORDER BY createdAt DESC")
    fun getOrdersForBuyer(buyerId: String): Flow<List<Order>>

    @Query("SELECT * FROM orders WHERE sellerId = :sellerId ORDER BY createdAt DESC")
    fun getOrdersForSeller(sellerId: String): Flow<List<Order>>

    @Query("SELECT * FROM orders WHERE pageId = :pageId ORDER BY createdAt DESC")
    fun getOrdersForPage(pageId: String): Flow<List<Order>>

    @Query("SELECT * FROM orders WHERE id = :id LIMIT 1")
    fun getOrderById(id: String): Flow<Order?>

    @Query("SELECT * FROM orders WHERE id = :id LIMIT 1")
    suspend fun getOrderSnapshot(id: String): Order?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertOrder(order: Order)

    @Update
    suspend fun updateOrder(order: Order)

    @Query("SELECT * FROM orders ORDER BY createdAt DESC")
    fun getAllOrders(): Flow<List<Order>>

    @Query("SELECT * FROM orders ORDER BY createdAt DESC")
    suspend fun getAllOrdersSnapshot(): List<Order>

    @Query("SELECT COUNT(*) FROM orders WHERE productId = :productId AND status IN ('PAID', 'SHIPPED', 'PAID_PENDING_ACCEPTANCE', 'ACCEPTED', 'DISPUTED')")
    suspend fun getActiveOrdersCountForProduct(productId: String): Int
}

@Dao
interface AddressDao {
    @Query("SELECT * FROM delivery_addresses ORDER BY isDefault DESC, id DESC")
    fun getAllAddresses(): Flow<List<DeliveryAddress>>

    @Query("SELECT * FROM delivery_addresses WHERE isDefault = 1 LIMIT 1")
    fun getDefaultAddress(): Flow<DeliveryAddress?>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAddress(address: DeliveryAddress)

    @Query("UPDATE delivery_addresses SET isDefault = 0 WHERE id != :exceptId")
    suspend fun resetDefaultsExcept(exceptId: String)

    @Query("DELETE FROM delivery_addresses WHERE id = :id")
    suspend fun deleteAddress(id: String)
}

@Dao
interface ChatDao {
    @Query("SELECT * FROM conversations ORDER BY lastMessageTimestamp DESC")
    fun getConversations(): Flow<List<Conversation>>

    @Query("SELECT * FROM chat_messages WHERE (conversationId = :conversationId OR TRIM(conversationId) = TRIM(:conversationId)) AND id NOT LIKE 'last\\_%' ESCAPE '\\' ORDER BY timestamp ASC")
    fun getMessages(conversationId: String): Flow<List<ChatMessage>>

    /** The time on the newest real message of this chat held on the phone; null when it holds none. */
    @Query("SELECT MAX(timestamp) FROM chat_messages WHERE conversationId = :conversationId AND id NOT LIKE 'last\\_%' ESCAPE '\\' AND id NOT LIKE 'preview\\_%' ESCAPE '\\'")
    suspend fun newestMessageTimestamp(conversationId: String): Long?

    @Query("DELETE FROM chat_messages WHERE id LIKE 'last\\_%' ESCAPE '\\'")
    suspend fun purgeSyntheticMessages()

    @Query("DELETE FROM chat_messages WHERE id LIKE 'preview\\_%' ESCAPE '\\'")
    suspend fun purgePreviewMessages()

    // The same message kept under two ids (a chat from before messages had ids of their own: the copy
    // read out of the conversation document is given a made-up id, the copy in the messages collection
    // has its real one). "The same" is: same sender, same words, same kind, and the SAME time to the
    // millisecond - both copies carry the one time the message was written with.
    // Until 28 November 2026 it was "within 20 seconds", and that removed real messages: of two photos
    // (or two voice messages, or two videos, or "ok" and "ok") sent within 20 seconds of each other,
    // the earlier one was deleted from the phone the moment the later one arrived - on both phones.
    @Query("DELETE FROM chat_messages WHERE id != :canonicalId AND (conversationId = :convId OR TRIM(conversationId) = TRIM(:convId)) AND senderId = :senderId AND messageText = :text AND messageType = :type AND timestamp = :timestamp")
    suspend fun deleteSemanticDuplicates(canonicalId: String, convId: String, senderId: String, text: String, type: String, timestamp: Long)

    @Query("SELECT * FROM conversations WHERE id = :id LIMIT 1")
    suspend fun getConversationById(id: String): Conversation?

    @Query("SELECT * FROM conversations WHERE id = :id OR TRIM(id) = TRIM(:id) LIMIT 1")
    fun getConversationByIdFlow(id: String): Flow<Conversation?>

    @Query("SELECT * FROM conversations WHERE relatedProductId = :productId AND (buyerId = :userId OR sellerId = :userId) LIMIT 1")
    suspend fun getConversationForProduct(productId: String, userId: String): Conversation?

    @Query("SELECT * FROM conversations WHERE relatedOrderId = :orderId LIMIT 1")
    suspend fun getConversationForOrder(orderId: String): Conversation?

    @Query("SELECT * FROM chat_messages WHERE (conversationId = :conversationId OR TRIM(conversationId) = TRIM(:conversationId)) AND messageType = 'PRICE_OFFER' AND offerStatus = 'PENDING'")
    suspend fun getPendingOffers(conversationId: String): List<ChatMessage>

    @Query("SELECT COUNT(*) FROM chat_messages WHERE TRIM(conversationId) = TRIM(:conversationId)")
    suspend fun countMessages(conversationId: String): Int

    @Query("DELETE FROM chat_messages WHERE id = :messageId")
    suspend fun deleteMessageById(messageId: String)

    @Query("SELECT * FROM chat_messages WHERE id = :messageId LIMIT 1")
    suspend fun getMessageById(messageId: String): ChatMessage?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertMessage(message: ChatMessage)

    // Writes a whole batch of incoming messages (e.g. a chat's full history on first open) as one
    // Room transaction, so observers of getMessages() see ONE update with everything at once
    // instead of one update per message. Inserting them one at a time was what made the chat
    // screen's auto-scroll-to-bottom fire repeatedly while history loaded in, which looked like
    // the messages were jumping/dancing around as the chat opened.
    @Transaction
    suspend fun insertMessagesBatch(convId: String, messages: List<ChatMessage>) {
        for (msg in messages) {
            insertMessage(msg)
            try {
                deleteSemanticDuplicates(
                    canonicalId = msg.id,
                    convId = convId,
                    senderId = msg.senderId,
                    text = msg.messageText,
                    type = msg.messageType,
                    timestamp = msg.timestamp
                )
            } catch (e: Throwable) { }
        }
    }

    @Update
    suspend fun updateMessage(message: ChatMessage)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertConversation(conversation: Conversation)

    @Update
    suspend fun updateConversation(conversation: Conversation)

    @Query("SELECT * FROM conversations WHERE participantIdsJson LIKE '%' || :userId || '%' ORDER BY lastMessageTimestamp DESC")
    fun getConversationsForUser(userId: String): Flow<List<Conversation>>

    @Query("DELETE FROM conversations WHERE id = :id")
    suspend fun deleteConversationById(id: String)

    @Query("DELETE FROM conversations WHERE id IN ('conv_aura', 'conv_pi_group', 'conv_neon', 'conv_marcus')")
    suspend fun clearDemoConversations()

    @Query("DELETE FROM chat_messages WHERE conversationId IN ('conv_aura', 'conv_pi_group', 'conv_neon', 'conv_marcus')")
    suspend fun clearDemoMessages()

    @Query("DELETE FROM conversations WHERE participantIdsJson NOT LIKE '%' || :userId || '%'")
    suspend fun clearConversationsNotBelongingToUser(userId: String)

    @Query("DELETE FROM chat_messages WHERE TRIM(conversationId) NOT IN (SELECT TRIM(id) FROM conversations)")
    suspend fun clearOrphanMessages()

    @Query("DELETE FROM conversations")
    suspend fun clearAllConversations()

    @Query("DELETE FROM chat_messages")
    suspend fun clearAllMessages()
}

@Dao
interface NotificationDao {
    @Query("SELECT * FROM notifications ORDER BY timestamp DESC")
    fun getAllNotifications(): Flow<List<NotificationItem>>

    // Used only to decide, during a server-history sync, which rows are genuinely new - never to
    // overwrite a row the phone already has (that would also stomp its real isRead state, since
    // insertNotification below is a REPLACE-on-conflict, not a merge).
    @Query("SELECT id FROM notifications")
    suspend fun getAllIds(): List<String>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertNotification(notification: NotificationItem)

    @Query("UPDATE notifications SET isRead = 1")
    suspend fun markAllAsRead()

    @Query("UPDATE notifications SET isRead = 1 WHERE id = :id")
    suspend fun markAsRead(id: String)
}

@Dao
interface CommunityDao {
    @Query("SELECT * FROM pages ORDER BY followersCount DESC")
    fun getAllPages(): Flow<List<SalogPage>>

    @Query("SELECT * FROM `groups` ORDER BY memberCount DESC")
    fun getAllGroups(): Flow<List<SalogGroup>>

    @Query("SELECT * FROM live_streams WHERE isLive = 1 ORDER BY viewerCount DESC")
    fun getActiveLiveStreams(): Flow<List<LiveStream>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertPages(pages: List<SalogPage>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertPage(page: SalogPage)

    @Update
    suspend fun updatePage(page: SalogPage)

    @Query("DELETE FROM pages WHERE id NOT IN (:ids)")
    suspend fun deletePagesNotIn(ids: List<String>)

    @Query("DELETE FROM pages")
    suspend fun deleteAllPages()

    @Query("DELETE FROM pages WHERE id = :id")
    suspend fun deletePageById(id: String)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertGroups(groups: List<SalogGroup>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertGroup(group: SalogGroup)

    @Update
    suspend fun updateGroup(group: SalogGroup)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertLiveStreams(streams: List<LiveStream>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertLiveStream(stream: LiveStream)

    @Update
    suspend fun updateLiveStream(stream: LiveStream)
}

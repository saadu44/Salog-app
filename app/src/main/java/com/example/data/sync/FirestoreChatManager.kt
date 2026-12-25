package com.example.data.sync

import android.util.Log
import com.example.data.local.ChatDao
import com.example.data.model.ChatMessage
import com.example.data.model.Conversation
import com.example.data.model.MessageType
import com.example.data.model.NegotiationStatus
import com.example.data.model.Order
import com.example.data.model.Product
import com.example.data.model.SalogPage
import com.example.data.model.User
import com.example.data.model.getDeterministicConversationId
import com.example.util.OwnershipUtils
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.DocumentChange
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
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/**
 * FirestoreChatManager orchestrates real-time messaging between distinct Salog users
 * across multiple devices via Cloud Firestore with local Room DB offline persistence.
 */
class FirestoreChatManager(
    private val chatDao: ChatDao,
    private val externalScope: CoroutineScope = CoroutineScope(Dispatchers.IO)
) {
    companion object {
        private const val TAG = "FirestoreChatManager"
        const val COLLECTION_CONVERSATIONS = "conversations"
        const val SUBCOLLECTION_MESSAGES = "messages"
        /** How many of a person's most recently active chats the live listener follows. */
        const val LIVE_CONVERSATIONS = 300L
        const val COLLECTION_USERS = "users"

        // How many of the newest messages the live listener keeps synced, and how many older
        // ones a single "load more" page fetches when the person scrolls up into history. Big
        // apps (WhatsApp, Messenger) don't pull a whole conversation's history every time it's
        // opened — only a recent window stays live, and older messages are fetched a page at a
        // time as the person actually scrolls back for them. Anything already cached in Room from
        // an earlier open stays there and still shows instantly; this only limits fresh network
        // reads from Firestore.
        const val RECENT_MESSAGES_WINDOW = 15L
        const val OLDER_MESSAGES_PAGE_SIZE = 30L
        /** How many of the newest messages are read when a chat is opened (see syncConversationMessagesFromFirestore). */
        const val OPEN_SYNC_WINDOW = 60L
    }

    private val firestore: FirebaseFirestore?
        get() = try {
            FirebaseFirestore.getInstance()
        } catch (e: Throwable) {
            Log.w(TAG, "FirebaseFirestore instance not ready: ${e.message}")
            null
        }

    private val auth: FirebaseAuth?
        get() = try {
            FirebaseAuth.getInstance()
        } catch (e: Throwable) {
            null
        }

    private var activeConversationListener: ListenerRegistration? = null
    private var activeConversationDocListener: ListenerRegistration? = null
    private var userConversationsListener: ListenerRegistration? = null
    private var currentlyListenedConvId: String? = null
    private var currentListeningUserId: String? = null

    // Same double-tap risk as toggleLikePost/toggleCommentLike in SalogRepository: without this,
    // sending two offers (or answering the same offer twice) back-to-back on a slow connection
    // can both read the old state before either write lands, producing two conflicting PENDING
    // offers or two duplicate "Deal agreed!" / "Offer declined" chat messages.
    private val priceOfferSendsInFlight = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private val offerResponsesInFlight = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    private val _isRealtimeActive = MutableStateFlow(false)
    val isRealtimeActive: StateFlow<Boolean> = _isRealtimeActive.asStateFlow()

    /**
     * Safely initiates real-time conversation sync from background scope.
     */
    fun startRealtimeSync(scope: CoroutineScope) {
        scope.launch(Dispatchers.IO) {
            try {
                startListeningToConversations()
            } catch (e: Throwable) {
                Log.w(TAG, "Notice starting conversations realtime sync: ${e.message}")
            }
        }
    }

    /**
     * One-shot sync of all messages in a conversation from Firestore into Room.
     * Ensures all chat history is immediately restored upon app re-install or new device login.
     */
    suspend fun syncConversationMessagesFromFirestore(convId: String) {
        val cleanConvId = convId.trim()
        if (cleanConvId.isBlank()) return
        val fs = firestore ?: return
        try {
            // 1. Sync from parent conversation document's messages array (guaranteed to succeed if conversation exists)
            try {
                val parentDoc = fs.collection(COLLECTION_CONVERSATIONS).document(cleanConvId).get().await()
                if (parentDoc.exists()) {
                    val data = parentDoc.data
                    if (data != null) {
                        val rawMessages = (data["messages"] as? List<*>) ?: (data["messagesList"] as? List<*>)
                        if (rawMessages != null) {
                            for (item in rawMessages) {
                                if (item is Map<*, *>) {
                                    @Suppress("UNCHECKED_CAST")
                                    val msgMap = item as Map<String, Any?>
                                    val msg = ChatMessage.fromMap(
                                        map = msgMap,
                                        fallbackId = (msgMap["id"] as? String) ?: "",
                                        fallbackConvId = cleanConvId
                                    )
                                    if (msg.messageText.isNotBlank() || msg.mediaUrl.isNotBlank() || msg.messageType != MessageType.TEXT) {
                                        chatDao.insertMessage(msg)
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Parent doc message sync notice for $cleanConvId: ${e.message}")
            }

            // 2. Also sync from subcollection messages
            //    Only the newest ones. This ran on EVERY opening of a chat and read the chat's whole history
            //    each time - every message ever sent in it, downloaded again - although the screen itself
            //    keeps only the newest live and fetches older ones as the person scrolls up (see
            //    RECENT_MESSAGES_WINDOW above). The whole history is read once more per chat, to put back
            //    any message the old duplicate check removed from this phone (ChatPrefsStore.wasFullyRead).
            val messagesCol = fs.collection(COLLECTION_CONVERSATIONS).document(cleanConvId).collection(SUBCOLLECTION_MESSAGES)
            val wholeHistory = !com.example.ui.chat.ChatPrefsStore.wasFullyRead(cleanConvId)
            //    Afterwards two small reads: everything newer than the newest message this phone holds
            //    (so nothing that arrived while the chat was closed is skipped, however much it was), and
            //    the newest few again (so one that was read or taken back since shows as that).
            val newestHeld = if (wholeHistory) 0L else (try { chatDao.newestMessageTimestamp(cleanConvId) } catch (_: Throwable) { null }) ?: 0L
            val queries = when {
                wholeHistory || newestHeld <= 0L -> listOf(messagesCol)
                else -> listOf(
                    messagesCol.whereGreaterThan("timestamp", newestHeld),
                    messagesCol.orderBy("timestamp", Query.Direction.DESCENDING).limit(OPEN_SYNC_WINDOW)
                )
            }
            val docs = withTimeoutOrNull(if (queries.size == 1) 20_000L else 8000L) {
                queries.flatMap { it.get().await().documents }
            }
            if (docs != null) {
                val restored = docs.distinctBy { it.id }.mapNotNull { doc ->
                    val data = doc.data ?: return@mapNotNull null
                    ChatMessage.fromMap(data, fallbackId = doc.id, fallbackConvId = cleanConvId)
                }
                if (restored.isNotEmpty()) chatDao.insertMessagesBatch(cleanConvId, restored)
                if (wholeHistory) com.example.ui.chat.ChatPrefsStore.markFullyRead(cleanConvId)
                Log.d(TAG, "Restored ${restored.size} subcollection messages for $cleanConvId from Firestore into Room")
            }
        } catch (e: Exception) {
            Log.w(TAG, "One-shot message sync notice for $cleanConvId: ${e.message}")
        }
    }

    /**
     * Attaches a real-time Firestore SnapshotListener on /conversations
     * where participantIds array contains the authenticated currentUserId.
     */
    fun startListeningToConversations(overrideUserId: String? = null) {
        val fs = firestore ?: return
        val currentUserId = overrideUserId?.takeIf { it.isNotBlank() }
            ?: auth?.currentUser?.uid?.takeIf { it.isNotBlank() }
            ?: return

        if (currentListeningUserId == currentUserId && userConversationsListener != null) {
            return
        }

        try {
            userConversationsListener?.remove()
            currentListeningUserId = currentUserId

            Log.d(TAG, "Listening to conversations for participant: $currentUserId")
            // The live listener follows the person's LIVE_CONVERSATIONS most recently active chats, not
            // every chat they ever had: it read all of them each time the app started (29 November
            // 2026). A chat that gets a new message becomes one of the most recent, so nothing that
            // happens is missed. The older ones are read ONCE on this phone (restoreChatList, below)
            // and are kept in the phone's own store from then on.
            // "Most recent" needs an index (conversations: participantIds, lastMessageTimestamp); if
            // Firestore refuses the query for want of it, every chat is listened to, as before.
            val allChats = fs.collection(COLLECTION_CONVERSATIONS).whereArrayContains("participantIds", currentUserId)
            restoreChatList(allChats, currentUserId)
            fun listenTo(query: Query, newestOnly: Boolean): ListenerRegistration = query.addSnapshotListener { snapshots, error ->
try {
                    if (error != null) {
                        Log.w(TAG, "Conversations listener error: ${error.message}")
                        if (newestOnly && error.code == com.google.firebase.firestore.FirebaseFirestoreException.Code.FAILED_PRECONDITION && currentListeningUserId == currentUserId) {
                            userConversationsListener = listenTo(allChats, false)
                            return@addSnapshotListener
                        }
                        _isRealtimeActive.value = false
                        return@addSnapshotListener
                    }

                    if (snapshots != null) {
                        _isRealtimeActive.value = true
                        externalScope.launch {
                            for (change in snapshots.documentChanges) {
                                if (change.type == DocumentChange.Type.ADDED || change.type == DocumentChange.Type.MODIFIED) {
                                    try {
                                        val data = change.document.data
                                        val conv = Conversation.fromMap(data, currentUserId, fallbackId = change.document.id)
                                        val participants = conv.participantIdsJson.split(",").map { it.trim() }
                                        // STRICT ISOLATION: Only sync conversations where participantIds contains currentUserId
                                        if (participants.contains(currentUserId)) {
                                            chatDao.insertConversation(conv)
                                            Log.d(TAG, "Synced conversation ${conv.id} for $currentUserId")

                                            // 1. Immediately extract and persist any messages embedded directly in the conversation document
                                            val rawMessages = (data["messages"] as? List<*>)
                                                ?: (data["messagesList"] as? List<*>)
                                            if (rawMessages != null) {
                                                for (item in rawMessages) {
                                                    if (item is Map<*, *>) {
                                                        @Suppress("UNCHECKED_CAST")
                                                        val msgMap = item as Map<String, Any?>
                                                        val msg = ChatMessage.fromMap(
                                                            map = msgMap,
                                                            fallbackId = (msgMap["id"] as? String) ?: "",
                                                            fallbackConvId = conv.id
                                                        )
                                                        if (msg.messageText.isNotBlank() || msg.mediaUrl.isNotBlank() || msg.messageType != MessageType.TEXT) {
                                                            chatDao.insertMessage(msg)
                                                        }
                                                    }
                                                }
                                            }

                                            // 2. Restore the old messages ONLY the first time this chat is seen on this phone (new phone / re-install).
                                            //    Before, EVERY new message re-downloaded the whole history of the chat: slow and heavy on data.
                                            //    An open chat gets its messages live from its own listener.
                                            if (change.type == DocumentChange.Type.ADDED && chatDao.countMessages(conv.id) == 0) {
                                                syncConversationMessagesFromFirestore(conv.id)
                                            }
                                        } else {
                                            Log.w(TAG, "Security filter: Rejected conversation ${conv.id} not containing $currentUserId")
                                        }
                                    } catch (e: Exception) {
                                        Log.w(TAG, "Failed to parse and save conversation: ${e.message}")
                                    }
                                } else if (change.type == DocumentChange.Type.REMOVED) {
                                    // Conversations are never deleted on the server (rules: delete = false). A REMOVED event
                                    // only appears when the server REJECTED a write we made locally; deleting the row here made
                                    // new deals vanish from the phone. Keep the local row instead.
                                    Log.w(TAG, "Conversation ${change.document.id} was removed from the live query (likely a rejected write); keeping local copy")
                                }
                            }
                        }
                    }
                
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
            userConversationsListener = listenTo(allChats.orderBy("lastMessageTimestamp", Query.Direction.DESCENDING).limit(LIVE_CONVERSATIONS), true)
        } catch (e: Exception) {
            Log.w(TAG, "Error attaching conversations listener: ${e.message}")
        }
    }

    /**
     * Once on this phone for each person (and again after a sign-out, which clears the mark): every
     * chat they have is read and kept, so that the chats older than the ones the live listener follows
     * are in the list too. Only the chats themselves - the messages of one are read when it is opened.
     * If it fails it is simply tried again the next time the app starts.
     */
    private fun restoreChatList(allChats: Query, uid: String) {
        if (com.example.ui.chat.ChatPrefsStore.wasListRead(uid)) return
        externalScope.launch {
            try {
                val snap = withTimeoutOrNull(60_000L) { allChats.get().await() } ?: return@launch
                for (doc in snap.documents) {
                    // the person signed out (or another signed in) while this was being read: none of it
                    // belongs on the phone now, and nothing is marked as done
                    if (currentListeningUserId != uid) return@launch
                    val data = doc.data ?: continue
                    val conv = Conversation.fromMap(data, uid, fallbackId = doc.id)
                    if (conv.participantIdsJson.split(",").map { it.trim() }.contains(uid)) chatDao.insertConversation(conv)
                }
                com.example.ui.chat.ChatPrefsStore.markListRead(uid)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "restoreChatList notice: ${e.message}")
            }
        }
    }

    fun detachConversationsListener() {
        userConversationsListener?.remove()
        userConversationsListener = null
        currentListeningUserId = null
        _isRealtimeActive.value = false
    }

    /**
     * Attaches real-time Firestore snapshot listeners for messages in an active conversation:
     * 1. Parent document listener for real-time `messages` array updates.
     * 2. Subcollection listener for /conversations/{conversationId}/messages.
     */
    fun attachMessagesListener(conversationId: String) {
        val cleanConvId = conversationId.trim()
        if (cleanConvId.isBlank()) return

        if (currentlyListenedConvId == cleanConvId && activeConversationListener != null && activeConversationDocListener != null) {
            return
        }

        activeConversationListener?.remove()
        activeConversationDocListener?.remove()
        currentlyListenedConvId = cleanConvId

        val fs = firestore ?: return

        try {
            // 1. Listen to parent conversation document for embedded messages array
            activeConversationDocListener = fs.collection(COLLECTION_CONVERSATIONS)
                .document(cleanConvId)
                .addSnapshotListener { snapshot, error ->
try {
                    if (error != null) {
                        Log.w(TAG, "Parent conv doc listener error for $cleanConvId: ${error.message}")
                        return@addSnapshotListener
                    }
                    if (snapshot != null && snapshot.exists()) {
                        val data = snapshot.data ?: return@addSnapshotListener
                        val rawMessages = (data["messages"] as? List<*>)
                            ?: (data["messagesList"] as? List<*>)
                        if (rawMessages != null) {
                            externalScope.launch {
                                // Collect the whole batch and write it in one Room transaction
                                // (see insertMessagesBatch) instead of one DB write per message,
                                // so the chat screen's observer gets a single update, not one
                                // per message, when this (possibly long) embedded list loads in.
                                val toInsert = ArrayList<ChatMessage>()
                                for (item in rawMessages) {
                                    if (item is Map<*, *>) {
                                        @Suppress("UNCHECKED_CAST")
                                        val msgMap = item as Map<String, Any?>
                                        val msg = ChatMessage.fromMap(
                                            map = msgMap,
                                            fallbackId = (msgMap["id"] as? String) ?: "",
                                            fallbackConvId = cleanConvId
                                        )
                                        if (msg.messageText.isNotBlank() || msg.mediaUrl.isNotBlank() || msg.messageType != MessageType.TEXT) {
                                            toInsert.add(msg)
                                        }
                                    }
                                }
                                if (toInsert.isNotEmpty()) {
                                    try {
                                        chatDao.insertMessagesBatch(cleanConvId, toInsert)
                                    } catch (e: Throwable) { }
                                }
                            }
                        }
                    }
                
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}

            // 2. Listen to subcollection messages — only the most recent window stays live;
            // older history already in Room keeps showing (see getMessages, unlimited), and more
            // of it is fetched on demand via loadOlderMessages() as the person scrolls up.
            activeConversationListener = fs.collection(COLLECTION_CONVERSATIONS)
                .document(cleanConvId)
                .collection(SUBCOLLECTION_MESSAGES)
                .orderBy("timestamp", Query.Direction.ASCENDING)
                .limitToLast(RECENT_MESSAGES_WINDOW)
                .addSnapshotListener { snapshots, error ->
try {
                    if (error != null) {
                        Log.w(TAG, "Messages subcollection listener notice for $cleanConvId: ${error.message}")
                        return@addSnapshotListener
                    }

                    if (snapshots != null) {
                        externalScope.launch {
                            // Only what changed (a new message arrived / was read), not the whole
                            // chat again each time. On first open this can still be many messages
                            // at once (the whole history as "ADDED" changes in a single snapshot),
                            // so they're written as one Room transaction (see insertMessagesBatch)
                            // rather than one DB write per message — writing them one at a time
                            // was what made the chat screen's auto-scroll-to-bottom fire once per
                            // message while history loaded in, instead of once for all of it.
                            val toInsert = ArrayList<ChatMessage>()
                            for (change in snapshots.documentChanges) {
                                if (change.type == DocumentChange.Type.REMOVED) continue
                                val doc = change.document
                                val data = doc.data
                                toInsert.add(ChatMessage.fromMap(data, fallbackId = doc.id, fallbackConvId = cleanConvId))
                            }
                            if (toInsert.isNotEmpty()) {
                                try {
                                    chatDao.insertMessagesBatch(cleanConvId, toInsert)
                                } catch (e: Throwable) { }
                            }
                        }
                    }
                
} catch (e: Throwable) { android.util.Log.w("SalogListener", "snapshot handling notice: ${e.message}") }
}
            Log.d(TAG, "Real-time dual messages listener attached to conversation: $cleanConvId")
        } catch (e: Exception) {
            Log.w(TAG, "Could not attach messages listener: ${e.message}")
        }
    }

    fun detachMessagesListener() {
        activeConversationListener?.remove()
        activeConversationListener = null
        activeConversationDocListener?.remove()
        activeConversationDocListener = null
        currentlyListenedConvId = null
    }

    /**
     * Fetches one page of messages older than [beforeTimestamp] (a one-off read, not a live
     * listener) and writes them into Room, where the chat screen's existing observer picks them
     * up automatically. Called when the person scrolls up toward the top of a conversation's
     * history. Returns how many messages were found, so the caller can tell when it has reached
     * the very start of the conversation (an empty page) and stop asking for more.
     */
    suspend fun loadOlderMessages(conversationId: String, beforeTimestamp: Long): Int {
        val cleanConvId = conversationId.trim()
        if (cleanConvId.isBlank()) return 0
        val fs = firestore ?: return 0
        return try {
            val snapshot = fs.collection(COLLECTION_CONVERSATIONS)
                .document(cleanConvId)
                .collection(SUBCOLLECTION_MESSAGES)
                .orderBy("timestamp", Query.Direction.DESCENDING)
                .whereLessThan("timestamp", beforeTimestamp)
                .limit(OLDER_MESSAGES_PAGE_SIZE)
                .get()
                .await()
            val older = snapshot.documents.mapNotNull { doc ->
                val data = doc.data ?: return@mapNotNull null
                ChatMessage.fromMap(data, fallbackId = doc.id, fallbackConvId = cleanConvId)
            }
            if (older.isNotEmpty()) {
                chatDao.insertMessagesBatch(cleanConvId, older)
            }
            older.size
        } catch (e: Throwable) {
            Log.w(TAG, "loadOlderMessages($cleanConvId) failed: ${e.message}")
            0
        }
    }

    /**
     * Sends a chat message (text, image, price offer, etc.) to Firestore and local Room cache.
     * 1. Resolves genuine sender and receiver UIDs.
     * 2. Optimistic UI: immediately saves message to Room DB.
     * 3. Ensures deterministic conversation container exists in Firestore satisfying security rules.
     * 4. Writes message to Firestore /conversations/{convId}/messages/{msgId}.
     * 5. Updates parent /conversations/{convId} document.
     */
    suspend fun sendMessage(
        conversationId: String,
        sender: User,
        text: String,
        receiverIdOverride: String? = null,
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
        replyToText: String = "",
        /** When set, this message is attributed to that Page (see ChatMessage.senderPageId). senderId
         *  below stays sender.id regardless - a Page is only ever a cosmetic overlay on a real sender,
         *  never a replacement for it, and firestore.rules re-checks that sender.id actually runs this
         *  page before accepting the write. */
        asPage: SalogPage? = null
    ): ChatMessage = withContext(Dispatchers.IO) {
        // Resolve receiver ID accurately without breaking on IDs containing underscores
        val existingConv = chatDao.getConversationById(conversationId)
        val resolvedReceiverId = when {
            !receiverIdOverride.isNullOrBlank() -> receiverIdOverride.trim()
            existingConv != null && existingConv.peerId.isNotBlank() && existingConv.peerId != sender.id -> existingConv.peerId.trim()
            existingConv != null -> {
                val participants = existingConv.participantIdsJson.split(",").map { it.trim() }.filter { it.isNotBlank() }
                participants.firstOrNull { it != sender.id } ?: ""
            }
            conversationId.startsWith("conv_") -> {
                com.example.data.model.extractPeerUserId(conversationId, sender.id)
            }
            else -> ""
        }

        val msgId = "msg_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(6)}"
        val message = ChatMessage(
            id = msgId,
            conversationId = conversationId,
            senderId = sender.id,
            receiverId = resolvedReceiverId,
            // Sending "as" a Page must show the Page's own name/photo, not the real person who typed
            // it - the recipient can read senderName/senderAvatar straight off this document, so
            // leaving them as the real identity here (and only swapping in senderPageName/Avatar for
            // the UI to prefer) still let a direct read deanonymize whichever team member sent this.
            senderName = asPage?.name?.takeIf { it.isNotBlank() } ?: sender.displayName,
            senderAvatar = com.example.data.model.messageAvatar(asPage?.avatarUrl ?: sender.avatarUrl),
            senderPageId = asPage?.id.orEmpty(),
            senderPageName = asPage?.name.orEmpty(),
            senderPageAvatar = asPage?.avatarUrl.orEmpty(),
            messageText = text,
            mediaUrl = mediaUrl,
            messageType = messageType,
            voiceDurationSec = voiceDurationSec,
            piAmount = piAmount,
            offerPricePi = offerPricePi,
            originalPricePi = originalPricePi,
            offerStatus = offerStatus,
            relatedOrderId = relatedOrderId,
            // the server's time (see ServerClock), so messages from two phones stand in the order they were sent
            timestamp = com.example.util.ServerClock.now(),
            isRead = true,
            replyToId = replyToId.take(80),
            replyToName = replyToName.take(80),
            replyToText = replyToText.take(160)
        )

        // 1. Optimistic insertion in local Room cache
        chatDao.insertMessage(message)
        try {
            chatDao.deleteSemanticDuplicates(
                canonicalId = message.id,
                convId = message.conversationId,
                senderId = message.senderId,
                text = message.messageText,
                type = message.messageType,
                timestamp = message.timestamp
            )
        } catch (e: Throwable) { }

        val snippet = when (messageType) {
            MessageType.PRICE_OFFER -> "💰 Price Offer: ₦${"%.2f".format(java.util.Locale.US, offerPricePi)}"
            MessageType.OFFER_ACCEPTED -> "✅ Offer Accepted: ₦${"%.2f".format(java.util.Locale.US, offerPricePi)}"
            MessageType.OFFER_REJECTED -> "❌ Offer Declined"
            MessageType.ORDER_INQUIRY -> "📦 Order Inquiry: $text"
            MessageType.IMAGE -> "📷 Photo"
            MessageType.VIDEO -> "🎬 Video clip"
            MessageType.VOICE -> "🎤 Voice message (${voiceDurationSec}s)"
            MessageType.PI_TRANSFER -> "💸 Transfer: ₦${"%.2f".format(java.util.Locale.US, piAmount)}"
            else -> text.take(200)   // one line of the chat list, not the whole message a second time
        }

        // Build valid participant IDs list with strictly distinct non-empty UIDs
        val participantSet = mutableSetOf<String>()
        if (sender.id.isNotBlank()) participantSet.add(sender.id.trim())
        if (resolvedReceiverId.isNotBlank()) participantSet.add(resolvedReceiverId.trim())
        if (existingConv != null) {
            existingConv.participantIdsJson.split(",").map { it.trim() }.filter { it.isNotBlank() }.forEach {
                participantSet.add(it)
            }
        }
        val participantsList = participantSet.toList().sorted()

        val peerName = existingConv?.peerDisplayName?.takeIf { it.isNotBlank() }
            ?: existingConv?.title?.takeIf { it.isNotBlank() }
            ?: "Salog Member"
        val peerAvatar = existingConv?.peerAvatarUrl?.takeIf { it.isNotBlank() }
            ?: existingConv?.avatarUrl?.takeIf { it.isNotBlank() }
            ?: ""
        val peerUsername = existingConv?.peerUsername.orEmpty()

        val targetConv = if (existingConv != null) {
            val updatedConv = existingConv.copy(
                lastMessage = snippet,
                lastMessageTimestamp = message.timestamp,
                lastSenderId = sender.id,
                peerId = if (existingConv.peerId.isNotBlank() && existingConv.peerId != sender.id) existingConv.peerId else resolvedReceiverId,
                participantIdsJson = participantsList.joinToString(",")
            )
            chatDao.updateConversation(updatedConv)
            updatedConv
        } else {
            val autoConv = Conversation(
                id = conversationId,
                title = peerName,
                avatarUrl = peerAvatar,
                isGroup = false,
                participantIdsJson = participantsList.joinToString(","),
                lastMessage = snippet,
                lastMessageTimestamp = message.timestamp,
                lastSenderId = sender.id,
                unreadCount = 0,
                peerId = resolvedReceiverId,
                peerDisplayName = peerName,
                peerAvatarUrl = peerAvatar,
                peerUsername = peerUsername
            )
            chatDao.insertConversation(autoConv)
            autoConv
        }

        // Build participantDetails map for Firestore
        val participantDetails = mutableMapOf<String, Map<String, Any?>>()
        if (sender.id.isNotBlank()) {
            participantDetails[sender.id] = mapOf(
                "displayName" to sender.displayName.ifBlank { "Salog Member" },
                "avatarUrl" to com.example.data.model.messageAvatar(sender.avatarUrl),
                "username" to sender.username
            )
        }
        // Only MY OWN name and photo are written here. The other person's details are never guessed by me:
        // a wrong guess used to be saved for both people (and made someone see their own name on the chat).

        // 2. Commit to Cloud Firestore with Security Rules validation
        val fs = firestore
        if (fs != null) {
            try {
                val convRef = fs.collection(COLLECTION_CONVERSATIONS).document(conversationId)
                val messageMap = message.toMap()

                val convData = mutableMapOf<String, Any?>(
                    "id" to conversationId,
                    "lastMessage" to snippet,
                    "lastMessageTimestamp" to message.timestamp,
                    "lastSenderId" to sender.id,
                    "participantIds" to participantsList,
                    "participants" to participantsList,
                    "participantDetails" to participantDetails,
                    "isGroup" to targetConv.isGroup,
                    "participantIdsJson" to participantsList.joinToString(","),
                    "isSellerInquiry" to (targetConv.isSellerInquiry)
                )

                if (targetConv.relatedProductId != null) {
                    convData["relatedProductId"] = targetConv.relatedProductId
                }

                var delivered = false
                // Fast path (one trip to the server instead of two): the conversation already exists, so write both together.
                if (existingConv != null && existingConv.lastMessageTimestamp > 0L) {
                    try {
                        val batch = fs.batch()
                        batch.set(convRef, convData, SetOptions.merge())
                        batch.set(convRef.collection(SUBCOLLECTION_MESSAGES).document(msgId), messageMap + ("isRead" to false))
                        batch.commit().await()
                        delivered = true
                    } catch (be: Exception) {
                        Log.w(TAG, "Batch send notice (using the safe two-step way): ${be.message}")
                    }
                }
                if (!delivered) {
                    // 1. The conversation document first (the message rules need it to exist).
                    convRef.set(convData, SetOptions.merge()).await()

                    // 2. The message itself goes to the messages subcollection. The security rules require a NEW
                    //    message to have isRead=false, so the copy sent to the server says so.
                    try {
                        convRef.collection(SUBCOLLECTION_MESSAGES)
                            .document(msgId)
                            .set(messageMap + ("isRead" to false))
                            .await()
                        delivered = true
                    } catch (subEx: Exception) {
                        Log.w(TAG, "Subcollection write notice: ${subEx.message}")
                    }
                }

                // 3. Not delivered: say so (handled just below). There used to be a "last resort" here that
                //    put the message into a list inside the conversation document. The security rules have
                //    refused that write for a long time (a message may only arrive through the messages
                //    subcollection, where who sent it is checked), so it never saved anything.
                if (!delivered) throw IllegalStateException("The server did not accept the message.")

                Log.d(TAG, "Successfully committed message $msgId and conversation $conversationId to Cloud Firestore")
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "CRITICAL: Firestore message dispatch error: ${e.message}", e)
                // The server refused it: do NOT leave it looking sent on this phone while the other person never gets it.
                // (A price offer too, since 28 November 2026. It stayed on the phone as "waiting for an answer"
                // while the seller never received it, and the older offers were then retired as if it had gone.)
                if (messageType == MessageType.TEXT || messageType == MessageType.IMAGE || messageType == MessageType.VIDEO || messageType == MessageType.VOICE || messageType == MessageType.PRICE_OFFER) {
                    try { chatDao.deleteMessageById(msgId) } catch (_: Throwable) {}
                    // the chat list goes back to what it said before this message
                    // (only if nothing newer has arrived in the meantime)
                    if (existingConv != null) try {
                        val nowConv = chatDao.getConversationById(conversationId)
                        if (nowConv != null && nowConv.lastMessageTimestamp == message.timestamp && nowConv.lastSenderId == sender.id) {
                            chatDao.updateConversation(nowConv.copy(lastMessage = existingConv.lastMessage, lastMessageTimestamp = existingConv.lastMessageTimestamp, lastSenderId = existingConv.lastSenderId))
                        }
                    } catch (_: Throwable) {}
                    throw IllegalStateException("Message not sent. Please check your connection and try again.")
                }
            }
        } else {
            Log.w(TAG, "FirebaseFirestore instance unavailable, message saved locally in Room only")
        }

        message
    }

    /** Take back a message I sent: the words and photo disappear for both people. */
    suspend fun deleteMessage(conversationId: String, message: ChatMessage) = withContext(Dispatchers.IO) {
        val convId = conversationId.trim()
        val fs = firestore ?: throw IllegalStateException("Offline")
        val ref = fs.collection(COLLECTION_CONVERSATIONS).document(convId).collection(SUBCOLLECTION_MESSAGES).document(message.id)
        ref.update(mapOf("deleted" to true, "messageText" to "", "mediaUrl" to "")).await()
        chatDao.insertMessage(message.copy(messageText = "", mediaUrl = "", isDeleted = true))
        try {
            val conv = chatDao.getConversationById(convId)
            if (conv != null && conv.lastMessageTimestamp == message.timestamp) {
                val note = "🚫 Message deleted"
                chatDao.updateConversation(conv.copy(lastMessage = note))
                fs.collection(COLLECTION_CONVERSATIONS).document(convId).update("lastMessage", note).await()
            }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) {
            Log.w(TAG, "deleteMessage preview: ${e.message}")
        }
    }

    /** The person opened the chat: mark what the other side sent as read, so they see the double tick. */
    suspend fun markIncomingRead(conversationId: String, myUid: String) = withContext(Dispatchers.IO) {
        val fs = firestore ?: return@withContext
        if (conversationId.isBlank() || myUid.isBlank()) return@withContext
        try {
            val col = fs.collection(COLLECTION_CONVERSATIONS).document(conversationId.trim()).collection(SUBCOLLECTION_MESSAGES)
            val unread = col.whereEqualTo("isRead", false).get().await().documents
                .filter { (it.getString("senderId") ?: "") != myUid }
                .take(400)
            if (unread.isEmpty()) return@withContext
            val batch = fs.batch()
            unread.forEach { batch.update(it.reference, "isRead", true) }
            batch.commit().await()
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) {
            Log.w(TAG, "markIncomingRead: ${e.message}")
        }
    }

    /**
     * Gets or creates a deterministic 1-on-1 direct conversation between two users:
     * conv_${min(userA, userB)}_${max(userA, userB)}
     */
    suspend fun getOrCreateDirectConversation(
        currentUser: User,
        peerUser: User
    ): Conversation = withContext(Dispatchers.IO) {
        val myId = currentUser.id.trim()
        val otherId = peerUser.id.trim()
        val sortedIds = listOf(myId, otherId).filter { it.isNotBlank() }.sorted()
        val convId = if (sortedIds.size >= 2) {
            "conv_${sortedIds[0]}_${sortedIds[1]}"
        } else {
            "conv_${myId.ifBlank { "userA" }}_${otherId.ifBlank { "userB" }}"
        }

        var existing = chatDao.getConversationById(convId)

        val updatedConv = if (existing != null) {
            existing.copy(
                peerId = peerUser.id,
                peerDisplayName = peerUser.displayName,
                peerAvatarUrl = peerUser.avatarUrl,
                peerUsername = peerUser.username,
                title = peerUser.displayName.ifBlank { existing.title },
                avatarUrl = peerUser.avatarUrl.ifBlank { existing.avatarUrl },
                participantIdsJson = sortedIds.joinToString(",")
            )
        } else {
            Conversation(
                id = convId,
                title = peerUser.displayName.ifBlank { "Salog Member" },
                avatarUrl = peerUser.avatarUrl,
                isGroup = false,
                participantIdsJson = sortedIds.joinToString(","),
                lastMessage = "Conversation started",
                lastMessageTimestamp = System.currentTimeMillis(),
                lastSenderId = currentUser.id,
                unreadCount = 0,
                peerId = peerUser.id,
                peerDisplayName = peerUser.displayName,
                peerAvatarUrl = peerUser.avatarUrl,
                peerUsername = peerUser.username
            )
        }

        chatDao.insertConversation(updatedConv)
        existing = updatedConv

        firestore?.let { fs ->
            try {
                val firestoreData = updatedConv.toMap(currentUser = currentUser, peerUser = peerUser)
                fs.collection(COLLECTION_CONVERSATIONS)
                    .document(convId)
                    .set(firestoreData, SetOptions.merge())
                    .await()
                Log.d(TAG, "Created/Updated deterministic conversation in Firestore: $convId")
            } catch (e: Exception) {
                Log.w(TAG, "Failed to write direct conversation to Firestore: ${e.message}")
            }
        }

        attachMessagesListener(convId)
        syncConversationMessagesFromFirestore(convId)
        existing
    }

    /**
     * Starts or retrieves a marketplace product inquiry/negotiation conversation.
     */
    suspend fun startProductInquiry(
        product: Product,
        buyer: User,
        initialOfferPi: Double? = null,
        initialNote: String? = null,
        legacyThread: Boolean = false
    ): Conversation = withContext(Dispatchers.IO) {
        val sellerId = product.sellerId.ifBlank { "seller_member" }
        // One chat per product (so a deal never takes over the normal chat). legacyThread = the old shared chat,
        // used only if the server rules have not been updated yet.
        val convId = if (legacyThread || product.id.isBlank()) getDeterministicConversationId(buyer.id, sellerId)
                     else com.example.data.model.getDealConversationId(buyer.id, sellerId, product.id)

        val mainImage = product.imageUrlsJson.split(",").firstOrNull()?.trim()
            ?.ifEmpty { null } ?: ""

        var existing = chatDao.getConversationById(convId)

        val sellerUser = User(
            id = sellerId,
            displayName = product.sellerName.ifBlank { "Seller" },
            avatarUrl = product.sellerAvatar     // the person's own picture, never the product's
        )

        val sellerPageId = product.pageId.takeIf { product.isPageShop }
        val updatedConv = if (existing != null) {
            existing.copy(
                relatedProductId = product.id,
                productTitle = product.title,
                productPricePi = product.priceNgn,
                productImage = mainImage,
                sellerId = sellerId,
                sellerName = product.sellerName,
                sellerPageId = sellerPageId,
                buyerId = buyer.id,
                buyerName = buyer.displayName,
                isSellerInquiry = true,
                // A price agreed for ANOTHER product must not carry over to this one
                negotiatedPricePi = initialOfferPi ?: existing.negotiatedPricePi.takeIf { existing.relatedProductId == product.id && existing.negotiationStatus != NegotiationStatus.CLOSED },
                // A deal that was closed is opened again (fresh) when someone starts a deal on the same product
                negotiationStatus = if (initialOfferPi != null) NegotiationStatus.OFFER_PENDING
                    else if (existing.relatedProductId == product.id && existing.negotiationStatus != NegotiationStatus.CLOSED) existing.negotiationStatus
                    else NegotiationStatus.NONE
            )
        } else {
            val participants = listOf(buyer.id, sellerId).sorted()
            Conversation(
                id = convId,
                title = product.sellerName.ifBlank { "Seller" },
                avatarUrl = product.sellerAvatar,
                isGroup = false,
                participantIdsJson = participants.joinToString(","),
                lastMessage = if (initialOfferPi != null) "💰 Proposed offer: ₦${"%.2f".format(java.util.Locale.US, initialOfferPi)}" else "",   // nothing is written for the buyer
                lastMessageTimestamp = System.currentTimeMillis(),
                lastSenderId = buyer.id,
                unreadCount = 0,
                isSellerInquiry = true,
                relatedProductId = product.id,
                productTitle = product.title,
                productPricePi = product.priceNgn,
                productImage = mainImage,
                sellerId = sellerId,
                sellerName = product.sellerName,
                sellerPageId = sellerPageId,
                buyerId = buyer.id,
                buyerName = buyer.displayName,
                negotiatedPricePi = initialOfferPi,
                negotiationStatus = if (initialOfferPi != null) NegotiationStatus.OFFER_PENDING else NegotiationStatus.NONE,
                peerId = sellerId,
                peerDisplayName = product.sellerName,
                peerAvatarUrl = product.sellerAvatar
            )
        }

        firestore?.let { fs ->
            try {
                val firestoreMap = updatedConv.toMap(currentUser = buyer, peerUser = sellerUser)
                fs.collection(COLLECTION_CONVERSATIONS)
                    .document(convId)
                    .set(firestoreMap, SetOptions.merge())
                    .await()
            } catch (e: Exception) {
                Log.w(TAG, "Firestore product inquiry conversation write error: ${e.message}")
                if (convId.startsWith("deal_")) {
                    // A deal NEVER goes into the normal chat between two people: they stay completely separate.
                    throw IllegalStateException("Could not start the deal. Please check your connection and try again.")
                }
            }
        }
        chatDao.insertConversation(updatedConv)
        existing = updatedConv

        attachMessagesListener(convId)

        val introText = if (!initialNote.isNullOrBlank()) {
            initialNote
        } else {
            "Hi ${product.sellerName}, I am interested in \"${product.title}\" (Listed at ₦${"%.2f".format(java.util.Locale.US, product.priceNgn)})."
        }

        val hasExistingHistory = existing != null && existing.lastMessage.isNotBlank() && existing.lastMessage != "Conversation started"
        val isDefaultNote = initialNote.isNullOrBlank()
        if (initialOfferPi != null && initialOfferPi > 0) {
            sendPriceOffer(
                conversationId = convId,
                buyer = buyer,
                offerPricePi = initialOfferPi,
                originalPricePi = product.priceNgn,
                note = initialNote ?: "Can you consider this price?"
            )
        } else if (!isDefaultNote) {   // the app never writes a message for the buyer; only a note the buyer typed is sent
            sendMessage(
                conversationId = convId,
                sender = buyer,
                receiverIdOverride = sellerId,
                text = introText,
                messageType = MessageType.ORDER_INQUIRY,
                relatedOrderId = ""
            )
        }

        existing
    }

    /**
     * Starts or retrieves an inquiry conversation for an active or completed Order.
     */
    suspend fun startOrderInquiry(
        order: Order,
        currentUser: User,
        initialNote: String = "Hello, I have an inquiry regarding Order #${order.orderNumber}.",
        legacyThread: Boolean = false
    ): Conversation = withContext(Dispatchers.IO) {
        val otherUserId = if (currentUser.id == order.buyerId) order.sellerId else order.buyerId
        val otherUserName = if (currentUser.id == order.buyerId) order.sellerName else order.buyerName
        val convId = if (legacyThread || order.productId.isBlank()) getDeterministicConversationId(currentUser.id, otherUserId)
                     else com.example.data.model.getDealConversationId(currentUser.id, otherUserId, order.productId)

        var existing = chatDao.getConversationById(convId)

        val participants = listOf(currentUser.id, otherUserId).sorted()
        val sellerPageId = order.pageId.takeIf { order.isPageShop }
        val updatedConv = if (existing != null) {
            existing.copy(
                relatedOrderId = order.id,
                relatedProductId = order.productId,
                productTitle = order.productTitle,
                productPricePi = order.unitPriceNgn,
                productImage = order.productImage,
                isSellerInquiry = true,
                sellerPageId = sellerPageId
            )
        } else {
            Conversation(
                id = convId,
                title = otherUserName,
                avatarUrl = "",
                isGroup = false,
                participantIdsJson = participants.joinToString(","),
                lastMessage = initialNote,
                lastMessageTimestamp = System.currentTimeMillis(),
                lastSenderId = currentUser.id,
                unreadCount = 0,
                isSellerInquiry = true,
                relatedProductId = order.productId,
                productTitle = order.productTitle,
                productPricePi = order.unitPriceNgn,
                productImage = order.productImage,
                relatedOrderId = order.id,
                sellerId = order.sellerId,
                sellerName = order.sellerName,
                sellerPageId = sellerPageId,
                buyerId = order.buyerId,
                buyerName = order.buyerName,
                peerId = otherUserId,
                peerDisplayName = otherUserName,
                peerAvatarUrl = ""
            )
        }

        firestore?.let { fs ->
            try {
                fs.collection(COLLECTION_CONVERSATIONS)
                    .document(convId)
                    .set(updatedConv.toMap(currentUser = currentUser), SetOptions.merge())
                    .await()
            } catch (e: Exception) {
                Log.w(TAG, "Failed to create order inquiry conversation in Firestore: ${e.message}")
                if (convId.startsWith("deal_")) {
                    throw IllegalStateException("Could not open the chat. Please check your connection and try again.")
                }
            }
        }
        chatDao.insertConversation(updatedConv)
        existing = updatedConv

        attachMessagesListener(convId)
        val hasExistingHistory = existing != null && existing.lastMessage.isNotBlank() && existing.lastMessage != "Conversation started"
        val isDefaultNote = initialNote == "Hello, I have an inquiry regarding Order #${order.orderNumber}."
        if (!hasExistingHistory || (!isDefaultNote && initialNote.isNotBlank())) {
            sendMessage(
                conversationId = convId,
                sender = currentUser,
                receiverIdOverride = otherUserId,
                text = "Inquiry regarding Order #${order.orderNumber} (${order.status}):\n$initialNote",
                messageType = MessageType.ORDER_INQUIRY,
                relatedOrderId = order.id
            )
        }

        existing
    }

    /**
     * Creates and sends a Price Offer for marketplace negotiations.
     */
    suspend fun sendPriceOffer(
        conversationId: String,
        buyer: User,
        offerPricePi: Double,
        originalPricePi: Double,
        note: String = "",
        asPage: SalogPage? = null
    ): ChatMessage = withContext(Dispatchers.IO) {
        if (!priceOfferSendsInFlight.add(conversationId)) {
            throw IllegalStateException("An offer is already being sent for this chat.")
        }
        try {
        val discount = if (originalPricePi > 0) ((originalPricePi - offerPricePi) / originalPricePi * 100).toInt() else 0
        val discountText = if (discount > 0) " ($discount% off)" else ""
        val text = if (note.isNotBlank()) {
            "Offered ₦${"%.2f".format(java.util.Locale.US, offerPricePi)}$discountText: $note"
        } else {
            "Offered ₦${"%.2f".format(java.util.Locale.US, offerPricePi)}$discountText for this item."
        }

        val waitingOffers = try { chatDao.getPendingOffers(conversationId) } catch (e: Exception) { emptyList() }

        val conv = chatDao.getConversationById(conversationId)
        if (conv != null) {
            val updated = conv.copy(
                negotiatedPricePi = offerPricePi,
                negotiationStatus = NegotiationStatus.OFFER_PENDING
            )
            chatDao.updateConversation(updated)

            firestore?.let { fs ->
                try {
                    fs.collection(COLLECTION_CONVERSATIONS).document(conversationId).set(
                        mapOf(
                            "negotiatedPricePi" to offerPricePi,
                            "negotiationStatus" to NegotiationStatus.OFFER_PENDING
                        ),
                        SetOptions.merge()
                    ).await()
                } catch (e: Exception) {
                    Log.w(TAG, "Failed to sync negotiation status: ${e.message}")
                }
            }
        }

        val sentOffer = try {
            sendMessage(
                conversationId = conversationId,
                sender = buyer,
                text = text,
                messageType = MessageType.PRICE_OFFER,
                offerPricePi = offerPricePi,
                originalPricePi = originalPricePi,
                offerStatus = "PENDING",
                asPage = asPage
            )
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            // The offer did not go: the chat is not "waiting for an answer" to it. What it said about the
            // price before is put back, on this phone and (best effort) on the server.
            if (conv != null) {
                try {
                    chatDao.getConversationById(conversationId)?.let {
                        chatDao.updateConversation(it.copy(negotiatedPricePi = conv.negotiatedPricePi, negotiationStatus = conv.negotiationStatus))
                    }
                } catch (_: Throwable) {}
                firestore?.let { fs ->
                    try {
                        fs.collection(COLLECTION_CONVERSATIONS).document(conversationId).set(
                            mapOf("negotiatedPricePi" to conv.negotiatedPricePi, "negotiationStatus" to conv.negotiationStatus),
                            SetOptions.merge()
                        ).await()
                    } catch (_: Exception) {}
                }
            }
            throw e
        }
        // The new offer is out: only now do the older waiting offers retire (mine are withdrawn, theirs are countered),
        // so an old offer can never be accepted later by mistake, and a failed send leaves the old offers untouched.
        try {
            for (old in waitingOffers) {
                if (old.id == sentOffer.id) continue
                val st = if (old.senderId == buyer.id) "WITHDRAWN" else "COUNTERED"
                chatDao.updateMessage(old.copy(offerStatus = st))
                firestore?.let { fs ->
                    try {
                        fs.collection(COLLECTION_CONVERSATIONS).document(conversationId)
                            .collection(SUBCOLLECTION_MESSAGES).document(old.id)
                            .update("offerStatus", st).await()
                    } catch (e: Exception) { Log.w(TAG, "Could not retire old offer ${old.id}: ${e.message}") }
                }
            }
        } catch (e: Exception) { Log.w(TAG, "Retiring old offers failed: ${e.message}") }
        return@withContext sentOffer
        } finally {
            priceOfferSendsInFlight.remove(conversationId)
        }
    }

    /**
     * Ends the deal part of a chat: the conversation goes back to a normal chat between the two people.
     * The messages stay; only the product / price context is removed.
     */
    suspend fun endDeal(conversationId: String) = withContext(Dispatchers.IO) {
        val conv = chatDao.getConversationById(conversationId) ?: return@withContext
        if (conversationId.startsWith("deal_")) {
            // A deal chat belongs to its product: closing it hides it from the lists (messages stay)
            chatDao.updateConversation(conv.copy(negotiatedPricePi = null, negotiationStatus = NegotiationStatus.CLOSED))
            firestore?.let { fs ->
                try {
                    fs.collection(COLLECTION_CONVERSATIONS).document(conversationId).set(
                        mapOf("negotiatedPricePi" to null, "negotiationStatus" to NegotiationStatus.CLOSED), SetOptions.merge()
                    ).await()
                } catch (e: Exception) { Log.w(TAG, "Failed to close the deal on the server: ${e.message}") }
            }
            return@withContext
        }
        chatDao.updateConversation(conv.copy(
            isSellerInquiry = false, relatedProductId = null, productTitle = null, productPricePi = null,
            productImage = null, relatedOrderId = null, negotiatedPricePi = null, negotiationStatus = NegotiationStatus.NONE
        ))
        firestore?.let { fs ->
            try {
                fs.collection(COLLECTION_CONVERSATIONS).document(conversationId).set(
                    mapOf(
                        "isSellerInquiry" to false, "relatedProductId" to null, "productTitle" to null, "productPricePi" to null,
                        "productImage" to null, "relatedOrderId" to null, "negotiatedPricePi" to null,
                        "negotiationStatus" to NegotiationStatus.NONE
                    ),
                    SetOptions.merge()
                ).await()
            } catch (e: Exception) {
                Log.w(TAG, "Failed to close the deal on the server: ${e.message}")
            }
        }
    }

    /** After the server withdrew the agreed price: this phone shows the deal as open again, with no price. */
    suspend fun markAgreementWithdrawnLocally(conversationId: String) = withContext(Dispatchers.IO) {
        val conv = chatDao.getConversationById(conversationId) ?: return@withContext
        chatDao.updateConversation(conv.copy(negotiationStatus = NegotiationStatus.NONE, negotiatedPricePi = null))
    }

    /** Brings a closed deal chat back into the Deals list. */
    suspend fun reopenDeal(conversationId: String) = withContext(Dispatchers.IO) {
        val conv = chatDao.getConversationById(conversationId) ?: return@withContext
        chatDao.updateConversation(conv.copy(negotiationStatus = NegotiationStatus.NONE))
        firestore?.let { fs ->
            try {
                fs.collection(COLLECTION_CONVERSATIONS).document(conversationId)
                    .set(mapOf("negotiationStatus" to NegotiationStatus.NONE), SetOptions.merge()).await()
            } catch (e: Exception) { Log.w(TAG, "Failed to reopen the deal on the server: ${e.message}") }
        }
    }

    /**
     * Seller responds to a price negotiation offer (Accept or Decline).
     */
    suspend fun respondToOffer(
        conversationId: String,
        offerMessage: ChatMessage,
        responder: User,
        accept: Boolean,
        asPage: SalogPage? = null
    ): ChatMessage = withContext(Dispatchers.IO) {
        if (!offerResponsesInFlight.add(offerMessage.id)) {
            throw IllegalStateException("This offer is already being answered.")
        }
        try {
        val newStatus = if (accept) "ACCEPTED" else "REJECTED"
        val messageType = if (accept) MessageType.OFFER_ACCEPTED else MessageType.OFFER_REJECTED
        val text = if (accept) {
            "Deal agreed! Price of ₦${"%.2f".format(java.util.Locale.US, offerMessage.offerPricePi)} accepted by ${responder.displayName}."
        } else {
            "Offer of ₦${"%.2f".format(java.util.Locale.US, offerMessage.offerPricePi)} declined. Standard listed price applies."
        }

        if (offerMessage.senderId == responder.id) throw IllegalStateException("You cannot answer your own offer.")
        if (offerMessage.offerStatus.uppercase() != "PENDING") throw IllegalStateException("This offer was already answered or taken back.")

        // The server answer comes FIRST. If it is refused (the offer was taken back, no internet) nothing changes here,
        // so the screen never says "deal agreed" when the server did not agree.
        firestore?.let { fs ->
            try {
                fs.collection(COLLECTION_CONVERSATIONS).document(conversationId)
                    .collection(SUBCOLLECTION_MESSAGES).document(offerMessage.id)
                    .update("offerStatus", newStatus).await()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "Offer answer refused: ${e.message}")
                throw IllegalStateException("Could not answer the offer. It may have been taken back, or check your internet and try again.")
            }
        }
        val updatedOfferMsg = offerMessage.copy(offerStatus = newStatus)
        chatDao.updateMessage(updatedOfferMsg)

        val conv = chatDao.getConversationById(conversationId)
        if (conv != null) {
            val updatedConv = conv.copy(
                negotiationStatus = if (accept) NegotiationStatus.ACCEPTED else NegotiationStatus.REJECTED,
                negotiatedPricePi = if (accept) offerMessage.offerPricePi else null
            )
            chatDao.updateConversation(updatedConv)
        }

        firestore?.let { fs ->
            try {
                val convRef = fs.collection(COLLECTION_CONVERSATIONS).document(conversationId)
                convRef.set(
                    mapOf(
                        "negotiationStatus" to if (accept) NegotiationStatus.ACCEPTED else NegotiationStatus.REJECTED,
                        "negotiatedPricePi" to if (accept) offerMessage.offerPricePi else null
                    ),
                    SetOptions.merge()
                ).await()
            } catch (e: Exception) {
                Log.w(TAG, "Error syncing offer response: ${e.message}")
            }
        }

        sendMessage(
            conversationId = conversationId,
            sender = responder,
            text = text,
            messageType = messageType,
            offerPricePi = offerMessage.offerPricePi,
            originalPricePi = offerMessage.originalPricePi,
            // offerStatus stays PENDING on this notice: the security rules only accept new messages as PENDING (the real
            // answer is stored on the offer itself). With ACCEPTED here the notice was rejected and went to the fallback list.
            asPage = asPage
        )
        } finally {
            offerResponsesInFlight.remove(offerMessage.id)
        }
    }

    // getRegisteredUsers used to live here as a flat fetch-50-users-then-filter-on-the-phone, with no
    // query ever reaching Firestore itself - on any app with more than 50 people it routinely "found"
    // nobody for a perfectly real name, since the person searched for was simply not among that same
    // arbitrary batch of 50. Replaced by SalogRepository.getRegisteredUsers calling the server's new
    // GET /api/users/search, which searches by @username reliably (already stored lowercase - see
    // cleanUsername in functions/index.js) no matter how many people have signed up.
}

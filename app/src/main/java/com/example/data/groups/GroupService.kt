package com.example.data.groups

import com.example.util.firestoreFlow
import android.util.Log
import com.example.data.network.BackendConfig
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Real, shared community groups on Cloud Firestore (everybody sees the same groups).
 * All permission rules are enforced by firestore.rules; the checks here only give friendly messages.
 */
object GroupService {
    private const val TAG = "GroupService"

    class GroupException(message: String) : Exception(message)

    private val db: FirebaseFirestore get() = FirebaseFirestore.getInstance()
    private fun groups() = db.collection("groups")

    // Who is actually in a group (memberIds/adminIds/bannedIds) lives here, not on the group
    // document itself - see the big comment on match /groups/{groupId}/private/roster in
    // firestore.rules for why (a private group's roster must not be readable by just anyone, but
    // its name/photo/description/membersCount must stay visible for Discover/browse - one document
    // cannot have some fields public and others member-only, so this is a second, separate one).
    private fun rosterRef(groupId: String) = groups().document(groupId).collection("private").document("roster")

    // Reverse index: which groups does this uid belong to - one tiny doc per group (existence
    // alone is the signal; see GroupMembership below), so a screen showing many groups at once can
    // answer "have I joined this one" for all of them from a single read of this collection,
    // instead of one extra read of rosterRef(groupId) PER group shown. Kept in sync with the real
    // roster by every function below that adds/removes someone from memberIds.
    private fun membershipsCol(uid: String) = db.collection("users").document(uid).collection("groupMemberships")

    // ------------------------------------------------------------ reading

    /** Builds a GroupInfo from the public groups/{id} document plus its private/roster document
     *  (the real member/admin/ban lists) - for ONE open group at a time (groupFlow, below).
     *  [roster] is null when its own listener has not reported back yet, when this viewer cannot
     *  read it (not a member of a private group - see firestore.rules), or for a group whose roster
     *  has not been backfilled yet (functions/index.js runs that migration once, automatically) -
     *  every case is treated the same, as "no one visible to me yet", rather than crashing. */
    private fun DocumentSnapshot.toGroup(roster: DocumentSnapshot?): GroupInfo? {
        if (!exists()) return null
        return GroupInfo(
            id = id,
            name = getString("name").orEmpty(),
            description = getString("description").orEmpty(),
            category = getString("category") ?: "General",
            avatarUrl = getString("avatarUrl").orEmpty(),
            coverUrl = getString("coverUrl").orEmpty(),
            isPrivate = getBoolean("isPrivate") ?: false,
            creatorId = getString("creatorId").orEmpty(),
            adminIds = roster?.strings("adminIds").orEmpty(),
            memberIds = roster?.strings("memberIds").orEmpty(),
            bannedIds = roster?.strings("bannedIds").orEmpty(),
            membersCount = (getLong("membersCount") ?: 0L).toInt(),
            createdAt = getLong("createdAt") ?: 0L
        )
    }

    /** Builds a GroupInfo for a SCROLLING LIST of many groups (groupsFlow, below). Fetching every
     *  group's real roster here would mean one extra read PER group shown (100+ on a long list), so
     *  this only ever answers "am I, [myUid], a member" - all a list screen actually asks (see
     *  ChatScreen's myGroups filter and GroupsPagesScreen's onlyMine filter / isMember badge) - from
     *  the viewer's own small reverse index ([myGroupIds]: one extra read total, not one per group).
     *  adminIds/bannedIds stay empty and memberIds holds at most [myUid] - never the group's real
     *  roster - which is fine since nothing fed a list-sourced GroupInfo ever calls isAdmin/
     *  isCreator or reads memberIds/adminIds/bannedIds directly, only isMember(myUid). Opening a
     *  group for real (groupFlow) always re-fetches its true roster. */
    private fun DocumentSnapshot.toGroupSummary(myUid: String, myGroupIds: Set<String>): GroupInfo? {
        if (!exists()) return null
        return GroupInfo(
            id = id,
            name = getString("name").orEmpty(),
            description = getString("description").orEmpty(),
            category = getString("category") ?: "General",
            avatarUrl = getString("avatarUrl").orEmpty(),
            coverUrl = getString("coverUrl").orEmpty(),
            isPrivate = getBoolean("isPrivate") ?: false,
            creatorId = getString("creatorId").orEmpty(),
            adminIds = emptyList(),
            memberIds = if (myUid.isNotBlank() && id in myGroupIds) listOf(myUid) else emptyList(),
            bannedIds = emptyList(),
            membersCount = (getLong("membersCount") ?: 0L).toInt(),
            createdAt = getLong("createdAt") ?: 0L
        )
    }

    private fun DocumentSnapshot.strings(field: String): List<String> =
        (get(field) as? List<*>)?.mapNotNull { it as? String }.orEmpty()

    /** Ids of every group [uid] currently belongs to (see membershipsCol above) - a single cheap
     *  listener that every scrolling list of groups combines with its own query, instead of each of
     *  them reading every shown group's real roster just to answer "have I joined this one". */
    private fun myGroupIdsFlow(uid: String): Flow<Set<String>> = firestoreFlow {
        if (uid.isBlank()) { trySend(emptySet()); close(); return@firestoreFlow }
        val reg = membershipsCol(uid).addSnapshotListener { snap, err ->
            if (err != null) { Log.w(TAG, "groupMemberships listener: ${err.message}"); return@addSnapshotListener }
            trySend(snap?.documents?.map { it.id }?.toSet().orEmpty())
        }
        awaitClose { reg.remove() }
    }

    /** Every group, biggest first. [limit] defaults to the same 150 this always used - callers that
     *  want the admin-configured app_settings/home_config value (groupsListLimit) pass it in; see
     *  SalogRepository.allGroups for the live-reactive version every screen should really use.
     *  [myUid] is only ever used to resolve each group's isMember(myUid) cheaply (see
     *  toGroupSummary above) - blank is fine (nothing then counts as joined). */
    fun groupsFlow(limit: Long = 150, myUid: String = ""): Flow<List<GroupInfo>> {
        val groupsQuery: Flow<List<com.google.firebase.firestore.DocumentSnapshot>> = firestoreFlow {
            val reg = groups().orderBy("membersCount", Query.Direction.DESCENDING).limit(limit)
                .addSnapshotListener { snap, err ->
                    if (err != null) { Log.w(TAG, "groups listener: ${err.message}"); return@addSnapshotListener }
                    trySend(snap?.documents.orEmpty())
                }
            awaitClose { reg.remove() }
        }
        return groupsQuery.combine(myGroupIdsFlow(myUid)) { docs, myGroupIds ->
            docs.mapNotNull { it.toGroupSummary(myUid, myGroupIds) }
        }
    }

    fun groupFlow(groupId: String): Flow<GroupInfo?> = firestoreFlow {
        var pub: DocumentSnapshot? = null
        var roster: DocumentSnapshot? = null
        fun emit() { pub?.let { trySend(it.toGroup(roster)) } }
        val regPub = groups().document(groupId).addSnapshotListener { snap, err ->
            if (err != null) { Log.w(TAG, "group listener: ${err.message}"); return@addSnapshotListener }
            pub = snap; emit()
        }
        // PERMISSION_DENIED here (a non-member of a private group) is expected, not an error - same
        // as "no roster visible to me yet" while it is still loading: toGroup(null) already treats
        // either case as "no one visible", which is exactly right (isMember(myUid) comes out false).
        val regRoster = rosterRef(groupId).addSnapshotListener { snap, err ->
            if (err != null) { roster = null; emit(); return@addSnapshotListener }
            roster = snap; emit()
        }
        awaitClose { regPub.remove(); regRoster.remove() }
    }

    fun messagesFlow(groupId: String): Flow<List<GroupMessage>> = firestoreFlow {
        val reg = groups().document(groupId).collection("messages")
            .orderBy("createdAt", Query.Direction.ASCENDING).limitToLast(150)
            .addSnapshotListener { snap, err ->
                if (err != null) { Log.w(TAG, "messages listener: ${err.message}"); return@addSnapshotListener }
                trySend(snap?.documents?.map { d ->
                    GroupMessage(
                        id = d.id,
                        senderId = d.getString("senderId").orEmpty(),
                        senderName = d.getString("senderName").orEmpty(),
                        senderAvatar = d.getString("senderAvatar").orEmpty(),
                        text = d.getString("text").orEmpty(),
                        mediaUrl = d.getString("mediaUrl").orEmpty(),
                        createdAt = d.getLong("createdAt") ?: 0L,
                        senderPageId = d.getString("senderPageId").orEmpty(),
                        senderPageName = d.getString("senderPageName").orEmpty(),
                        senderPageAvatar = d.getString("senderPageAvatar").orEmpty()
                    )
                }.orEmpty())
            }
        awaitClose { reg.remove() }
    }

    private fun DocumentSnapshot.toPost() = GroupPost(
        id = id,
        senderId = getString("senderId").orEmpty(),
        senderName = getString("senderName").orEmpty(),
        senderAvatar = getString("senderAvatar").orEmpty(),
        text = getString("text").orEmpty(),
        mediaUrl = getString("mediaUrl").orEmpty(),
        mediaType = getString("mediaType").orEmpty(),
        createdAt = getLong("createdAt") ?: 0L,
        likedBy = strings("likedBy"),
        likesCount = (getLong("likesCount") ?: 0L).toInt(),
        commentsCount = (getLong("commentsCount") ?: 0L).toInt(),
        senderPageId = getString("senderPageId").orEmpty(),
        senderPageName = getString("senderPageName").orEmpty(),
        senderPageAvatar = getString("senderPageAvatar").orEmpty()
    )

    /** Newest posts of the groups this person belongs to (for the Home feed). One quick read per group, newest first. */
    suspend fun latestPosts(groupIds: List<String>, perGroup: Int = 6): List<GroupFeedItem> = kotlinx.coroutines.coroutineScope {
        groupIds.distinct().take(20).map { gid ->
            async {
                try {
                    groups().document(gid).collection("posts")
                        .orderBy("createdAt", Query.Direction.DESCENDING).limit(perGroup.toLong())
                        .get().await().documents.map { GroupFeedItem(gid, it.toPost()) }
                } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                    Log.w(TAG, "latestPosts $gid: ${e.message}"); emptyList()
                }
            }
        }.awaitAll().flatten().sortedByDescending { it.post.createdAt }
    }

    /** The newest chat message of each group (for the Chats list). One quick read per group. */
    suspend fun latestMessages(groupIds: List<String>): Map<String, GroupMessage?> = kotlinx.coroutines.coroutineScope {
        groupIds.distinct().take(30).map { gid ->
            gid to async {
                try {
                    val d = groups().document(gid).collection("messages")
                        .orderBy("createdAt", Query.Direction.DESCENDING).limit(1).get().await().documents.firstOrNull()
                    d?.let {
                        GroupMessage(
                            id = it.id, senderId = it.getString("senderId").orEmpty(), senderName = it.getString("senderName").orEmpty(),
                            senderAvatar = it.getString("senderAvatar").orEmpty(), text = it.getString("text").orEmpty(),
                            mediaUrl = it.getString("mediaUrl").orEmpty(), createdAt = it.getLong("createdAt") ?: 0L,
                            senderPageId = it.getString("senderPageId").orEmpty(), senderPageName = it.getString("senderPageName").orEmpty(),
                            senderPageAvatar = it.getString("senderPageAvatar").orEmpty()
                        )
                    }
                } catch (e: CancellationException) { throw e } catch (e: Throwable) { Log.w(TAG, "latestMessages $gid: ${e.message}"); null }
            }
        }.associate { (gid, job) -> gid to job.await() }
    }

    fun postsFlow(groupId: String): Flow<List<GroupPost>> = firestoreFlow {
        val reg = groups().document(groupId).collection("posts")
            .orderBy("createdAt", Query.Direction.DESCENDING).limit(60)
            .addSnapshotListener { snap, err ->
                if (err != null) { Log.w(TAG, "posts listener: ${err.message}"); return@addSnapshotListener }
                trySend(snap?.documents?.map { d -> d.toPost() }.orEmpty())
            }
        awaitClose { reg.remove() }
    }

    fun commentsFlow(groupId: String, postId: String): Flow<List<GroupComment>> = firestoreFlow {
        // limitToLast, not limit: ascending order + a plain limit keeps the OLDEST 200 forever once
        // a post passes that count, hiding every newer comment (including ones posted by whoever
        // is looking right now) - messagesFlow just above already gets this right.
        val reg = groups().document(groupId).collection("posts").document(postId).collection("comments")
            .orderBy("createdAt", Query.Direction.ASCENDING).limitToLast(200)
            .addSnapshotListener { snap, err ->
                if (err != null) { Log.w(TAG, "comments listener: ${err.message}"); return@addSnapshotListener }
                trySend(snap?.documents?.map { d ->
                    GroupComment(
                        id = d.id,
                        senderId = d.getString("senderId").orEmpty(),
                        senderName = d.getString("senderName").orEmpty(),
                        senderAvatar = d.getString("senderAvatar").orEmpty(),
                        text = d.getString("text").orEmpty(),
                        createdAt = d.getLong("createdAt") ?: 0L,
                        senderPageId = d.getString("senderPageId").orEmpty(),
                        senderPageName = d.getString("senderPageName").orEmpty(),
                        senderPageAvatar = d.getString("senderPageAvatar").orEmpty(),
                        parentId = d.getString("parentId").orEmpty(),
                        replyToId = d.getString("replyToId").orEmpty(),
                        replyToName = d.getString("replyToName").orEmpty(),
                        likesCount = (d.getLong("likesCount") ?: 0L).toInt(),
                        repliesCount = (d.getLong("repliesCount") ?: 0L).toInt()
                    )
                }.orEmpty())
            }
        awaitClose { reg.remove() }
    }

    /** Waiting requests (only admins are allowed to read them all; others get an empty list). */
    fun requestsFlow(groupId: String): Flow<List<GroupJoinRequest>> = firestoreFlow {
        val reg = groups().document(groupId).collection("requests")
            .addSnapshotListener { snap, err ->
                if (err != null) { trySend(emptyList()); return@addSnapshotListener }
                trySend(snap?.documents?.map { d ->
                    GroupJoinRequest(
                        userId = d.id,
                        name = d.getString("name").orEmpty(),
                        avatarUrl = d.getString("avatarUrl").orEmpty(),
                        createdAt = d.getLong("createdAt") ?: 0L
                    )
                }.orEmpty().sortedBy { it.createdAt })
            }
        awaitClose { reg.remove() }
    }

    /** True when this person has already asked to join (private groups). */
    fun myRequestFlow(groupId: String, uid: String): Flow<Boolean> = firestoreFlow {
        if (uid.isBlank()) { trySend(false); close(); return@firestoreFlow }
        val reg = groups().document(groupId).collection("requests").document(uid)
            .addSnapshotListener { snap, err ->
                if (err != null) { trySend(false); return@addSnapshotListener }
                trySend(snap?.exists() == true)
            }
        awaitClose { reg.remove() }
    }

    private val memberCache = HashMap<String, GroupMember>()

    /** Names and photos of the given people (cached). One parallel read per not-yet-cached person -
     *  reading them one at a time used to leave a large group's Members tab looking empty (it has
     *  the right count in its header, just no rows yet) for as long as all of them took in total. */
    suspend fun loadMembers(ids: List<String>): List<GroupMember> {
        val wanted = ids.take(200)
        val uncached = wanted.filter { it !in memberCache }
        if (uncached.isNotEmpty()) {
            kotlinx.coroutines.coroutineScope {
                uncached.map { id ->
                    async {
                        memberCache[id] = try {
                            val d = db.collection("users").document(id).get().await()
                            GroupMember(
                                userId = id,
                                name = (d.getString("displayName") ?: d.getString("fullName") ?: d.getString("username")).orEmpty().ifBlank { "Salog member" },
                                avatarUrl = (d.getString("avatarUrl") ?: d.getString("profilePicUrl")).orEmpty()
                            )
                        } catch (e: CancellationException) { throw e } catch (_: Throwable) {
                            GroupMember(id, "Salog member", "")
                        }
                    }
                }.awaitAll()
            }
        }
        return wanted.mapNotNull { memberCache[it] }
    }

    // ------------------------------------------------------------ groups

    suspend fun create(author: GroupAuthor, name: String, description: String, category: String, isPrivate: Boolean, avatarUrl: String): String {
        if (author.id.isBlank()) throw GroupException("Please sign in first.")
        val clean = name.trim()
        if (clean.length < 3) throw GroupException("The group name must have at least 3 letters.")
        val ref = groups().document()
        val data = hashMapOf<String, Any>(
            "name" to clean.take(60),
            "description" to description.trim().take(500),
            "category" to category.trim().ifBlank { "General" }.take(30),
            "avatarUrl" to avatarUrl,
            "coverUrl" to "",
            "isPrivate" to isPrivate,
            "creatorId" to author.id,
            "membersCount" to 1,
            "createdAt" to com.example.util.ServerClock.now()
        )
        // The public document above never carries memberIds/adminIds/bannedIds (see firestore.rules) -
        // those live in this group's own private/roster document instead, and the creator's
        // membership is mirrored into their own reverse-index doc too (membershipsCol) - all three
        // written together so nobody, including the creator themselves re-opening the app a moment
        // later, ever sees a brand-new group with no roster yet.
        val rosterData = hashMapOf<String, Any>(
            "memberIds" to listOf(author.id),
            "adminIds" to listOf(author.id),
            "bannedIds" to emptyList<String>()
        )
        db.batch()
            .set(ref, data)
            .set(rosterRef(ref.id), rosterData)
            .set(membershipsCol(author.id).document(ref.id), hashMapOf("joinedAt" to System.currentTimeMillis()))
            .commit().await()
        return ref.id
    }

    /** Join a public group at once. Blocked if an admin had banned this person from it - firestore.rules
     *  already refuses the write either way, but checking here first turns that into a clear message
     *  ("you were removed...") instead of a bare, confusing permission error. */
    suspend fun join(groupId: String, uid: String) {
        if (uid.isNotBlank() && isBanned(groupId, uid)) throw GroupException("You were removed from this group by its admins.")
        changeMembers(groupId, uid) { ids -> if (uid in ids) ids else ids + uid }
    }

    suspend fun leave(groupId: String, uid: String) = changeMembers(groupId, uid) { ids -> ids - uid }

    // Only ever a USEFUL pre-check for a PUBLIC group (join()'s only real caller from the UI - a
    // private group's "ask to join" screen calls requestToJoin below instead): the roster is
    // readable here the same way everything else about a public group is. For a private group a
    // non-member cannot read the roster at all (firestore.rules - a private group's roster is
    // member-only), so this quietly comes back false instead of the real answer; that is fine
    // because the actual ban is still fully enforced server-side (requestToJoin's own create rule
    // checks the roster through a get() that is NOT subject to that same restriction) - the only
    // thing lost for that one case is this function's nicer, more specific error message.
    private suspend fun isBanned(groupId: String, uid: String): Boolean = try {
        val banned = rosterRef(groupId).get().await().get("bannedIds") as? List<*>
        banned?.any { it == uid } == true
    } catch (e: CancellationException) { throw e } catch (_: Throwable) { false }

    /** Asks the admins to let this person into a private group. Same ban check as join() above -
     *  firestore.rules refuses this write too for a banned uid, this just makes the failure clear. */
    suspend fun requestToJoin(groupId: String, author: GroupAuthor) {
        if (author.id.isNotBlank() && isBanned(groupId, author.id)) throw GroupException("You were removed from this group by its admins.")
        groups().document(groupId).collection("requests").document(author.id).set(
            hashMapOf(
                "userId" to author.id, "name" to author.name, "avatarUrl" to author.avatarUrl,
                "createdAt" to com.example.util.ServerClock.now()
            )
        ).await()
    }

    suspend fun cancelRequest(groupId: String, uid: String) {
        groups().document(groupId).collection("requests").document(uid).delete().await()
    }

    // Accept/Decline (below) have no busy-disabled state on their buttons, so on a slow connection
    // a tap that looks like it didn't register can get tapped again on the OTHER button before the
    // first one lands - e.g. Decline, then (seeing no change yet) Accept on the very same request.
    // Keyed by groupId:uid so the two calls for the SAME waiting request lock each other out; once
    // one finishes the key is free again, so this never blocks a genuinely new request afterwards.
    private val requestActionsInFlight = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** Admin lets a waiting person in. */
    suspend fun approve(groupId: String, uid: String) {
        val key = "$groupId:$uid"
        if (!requestActionsInFlight.add(key)) return
        try {
            changeMembers(groupId, uid) { ids -> if (uid in ids) ids else ids + uid }
            try { groups().document(groupId).collection("requests").document(uid).delete().await() } catch (_: Throwable) {}
        } finally {
            requestActionsInFlight.remove(key)
        }
    }

    suspend fun decline(groupId: String, uid: String) {
        val key = "$groupId:$uid"
        if (!requestActionsInFlight.add(key)) return
        try {
            groups().document(groupId).collection("requests").document(uid).delete().await()
        } finally {
            requestActionsInFlight.remove(key)
        }
    }

    /** Admin takes someone out. With [ban] they cannot come back by themselves (a public group would let them join again). */
    suspend fun removeMember(groupId: String, uid: String, ban: Boolean = false) {
        val groupRef = groups().document(groupId)
        val rosterRefD = rosterRef(groupId)
        db.runTransaction { tx ->
            val snap = tx.get(rosterRefD)
            val ids = (snap.get("memberIds") as? List<*>)?.mapNotNull { it as? String }.orEmpty()
            val next = (ids - uid).distinct()
            val update = hashMapOf<String, Any>("memberIds" to next)
            if (ban) {
                val banned = (snap.get("bannedIds") as? List<*>)?.mapNotNull { it as? String }.orEmpty()
                update["bannedIds"] = (banned + uid).distinct()
            }
            tx.update(rosterRefD, update)
            tx.update(groupRef, "membersCount", next.size)
            tx.delete(membershipsCol(uid).document(groupId))
            Unit
        }.await()
    }

    suspend fun unban(groupId: String, uid: String) {
        val ref = rosterRef(groupId)
        db.runTransaction { tx ->
            val snap = tx.get(ref)
            val banned = (snap.get("bannedIds") as? List<*>)?.mapNotNull { it as? String }.orEmpty()
            tx.update(ref, "bannedIds", banned - uid)
            Unit
        }.await()
    }

    /**
     * Tells the Salog team about a post / message / comment / member / group (shown in the admin page under Reports).
     * [kind] is GROUP_POST, GROUP_MESSAGE, GROUP_COMMENT, GROUP_MEMBER or GROUP.
     */
    suspend fun report(reporterId: String, groupId: String, kind: String, targetId: String, parentId: String, ownerId: String, preview: String, reason: String) {
        if (reporterId.isBlank()) throw GroupException("Please sign in first.")
        if (reporterId == ownerId) throw GroupException("You cannot report yourself.")
        val key = "grp_${groupId}_${kind}_${targetId}"
        db.collection("reports").document("${key}_$reporterId").set(
            hashMapOf(
                "postId" to key, "postAuthorId" to ownerId, "reporterId" to reporterId, "reason" to reason.take(60),
                "contentPreview" to preview.take(200), "createdAt" to com.example.util.ServerClock.now(),
                "groupId" to groupId, "kind" to kind, "targetId" to targetId, "parentId" to parentId
            )
        ).await()
    }

    /** [changeUid] is whichever single uid [change] actually adds or removes (join/leave/approve
     *  all touch exactly one) - used only to keep that uid's own reverse-index doc (membershipsCol)
     *  in step with the real roster, in the SAME transaction, so a scrolling list of groups never
     *  drifts out of sync with who they really just joined or left. */
    private suspend fun changeMembers(groupId: String, changeUid: String, change: (List<String>) -> List<String>) {
        val groupRef = groups().document(groupId)
        val rosterRefD = rosterRef(groupId)
        db.runTransaction { tx ->
            val snap = tx.get(rosterRefD)
            val ids = (snap.get("memberIds") as? List<*>)?.mapNotNull { it as? String }.orEmpty()
            val next = change(ids).distinct()
            tx.update(rosterRefD, "memberIds", next)
            tx.update(groupRef, "membersCount", next.size)
            if (changeUid.isNotBlank()) {
                val membershipRef = membershipsCol(changeUid).document(groupId)
                if (changeUid in next && changeUid !in ids) tx.set(membershipRef, hashMapOf("joinedAt" to System.currentTimeMillis()))
                else if (changeUid !in next && changeUid in ids) tx.delete(membershipRef)
            }
            Unit
        }.await()
    }

    /** Only the creator can name or remove admins. */
    suspend fun setAdmin(groupId: String, uid: String, admin: Boolean) {
        val ref = rosterRef(groupId)
        db.runTransaction { tx ->
            val snap = tx.get(ref)
            val ids = (snap.get("adminIds") as? List<*>)?.mapNotNull { it as? String }.orEmpty()
            val next = if (admin) (ids + uid).distinct() else ids - uid
            tx.update(ref, "adminIds", next)
            Unit
        }.await()
    }

    suspend fun updateInfo(groupId: String, name: String, description: String, category: String, isPrivate: Boolean, avatarUrl: String?) {
        if (name.trim().length < 3) throw GroupException("The group name must have at least 3 letters.")
        val map = hashMapOf<String, Any>(
            "name" to name.trim().take(60),
            "description" to description.trim().take(500),
            "category" to category.trim().ifBlank { "General" }.take(30),
            "isPrivate" to isPrivate
        )
        if (avatarUrl != null) map["avatarUrl"] = avatarUrl
        groups().document(groupId).update(map).await()
    }

    /** Creator only. Removes the chat and posts first (as far as the phone is allowed to), then the group. */
    suspend fun deleteGroup(groupId: String) {
        val ref = groups().document(groupId)
        for (sub in listOf("messages", "posts", "requests")) {
            try {
                val docs = ref.collection(sub).limit(400).get().await().documents
                // A post also owns its own "comments" subcollection (same as deletePost() below) -
                // deleting the post itself does not take its comments with it, so without this every
                // comment on every post in the group would survive the group's own deletion forever,
                // unreachable through the app but still sitting in Firestore.
                if (sub == "posts") {
                    for (postDoc in docs) {
                        try {
                            val comments = postDoc.reference.collection("comments").limit(400).get().await().documents
                            if (comments.isNotEmpty()) {
                                val cBatch = db.batch()
                                comments.forEach { cBatch.delete(it.reference) }
                                cBatch.commit().await()
                            }
                        } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
                    }
                }
                if (docs.isNotEmpty()) {
                    val batch = db.batch()
                    docs.forEach { batch.delete(it.reference) }
                    batch.commit().await()
                }
            } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        }
        // Best-effort, same spirit as the subcollections above: nothing can read the roster once
        // the group itself is gone (every rule that matters also requires the group to exist), but
        // deleting it too avoids leaving a pointless orphan doc behind.
        try { rosterRef(groupId).delete().await() } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        ref.delete().await()
    }

    // ------------------------------------------------------------ chat

    suspend fun sendMessage(groupId: String, author: GroupAuthor, text: String, mediaUrl: String = "") {
        val t = text.trim().take(2000)
        if (t.isEmpty() && mediaUrl.isBlank()) return
        groups().document(groupId).collection("messages").add(
            hashMapOf(
                "senderId" to author.id, "senderName" to author.name, "senderAvatar" to author.avatarUrl,
                "text" to t, "mediaUrl" to mediaUrl, "createdAt" to com.example.util.ServerClock.now(),
                "senderPageId" to author.pageId, "senderPageName" to author.pageName, "senderPageAvatar" to author.pageAvatar
            )
        ).await()
        com.example.services.ChatPush.notifyGroup(groupId)   // best effort: alerts the other members
    }

    suspend fun deleteMessage(groupId: String, messageId: String) {
        groups().document(groupId).collection("messages").document(messageId).delete().await()
    }

    // ------------------------------------------------------------ wall

    suspend fun createPost(groupId: String, author: GroupAuthor, text: String, mediaUrl: String = "", mediaType: String = "") {
        val t = text.trim().take(5000)
        if (t.isEmpty() && mediaUrl.isBlank()) throw GroupException("Write something or add a photo or video.")
        groups().document(groupId).collection("posts").add(
            hashMapOf(
                "senderId" to author.id, "senderName" to author.name, "senderAvatar" to author.avatarUrl,
                "text" to t, "mediaUrl" to mediaUrl, "mediaType" to mediaType,
                "createdAt" to com.example.util.ServerClock.now(),
                "likedBy" to emptyList<String>(), "likesCount" to 0, "commentsCount" to 0,
                "senderPageId" to author.pageId, "senderPageName" to author.pageName, "senderPageAvatar" to author.pageAvatar
            )
        ).await()
    }

    /** The author changes the words of their own post (photo/video stay). The rules allow only the `text` field. */
    suspend fun editPost(groupId: String, postId: String, newText: String, hasMedia: Boolean) {
        val t = newText.trim().take(5000)
        if (t.isEmpty() && !hasMedia) throw GroupException("The post cannot be empty.")
        groups().document(groupId).collection("posts").document(postId).update("text", t).await()
    }

    suspend fun toggleLike(groupId: String, postId: String, uid: String) {
        val ref = groups().document(groupId).collection("posts").document(postId)
        db.runTransaction { tx ->
            val snap = tx.get(ref)
            val liked = (snap.get("likedBy") as? List<*>)?.mapNotNull { it as? String }.orEmpty()
            val next = if (uid in liked) liked - uid else liked + uid
            tx.update(ref, mapOf("likedBy" to next, "likesCount" to next.size))
            Unit
        }.await()
    }

    suspend fun deletePost(groupId: String, postId: String) {
        val ref = groups().document(groupId).collection("posts").document(postId)
        try {
            val docs = ref.collection("comments").limit(400).get().await().documents
            if (docs.isNotEmpty()) {
                val batch = db.batch()
                docs.forEach { batch.delete(it.reference) }
                batch.commit().await()
            }
        } catch (e: CancellationException) { throw e } catch (_: Throwable) {}
        ref.delete().await()
    }

    // A comment and the post's commentsCount used to be written together straight from the phone in
    // one batch - but firestore.rules could only check the counter moved by exactly one, never that a
    // real comment was actually behind that move, so any member could nudge it with no comment at all,
    // and nothing server-side ever put a wrong count right again. Both now go through the server
    // (which also looks up the sender's real name/photo itself, never the client's say-so) - see
    // /api/groups/:groupId/posts/:postId/comments and its /delete counterpart in functions/index.js.
    /** [parentId] (pass the reply target's own parentId.ifBlank{id} - already flattened to the true
     *  root, same rule the server re-applies) makes this a reply instead of a new top comment. */
    suspend fun addComment(groupId: String, postId: String, author: GroupAuthor, text: String, parentId: String? = null) {
        val t = text.trim().take(1000)
        if (t.isEmpty()) return
        val body = JSONObject().put("text", t)
        if (author.pageId.isNotBlank()) body.put("pageId", author.pageId)
        if (!parentId.isNullOrBlank()) body.put("parentId", parentId)
        callGroupsBackend("/api/groups/$groupId/posts/$postId/comments", body)
    }

    suspend fun deleteComment(groupId: String, postId: String, commentId: String) {
        callGroupsBackend("/api/groups/$groupId/posts/$postId/comments/$commentId/delete", null)
    }

    // ---------------- comment likes ----------------
    // Same architecture as SalogRepository's toggleCommentLike/fetchCommentLikers/_likedCommentIds
    // for the main feed: "do I like this" is never read back from the comment itself (likesCount is
    // just a number), so it is tracked locally - optimistically on toggle, persisted so it survives
    // leaving and reopening this group within the same app session - and reconciled with the server
    // as the source of truth for the count. GroupService is a plain object (no stored Context), so
    // the prefs handle is lazily created from whichever Context the first call happens to pass in.
    private var likedCommentPrefs: android.content.SharedPreferences? = null
    private val _likedCommentIds = kotlinx.coroutines.flow.MutableStateFlow<Set<String>>(emptySet())
    val likedCommentIds: kotlinx.coroutines.flow.StateFlow<Set<String>> get() = _likedCommentIds
    private val commentLikeTogglesInFlight = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** On signing out: which group comments were liked belongs to the person leaving. Kept, the next
     *  person on this phone saw those comments as liked by them - and a tap to like one sent an unlike. */
    fun clearLikedComments(context: android.content.Context) {
        _likedCommentIds.value = emptySet()
        try { context.applicationContext.getSharedPreferences("salog_group_comment_likes", android.content.Context.MODE_PRIVATE).edit().clear().apply() } catch (_: Throwable) {}
    }

    private fun ensureLikedCommentPrefsLoaded(context: android.content.Context) {
        if (likedCommentPrefs != null) return
        val prefs = context.applicationContext.getSharedPreferences("salog_group_comment_likes", android.content.Context.MODE_PRIVATE)
        likedCommentPrefs = prefs
        _likedCommentIds.value = prefs.getStringSet("ids", emptySet())?.toSet() ?: emptySet()
    }

    /** Likes/unlikes one group comment. [asPageId] mirrors "liking as a Page" on the main feed - the
     *  server re-checks it owns that page before trusting it (pageRole() in functions/index.js). */
    suspend fun toggleCommentLike(context: android.content.Context, groupId: String, postId: String, commentId: String, asPageId: String = ""): Boolean {
        ensureLikedCommentPrefsLoaded(context)
        if (!commentLikeTogglesInFlight.add(commentId)) return false
        try {
            val wasLiked = commentId in _likedCommentIds.value
            val nowLiked = !wasLiked
            fun setLocal(liked: Boolean) {
                val ids = if (liked) _likedCommentIds.value + commentId else _likedCommentIds.value - commentId
                _likedCommentIds.value = ids
                likedCommentPrefs?.edit()?.putStringSet("ids", ids)?.apply()
            }
            setLocal(nowLiked)
            val body = JSONObject().put("like", nowLiked)
            if (asPageId.isNotBlank()) body.put("pageId", asPageId)
            return try {
                callGroupsBackend("/api/groups/$groupId/posts/$postId/comments/$commentId/like", body)
                true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                setLocal(wasLiked)
                false
            }
        } finally {
            commentLikeTogglesInFlight.remove(commentId)
        }
    }

    /** Who liked this group comment ("Likes" sheet) - a direct Firestore read, same as
     *  SalogRepository.fetchCommentLikers, ordered by "at" (the field the like doc is written with). */
    suspend fun fetchCommentLikers(groupId: String, postId: String, commentId: String, limit: Long = 100): List<com.example.data.model.LikerInfo> = withContext(Dispatchers.IO) {
        try {
            val snap = groups().document(groupId).collection("posts").document(postId)
                .collection("comments").document(commentId).collection("likes")
                .orderBy("at", Query.Direction.DESCENDING)
                .limit(limit).get().await()
            snap.documents.mapNotNull { doc ->
                val data = doc.data ?: return@mapNotNull null
                val name = (data["name"] as? String)?.trim().orEmpty()
                if (name.isBlank()) return@mapNotNull null
                com.example.data.model.LikerInfo(
                    id = doc.id, name = name,
                    avatar = (data["avatar"] as? String).orEmpty(),
                    isPage = data["isPage"] == true
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            Log.w(TAG, "fetchCommentLikers failed: ${e.message}")
            emptyList()
        }
    }

    /** POSTs to one of the server's /api/groups/... endpoints as the signed-in person and returns the
     *  parsed JSON body on success. Throws [GroupException] with a message fit to show the person on
     *  any failure - not signed in, offline, or the server's own refusal reason ({error}/{message},
     *  the same shape SalogRepository.callRenderBackend reads). Kept local here, in the same small,
     *  self-contained shape as PushRegistrar's own backend call, since GroupService is a standalone
     *  object with no repository instance to call into. */
    private suspend fun callGroupsBackend(path: String, body: JSONObject?): JSONObject = withContext(Dispatchers.IO) {
        val user = FirebaseAuth.getInstance().currentUser ?: throw GroupException("Please sign in again.")
        val token = try {
            user.getIdToken(false).await().token
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            null
        }
        if (token.isNullOrBlank()) throw GroupException("Session expired. Please sign in again.")

        val (code, text) = try {
            val conn = (URL(BackendConfig.BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 20_000
                readTimeout = 45_000   // the free server may be asleep and need time to wake up
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("X-Lang", com.salog.store.T.lang)   // the app's language, for the server parts that speak several
            }
            try {
                conn.outputStream.use { it.write((body ?: JSONObject()).toString().toByteArray(Charsets.UTF_8)) }
                val c = conn.responseCode
                val stream = if (c in 200..299) conn.inputStream else conn.errorStream
                c to (stream?.bufferedReader()?.use { it.readText() } ?: "")
            } finally {
                conn.disconnect()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            throw GroupException("Could not reach the server. Check your internet and try again.")
        }
        val json = runCatching { JSONObject(text) }.getOrNull()
        if (code in 200..299) {
            json ?: JSONObject()
        } else {
            val msg = json?.optString("error")?.takeIf { it.isNotBlank() }
                ?: json?.optString("message")?.takeIf { it.isNotBlank() }
                ?: "Something went wrong. Try again."
            throw GroupException(msg)
        }
    }
}

package com.example.data.groups

/** One community group, as stored in Firestore `groups/{id}`. */
data class GroupInfo(
    val id: String = "",
    val name: String = "",
    val description: String = "",
    val category: String = "General",
    val avatarUrl: String = "",
    val coverUrl: String = "",
    val isPrivate: Boolean = false,
    val creatorId: String = "",
    val adminIds: List<String> = emptyList(),
    val memberIds: List<String> = emptyList(),
    val bannedIds: List<String> = emptyList(),
    val membersCount: Int = 0,
    val createdAt: Long = 0L
) {
    fun isMember(uid: String) = uid.isNotBlank() && uid in memberIds
    fun isAdmin(uid: String) = uid.isNotBlank() && (uid == creatorId || uid in adminIds)
    fun isCreator(uid: String) = uid.isNotBlank() && uid == creatorId
}

/** Who is writing (name and photo are copied into what they write, so others see them at once).
 *  pageId/pageName/pageAvatar are set only by [com.example.data.repository.SalogRepository.groupAuthor]
 *  when "acting as" a Page (see ActiveIdentityStore) - id/name/avatarUrl stay the real signed-in
 *  person always. create()/requestToJoin() (group creation, join requests) ignore the page fields:
 *  membership is never attributed to a Page, only what gets written after you're already a member. */
data class GroupAuthor(
    val id: String,
    val name: String,
    val avatarUrl: String,
    val pageId: String = "",
    val pageName: String = "",
    val pageAvatar: String = ""
)

data class GroupMessage(
    val id: String = "",
    val senderId: String = "",
    val senderName: String = "",
    val senderAvatar: String = "",
    val text: String = "",
    val mediaUrl: String = "",
    val createdAt: Long = 0L,
    /** Set when sent "as" a Page - senderId above stays the real member; same cosmetic overlay as
     *  ChatMessage.senderPageId, checked server-side against the page's own team before it's trusted. */
    val senderPageId: String = "",
    val senderPageName: String = "",
    val senderPageAvatar: String = ""
)

data class GroupPost(
    val id: String = "",
    val senderId: String = "",
    val senderName: String = "",
    val senderAvatar: String = "",
    val text: String = "",
    val mediaUrl: String = "",
    val mediaType: String = "",          // "", "IMAGE" or "VIDEO"
    val createdAt: Long = 0L,
    val likedBy: List<String> = emptyList(),
    val likesCount: Int = 0,
    val commentsCount: Int = 0,
    val senderPageId: String = "",
    val senderPageName: String = "",
    val senderPageAvatar: String = ""
)

data class GroupComment(
    val id: String = "",
    val senderId: String = "",
    val senderName: String = "",
    val senderAvatar: String = "",
    val text: String = "",
    val createdAt: Long = 0L,
    val senderPageId: String = "",
    val senderPageName: String = "",
    val senderPageAvatar: String = "",
    // Threading/likes, same shape and meaning as the main feed's Comment (SocialModels.kt): "" for
    // a top comment, else the TRUE root's id (a reply to a reply is flattened to it server-side, in
    // /api/groups/:groupId/posts/:postId/comments). replyToId/Name are only for the "@Name" mention
    // shown when a reply answers another reply, not the root (see GroupCommentsDialog's adapter).
    val parentId: String = "",
    val replyToId: String = "",
    val replyToName: String = "",
    val likesCount: Int = 0,
    val repliesCount: Int = 0
)

/** A person in a group (name and photo read from `users/{uid}`). */
data class GroupMember(val userId: String, val name: String, val avatarUrl: String)

/** A person waiting to be let into a private group. */
data class GroupJoinRequest(val userId: String, val name: String, val avatarUrl: String, val createdAt: Long)

/** A group post shown in the Home feed (with the id of the group it came from). */
data class GroupFeedItem(val groupId: String, val post: GroupPost)

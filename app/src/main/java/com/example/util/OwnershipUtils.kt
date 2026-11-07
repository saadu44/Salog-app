package com.example.util

import com.example.data.model.Post
import com.example.data.model.Product
import com.example.data.model.User
import com.google.firebase.auth.FirebaseAuth

/**
 * Universal Security & Ownership Verification Helper for Salog.
 * Strictly guarantees that non-owners can NEVER see or trigger delete, edit, or seller actions.
 */
object OwnershipUtils {

    /**
     * Set of all known insecure, placeholder, guest, or mock user IDs.
     * Under NO circumstance may any of these evaluate as true in ownership comparisons.
     */
    val INSECURE_PLACEHOLDER_IDS = setOf(
        "",
        "pioneer_1",
        "guest",
        "user_current",
        "user_demo_pioneer",
        "salog_pioneer",
        "anonymous",
        "null",
        "undefined"
    )

    /**
     * Resolves the true active UID.
     * Firebase Auth UID is the primary authoritative source.
     * If absent or if local user has an insecure placeholder ID, returns empty string.
     */
    fun resolveCurrentUid(localUser: User? = null): String {
        val firebaseUid = try {
            FirebaseAuth.getInstance().currentUser?.uid?.trim().orEmpty()
        } catch (e: Throwable) {
            ""
        }

        if (firebaseUid.isNotBlank() && firebaseUid.lowercase() !in INSECURE_PLACEHOLDER_IDS) {
            return firebaseUid
        }

        val localId = localUser?.id?.trim().orEmpty()
        if (localId.isNotBlank() && localId.lowercase() !in INSECURE_PLACEHOLDER_IDS) {
            return localId
        }

        return ""
    }

    /**
     * Strict ownership comparison:
     * Returns TRUE ONLY IF:
     * 1. Both currentUid and targetOwnerId are non-blank.
     * 2. Neither ID matches an insecure placeholder (e.g. "pioneer_1", "guest", "user_current").
     * 3. Both IDs match exactly.
     */
    fun isStrictOwner(currentUid: String?, targetOwnerId: String?): Boolean {
        val cleanCurrent = currentUid?.trim().orEmpty()
        val cleanTarget = targetOwnerId?.trim().orEmpty()

        if (cleanCurrent.isBlank() || cleanTarget.isBlank()) return false
        if (cleanCurrent.lowercase() in INSECURE_PLACEHOLDER_IDS) return false
        if (cleanTarget.lowercase() in INSECURE_PLACEHOLDER_IDS) return false

        return cleanCurrent == cleanTarget
    }

    /**
     * Verifies if the active user owns the given Marketplace Product.
     */
    fun isProductOwner(product: Product, localUser: User? = null): Boolean {
        val currentUid = resolveCurrentUid(localUser)
        return isStrictOwner(currentUid, product.sellerId)
    }

    /**
     * Verifies if the active user owns the given Social Post.
     * Strictly verifies authorId equality with real Auth UID.
     * Never permits username-based fallback matching.
     *
     * [managedPageIds]: a post made "as a Page" stores that Page's id in authorId, never the real
     * poster's uid - so without this, the page's own owner/admin/editor could never pass this
     * check anywhere except the page's own screens (which bypass this function entirely via their
     * own isOwnerOverride/canPost). Pass PageService.managedPageIds(myUid) in wherever posts from
     * many different authors are shown (Home feed, Post Detail, Videos). Defaults to empty, so any
     * call site that hasn't been updated keeps behaving exactly as it did before.
     */
    fun isPostOwner(post: Post, localUser: User? = null, managedPageIds: Set<String> = emptySet()): Boolean {
        val currentUid = resolveCurrentUid(localUser)
        return isStrictOwner(currentUid, post.authorId) || (post.authorId.isNotBlank() && post.authorId in managedPageIds)
    }

    /**
     * Verifies if the active user is authorized to delete or edit a comment: either they wrote it
     * themselves, or they can manage the post it is on - its own author, or, for a post made "as a
     * Page" (postAuthorId is then that Page's id, never a real uid - see isPostOwner above), an
     * owner/admin/editor of that Page. Pass the same managedPageIds set used with isPostOwner for
     * the post itself; omitting it keeps the old, Page-unaware behaviour.
     */
    fun isCommentManageable(commentAuthorId: String?, postAuthorId: String?, localUser: User? = null, managedPageIds: Set<String> = emptySet()): Boolean {
        val currentUid = resolveCurrentUid(localUser)
        if (currentUid.isBlank()) return false
        return isStrictOwner(currentUid, commentAuthorId) || isStrictOwner(currentUid, postAuthorId) ||
            (!postAuthorId.isNullOrBlank() && postAuthorId in managedPageIds)
    }
}

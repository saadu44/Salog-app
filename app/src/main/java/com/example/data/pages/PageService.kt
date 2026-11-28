package com.example.data.pages

import android.util.Log
import com.example.data.model.SalogPage
import com.google.firebase.firestore.AggregateSource
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

/** Pure "given these raw facts, what's the role" decision, extracted out of roleOf()/roleAndOwner()
 *  below so it can be unit-tested without a Firestore emulator (see ShadowFirebaseFirestore.kt -
 *  Robolectric shadows FirebaseFirestore.getInstance() out entirely in this app's tests, so nothing
 *  that touches PageService.pages()/teamRef() can be exercised end-to-end here; this is the part of
 *  the logic that doesn't need to). OWNER always wins and never depends on adminIds/editorIds - the
 *  caller is expected to have already read the public page document for ownerId, and [adminIds]/
 *  [editorIds] are whatever team/roster held (both null for a brand-new page with no roster document
 *  at all yet - see /api/pages/create).
 */
fun resolveRole(ownerId: String, uid: String, adminIds: List<*>?, editorIds: List<*>?): String = when {
    ownerId.isNotBlank() && ownerId == uid -> "OWNER"
    adminIds?.contains(uid) == true -> "ADMIN"
    editorIds?.contains(uid) == true -> "EDITOR"
    else -> ""
}

/**
 * Real business pages that everybody can see (kept online, not only on one phone).
 * Who may do what is enforced by firestore.rules; the checks here only give friendly messages.
 */
object PageService {
    private const val TAG = "PageService"
    const val MAX_PAGES_PER_PERSON = 3
    val CATEGORIES = listOf(
        "Fashion", "Food & Drinks", "Electronics", "Beauty", "Home & Living", "Farming", "Services",
        "Education", "Entertainment", "Media & News", "Health", "Other"
    )

    class PageException(message: String) : Exception(message)

    private val db: FirebaseFirestore get() = FirebaseFirestore.getInstance()
    private fun pages() = db.collection("pages")

    // Who is actually on a page's team (adminIds/editorIds) lives here, not on the page document
    // itself (see the big comment on it in firestore.rules - task #164): a page is allow-read:-if-
    // true for its public profile (name/handle/bio/...), and a single document cannot be public in
    // some fields and team-only in others, so the team moved to this second, team-only document. A
    // brand-new page (POST /api/pages/create) has no team/roster document at all until its first
    // admin/editor is added, so a read of it can come back not-exists - every caller below treats
    // that exactly like an empty team, never a crash.
    private fun teamRef(pageId: String) = pages().document(pageId).collection("team").document("roster")

    private fun DocumentSnapshot.toPage(): SalogPage? {
        if (!exists()) return null
        return SalogPage(
            id = id,
            name = getString("name").orEmpty(),
            handle = getString("handle").orEmpty(),
            category = getString("category") ?: "Other",
            bio = getString("bio").orEmpty(),
            avatarUrl = getString("avatarUrl").orEmpty(),
            coverUrl = getString("coverUrl").orEmpty(),
            followersCount = 0,
            ownerId = getString("ownerId").orEmpty(),
            isVerified = getBoolean("isVerified") ?: false
        )
    }

    /** Newest pages first. */
    fun pagesFlow(): Flow<List<SalogPage>> = callbackFlow {
        val reg = pages().orderBy("createdAt", Query.Direction.DESCENDING).limit(200)
            .addSnapshotListener { snap, err ->
                if (err != null) { Log.w(TAG, "pages listener: ${err.message}"); return@addSnapshotListener }
                val me = try { com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid.orEmpty() } catch (_: Throwable) { "" }
                trySend(snap?.documents?.filter { it.getBoolean("isHidden") != true || it.getString("ownerId") == me }?.mapNotNull { it.toPage() }.orEmpty())
            }
        awaitClose { reg.remove() }
    }

    /** One page, read now. null: no such page (or it could not be read). */
    suspend fun fetch(pageId: String): SalogPage? = try {
        if (pageId.isBlank()) null else pages().document(pageId).get().await().toPage()
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        null
    }

    /** Is there such a page? null when that could not be found out (no connection). */
    suspend fun existsOnline(pageId: String): Boolean? = try {
        pages().document(pageId).get().await().exists()
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        null
    }

    /** Digits only (a leading + is dropped); at most 15 digits. */
    fun cleanPhone(raw: String): String = raw.filter { it.isDigit() }.take(15)

    class PageContact(val whatsapp: String, val city: String, val hours: String, val isHidden: Boolean = false, val pinnedPostId: String = "") {
        val isEmpty get() = whatsapp.isBlank() && city.isBlank() && hours.isBlank()
    }

    /** Contact details are read straight from the page online (not kept on the phone). */
    suspend fun contact(pageId: String): PageContact? = try {
        val d = pages().document(pageId).get().await()
        if (!d.exists()) null else PageContact(d.getString("whatsapp").orEmpty(), d.getString("city").orEmpty(), d.getString("hours").orEmpty(), d.getBoolean("isHidden") == true, d.getString("pinnedPostId").orEmpty())
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        null
    }

    /** OWNER, ADMIN, EDITOR, or "" when not on the team at all. Reads the page document FIRST and
     *  checks ownerId before ever touching team/roster: firestore.rules only lets someone actually
     *  LISTED in adminIds/editorIds read that document (see the rule right above match /team/roster
     *  in firestore.rules), and a page's owner is never automatically in either array (ownerId lives
     *  on the public page document instead, which everyone can read) - so fetching the roster
     *  unconditionally, as this used to, made a real PERMISSION_DENIED on that read for every owner
     *  who hadn't also separately added themselves as an admin/editor of their own page, caught by
     *  the catch block below and silently turned into "", the SAME empty role as a total stranger
     *  (code review finding, task #164 follow-up). Only a non-owner's role now costs a second,
     *  sequential read - kept deliberately separate from the fuller Render-server team API
     *  (SalogRepository.pageTeam): this one only decides which screen to show (routing/navigation
     *  gating), so it must resolve correctly even on a weak connection or while the escrow server is
     *  asleep, and correct matters more here than the extra round trip for a non-owner costs. */
    suspend fun roleOf(pageId: String, uid: String): String = try {
        if (uid.isBlank()) "" else {
            val ownerId = pages().document(pageId).get().await().getString("ownerId").orEmpty()
            if (ownerId == uid) "OWNER" else {
                val t = teamRef(pageId).get().await()
                resolveRole(ownerId, uid, t.get("adminIds") as? List<*>, t.get("editorIds") as? List<*>)
            }
        }
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        ""
    }

    /** One page read, and - only for a non-owner - one more team/roster read, returning both this
     *  uid's role AND the page's real ownerId, for a call site (SalogRepository.addProduct) that
     *  needs both. Same owner-first ordering as roleOf() above and for the same reason: the page's
     *  owner is never automatically in adminIds/editorIds, so firestore.rules denies a plain owner's
     *  read of team/roster, and reading it unconditionally used to turn that into a wrong, empty role
     *  for every owner (task #164 follow-up). */
    suspend fun roleAndOwner(pageId: String, uid: String): Pair<String, String> = try {
        if (uid.isBlank()) "" to "" else {
            val ownerId = pages().document(pageId).get().await().getString("ownerId").orEmpty()
            val role = if (ownerId.isNotBlank() && ownerId == uid) "OWNER" else {
                val t = teamRef(pageId).get().await()
                resolveRole(ownerId, uid, t.get("adminIds") as? List<*>, t.get("editorIds") as? List<*>)
            }
            role to ownerId
        }
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        "" to ""
    }

    // ---- Role-tier helpers: every screen that gates something by role should go through one of
    // these three rather than writing its own "role == ..." comparison. Several bugs this round
    // (an editor seeing a "Manage page" button that only ever failed server-side; a stale "is this
    // mine" check once a listing's sellerId started pointing at the owner instead of whoever
    // listed it) came from that same comparison being hand-written a little differently in each
    // screen. Centralizing it here means a future rule change is a one-line edit, not a grep
    // across the app - and it reads as the SAME tier everywhere, because it IS the same code.
    // [role] is whatever roleOf() returned: "OWNER", "ADMIN", "EDITOR", or "" for not on the team.

    /** Owner only - Wallet, delete, transfer, promoting someone to admin, and adding a brand-new
     *  admin are all owner-only. */
    fun isOwnerRole(role: String): Boolean = role == "OWNER"

    /** Owner or admin, never a plain editor - Sell/Orders/Seller Dashboard, listing/editing/
     *  deleting a product, order accept/ship/cancel, and page settings (edit/pause/delete/give
     *  away) are all this tier. Matches firestore.rules' isPageOwnerOrAdmin. */
    fun canManageBusiness(role: String): Boolean = role == "OWNER" || role == "ADMIN"

    /** Anyone really on the team - owner, admin, OR editor. Posting as the page, its shared DM
     *  inbox, replying to its reviews, and "you help run this page, so you can't buy its own
     *  product" are all this widest tier. Spelled out as its own function (rather than call sites
     *  just checking role.isNotBlank() themselves) so it reads as a deliberate choice of the
     *  broadest tier, not a leftover blank-check. */
    fun isOnTeamRole(role: String): Boolean = role.isNotBlank()

    /** One fresh read, then isOnTeamRole() - replaces the older
     *  isStrictOwner(uid, page.ownerId) || isEditor(pageId, uid) pattern, which needed the page
     *  already sitting in this device's local Room cache just to read its ownerId, and so could
     *  wrongly say "no" for a page not yet synced to this device even for its own real owner. */
    suspend fun isOnTeam(pageId: String, uid: String): Boolean = isOnTeamRole(roleOf(pageId, uid))

    /** Ids of the pages where this person is on the team. Queries the team/roster documents
     *  directly (a Firestore collection-group query across every page's "team" subcollection),
     *  not the page documents themselves - adminIds/editorIds no longer live there (task #164). */
    // The two queries don't depend on each other, so they're fired together instead of one after
    // the other - this is on the critical path of the Profile screen's account-switcher pill,
    // which stays hidden until this resolves (see ProfileScreen.kt), so the wait matters.
    suspend fun teamPageIds(uid: String): List<String> = try {
        coroutineScope {
            // 200, not a tiny number - a page caps out at 3 admins + 5 editors (functions/index.js),
            // but that's a per-page cap, not a cap on how many DIFFERENT pages one person can be
            // added to as an editor/admin, so a small limit here would silently drop some of their
            // pages (missing from the account switcher, Marketplace's "isMine", the post-as-Page
            // picker, etc.) past it. Matches pagesFlow()'s own limit just above.
            val editor = async { db.collectionGroup("team").whereArrayContains("editorIds", uid).limit(200).get().await().documents }
            val admin = async { db.collectionGroup("team").whereArrayContains("adminIds", uid).limit(200).get().await().documents }
            (editor.await() + admin.await()).mapNotNull { it.reference.parent.parent?.id }.distinct()
        }
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        // Not silently: until 29 November 2026 this query was refused every time (no rule matched a
        // query across collections, and it has an index of its own to need) and nothing said so.
        android.util.Log.w("PageService", "teamPageIds: ${e.message}")
        emptyList()
    }

    /** Ids of the pages where this person is an ADMIN (never editor) - narrower than teamPageIds
     *  on purpose: anywhere selling/money is involved (the "Sell as" picker's page list, see
     *  ProductUploadDialog/AddEditProductDialog), only owner-or-admin may act for the Page at all
     *  - a listing's sellerId must always resolve to the Page's real owner (firestore.rules'
     *  isPageOwnerOrAdmin enforces the same line server-side), and a plain editor was never meant
     *  to be able to list products for a Page in the first place. */
    suspend fun adminPageIds(uid: String): List<String> = try {
        db.collectionGroup("team").whereArrayContains("adminIds", uid).limit(200).get().await().documents.mapNotNull { it.reference.parent.parent?.id }
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        android.util.Log.w("PageService", "adminPageIds: ${e.message}")
        emptyList()
    }

    /** Ids of EVERY page this person can manage a post for - owner, admin, OR editor (teamPageIds
     *  above only covers admin/editor, since ownership lives in its own ownerId field, not in
     *  adminIds/editorIds). Used so OwnershipUtils.isPostOwner's page-aware check can tell "this
     *  post's authorId is a Page I may edit/delete for" from any screen, not only the page's own
     *  (which already had its own separate isOwnerOverride/canPost bypass). */
    suspend fun managedPageIds(uid: String): List<String> = try {
        if (uid.isBlank()) emptyList() else coroutineScope {
            val owned = async { pages().whereEqualTo("ownerId", uid).limit(200).get().await().documents }
            val team = async { teamPageIds(uid) }
            (owned.await().map { it.id } + team.await()).distinct()
        }
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        emptyList()
    }

    fun cleanHandle(raw: String): String = raw.trim().removePrefix("@").lowercase()
    fun handleOk(h: String) = Regex("^[a-z0-9_.]{3,30}$").matches(h)

    suspend fun handleTaken(handle: String): Boolean =
        db.collection("page_handles").document(handle).get().await().exists()

    suspend fun follow(pageId: String, uid: String) {
        pages().document(pageId).collection("followers").document(uid).set(mapOf("createdAt" to System.currentTimeMillis())).await()
    }

    suspend fun unfollow(pageId: String, uid: String) {
        pages().document(pageId).collection("followers").document(uid).delete().await()
    }

    /** Real number of followers (counted online). -1 when it cannot be read right now. */
    suspend fun followersCount(pageId: String): Int = try {
        pages().document(pageId).collection("followers").count().get(AggregateSource.SERVER).await().count.toInt()
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        Log.w(TAG, "followersCount: ${e.message}"); -1
    }

    suspend fun isFollowing(pageId: String, uid: String): Boolean = try {
        pages().document(pageId).collection("followers").document(uid).get().await().exists()
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        false
    }
}

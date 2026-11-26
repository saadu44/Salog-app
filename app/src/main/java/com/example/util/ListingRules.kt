package com.example.util

/**
 * Two plain rules about marketplace listings, kept free of Android and Firebase so that they can
 * be tested on their own (ListingRulesTest).
 */
object ListingRules {

    /**
     * May [callerUid] write (create, change, delete) a listing from this phone?
     *
     * A person's own listing: only that person - `sellerId` is them.
     *
     * A Page's listing is different. Its `sellerId` is always the Page OWNER's uid, whoever on the
     * Page's team makes it (the owner's wallet is the one that is paid - see firestore.rules,
     * /products). So "caller == sellerId" is true for the owner only, and an admin of the Page -
     * whom the rules do allow - was refused by this app before Firestore was ever asked. For a
     * Page's listing the caller is therefore also allowed when [callerRunsPage] is true: the
     * repository has just established, from the Page's own records, that they are its owner or
     * one of its admins. Firestore's rules still have the last word.
     *
     * [placeholders]: ids that never stand for a real signed-in person (OwnershipUtils'
     * INSECURE_PLACEHOLDER_IDS); neither side may be one of them.
     */
    fun mayWrite(callerUid: String?, sellerId: String?, pageId: String?, callerRunsPage: Boolean, placeholders: Set<String>): Boolean {
        val caller = callerUid?.trim().orEmpty()
        val seller = sellerId?.trim().orEmpty()
        if (caller.isBlank() || seller.isBlank()) return false
        if (caller.lowercase() in placeholders || seller.lowercase() in placeholders) return false
        if (caller == seller) return true
        return !pageId.isNullOrBlank() && callerRunsPage
    }

    /**
     * The id of a new listing: prod_<the time in ms>_<8 random letters and digits>.
     *
     * It used to be prod_<the time in ms> alone, so two listings made in the same millisecond had
     * the same id and the second was refused. The time stays in front because the phones already
     * out there, and the server, still tell a listing's age from createdAt and nothing reads the
     * id for it - but a reader that sorts by id keeps getting them in the order they were made.
     */
    fun newId(nowMs: Long = System.currentTimeMillis(), random: String = java.util.UUID.randomUUID().toString()): String =
        "prod_${nowMs}_" + random.filter { it.isLetterOrDigit() }.lowercase().padEnd(8, '0').take(8)
}

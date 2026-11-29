package com.example.util

/**
 * What a download of "my orders" has to read.
 *
 * It used to read every order the person ever had, each time it ran - on opening the app, on opening
 * the orders screens, after every action on an order (29 November 2026). For someone with a thousand
 * orders that is a thousand documents each time, to learn about the one that changed.
 *
 * Now a download is one of two kinds:
 *  - a FULL one, everything, as before: the first time on this phone, and then once a day;
 *  - otherwise the NEWEST [RECENT] orders in each role, and - one by one - the orders this phone
 *    holds that are not finished and were not among those. An order that is finished (its money
 *    released to the seller or returned to the buyer) no longer changes, so it is not read again
 *    until the next full download.
 */
object OrderSync {
    /** How many of the newest orders, in each role, an ordinary download reads. */
    const val RECENT = 100L
    /** Everything is read again after this long. */
    const val FULL_EVERY_MS = 24L * 60 * 60 * 1000
    /** At most this many unfinished older orders are read one by one in a download. */
    const val ONE_BY_ONE = 60

    /**
     * [lastFullAtMs]: when this phone last read everything (0: never). A time in the future means the
     * phone's clock was moved back since: that counts as never.
     */
    fun needsFull(lastFullAtMs: Long, nowMs: Long): Boolean =
        lastFullAtMs <= 0L || lastFullAtMs > nowMs || nowMs - lastFullAtMs >= FULL_EVERY_MS

    /** An order whose money has been released or returned. Anything else may still change. */
    fun finished(escrowStatus: String): Boolean = escrowStatus == "RELEASED" || escrowStatus == "REFUNDED"

    /**
     * Of the orders this phone holds ([held]: id to escrow status, newest first), the ones to read
     * one by one: not finished, and not among those the download just brought ([got]).
     */
    fun toReadOneByOne(held: List<Pair<String, String>>, got: Set<String>): List<String> =
        held.asSequence().filter { (id, escrow) -> id.isNotBlank() && id !in got && !finished(escrow) }.map { it.first }.distinct().take(ONE_BY_ONE).toList()
}

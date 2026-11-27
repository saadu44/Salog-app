package com.example.util

/**
 * The marketplace as the SERVER orders it (POST /api/market/browse), applied to the listings this
 * phone holds.
 *
 * The server's list leaves out every listing whose seller may not sell - banned, selling switched
 * off by the admin, or a Page whose owner is banned - which the phone cannot see for itself: it
 * reads listings straight from Firestore, and nothing there carries the seller's standing. Before
 * this, a banned seller's listings stayed in every phone's grid and search (defect D8 in
 * design/marketplace-catalog.md); checkout refused the order, but the listing was still shown.
 *
 * [MarketOrder.of] is null whenever the server's list could not be had (offline, a server that does
 * not have these routes yet, a 503): then the phone shows what it did before - nothing is hidden on
 * a guess.
 */
data class MarketOrder(
    /** The listing ids the server handed out, in its order. */
    val ids: List<String>,
    /** When it was asked for (the phone's clock). */
    val fetchedAtMs: Long,
    /** Which request it answers (a search, a sort, filters - see MarketQuery.tag); "" = the marketplace's own list. */
    val tag: String = "",
    /** false while more pages of it are still on their way. */
    val complete: Boolean = true,
    /**
     * A search that found nothing as typed and answers with listings one typing slip away (the
     * server's near: true); [meant] is what it took the words to mean ("samsung galaxy"), for the
     * grid to say so.
     */
    val near: Boolean = false,
    val meant: String = ""
) {
    companion object {
        /** A listing made this long before the list was fetched may simply have been made while it was on its way. */
        const val SLACK_MS = 60_000L

        /**
         * Keeps the listings the server's list allows, in the server's order. A listing made AFTER the
         * list was fetched (less [SLACK_MS] for clocks that disagree) is kept too, newest first and
         * ahead of the rest: the server could not have named it yet, and someone who may not sell
         * cannot list in the first place (firestore.rules). Every other listing is left out.
         * [order] null: [items] as they are.
         */
        //
        // [keepNewer]: which listings that rule applies to. Since a new seller's first listings wait
        // for the admin (and the phone cannot see which are waiting), the app passes "my own" here:
        // anyone else's new listing appears once the server's list names it.
        fun <T> arrange(items: List<T>, order: MarketOrder?, idOf: (T) -> String, createdAtOf: (T) -> Long, keepNewer: (T) -> Boolean = { true }): List<T> {
            if (order == null) return items
            val place = HashMap<String, Int>(order.ids.size * 2)
            order.ids.forEachIndexed { i, id -> if (id !in place) place[id] = i }
            val newer = items.filter { idOf(it) !in place && createdAtOf(it) > order.fetchedAtMs - SLACK_MS && keepNewer(it) }
                .sortedByDescending(createdAtOf)
            val listed = items.filter { idOf(it) in place }.sortedBy { place.getValue(idOf(it)) }
            return (newer + listed).distinctBy(idOf)
        }

        /** The same choice as [arrange], keeping [items] in their own order (a search keeps its own ranking). */
        fun <T> allowed(items: List<T>, order: MarketOrder?, idOf: (T) -> String, createdAtOf: (T) -> Long, keepNewer: (T) -> Boolean = { true }): List<T> {
            if (order == null) return items
            val ids = order.ids.toHashSet()
            return items.filter { idOf(it) in ids || (createdAtOf(it) > order.fetchedAtMs - SLACK_MS && keepNewer(it)) }
        }
    }
}

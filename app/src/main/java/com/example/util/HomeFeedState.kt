package com.example.util

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * What the Home feed shows when it has no posts to show, and what it says - kept apart from the
 * screen so that it can be tested without a phone (HomeFeedStateTest).
 *
 * Until 29 November 2026 there were two answers and both were wrong some of the time:
 *  - with no post on the phone at all, grey placeholder cards were drawn for ever - for someone
 *    with no network, or on a first day with nothing to show, they never ended;
 *  - on a tab the server fills (Following, Pages, Popular, Saved, a topic) "nothing here yet" was
 *    drawn at once, while the server was still being asked, and replaced by posts a moment later.
 */
object HomeFeedState {
    enum class Body { POSTS, LOADING, EMPTY }
    enum class Action { CREATE_POST, DISCOVER_PEOPLE, BROWSE_GROUPS, BROWSE_PAGES, TRY_AGAIN, NONE }
    data class Empty(val title: String, val text: String, val action: Action, val actionLabel: String)

    /**
     * [hasEntries]: there are posts to draw. [phoneHoldsPosts]: the phone holds any post at all.
     * [firstLoadDone]: the first asking of the server since the app opened has ended (either way).
     * [tabLoading]: this tab's own list is being asked for right now.
     */
    fun body(hasEntries: Boolean, phoneHoldsPosts: Boolean, firstLoadDone: Boolean, tabLoading: Boolean): Body = when {
        hasEntries -> Body.POSTS
        tabLoading -> Body.LOADING
        !phoneHoldsPosts && !firstLoadDone -> Body.LOADING
        else -> Body.EMPTY
    }

    /**
     * What an empty tab says, and the one thing it offers to do about it. [failed]: the list could not
     * be fetched - then it is not "nothing yet", and the thing to do is to try again.
     */
    fun empty(tab: String, failed: Boolean, canCreatePost: Boolean): Empty {
        if (failed) return Empty("Could not load this feed", "Check your internet connection and try again.", Action.TRY_AGAIN, "Try again")
        return when {
            tab == "Following" -> Empty("No posts from people you follow yet", "Follow people or pages and their posts will show up here.", Action.DISCOVER_PEOPLE, "Find people to follow")
            tab == "Groups" -> Empty("No posts from your groups yet", "Join a group and its posts will show up here.", Action.BROWSE_GROUPS, "Browse groups")
            tab == "Pages" -> Empty("No posts from pages yet", "Follow a page and its posts will show up here.", Action.BROWSE_PAGES, "Browse pages")
            tab == "Saved" -> Empty("Nothing saved yet", "Tap the bookmark under any post to keep it here.", Action.NONE, "")
            tab == "Popular" -> Empty("Nothing popular right now", "Posts that many people like and comment on will show up here.", Action.NONE, "")
            tab.startsWith("#") -> Empty("No posts about ${tab} right now", "Posts on this topic will show up here.", Action.NONE, "")
            canCreatePost -> Empty("No posts yet", "Be the first to share something.", Action.CREATE_POST, "Create a post")
            else -> Empty("No posts yet", "New posts will show up here.", Action.NONE, "")
        }
    }

    /**
     * What is said after a pull to refresh, or null for nothing: a refresh that worked and brought
     * nothing new needs no message - the feed in front of the person is the answer.
     */
    fun refreshMessage(worked: Boolean, newPosts: Int): String? = when {
        !worked -> "Could not refresh. Check your internet connection."
        newPosts == 1 -> "1 new post"
        newPosts > 1 -> "$newPosts new posts"
        else -> null
    }

    /**
     * The age of a post as its header shows it: "Just now", "5m", "3h", "2d", then the date - with its
     * year when that is not this year (a post of December last year read like one of this month).
     */
    fun age(timestamp: Long, now: Long, zone: TimeZone = TimeZone.getDefault(), locale: Locale = Locale.getDefault()): String {
        val diff = now - timestamp
        return when {
            diff < 60_000L -> "Just now"
            diff < 3_600_000L -> "${diff / 60_000L}m"
            diff < 86_400_000L -> "${diff / 3_600_000L}h"
            diff < 604_800_000L -> "${diff / 86_400_000L}d"
            else -> {
                val yearOf = { t: Long -> Calendar.getInstance(zone).apply { timeInMillis = t }.get(Calendar.YEAR) }
                val pattern = if (yearOf(timestamp) == yearOf(now)) "MMM d" else "MMM d, yyyy"
                SimpleDateFormat(pattern, locale).apply { timeZone = zone }.format(Date(timestamp))
            }
        }
    }
}

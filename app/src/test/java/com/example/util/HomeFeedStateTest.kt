package com.example.util

import com.example.util.HomeFeedState.Action
import com.example.util.HomeFeedState.Body
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Locale
import java.util.TimeZone

/** [HomeFeedState]: what the Home feed shows, and says, when it has no posts to show. */
class HomeFeedStateTest {
    @Test fun `posts are drawn whenever there are any, whatever else is going on`() {
        for (held in listOf(true, false)) for (done in listOf(true, false)) for (loading in listOf(true, false)) {
            assertEquals(Body.POSTS, HomeFeedState.body(hasEntries = true, phoneHoldsPosts = held, firstLoadDone = done, tabLoading = loading))
        }
    }

    @Test fun `with nothing on the phone the placeholder cards end when the first load ends`() {
        assertEquals(Body.LOADING, HomeFeedState.body(hasEntries = false, phoneHoldsPosts = false, firstLoadDone = false, tabLoading = false))
        // it ended (with or without network) and there is still nothing: say so - it was drawn for ever
        assertEquals(Body.EMPTY, HomeFeedState.body(hasEntries = false, phoneHoldsPosts = false, firstLoadDone = true, tabLoading = false))
    }

    @Test fun `a tab the server fills is loading while it is asked for - not empty`() {
        assertEquals(Body.LOADING, HomeFeedState.body(hasEntries = false, phoneHoldsPosts = true, firstLoadDone = true, tabLoading = true))
        assertEquals(Body.EMPTY, HomeFeedState.body(hasEntries = false, phoneHoldsPosts = true, firstLoadDone = true, tabLoading = false))
        // the phone holds posts, only none for this tab: not the first-load wait
        assertEquals(Body.EMPTY, HomeFeedState.body(hasEntries = false, phoneHoldsPosts = true, firstLoadDone = false, tabLoading = false))
    }

    @Test fun `each empty tab offers the one thing that would fill it`() {
        assertEquals(Action.DISCOVER_PEOPLE, HomeFeedState.empty("Following", failed = false, canCreatePost = true).action)
        assertEquals(Action.BROWSE_GROUPS, HomeFeedState.empty("Groups", failed = false, canCreatePost = true).action)
        assertEquals(Action.BROWSE_PAGES, HomeFeedState.empty("Pages", failed = false, canCreatePost = true).action)
        assertEquals(Action.CREATE_POST, HomeFeedState.empty("For You", failed = false, canCreatePost = true).action)
        // writing a post fills none of these: no button (they all had "Create a Post")
        for (tab in listOf("Saved", "Popular", "#football")) assertEquals(tab, Action.NONE, HomeFeedState.empty(tab, failed = false, canCreatePost = true).action)
        assertEquals("No posts about #football right now", HomeFeedState.empty("#football", failed = false, canCreatePost = true).title)
        // posting is switched off for the app: no button that leads nowhere
        assertEquals(Action.NONE, HomeFeedState.empty("For You", failed = false, canCreatePost = false).action)
        // a button always has its words, and no words without a button
        for (tab in listOf("For You", "Following", "Groups", "Pages", "Popular", "Saved", "#x")) for (failed in listOf(true, false)) {
            val e = HomeFeedState.empty(tab, failed, canCreatePost = true)
            assertEquals("$tab $failed", e.action == Action.NONE, e.actionLabel.isEmpty())
        }
    }

    @Test fun `a list that could not be fetched is not called empty - it offers to try again`() {
        for (tab in listOf("For You", "Following", "Saved", "#football")) {
            val e = HomeFeedState.empty(tab, failed = true, canCreatePost = true)
            assertEquals(Action.TRY_AGAIN, e.action)
            assertEquals("Could not load this feed", e.title)
        }
    }

    @Test fun `after a refresh - nothing is said when nothing is new, and a failure is called a failure`() {
        assertNull(HomeFeedState.refreshMessage(worked = true, newPosts = 0))
        assertEquals("1 new post", HomeFeedState.refreshMessage(worked = true, newPosts = 1))
        assertEquals("12 new posts", HomeFeedState.refreshMessage(worked = true, newPosts = 12))
        assertEquals("Could not refresh. Check your internet connection.", HomeFeedState.refreshMessage(worked = false, newPosts = 0))
        assertEquals("Could not refresh. Check your internet connection.", HomeFeedState.refreshMessage(worked = false, newPosts = 5))
    }

    @Test fun `the age of a post - and the year once it is not this year`() {
        val utc = TimeZone.getTimeZone("UTC")
        val now = 1_795_953_600_000L                       // 29 November 2026, 12:00 UTC
        val age = { ago: Long -> HomeFeedState.age(now - ago, now, utc, Locale.US) }
        assertEquals("Just now", age(59_000L))
        assertEquals("1m", age(60_000L))
        assertEquals("59m", age(3_599_000L))
        assertEquals("1h", age(3_600_000L))
        assertEquals("23h", age(86_399_000L))
        assertEquals("6d", age(6 * 86_400_000L + 5))
        assertEquals("Nov 22", age(7 * 86_400_000L))
        assertEquals("Jan 3", HomeFeedState.age(1_767_441_600_000L, now, utc, Locale.US))          // 3 January 2026
        assertEquals("Dec 20, 2025", HomeFeedState.age(1_766_232_000_000L, now, utc, Locale.US))   // 20 December 2025
        // a clock a little ahead of the server's: never a negative age
        assertEquals("Just now", HomeFeedState.age(now + 30_000L, now, utc, Locale.US))
    }
}

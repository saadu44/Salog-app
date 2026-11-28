package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/** [ServerClock]: the phone's clock, put right by what the server's replies say the time is. */
class ServerClockTest {
    @Before fun start() { ServerClock.forget() }

    @Test fun `until a reply has been seen it is the phone's own clock`() {
        assertEquals(1_000_000L, ServerClock.now(1_000_000L))
        assertEquals(0L, ServerClock.offset())
    }

    @Test fun `a phone set a day ahead writes the server's time, and one an hour behind too`() {
        val day = 86_400_000L
        // the phone says T+1day when the server says T; the reply took 400 ms
        ServerClock.learn(serverMs = 50_000_000L, askedAtMs = 50_000_000L + day - 200, answeredAtMs = 50_000_000L + day + 200)
        assertEquals(-day, ServerClock.offset())
        assertEquals(50_000_000L + 60_000L, ServerClock.now(50_000_000L + day + 60_000L))
        // an hour behind
        ServerClock.learn(serverMs = 90_000_000L, askedAtMs = 90_000_000L - 3_600_000L, answeredAtMs = 90_000_000L - 3_600_000L)
        assertEquals(3_600_000L, ServerClock.offset())
        assertEquals(90_000_000L, ServerClock.now(90_000_000L - 3_600_000L))
    }

    @Test fun `a phone within a few seconds of the server is left alone - the server speaks in whole seconds`() {
        ServerClock.learn(serverMs = 70_000_000L, askedAtMs = 70_002_000L, answeredAtMs = 70_002_600L)
        assertEquals(0L, ServerClock.offset())
        // and coming close again after having been far clears what was kept
        ServerClock.learn(serverMs = 70_000_000L, askedAtMs = 80_000_000L, answeredAtMs = 80_000_000L)
        assertEquals(-10_000_000L, ServerClock.offset())
        ServerClock.learn(serverMs = 80_000_000L, askedAtMs = 80_001_000L, answeredAtMs = 80_001_100L)
        assertEquals(0L, ServerClock.offset())
    }

    @Test fun `a reply with no time, one that took too long, or times that make no sense teach nothing`() {
        ServerClock.learn(serverMs = 0L, askedAtMs = 5_000_000L, answeredAtMs = 5_000_100L)
        ServerClock.learn(serverMs = 1_000L, askedAtMs = 5_000_000L, answeredAtMs = 5_040_000L)     // a sleeping server: 40 s
        ServerClock.learn(serverMs = 1_000L, askedAtMs = 5_000_500L, answeredAtMs = 5_000_000L)     // answered before it was asked
        assertEquals(0L, ServerClock.offset())
    }
}

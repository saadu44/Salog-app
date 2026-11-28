package com.example.util

/**
 * The time, as Salog's server has it.
 *
 * A post and a message carry the time they were written, and that time decides where they stand: the
 * newest post is first in a feed, the newest message last in a chat. The time used to be read off the
 * phone's own clock (28 November 2026) - and a phone's clock can be wrong by minutes, or set a year
 * ahead. What such a phone wrote then stood in the wrong place for everybody: a post "from the future"
 * stayed on top of the newest posts until the real date caught up with it.
 *
 * Every reply from the server says what time the server had when it answered. [learn] takes that, with
 * when the phone asked and when the answer arrived, and keeps how far the phone's clock is from it.
 * [now] is the phone's clock put right by that much. Until a reply has been seen it is simply the
 * phone's clock, as before.
 */
object ServerClock {
    @Volatile private var offsetMs = 0L

    /** A reply that took longer than this to come says too little about what the time is. */
    private const val SLOWEST_USEFUL_MS = 15_000L
    /** The server states its time in whole seconds: a phone this close to it is taken to be right. */
    private const val CLOSE_ENOUGH_MS = 5_000L

    /**
     * [serverMs]: the time the reply carried (its Date header; 0 when it carried none).
     * [askedAtMs], [answeredAtMs]: the phone's own clock when the request went out and when the reply came.
     */
    fun learn(serverMs: Long, askedAtMs: Long, answeredAtMs: Long) {
        if (serverMs <= 0L || answeredAtMs < askedAtMs || answeredAtMs - askedAtMs > SLOWEST_USEFUL_MS) return
        val phoneAtAnswer = askedAtMs + (answeredAtMs - askedAtMs) / 2
        val off = serverMs - phoneAtAnswer
        offsetMs = if (kotlin.math.abs(off) < CLOSE_ENOUGH_MS) 0L else off
    }

    /** The server's time now; [phoneNow] is the phone's own clock. */
    fun now(phoneNow: Long = System.currentTimeMillis()): Long = phoneNow + offsetMs

    /** How far the phone's clock is from the server's, in milliseconds (0: close enough, or not known yet). */
    fun offset(): Long = offsetMs

    /** For tests. */
    fun forget() { offsetMs = 0L }
}

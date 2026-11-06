package com.example.data.model

/** kind = "tag" (a hashtag people used) or "topic" (a subject such as fashion or football found in posts). */
data class TrendingTopic(val kind: String, val key: String, val label: String, val posts: Int) {
    /** The name of the temporary tab shown while this topic is open. */
    val tabName: String get() = "#$label"
}

package com.example.util

/**
 * A video post's poster: one small picture of the video, put up once by the phone that posted it,
 * so that nobody else has to download part of the video only to show what it looks like (the feed,
 * the Videos tab before the video starts, the preview of a shared link).
 *
 * The poster is the uploader's own photo in cloud storage (images/{uid}/{yyyymm}/{name}.jpg). The
 * video's address carries only its month and name - "...mp4?r=0.5625&p=202611-<name>" - and the
 * picture's address is worked out from the video's own (same storage, same person's folder), so a
 * post cannot point a poster at anything but its uploader's own picture. firestore.rules allows
 * exactly this tag on a post's video address, and nothing else.
 */
object VideoPoster {
    private val VIDEO = Regex("^(https://[^/?#]+)/videos/([A-Za-z0-9_-]+)/[0-9]{6}/[a-f0-9]{32}\\.[a-z0-9]{2,4}\\?(?:[^#]*&)?p=([0-9]{6})-([a-f0-9]{32})(?:&|#|$)")
    private val IMAGE = Regex("/images/[A-Za-z0-9_-]+/([0-9]{6})/([a-f0-9]{32})\\.jpg$")

    /** The poster's address for a video address that names one; null when it names none. */
    fun urlOf(videoUrl: String): String? = VIDEO.find(videoUrl)?.groupValues?.let { g -> "${g[1]}/images/${g[2]}/${g[3]}/${g[4]}.jpg" }

    /** What to add to a video's address ("&p=202611-<name>") for the picture just put up at [imageUrl]; null if that is not one of ours. */
    fun tagOf(imageUrl: String): String? = IMAGE.find(imageUrl.substringBefore('?'))?.groupValues?.let { g -> "&p=${g[1]}-${g[2]}" }
}

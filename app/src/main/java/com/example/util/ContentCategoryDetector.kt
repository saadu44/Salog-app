package com.example.util

import com.example.data.model.Post
import java.util.Locale

/**
 * Intelligent on-device content categorizer & multi-factor recommendation engine.
 * Supports both English and Hausa commerce/technical terms.
 * Operates offline-first without requiring users to manually insert hashtags (#).
 */
object ContentCategoryDetector {

    const val CATEGORY_MARKETPLACE = "marketplace"
    const val CATEGORY_BLOCKCHAIN_PI = "blockchain_pi"
    const val CATEGORY_TECHNOLOGY = "technology"
    const val CATEGORY_GENERAL_COMMUNITY = "general_community"

    // Interests people can pick (English + Hausa). The key is stored; the label is what the person sees.
    const val CATEGORY_FASHION = "fashion"
    const val CATEGORY_FOOD = "food"
    const val CATEGORY_BUSINESS = "business"
    const val CATEGORY_SPORTS = "sports"
    const val CATEGORY_ENTERTAINMENT = "entertainment"
    const val CATEGORY_MUSIC = "music"
    const val CATEGORY_EDUCATION = "education"
    const val CATEGORY_FAITH = "faith"
    const val CATEGORY_BEAUTY = "beauty"
    const val CATEGORY_CARS = "cars"
    const val CATEGORY_PROPERTY = "property"
    const val CATEGORY_FARMING = "farming"
    const val CATEGORY_HEALTH = "health"
    const val CATEGORY_NEWS = "news"

    /** Interests offered when someone joins (key to label). */
    val PICKABLE_INTERESTS: List<Pair<String, String>> = listOf(
        CATEGORY_MARKETPLACE to "Marketplace / Kasuwa",
        CATEGORY_FASHION to "Fashion / Kaya",
        CATEGORY_TECHNOLOGY to "Technology / Fasaha",
        CATEGORY_FOOD to "Food / Abinci",
        CATEGORY_BUSINESS to "Business / Kasuwanci",
        CATEGORY_SPORTS to "Sports / Wasanni",
        CATEGORY_ENTERTAINMENT to "Entertainment / Nishaɗi",
        CATEGORY_MUSIC to "Music / Waƙa",
        CATEGORY_EDUCATION to "Education / Ilimi",
        CATEGORY_FAITH to "Faith / Addini",
        CATEGORY_BEAUTY to "Beauty / Kwalliya",
        CATEGORY_CARS to "Cars / Motoci",
        CATEGORY_PROPERTY to "Property / Gidaje",
        CATEGORY_FARMING to "Farming / Noma",
        CATEGORY_HEALTH to "Health / Lafiya",
        CATEGORY_NEWS to "News / Labarai"
    )

    // Supported categories and their exact keyword triggers
    val CATEGORY_KEYWORDS: Map<String, List<String>> = mapOf(
        CATEGORY_MARKETPLACE to listOf(
            "sayarwa", "kaya", "farashi", "kudi", "naira",
            "price", "cost", "buy", "sell", "shago", "discount", "order", "deal"
        ),
        CATEGORY_BLOCKCHAIN_PI to listOf(
            "wallet", "kyc", "crypto", "blockchain",
            "tokens", "transfer", "node", "web3"
        ),
        CATEGORY_TECHNOLOGY to listOf(
            "phone", "waya", "iphone", "android", "laptop",
            "software", "code", "app", "tech", "gadget", "device", "computer"
        ),
        CATEGORY_FASHION to listOf(
            "fashion", "style", "ankara", "shadda", "lace", "atamfa", "dinki", "tela", "outfit",
            "sneakers", "shoes", "takalmi", "hula", "gown", "kaya", "riga", "abaya", "jalabiya"
        ),
        CATEGORY_FOOD to listOf(
            "food", "abinci", "girki", "recipe", "restaurant", "jollof", "tuwo", "miya", "suya",
            "kitchen", "cook", "snacks", "drinks", "kunun", "fura", "shinkafa"
        ),
        CATEGORY_BUSINESS to listOf(
            "business", "kasuwanci", "entrepreneur", "startup", "investment", "profit", "riba",
            "sales", "customers", "marketing", "brand", "capital", "jari"
        ),
        CATEGORY_SPORTS to listOf(
            "football", "match", "wasa", "goal", "league", "arsenal", "chelsea", "barca", "madrid",
            "premier", "fifa", "basketball", "gym", "training", "kwallo", "player"
        ),
        CATEGORY_ENTERTAINMENT to listOf(
            "movie", "film", "kannywood", "nollywood", "comedy", "barkwanci", "show", "celebrity",
            "series", "drama", "viral", "meme", "nishadi"
        ),
        CATEGORY_MUSIC to listOf(
            "music", "waka", "song", "album", "artist", "dj", "beat", "lyrics", "afrobeat", "hiphop", "mawaki"
        ),
        CATEGORY_EDUCATION to listOf(
            "school", "makaranta", "karatu", "student", "university", "jami", "exam", "jamb", "waec",
            "scholarship", "lesson", "ilimi", "learn", "course", "malami"
        ),
        CATEGORY_FAITH to listOf(
            "allah", "islam", "quran", "jummah", "sallah", "ramadan", "church", "jesus", "bible",
            "prayer", "addua", "sunnah", "hadith", "masallaci", "annabi"
        ),
        CATEGORY_BEAUTY to listOf(
            "beauty", "makeup", "kwalliya", "skincare", "hair", "gashi", "turare", "perfume", "lalle", "nails"
        ),
        CATEGORY_CARS to listOf(
            "car", "mota", "motoci", "toyota", "honda", "driver", "engine", "mechanic", "keke", "babur", "bike"
        ),
        CATEGORY_PROPERTY to listOf(
            "house", "gida", "gidaje", "plot", "land", "filaye", "rent", "estate", "apartment", "property"
        ),
        CATEGORY_FARMING to listOf(
            "farm", "noma", "manoma", "crops", "masara", "dabbobi", "livestock", "fertilizer", "harvest", "taki"
        ),
        CATEGORY_HEALTH to listOf(
            "health", "lafiya", "doctor", "likita", "hospital", "asibiti", "fitness", "medicine", "magani", "diet"
        ),
        CATEGORY_NEWS to listOf(
            "news", "labarai", "breaking", "government", "gwamnati", "election", "zabe", "president", "police"
        )
    )

    data class ClassificationResult(
        val category: String,
        val tags: List<String>,
        val matchCount: Int,
        val matchedKeywords: List<String>
    )

    private val HASHTAG_REGEX = Regex("#[\\p{L}0-9_]+")
    private val WORD_DELIMITERS = Regex("[\\s\\p{Punct}&&[^#]]+")

    /**
     * Automatically analyzes text to determine the best category and relevant tags.
     */
    fun detect(content: String): ClassificationResult {
        if (content.isBlank()) {
            return ClassificationResult(
                category = CATEGORY_GENERAL_COMMUNITY,
                tags = emptyList(),
                matchCount = 0,
                matchedKeywords = emptyList()
            )
        }

        val rawTextLower = content.lowercase(Locale.ROOT)

        // 1. Extract explicit hashtags from post text if any
        val explicitHashtags = HASHTAG_REGEX.findAll(content)
            .map { it.value.trim() }
            .distinct()
            .toList()

        // 2. Tokenize words for whole-word keyword matching
        val tokens = rawTextLower
            .split(WORD_DELIMITERS)
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .toSet()

        // 3. Count matches for each category
        val categoryScores = mutableMapOf<String, MutableList<String>>()
        for ((category, keywords) in CATEGORY_KEYWORDS) {
            val matched = mutableListOf<String>()
            for (keyword in keywords) {
                val kwLower = keyword.lowercase(Locale.ROOT)
                // Match as a distinct token or as an explicit hashtag without '#'
                if (tokens.contains(kwLower) || explicitHashtags.any { it.removePrefix("#").equals(kwLower, ignoreCase = true) }) {
                    matched.add(keyword)
                }
            }
            if (matched.isNotEmpty()) {
                categoryScores[category] = matched
            }
        }

        // 4. Resolve highest matching category
        val bestEntry = categoryScores.maxByOrNull { it.value.size }
        val detectedCategory = bestEntry?.key ?: CATEGORY_GENERAL_COMMUNITY
        val matchedKeywords = bestEntry?.value ?: emptyList()

        // 5. Build relevant tags list
        val generatedTags = mutableListOf<String>()
        if (explicitHashtags.isNotEmpty()) {
            generatedTags.addAll(explicitHashtags)
        } else {
            // If post does not contain explicit hashtags, generate tags from matched keywords or category
            if (matchedKeywords.isNotEmpty()) {
                matchedKeywords.take(3).forEach { kw ->
                    generatedTags.add("#$kw")
                }
            } else if (detectedCategory != CATEGORY_GENERAL_COMMUNITY) {
                generatedTags.add("#$detectedCategory")
            }
        }

        return ClassificationResult(
            category = detectedCategory,
            tags = generatedTags.distinct(),
            matchCount = matchedKeywords.size,
            matchedKeywords = matchedKeywords
        )
    }

    /**
     * Enhances a post with automatic classification if its category is not yet set
     * or defaults to general_community.
     */
    fun enhancePost(post: Post): Post {
        if (post.category.isNotBlank() && post.category != CATEGORY_GENERAL_COMMUNITY && post.tags.isNotEmpty()) {
            return post
        }
        val classification = detect(post.content)
        val finalCategory = if (post.category.isNotBlank() && post.category != CATEGORY_GENERAL_COMMUNITY) {
            post.category
        } else {
            classification.category
        }
        val finalTags = if (post.tags.isNotEmpty()) post.tags else classification.tags
        return post.copy(category = finalCategory, tags = finalTags)
    }

    const val CONSUMED_PENALTY = -50.0
    private const val COLD_START_HOURS = 1.5
    private const val VIRAL_WINDOW_HOURS = 48.0

    /**
     * Global engagement velocity (gravity-decayed, same for every viewer):
     * (likes*1.5 + comments*2.0 + tips*3.0) / (ageHours + 2)^1.5
     */
    fun globalEngagementVelocity(post: Post, nowMillis: Long = System.currentTimeMillis()): Double {
        val ageHours = ((nowMillis - post.timestamp).coerceAtLeast(0L)) / (1000.0 * 3600.0)
        val raw = post.likesCount * 1.5 + post.commentsCount * 2.0 + post.piTipsTotal * 3.0
        return raw / Math.pow(ageHours + 2.0, 1.5)
    }

    /**
     * "For You" score = relevance*0.35 + viral velocity*0.35 + recency*0.20
     *                   + cold-start boost + exploration boost + per-user consumption penalty.
     *
     * Consumed posts (liked / tipped / dwelled) get a heavy -60 penalty for THIS viewer only; the
     * positive signal is carried by category affinity in [userInterests] (via recordEngagementSignal),
     * which lifts OTHER unseen posts in the same category.
     *
     * @param consumedPostIds ids the viewer has dwelled on or tipped this session/history
     */
    fun calculateRecommendationScore(
        post: Post,
        userInterests: Map<String, Double>,
        consumedPostIds: Set<String> = emptySet(),
        authorAffinity: Map<String, Double> = emptyMap(),
        nowMillis: Long = System.currentTimeMillis()
    ): Double {
        val category = post.category.ifBlank { CATEGORY_GENERAL_COMMUNITY }
        var bestAffinity = userInterests[category] ?: 1.0
        for (tag in post.tags) {
            val tagScore = userInterests[tag.removePrefix("#").lowercase(Locale.ROOT)]
            if (tagScore != null && tagScore > bestAffinity) bestAffinity = tagScore
        }
        val maxUserAffinity = (userInterests.values.maxOrNull() ?: 1.0).coerceAtLeast(1.0)
        val relevanceScore = (bestAffinity / maxUserAffinity).coerceIn(0.05, 1.0) * 100.0

        val ageHours = ((nowMillis - post.timestamp).coerceAtLeast(0L)) / (1000.0 * 3600.0)

        // Global viral velocity, normalised to 0..100 (velocity of ~10 saturates)
        val velocity = globalEngagementVelocity(post, nowMillis)
        val viralScore = minOf(100.0, velocity * 10.0)

        // Exploration boost: high-velocity posts in the 24-48h window spread to everyone,
        // regardless of category alignment. Fades out linearly to 0 at 48h (gravity handover).
        val explorationBoost = when {
            velocity < 1.0 -> 0.0
            ageHours <= 24.0 -> minOf(30.0, velocity * 5.0)
            ageHours <= VIRAL_WINDOW_HOURS ->
                minOf(30.0, velocity * 5.0) * (1.0 - (ageHours - 24.0) / 24.0)
            else -> 0.0
        }

        // Cold start: brand-new posts get baseline impressions
        val coldStartBoost = when {
            ageHours <= COLD_START_HOURS -> 35.0
            ageHours <= 4.0 -> 25.0 * (1.0 - (ageHours - COLD_START_HOURS) / 2.5)
            ageHours <= 8.0 -> 12.0 * (1.0 - (ageHours - 4.0) / 4.0)
            else -> 0.0
        }

        // Recency with gravity decay after 48h
        val recencyMultiplier = when {
            ageHours <= 2.0 -> 1.0
            ageHours <= 12.0 -> 1.0 - (ageHours / 12.0) * 0.12
            ageHours <= 24.0 -> 0.88 - ((ageHours - 12.0) / 12.0) * 0.18
            ageHours <= 48.0 -> 0.70 - ((ageHours - 24.0) / 24.0) * 0.25
            else -> (0.45 / (1.0 + (ageHours - 48.0) / 24.0)).coerceAtLeast(0.05)
        }
        val recencyScore = recencyMultiplier * 100.0

        // Per-user consumption penalty (never applied to other viewers)
        val consumed = post.isLiked || post.id in consumedPostIds
        val penalty = if (consumed) CONSUMED_PENALTY else 0.0

        // People this viewer keeps engaging with (learned by the server): up to +25
        val authorBoost = ((authorAffinity[post.authorId] ?: 0.0).coerceIn(0.0, 100.0)) * 0.25

        return relevanceScore * 0.35 + viralScore * 0.35 + recencyScore * 0.20 +
            coldStartBoost + explorationBoost + authorBoost + penalty
    }

    /**
     * Returns a human-friendly display name for category chips.
     */
    fun formatCategoryLabel(category: String): String {
        return when (category) {
            CATEGORY_MARKETPLACE -> "Marketplace / Kasuwa"
            CATEGORY_BLOCKCHAIN_PI -> "Crypto & Web3"
            CATEGORY_TECHNOLOGY -> "Technology"
            else -> PICKABLE_INTERESTS.firstOrNull { it.first == category }?.second ?: "Community"
        }
    }
}

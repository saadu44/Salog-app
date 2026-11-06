package com.example.util

import com.example.data.model.Post
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ContentCategoryDetectorTest {

    @Test
    fun testDetectMarketplaceEnglishAndHausa() {
        val hausaContent = "Ina sayarwa da kaya masu kyau a kan farashi mai sauki a shago"
        val hausaResult = ContentCategoryDetector.detect(hausaContent)
        assertEquals(ContentCategoryDetector.CATEGORY_MARKETPLACE, hausaResult.category)
        assertTrue(hausaResult.tags.isNotEmpty())

        val englishContent = "Check out this huge discount and special deal, buy today at best price"
        val englishResult = ContentCategoryDetector.detect(englishContent)
        assertEquals(ContentCategoryDetector.CATEGORY_MARKETPLACE, englishResult.category)
        assertTrue(englishResult.tags.isNotEmpty())
    }

    @Test
    fun testDetectBlockchainPi() {
        val piContent = "Excited about this crypto wallet, KYC approved and blockchain tokens transfer ready!"
        val result = ContentCategoryDetector.detect(piContent)
        assertEquals(ContentCategoryDetector.CATEGORY_BLOCKCHAIN_PI, result.category)
        assertTrue(result.tags.any { it.contains("pi", ignoreCase = true) || it.contains("wallet", ignoreCase = true) })
    }

    @Test
    fun testDetectTechnology() {
        val techContent = "New software update released for Android phone and laptop devices with cleaner code"
        val result = ContentCategoryDetector.detect(techContent)
        assertEquals(ContentCategoryDetector.CATEGORY_TECHNOLOGY, result.category)
    }

    @Test
    fun testDetectGeneralCommunityFallback() {
        val generalContent = "Good morning everyone, hope you all have a peaceful and productive day!"
        val result = ContentCategoryDetector.detect(generalContent)
        assertEquals(ContentCategoryDetector.CATEGORY_GENERAL_COMMUNITY, result.category)
    }

    @Test
    fun testMultiFactorRecommendationScoring() {
        val userAffinity = mapOf(
            ContentCategoryDetector.CATEGORY_MARKETPLACE to 10.0,
            ContentCategoryDetector.CATEGORY_BLOCKCHAIN_PI to 2.0,
            ContentCategoryDetector.CATEGORY_TECHNOLOGY to 1.0,
            ContentCategoryDetector.CATEGORY_GENERAL_COMMUNITY to 1.0
        )

        val marketplacePost = Post(
            id = "p1",
            authorId = "u1",
            authorName = "Trader",
            authorUsername = "trader",
            authorAvatar = "",
            content = "Fresh sayarwa deal",
            category = ContentCategoryDetector.CATEGORY_MARKETPLACE,
            tags = listOf("#sayarwa"),
            likesCount = 50,
            commentsCount = 10,
            piTipsTotal = 5.0,
            timestamp = System.currentTimeMillis() - 3600000L // 1 hour ago
        )

        val generalPost = Post(
            id = "p2",
            authorId = "u2",
            authorName = "Neighbor",
            authorUsername = "neighbor",
            authorAvatar = "",
            content = "Nice afternoon",
            category = ContentCategoryDetector.CATEGORY_GENERAL_COMMUNITY,
            tags = emptyList(),
            likesCount = 2,
            commentsCount = 0,
            piTipsTotal = 0.0,
            timestamp = System.currentTimeMillis() - 86400000L * 3 // 3 days ago
        )

        val score1 = ContentCategoryDetector.calculateRecommendationScore(marketplacePost, userAffinity)
        val score2 = ContentCategoryDetector.calculateRecommendationScore(generalPost, userAffinity)

        assertTrue("High relevance and engagement should score higher than low affinity post", score1 > score2)
    }
}

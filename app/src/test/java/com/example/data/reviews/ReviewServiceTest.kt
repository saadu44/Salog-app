package com.example.data.reviews

import org.junit.Assert.assertEquals
import org.junit.Test

class ReviewServiceTest {

    @Test
    fun `a seller with no products at all has zero rating, reviews and sales`() {
        val stats = aggregateSellerStats(emptyList())
        assertEquals(0f, stats.rating)
        assertEquals(0, stats.reviewsCount)
        assertEquals(0, stats.totalSales)
    }

    @Test
    fun `products with no reviews yet still count toward sales, but not rating`() {
        val stats = aggregateSellerStats(
            listOf(
                ProductRatingSummary(rating = 0.0, reviewsCount = 0, soldCount = 5),
                ProductRatingSummary(rating = 0.0, reviewsCount = 0, soldCount = 3)
            )
        )
        assertEquals(0f, stats.rating)
        assertEquals(0, stats.reviewsCount)
        assertEquals(8, stats.totalSales)
    }

    @Test
    fun `rating is a weighted average, not a plain average of the products' own averages`() {
        // Product A: 5 stars from 1 review. Product B: 1 star from 9 reviews.
        // A plain average of the two averages would read (5+1)/2 = 3.0, which would make a
        // seller with mostly bad reviews look fine just because they also sell one great item.
        // The real signal buyers care about is across every individual review, so it must
        // come out close to 1 star here, not 3.
        val stats = aggregateSellerStats(
            listOf(
                ProductRatingSummary(rating = 5.0, reviewsCount = 1, soldCount = 1),
                ProductRatingSummary(rating = 1.0, reviewsCount = 9, soldCount = 20)
            )
        )
        assertEquals(1.4f, stats.rating, 0.001f)
        assertEquals(10, stats.reviewsCount)
        assertEquals(21, stats.totalSales)
    }

    @Test
    fun `a negative soldCount from a bad record never drags the total below zero contribution`() {
        val stats = aggregateSellerStats(
            listOf(ProductRatingSummary(rating = 4.0, reviewsCount = 2, soldCount = -3))
        )
        assertEquals(0, stats.totalSales)
    }
}

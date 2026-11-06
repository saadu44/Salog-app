package com.example

import android.graphics.Bitmap
import com.example.util.Base64ImageHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34]) // SDK 35's Robolectric jar hangs fetching in CI (confirmed: task starts, 35min silence, no error) -- 34 is Robolectric's most battle-tested SDK. This only changes the simulated test environment, not the app's real compileSdk/targetSdk (still 35).
class Base64ImageHelperTest {

    @Test
    fun `isBase64DataUrl correctly identifies data URLs`() {
        assertTrue(Base64ImageHelper.isBase64DataUrl("data:image/jpeg;base64,/9j/4AAQSkZJRg=="))
        assertTrue(Base64ImageHelper.isBase64DataUrl("data:image/png;base64,iVBORw0KGgoAAA=="))
        assertFalse(Base64ImageHelper.isBase64DataUrl("https://images.unsplash.com/photo-1"))
        assertFalse(Base64ImageHelper.isBase64DataUrl("content://media/external/images/123"))
    }

    @Test
    fun `parseMediaUrls preserves base64 data url without splitting at header comma`() {
        val base64DataUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBD"
        val parsed = Base64ImageHelper.parseMediaUrls(base64DataUrl)

        assertEquals(1, parsed.size)
        assertEquals(base64DataUrl, parsed[0])
    }

    @Test
    fun `parseMediaUrls splits regular comma separated urls`() {
        val urls = "https://example.com/img1.jpg, https://example.com/img2.jpg, https://example.com/img3.jpg"
        val parsed = Base64ImageHelper.parseMediaUrls(urls)

        assertEquals(3, parsed.size)
        assertEquals("https://example.com/img1.jpg", parsed[0])
        assertEquals("https://example.com/img2.jpg", parsed[1])
        assertEquals("https://example.com/img3.jpg", parsed[2])
    }

    @Test
    fun `roundtrip bitmap encoding and decoding works accurately`() {
        // Create a test 100x100 bitmap
        val originalBitmap = Bitmap.createBitmap(100, 100, Bitmap.Config.ARGB_8888)
        originalBitmap.eraseColor(android.graphics.Color.BLUE)

        val stream = ByteArrayOutputStream()
        originalBitmap.compress(Bitmap.CompressFormat.JPEG, 65, stream)
        val bytes = stream.toByteArray()
        val base64String = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
        val dataUrl = "data:image/jpeg;base64,$base64String"

        // Decode back
        val decoded = Base64ImageHelper.decodeBase64ToBitmap(dataUrl)
        assertNotNull(decoded)
        assertEquals(100, decoded!!.width)
        assertEquals(100, decoded.height)
    }

    @Test
    fun `resolveImageModel returns Bitmap for Base64 and optimized string for HTTP`() {
        // For HTTP url
        val httpUrl = "https://images.unsplash.com/photo-123?w=500"
        val httpModel = Base64ImageHelper.resolveImageModel(httpUrl, 1080)
        assertTrue(httpModel is String)
        assertTrue((httpModel as String).contains("1080"))

        // For Base64 data url
        val originalBitmap = Bitmap.createBitmap(50, 50, Bitmap.Config.ARGB_8888)
        val stream = ByteArrayOutputStream()
        originalBitmap.compress(Bitmap.CompressFormat.JPEG, 65, stream)
        val dataUrl = "data:image/jpeg;base64," + android.util.Base64.encodeToString(stream.toByteArray(), android.util.Base64.NO_WRAP)

        val base64Model = Base64ImageHelper.resolveImageModel(dataUrl, 1080)
        assertTrue(base64Model is Bitmap)
    }
}

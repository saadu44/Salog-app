package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VideoPosterTest {
    private val host = "https://pub-x.r2.dev"
    private val name = "0123456789abcdef0123456789abcdef"
    private val pic = "fedcba9876543210fedcba9876543210"
    private val video = "$host/videos/ada_1/202611/$name.mp4"

    @Test
    fun `the tag of a picture put into a video's address gives that picture back`() {
        val tag = VideoPoster.tagOf("$host/images/ada_1/202612/$pic.jpg?r=0.5625")
        assertEquals("&p=202612-$pic", tag)
        assertEquals("$host/images/ada_1/202612/$pic.jpg", VideoPoster.urlOf("$video?r=0.5625$tag"))
    }

    @Test
    fun `the poster is always in the video uploader's own folder, on the video's own storage`() {
        // whatever else the address says, the folder and the storage are the video's
        assertEquals("$host/images/ada_1/202611/$pic.jpg", VideoPoster.urlOf("$video?r=1.0&p=202611-$pic"))
        assertNull(VideoPoster.urlOf("$video?r=1.0&p=https://evil.example/x.jpg"))
        assertNull(VideoPoster.urlOf("$video?r=1.0&p=202611-$pic/../../other"))
        assertNull(VideoPoster.urlOf("http://pub-x.r2.dev/videos/ada_1/202611/$name.mp4?r=1.0&p=202611-$pic"))
    }

    @Test
    fun `an address that names no poster has none`() {
        assertNull(VideoPoster.urlOf(video))
        assertNull(VideoPoster.urlOf("$video?r=0.5625"))
        assertNull(VideoPoster.urlOf("$host/images/ada_1/202611/$pic.jpg?p=202611-$pic"))
        assertNull(VideoPoster.urlOf(""))
        assertNull(VideoPoster.tagOf("$host/videos/ada_1/202611/$name.mp4"))
        assertNull(VideoPoster.tagOf("$host/images/ada_1/202611/short.jpg"))
    }
}

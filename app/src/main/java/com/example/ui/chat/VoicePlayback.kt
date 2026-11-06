package com.example.ui.chat

import android.media.AudioAttributes
import android.media.MediaPlayer
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf

/** Plays one voice message at a time. Tapping another one stops the first. */
object VoicePlayback {
    private var player: MediaPlayer? = null
    @Volatile var appContext: android.content.Context? = null
    val currentUrl = mutableStateOf("")
    val isPlaying = mutableStateOf(false)
    val loading = mutableStateOf(false)
    val positionMs = mutableLongStateOf(0L)
    val durationMs = mutableLongStateOf(0L)

    fun toggle(url: String) {
        if (currentUrl.value == url) {
            val p = player
            if (p != null && !loading.value) {
                if (isPlaying.value) { p.pause(); isPlaying.value = false } else { p.start(); isPlaying.value = true }
                return
            }
        }
        play(url)
    }

    private fun play(url: String) {
        stop()
        currentUrl.value = url
        loading.value = true
        val ctx = appContext
        if (ctx == null || !url.startsWith("http", ignoreCase = true)) { start(url, url); return }
        // A voice message is saved on the phone the first time it is played: the next time it starts at once and costs no data.
        val dir = java.io.File(ctx.cacheDir, "voice_cache").apply { mkdirs() }
        val file = java.io.File(dir, Integer.toHexString(url.substringBefore('?').hashCode()) + ".bin")
        if (file.exists() && file.length() > 0) { start(url, file.path); return }
        Thread {
            var ok = false
            val tmp = java.io.File(dir, file.name + ".part")
            try {
                val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
                c.connectTimeout = 10_000; c.readTimeout = 15_000
                try {
                    if (c.responseCode in 200..299) {
                        c.inputStream.use { i -> tmp.outputStream().use { o -> i.copyTo(o) } }
                        ok = tmp.length() > 0 && tmp.renameTo(file)
                    }
                } finally { c.disconnect() }
            } catch (_: Throwable) { try { tmp.delete() } catch (_: Throwable) {} }
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                if (currentUrl.value != url) return@post          // the person tapped something else meanwhile
                start(url, if (ok) file.path else url)
            }
        }.start()
    }

    private fun start(url: String, source: String) {
        if (currentUrl.value != url) return
        try {
            val p = MediaPlayer()
            player = p
            p.setAudioAttributes(AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).setUsage(AudioAttributes.USAGE_MEDIA).build())
            p.setDataSource(source)
            p.setOnPreparedListener {
                loading.value = false
                durationMs.longValue = it.duration.toLong()
                it.start(); isPlaying.value = true
            }
            p.setOnCompletionListener { isPlaying.value = false; positionMs.longValue = 0L; currentUrl.value = "" }
            p.setOnErrorListener { _, _, _ -> stop(); true }
            p.prepareAsync()
        } catch (_: Throwable) { stop() }
    }

    fun refreshPosition() {
        val p = player ?: return
        try { if (isPlaying.value) positionMs.longValue = p.currentPosition.toLong() } catch (_: Throwable) {}
    }

    fun stop() {
        try { player?.release() } catch (_: Throwable) {}
        player = null
        currentUrl.value = ""; isPlaying.value = false; loading.value = false
        positionMs.longValue = 0L
    }
}

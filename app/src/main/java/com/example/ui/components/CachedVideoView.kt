package com.example.ui.components

import android.content.Context
import android.view.Gravity
import android.view.TextureView
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.example.data.media.VideoCache

/**
 * Video surface used everywhere in the app. Reads through [VideoCache] (fast start, kept on the phone, next video pre-loaded).
 *  - [fillScreen] = false: the whole video is shown, centered (bars around it if the shapes differ)
 *  - [fillScreen] = true : the video covers the whole area (edges clipped), like TikTok
 * The picture stays invisible until the first real frame is ready, so there is no black/odd-shaped flash.
 */
@OptIn(UnstableApi::class)
class CachedVideoView(context: Context) : FrameLayout(context) {
    private val texture = TextureView(context)
    val player: ExoPlayer = VideoCache.newPlayer(context)
    private var vw = 0
    private var vh = 0
    private var released = false
    private var wantPlay = false          // what the screen asks for; the video is paused anyway while the app is out of sight

    /** Called once the video's length is known (milliseconds). */
    var onDurationKnown: ((Long) -> Unit)? = null

    /** Real playback position (0..1), about 4 times a second while the video plays. */
    var onProgress: ((Float) -> Unit)? = null
    /** True while the video waits for data. */
    var onBuffering: ((Boolean) -> Unit)? = null
    /** True when this video cannot be played (broken link, no network); false again when it works. */
    var onFailed: ((Boolean) -> Unit)? = null

    private val ticker = object : Runnable {
        override fun run() {
            if (released) return
            try {
                val d = player.duration
                if (d > 0L) onProgress?.invoke((player.currentPosition.toFloat() / d).coerceIn(0f, 1f))
            } catch (_: Throwable) {}
            if (player.isPlaying) postDelayed(this, 250)
        }
    }

    fun retry() {
        if (released) return
        try { onFailed?.invoke(false); player.prepare(); player.playWhenReady = wantPlay && windowVisibility == VISIBLE } catch (_: Throwable) {}
    }

    /** Moves to a place in the video (0 = the start, 1 = the end); nothing happens until its length is known. */
    fun seekToFraction(fraction: Float) {
        if (released) return
        try {
            val d = player.duration
            if (d <= 0L) return
            val f = fraction.coerceIn(0f, 1f)
            player.seekTo((d * f).toLong().coerceIn(0L, (d - 1).coerceAtLeast(0L)))
            onProgress?.invoke(f)          // shown at once, also while paused (the ticker only runs while playing)
        } catch (_: Throwable) {}
    }

    var fillScreen: Boolean = false
        set(value) { if (field != value) { field = value; relayout() } }

    init {
        clipChildren = true
        texture.alpha = 0f
        addView(texture, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER))
        player.setVideoTextureView(texture)
        player.repeatMode = Player.REPEAT_MODE_ONE
        player.addListener(object : Player.Listener {
            override fun onVideoSizeChanged(size: VideoSize) {
                if (size.width > 0 && size.height > 0) {
                    vw = (size.width * size.pixelWidthHeightRatio).toInt().coerceAtLeast(1)
                    vh = size.height
                    relayout()
                }
            }
            // While a video is really playing the screen must stay bright (like YouTube / Facebook); when paused it may dim again.
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                keepScreenOn = isPlaying
                removeCallbacks(ticker)
                if (isPlaying) { onFailed?.invoke(false); post(ticker) }
            }
            override fun onPlaybackStateChanged(state: Int) {
                onBuffering?.invoke(state == Player.STATE_BUFFERING)
                if (state == Player.STATE_READY) {
                    val d = player.duration
                    if (d > 0L) onDurationKnown?.invoke(d)
                }
            }
            override fun onRenderedFirstFrame() {
                texture.animate().alpha(1f).setDuration(120).start()
            }
            override fun onPlayerError(error: PlaybackException) { onFailed?.invoke(true) }   // never crashes; the screen shows a message and a retry
        })
    }

    fun load(url: String, playWhenReady: Boolean, muted: Boolean) {
        try {
            player.volume = if (muted) 0f else 1f
            applyAudioFocus(muted)
            player.setMediaItem(MediaItem.fromUri(url))
            wantPlay = playWhenReady
            player.playWhenReady = playWhenReady && windowVisibility == VISIBLE
            player.prepare()
        } catch (_: Throwable) {}
    }

    fun setPlaying(play: Boolean) {
        if (released) return
        wantPlay = play
        val target = play && windowVisibility == VISIBLE
        try { if (player.playWhenReady != target) player.playWhenReady = target } catch (_: Throwable) {}
    }

    fun setMuted(muted: Boolean) {
        if (released) return
        try { player.volume = if (muted) 0f else 1f; applyAudioFocus(muted) } catch (_: Throwable) {}
    }

    private var focusFor: Boolean? = null
    /** A video with sound pauses other apps' music and yields to phone calls; a muted one leaves them alone. */
    private fun applyAudioFocus(muted: Boolean) {
        val handle = !muted
        if (focusFor == handle) return
        focusFor = handle
        player.setAudioAttributes(
            androidx.media3.common.AudioAttributes.Builder()
                .setUsage(androidx.media3.common.C.USAGE_MEDIA)
                .setContentType(androidx.media3.common.C.AUDIO_CONTENT_TYPE_MOVIE)
                .build(),
            handle
        )
        player.setHandleAudioBecomingNoisy(handle)
    }

    fun release() {
        if (released) return
        released = true
        removeCallbacks(ticker)
        keepScreenOn = false
        try { player.release() } catch (_: Throwable) {}
    }

    // The person left the app (home button, another app, screen off): stop the sound at once; resume when they come back.
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        if (released) return
        try { player.playWhenReady = wantPlay && visibility == VISIBLE } catch (_: Throwable) {}
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        keepScreenOn = false
        if (!released) try { player.playWhenReady = false } catch (_: Throwable) {}
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        relayout()
    }

    private fun relayout() {
        try {
            val rw = width
            val rh = height
            val lp = texture.layoutParams as? LayoutParams ?: return
            if (vw <= 0 || vh <= 0 || rw <= 0 || rh <= 0) return
            val scale = if (fillScreen) maxOf(rw.toFloat() / vw, rh.toFloat() / vh) else minOf(rw.toFloat() / vw, rh.toFloat() / vh)
            val w = (vw * scale).toInt().coerceAtLeast(1)
            val h = (vh * scale).toInt().coerceAtLeast(1)
            if (lp.width != w || lp.height != h) {
                lp.width = w
                lp.height = h
                lp.gravity = Gravity.CENTER
                texture.layoutParams = lp
            }
        } catch (_: Throwable) {}
    }
}

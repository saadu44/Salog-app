package com.example.data.media

import android.content.Context
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import com.example.data.repository.SalogRepository
import java.io.File

/** Records a short voice message (AAC in an .m4a file). One recording at a time. */
object VoiceRecorder {
    private const val TAG = "VoiceRecorder"
    const val MAX_SECONDS = 180
    private var recorder: MediaRecorder? = null
    private var file: File? = null
    private var startedAt = 0L

    val isRecording: Boolean get() = recorder != null

    fun start(context: Context): Boolean {
        if (recorder != null) return false
        return try {
            val f = File(context.cacheDir, "voice_${System.currentTimeMillis()}.m4a")
            val r = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(context) else @Suppress("DEPRECATION") MediaRecorder()
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioChannels(1)
            r.setAudioSamplingRate(44100)
            r.setAudioEncodingBitRate(64_000)
            r.setMaxDuration(MAX_SECONDS * 1000)
            r.setOutputFile(f.absolutePath)
            r.prepare()
            r.start()
            recorder = r; file = f; startedAt = System.currentTimeMillis()
            true
        } catch (e: Throwable) {
            Log.w(TAG, "start failed: ${e.message}")
            release(); false
        }
    }

    /** Stops and returns the recording with its length in seconds, or null if it was too short or failed. */
    fun stop(): Pair<File, Int>? {
        val r = recorder ?: return null
        val f = file
        val seconds = ((System.currentTimeMillis() - startedAt) / 1000L).toInt()
        return try {
            r.stop()
            release(keepFile = true)
            if (f != null && f.exists() && f.length() > 0 && seconds >= 1) f to seconds.coerceAtMost(MAX_SECONDS)
            else { f?.delete(); null }
        } catch (e: Throwable) {
            Log.w(TAG, "stop failed: ${e.message}")
            release(); f?.delete(); null
        }
    }

    fun cancel() {
        val f = file
        try { recorder?.stop() } catch (_: Throwable) {}
        release()
        try { f?.delete() } catch (_: Throwable) {}
    }

    private fun release(keepFile: Boolean = false) {
        try { recorder?.release() } catch (_: Throwable) {}
        recorder = null
        if (!keepFile) file = null
    }
}

object AudioUploader {
    /** Uploads a recorded voice file and returns its public address. The file is deleted afterwards. */
    suspend fun upload(repository: SalogRepository, file: File, onStatus: (String) -> Unit = {}): String {
        try {
            val (uploadUrl, publicUrl) = VideoUploader.requestUploadUrl(repository, "audio/mp4", file.length(), "/api/audio/upload-url")
            VideoUploader.putFile(uploadUrl, file, "audio/mp4") { pct -> onStatus("Sending voice… $pct%") }
            VideoUploader.confirmUpload(repository, publicUrl)
            return publicUrl
        } finally {
            try { file.delete() } catch (_: Throwable) {}
        }
    }
}

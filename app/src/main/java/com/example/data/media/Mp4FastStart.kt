package com.example.data.media

import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer

/**
 * Makes an MP4 start playing at once from the web ("faststart").
 * Phones usually write the index of the video (the "moov" box) at the END of the file, so a player has to download almost
 * everything before the first frame. This moves the index to the front and fixes the position numbers inside it.
 * Any problem at all returns the original file untouched.
 */
object Mp4FastStart {
    private class Box(val type: String, val start: Long, val size: Long)

    /** Returns [input] itself when nothing had to change, or a new file (the caller deletes [input] if it wants). */
    fun optimize(input: File, outDir: File): File {
        return try {
            run(input, outDir) ?: input
        } catch (_: Throwable) {
            input
        }
    }

    private fun run(input: File, outDir: File): File? {
        RandomAccessFile(input, "r").use { raf ->
            val len = raf.length()
            val boxes = ArrayList<Box>()
            var pos = 0L
            while (pos + 8 <= len) {
                raf.seek(pos)
                val head = ByteArray(8); raf.readFully(head)
                var size = ByteBuffer.wrap(head, 0, 4).int.toLong() and 0xFFFFFFFFL
                val type = String(head, 4, 4, Charsets.ISO_8859_1)
                if (size == 1L) { size = raf.readLong() } else if (size == 0L) { size = len - pos }
                if (size < 8 || pos + size > len) return null
                boxes.add(Box(type, pos, size))
                pos += size
            }
            if (boxes.any { it.type == "moof" }) return null            // already a streaming (fragmented) file
            val moov = boxes.firstOrNull { it.type == "moov" } ?: return null
            val firstMdat = boxes.firstOrNull { it.type == "mdat" } ?: return null
            if (moov.start < firstMdat.start) return null                // index is already in front
            if (moov.size > 64L * 1024 * 1024) return null

            // Read and patch the index: every chunk position moves forward by the size of the index
            val moovBytes = ByteArray(moov.size.toInt())
            raf.seek(moov.start); raf.readFully(moovBytes)
            val buf = ByteBuffer.wrap(moovBytes)
            patch(buf, 8, moovBytes.size, moov.size)

            val out = File(outDir, "faststart_${System.currentTimeMillis()}.mp4")
            try {
                out.outputStream().buffered(256 * 1024).use { os ->
                    fun copy(from: Long, to: Long) {
                        raf.seek(from)
                        var left = to - from
                        val tmp = ByteArray(256 * 1024)
                        while (left > 0) {
                            val n = raf.read(tmp, 0, minOf(tmp.size.toLong(), left).toInt())
                            if (n < 0) throw java.io.IOException("short file")
                            os.write(tmp, 0, n); left -= n
                        }
                    }
                    copy(0, firstMdat.start)              // ftyp (and anything before the media)
                    os.write(moovBytes)                    // the index
                    for (b in boxes) {                     // everything else except the old index
                        if (b.start < firstMdat.start || b === moov) continue
                        copy(b.start, b.start + b.size)
                    }
                }
            } catch (e: Throwable) {
                out.delete(); throw e
            }
            return if (out.length() == input.length()) out else { out.delete(); null }
        }
    }

    /** Walks the boxes between [from] and [to] and adds [shift] to every stco / co64 entry. */
    private fun patch(buf: ByteBuffer, from: Int, to: Int, shift: Long) {
        var p = from
        while (p + 8 <= to) {
            val size = buf.getInt(p).toLong() and 0xFFFFFFFFL
            if (size < 8 || p + size > to) return
            val type = String(ByteArray(4) { buf.get(p + 4 + it) }, Charsets.ISO_8859_1)
            val end = (p + size).toInt()
            when (type) {
                "trak", "mdia", "minf", "stbl" -> patch(buf, p + 8, end, shift)
                "stco" -> {
                    val n = buf.getInt(p + 12)
                    var q = p + 16
                    repeat(n) { buf.putInt(q, (buf.getInt(q).toLong() + shift).toInt()); q += 4 }
                }
                "co64" -> {
                    val n = buf.getInt(p + 12)
                    var q = p + 16
                    repeat(n) { buf.putLong(q, buf.getLong(q) + shift); q += 8 }
                }
            }
            p = end
        }
    }
}

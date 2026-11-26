package com.example.data.payment

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicInteger

/**
 * The one decision the fee screens' waiting depends on: did the server ANSWER? FeeConfig.fetchAnswer
 * makes one real HTTP request and returns the answer, or null when there was none. A screen asks
 * again only after null (FeeAnswer.askUntilAnswered, FeeAnswerWaitTest) - so "the fee is not set"
 * must come back as an answer, and a failure must not.
 *
 * The requests here are real ones, over a real socket, to a very small web server this test starts
 * on this machine (127.0.0.1) and closes again; Salog's own server is not contacted. Runs under
 * Robolectric only because org.json - which reads the answer on a phone - is part of Android.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34]) // same reason as the other Robolectric tests here: SDK 35's jar hangs fetching in CI
class FeeConfigFetchTest {

    /** Answers every request with [status] and [body], after [delayMs]. One request at a time. */
    private class TinyServer : AutoCloseable {
        private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        @Volatile var status = 200
        @Volatile var body = "{}"
        @Volatile var delayMs = 0L
        val requests = AtomicInteger(0)
        val url get() = "http://127.0.0.1:${socket.localPort}/api/config"

        init {
            Thread {
                while (!socket.isClosed) {
                    try {
                        socket.accept().use { client ->
                            val reader = client.getInputStream().bufferedReader()
                            while (true) { val line = reader.readLine() ?: break; if (line.isEmpty()) break }   // the request, to the end of its headers
                            requests.incrementAndGet()
                            if (delayMs > 0) Thread.sleep(delayMs)
                            val bytes = body.toByteArray()
                            val out = client.getOutputStream()
                            out.write("HTTP/1.1 $status Reply\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                            out.write(bytes)
                            out.flush()
                        }
                    } catch (_: Exception) {
                        // the app gave up waiting, or the server is being closed
                    }
                }
            }.apply { isDaemon = true }.start()
        }

        override fun close() = socket.close()
    }

    private val server = TinyServer()

    @After
    fun closeServer() = server.close()

    // what the server's real /api/config route sent (cut down to the fee fields) - see FeeConfigAnswerTest
    private val everyFeeSaved = """{"feesSet":true,"escrowPercent":2.5,"escrowFlatNgn":50,"minPayoutNgn":100,"payoutFeeSmallNgn":10,"payoutFeeMediumNgn":25,"payoutFeeLargeNgn":50}"""
    private val percentNotSet = """{"feesSet":false,"escrowPercent":null,"escrowFlatNgn":50,"minPayoutNgn":100,"payoutFeeSmallNgn":10,"payoutFeeMediumNgn":25,"payoutFeeLargeNgn":50}"""

    @Test
    fun `the server answers with every fee - that is an answer`() {
        server.body = everyFeeSaved
        val answer = FeeConfig.fetchAnswer(server.url)
        assertNotNull(answer)
        assertEquals(2.5, FeeAnswer.read(answer!!, "escrowPercent"), 1e-9)
        assertEquals(1, server.requests.get())
    }

    @Test
    fun `the server answers that a fee is not set - that is an answer too, and the fee in it is not a number`() {
        server.body = percentNotSet
        val answer = FeeConfig.fetchAnswer(server.url)
        assertNotNull("null here would make the screen ask again and again", answer)
        assertTrue(FeeAnswer.read(answer!!, "escrowPercent").isNaN())
        assertEquals(50.0, FeeAnswer.read(answer, "escrowFlatNgn"), 1e-9)
        assertEquals(1, server.requests.get())
    }

    @Test
    fun `the server replies with an error - no answer`() {
        for (code in listOf(500, 502, 503, 404, 429)) {
            server.status = code; server.body = """{"error":"server_error","message":"server_error"}"""
            assertNull("HTTP $code", FeeConfig.fetchAnswer(server.url))
        }
        // an error status is no answer even when the body looks like the config
        server.status = 503; server.body = everyFeeSaved
        assertNull(FeeConfig.fetchAnswer(server.url))
        assertEquals("each was a real request that reached the server", 6, server.requests.get())
    }

    @Test
    fun `a reply that is not the config - a web page, or JSON that says nothing about fees - is no answer`() {
        for (reply in listOf("<html><body>Sign in to this Wi-Fi network</body></html>", "{}", """{"redirect":"http://10.0.0.1/login"}""", "")) {
            server.body = reply
            assertNull(reply, FeeConfig.fetchAnswer(server.url))
        }
        assertEquals(4, server.requests.get())
    }

    @Test
    fun `the server cannot be reached - no answer`() {
        val closedPort = ServerSocket(0).use { it.localPort }   // nothing is listening there any more
        assertNull(FeeConfig.fetchAnswer("http://127.0.0.1:$closedPort/api/config", connectTimeoutMs = 2000, readTimeoutMs = 2000))
        assertEquals(0, server.requests.get())
    }

    @Test
    fun `the server is too slow to answer - no answer`() {
        server.body = everyFeeSaved; server.delayMs = 1500
        assertNull(FeeConfig.fetchAnswer(server.url, connectTimeoutMs = 2000, readTimeoutMs = 300))
    }

    @Test
    fun `an address that is not one - no answer, and nothing is thrown`() {
        assertNull(FeeConfig.fetchAnswer("not a url"))
    }
}

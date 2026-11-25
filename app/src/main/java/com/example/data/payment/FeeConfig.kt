package com.example.data.payment

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.example.data.network.BackendConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Escrow fee and withdrawal minimum, set by the admin on the server (Admin page > Fees).
 * The server is the only authority for what is really charged; the app reads the same numbers
 * only so it can show the buyer the exact total.
 *
 * The app has NO fee of its own. What Salog charges - the Buyer Protection fee and the fee kept
 * from a withdrawal - is whatever the admin saved, and until the server has said what that is the
 * app does not know it: [escrowFeeKnown] / [payoutFeesKnown] are false and the screens that show
 * those fees wait (see [awaitEscrowFee], [awaitPayoutFees]) instead of showing a number. The 0.0
 * the fields start at is "nothing read yet", never a fee to display or to work a total out from.
 * (This file used to start the Buyer Protection fee at a percentage written here, and showed
 * totals worked out from it whenever the server had not answered yet.)
 */
object FeeConfig {
    /** True once the Buyer Protection fee (percentage and fixed part) has been read from the server. */
    var escrowFeeKnown by mutableStateOf(false)
        private set
    /** True once all three withdrawal fees have been read from the server. */
    var payoutFeesKnown by mutableStateOf(false)
        private set
    /**
     * True when the server HAS answered and its answer did not include the fee: the admin has not
     * set it. Different from "no answer yet" - there is nothing to wait a few seconds for, the
     * server is refusing checkouts / withdrawals until the admin sets it, and the screens say so
     * ([escrowWaitText], [payoutWaitText]) instead of looking as if they were still loading.
     */
    var escrowFeeNotSet by mutableStateOf(false)
        private set
    var payoutFeesNotSet by mutableStateOf(false)
        private set

    /** What a checkout screen shows in place of the fee and the total while the fee is not known. */
    fun escrowWaitText(): String = if (escrowFeeNotSet) "Not available right now" else "Getting the price..."

    /** What the withdraw dialog shows in place of the transfer fee while it is not known. */
    fun payoutWaitText(): String =
        if (payoutFeesNotSet) "Withdrawals are not available right now. Please try again a little later." else "Getting the transfer fee..."

    var escrowPercent by mutableStateOf(0.0)
        private set
    var escrowFlatNgn by mutableStateOf(0.0)
        private set
    var minPayoutNgn by mutableStateOf(100.0)
        private set

    var minOrderNgn by mutableStateOf(0.0)
        private set
    var payoutFeeSmallNgn by mutableStateOf(0.0)
        private set
    var payoutFeeMediumNgn by mutableStateOf(0.0)
        private set
    var payoutFeeLargeNgn by mutableStateOf(0.0)
        private set

    /** Transfer fee kept from a withdrawal of this size (same tiers as the server). */
    fun payoutFee(amountNgn: Double): Double =
        if (amountNgn <= 5000.0) payoutFeeSmallNgn else if (amountNgn <= 50000.0) payoutFeeMediumNgn else payoutFeeLargeNgn
    var maxOrderNgn by mutableStateOf(50_000_000.0)
        private set

    /** Video upload limits, set by the admin (Admin page > Fees). */
    var videoEnabled by mutableStateOf(true)
        private set
    var videoMaxMb by mutableStateOf(40)
        private set
    var videoMaxSeconds by mutableStateOf(60)
        private set
    var videoQualityKbps by mutableStateOf(1800)
        private set
    var videoMaxHeight by mutableStateOf(540)
        private set
    var disputePollSec by mutableStateOf(10)
        private set
    var supportPollSec by mutableStateOf(30)
        private set

    /** Message if this product total is outside what Salog accepts, otherwise null. */
    fun orderLimitMessage(subtotalNgn: Double): String? = when {
        subtotalNgn < minOrderNgn -> "Minimum order is ₦${java.math.BigDecimal(minOrderNgn).stripTrailingZeros().toPlainString()}. Please add more items or increase the quantity."
        subtotalNgn > maxOrderNgn -> "Maximum order is ₦${java.math.BigDecimal(maxOrderNgn).stripTrailingZeros().toPlainString()}."
        else -> null
    }

    @Volatile private var lastLoad = 0L

    /** Same formula as the server: percent of the subtotal (rounded to kobo) + fixed amount. */
    fun escrowFee(subtotalNgn: Double): Double =
        Math.round(subtotalNgn * escrowPercent) / 100.0 + escrowFlatNgn

    /** Text for the receipt, e.g. "2%" or "2% + ₦100": always the CURRENT numbers. */
    fun label(): String {
        val pct = java.math.BigDecimal(escrowPercent).setScale(2, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
        return if (escrowFlatNgn > 0.0) {
            val flat = java.math.BigDecimal(escrowFlatNgn).setScale(2, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
            "$pct% + ₦$flat"
        } else "$pct%"
    }

    /**
     * Returns once the Buyer Protection fee is known, asking the server again for as long as it
     * takes (it may be asleep, or the phone offline): after 3 seconds, then 6, 12 ... up to once a
     * minute. Call it from a LaunchedEffect - leaving the screen cancels it.
     */
    suspend fun awaitEscrowFee() = awaitKnown { escrowFeeKnown }

    /** The same, for the fees kept from a withdrawal. */
    suspend fun awaitPayoutFees() = awaitKnown { payoutFeesKnown }

    private suspend fun awaitKnown(known: () -> Boolean) {
        refresh(force = !known())   // not known yet: ask now, even if something else asked a moment ago
        var waitMs = 3000L
        while (!known()) {
            kotlinx.coroutines.delay(waitMs)
            waitMs = FeeAnswer.nextWaitMs(waitMs)
            refresh(force = true)
        }
    }

    suspend fun refresh(force: Boolean = false) {
        if (!force && System.currentTimeMillis() - lastLoad < 30_000L) return
        withContext(Dispatchers.IO) {
            try {
                val conn = (URL(BackendConfig.BASE_URL + "/api/config").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 20000
                    readTimeout = 30000
                }
                if (conn.responseCode in 200..299) {
                    applyAnswer(JSONObject(conn.inputStream.bufferedReader().use { it.readText() }))
                    lastLoad = System.currentTimeMillis()
                }
                conn.disconnect()
            } catch (_: Throwable) {
                // offline / server asleep: keep the last known values
            }
        }
    }

    /**
     * Takes in what the server's /api/config said. Everything refresh() does apart from the network
     * call is here, so that it can be tested with the server's real answers (FeeConfigAnswerTest).
     */
    internal fun applyAnswer(j: JSONObject) {
        // A fee the admin has not set is sent as null: it is then not known, the last number is
        // not shown in its place, and the screens wait - see FeeAnswer and the class comment.
        val p = FeeAnswer.read(j, "escrowPercent")
        val f = FeeAnswer.read(j, "escrowFlatNgn")
        val percentTold = FeeAnswer.usable(p, 10.0)
        val flatTold = FeeAnswer.usable(f, 5000.0)
        if (percentTold) escrowPercent = p
        if (flatTold) escrowFlatNgn = f
        escrowFeeKnown = percentTold && flatTold
        escrowFeeNotSet = !(percentTold && flatTold)
        var payoutFeesTold = true
        for ((k, set) in listOf<Pair<String, (Double) -> Unit>>(
            "payoutFeeSmallNgn" to { v -> payoutFeeSmallNgn = v },
            "payoutFeeMediumNgn" to { v -> payoutFeeMediumNgn = v },
            "payoutFeeLargeNgn" to { v -> payoutFeeLargeNgn = v }
        )) { val v = FeeAnswer.read(j, k); if (FeeAnswer.usable(v, 500.0)) set(v) else payoutFeesTold = false }
        payoutFeesKnown = payoutFeesTold
        payoutFeesNotSet = !payoutFeesTold
        val m = j.optDouble("minPayoutNgn", Double.NaN)
        if (!m.isNaN() && m >= 100.0) minPayoutNgn = m
        val mo = j.optDouble("minOrderNgn", Double.NaN)
        val xo = j.optDouble("maxOrderNgn", Double.NaN)
        if (!mo.isNaN() && mo in 0.0..1_000_000.0) minOrderNgn = mo
        if (!xo.isNaN() && xo in 1000.0..50_000_000.0) maxOrderNgn = xo
        if (j.has("videoEnabled")) videoEnabled = j.optBoolean("videoEnabled", true)
        val vm = j.optInt("videoMaxMb", -1)
        val vs = j.optInt("videoMaxSeconds", -1)
        if (vm in 5..200) videoMaxMb = vm
        if (vs in 10..600) videoMaxSeconds = vs
        val vq = j.optInt("videoQualityKbps", -1)
        val vh = j.optInt("videoMaxHeight", -1)
        if (vq in 500..6000) videoQualityKbps = vq
        if (vh in 360..1080) videoMaxHeight = vh
        val dp = j.optInt("disputePollSec", -1)
        val sp = j.optInt("supportPollSec", -1)
        if (dp in 3..60) disputePollSec = dp
        if (sp in 10..120) supportPollSec = sp
    }
}

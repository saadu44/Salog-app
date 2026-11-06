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
 * only so it can show the buyer the exact total. If the server cannot be reached, the last known
 * (or default) values are used and the server price check at checkout still protects the buyer.
 */
object FeeConfig {
    var escrowPercent by mutableStateOf(1.5)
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

    /** Text for the receipt, e.g. "1.5%" or "2% + ₦100": always the CURRENT numbers. */
    fun label(): String {
        val pct = java.math.BigDecimal(escrowPercent).setScale(2, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
        return if (escrowFlatNgn > 0.0) {
            val flat = java.math.BigDecimal(escrowFlatNgn).setScale(2, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
            "$pct% + ₦$flat"
        } else "$pct%"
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
                    val j = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                    val p = j.optDouble("escrowPercent", Double.NaN)
                    val f = j.optDouble("escrowFlatNgn", Double.NaN)
                    val m = j.optDouble("minPayoutNgn", Double.NaN)
                    if (!p.isNaN() && p in 0.0..10.0) escrowPercent = p
                    if (!f.isNaN() && f in 0.0..5000.0) escrowFlatNgn = f
                    if (!m.isNaN() && m >= 100.0) minPayoutNgn = m
                    for ((k, set) in listOf<Pair<String, (Double) -> Unit>>(
                        "payoutFeeSmallNgn" to { v -> payoutFeeSmallNgn = v },
                        "payoutFeeMediumNgn" to { v -> payoutFeeMediumNgn = v },
                        "payoutFeeLargeNgn" to { v -> payoutFeeLargeNgn = v }
                    )) { val v = j.optDouble(k, Double.NaN); if (!v.isNaN() && v in 0.0..500.0) set(v) }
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
                    lastLoad = System.currentTimeMillis()
                }
                conn.disconnect()
            } catch (_: Throwable) {
                // offline / server asleep: keep the last known values
            }
        }
    }
}

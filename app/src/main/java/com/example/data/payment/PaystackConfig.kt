package com.example.data.payment

import java.util.UUID

object PaystackConfig {
    const val LIVE_PUBLIC_KEY = "pk_live_cfaa7f4b891f6f9846fe697fd4567f1ce3fa1e88"
    const val ESCROW_FEE_PERCENTAGE = 0.015 // legacy default only; the live fee comes from FeeConfig (admin page)

    const val TEST_PUBLIC_KEY = "pk_test_fa93482e4a851d177c8d1fd8f47b549c2aa65d5d"

    // Local fallback only, used until the server's /api/config value arrives (see
    // SalogRepository.warmUpBackend). The admin panel (Settings -> Paystack keys) is now the real
    // switch between test and live mode - no app update needed to change it.
    @Volatile
    var publicKey: String = TEST_PUBLIC_KEY
        private set

    /** Accepts a public key fetched from the server if it looks like a real Paystack key. Returns true if applied. */
    fun applyRemote(key: String): Boolean {
        val k = key.trim()
        if (!k.startsWith("pk_test_") && !k.startsWith("pk_live_")) return false
        publicKey = k
        return true
    }

    fun isTestMode(): Boolean {
        return publicKey.startsWith("pk_test_")
    }

    fun generateTransactionReference(): String {
        val timestamp = System.currentTimeMillis()
        val randomSuffix = UUID.randomUUID().toString().replace("-", "").take(6).uppercase()
        return "SAL-NGN-$timestamp-$randomSuffix"
    }
}

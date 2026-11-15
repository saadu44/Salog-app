package com.example.data.network

/**
 * The ONE place that holds the address of the Salog escrow server (Render).
 * This now points at salogapp.com's own api subdomain rather than the raw
 * onrender.com address, so the backend can move hosts in the future without
 * requiring a new app release - only the DNS record for api.salogapp.com
 * would need to change. The underlying Render service is still reachable at
 * https://salog-appn.onrender.com if this custom domain ever needs checking.
 */
object BackendConfig {
    const val BASE_URL: String = "https://api.salogapp.com"
}

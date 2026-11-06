package com.example.data.network

/**
 * The ONE place that holds the address of the Salog escrow server (Render).
 * Before the release build, open https://dashboard.render.com and make sure this is
 * exactly the URL of your escrow service (the one that runs functions/index.js).
 */
object BackendConfig {
    const val BASE_URL: String = "https://salog-appn.onrender.com"
}

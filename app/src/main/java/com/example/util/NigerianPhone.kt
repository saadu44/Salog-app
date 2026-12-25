package com.example.util

/**
 * A Nigerian mobile number as GIGL deliveries and Salog keep it ("08031234567"), checked by Google's libphonenumber -
 * the same check as at sign-up (25 Dec 2026). Null when what was written is not one. Deliveries are within Nigeria,
 * so these fields take a Nigerian number only.
 */
fun nigerianMobile(raw: String): String? {
    val e164 = com.salog.store.Phones.full(raw, "NG")
    return if (e164.startsWith("+234") && e164.length == 14) "0" + e164.drop(4) else null
}

package com.example.util

import com.example.data.model.Product
import org.json.JSONObject

/**
 * Delivery price per state, chosen by the seller.
 * Stored on the product as a small JSON object: {"Kano":1500,"Lagos":4000,"*":6000}
 * "*" means "all other states". An empty value means the old behaviour: one fee for everywhere.
 * The server re-reads the same value and prices the order itself, so the app can never cheat on it.
 */
object DeliveryZones {
    const val OTHER_STATES = "*"

    val STATES = listOf(
        "Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue", "Borno",
        "Cross River", "Delta", "Ebonyi", "Edo", "Ekiti", "Enugu", "Gombe", "Imo", "Jigawa",
        "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa", "Niger",
        "Ogun", "Ondo", "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba", "Yobe",
        "Zamfara", "Abuja (FCT)"
    )

    /** Parses the stored JSON; returns an empty map when nothing (valid) is set. Keeps the seller's order. */
    fun parse(json: String): LinkedHashMap<String, Double> {
        val out = LinkedHashMap<String, Double>()
        if (json.isBlank()) return out
        try {
            val obj = JSONObject(json)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (k != OTHER_STATES && k !in STATES) continue
                val v = obj.optDouble(k, Double.NaN)
                if (v.isFinite() && v >= 0.0) out[k] = v
            }
        } catch (_: Exception) {
        }
        return out
    }

    fun toJson(zones: Map<String, Double>): String {
        if (zones.isEmpty()) return ""
        val obj = JSONObject()
        zones.forEach { (k, v) -> obj.put(k, v) }
        return obj.toString()
    }

    fun hasZones(product: Product): Boolean = parse(product.deliveryZonesJson).isNotEmpty()

    /**
     * Fee for sending [product] to [state]. Returns null when the seller does not deliver there.
     * Products without zones (older listings) use their single fee for every state.
     */
    fun feeFor(product: Product, state: String?): Double? {
        val zones = parse(product.deliveryZonesJson)
        if (zones.isEmpty()) return product.deliveryFeeNgn
        val s = state?.trim().orEmpty()
        return zones[s] ?: zones[OTHER_STATES]
    }

    /** The lowest fee a buyer could pay (used for "from ₦X" labels). */
    fun minFee(zones: Map<String, Double>): Double = zones.values.minOrNull() ?: 0.0
}

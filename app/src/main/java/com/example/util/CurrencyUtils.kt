package com.example.util

import java.text.NumberFormat
import java.util.Locale

object CurrencyUtils {
    private val locale = Locale("en", "NG")

    fun formatNgn(amount: Double, includeDecimals: Boolean = false): String {
        val formatter = NumberFormat.getNumberInstance(locale)
        if (includeDecimals || amount % 1.0 != 0.0) {
            formatter.minimumFractionDigits = 2
            formatter.maximumFractionDigits = 2
        } else {
            formatter.minimumFractionDigits = 0
            formatter.maximumFractionDigits = 0
        }
        return "₦${formatter.format(amount)}"
    }

    fun toKobo(amountNgn: Double): Long {
        return kotlin.math.round(amountNgn * 100.0).toLong()
    }

    fun koboToNgn(kobo: Long): Double {
        return kobo / 100.0
    }

    fun formatKoboToNgn(kobo: Long): String {
        return formatNgn(koboToNgn(kobo))
    }
}

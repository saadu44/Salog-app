package com.example.data.local

import androidx.room.TypeConverter
import org.json.JSONArray

/**
 * Room TypeConverter for List<String> properties such as post tags.
 */
class Converters {
    @TypeConverter
    fun fromStringList(list: List<String>?): String {
        if (list.isNullOrEmpty()) return ""
        val jsonArray = JSONArray()
        list.forEach { jsonArray.put(it) }
        return jsonArray.toString()
    }

    @TypeConverter
    fun toStringList(data: String?): List<String> {
        if (data.isNullOrBlank()) return emptyList()
        return try {
            val jsonArray = JSONArray(data)
            val list = mutableListOf<String>()
            for (i in 0 until jsonArray.length()) {
                val item = jsonArray.optString(i)
                if (item.isNotBlank()) {
                    list.add(item)
                }
            }
            list
        } catch (_: Exception) {
            // Fallback for simple comma-separated tags
            data.split(",")
                .map { it.trim() }
                .filter { it.isNotEmpty() }
        }
    }
}

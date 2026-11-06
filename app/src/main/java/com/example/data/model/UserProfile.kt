package com.example.data.model

/**
 * Data class representing a registered Salog user's profile in Cloud Firestore.
 * Stored in the "users" collection with documentId = userId (Firebase Auth UID).
 */
data class UserProfile(
    val userId: String = "",
    val fullName: String = "",
    val username: String = "",
    val email: String = "",
    val profilePicUrl: String = "",
    val role: String = "user", // "user", "admin"
    val createdAt: Long = System.currentTimeMillis(),
    val coverUrl: String = "",
    val bio: String = ""
) {
    val isAdmin: Boolean get() = role.equals("admin", ignoreCase = true)

    fun toMap(): Map<String, Any> = mapOf(
        "userId" to userId,
        "fullName" to fullName,
        "username" to username,
        "email" to email,
        "profilePicUrl" to profilePicUrl,
        "role" to role,
        "createdAt" to createdAt
    )

    companion object {
        fun fromMap(map: Map<String, Any?>): UserProfile {
            return UserProfile(
                userId = map["userId"] as? String ?: "",
                fullName = map["fullName"] as? String ?: "",
                username = map["username"] as? String ?: "",
                email = map["email"] as? String ?: "",
                profilePicUrl = map["profilePicUrl"] as? String ?: "",
                role = map["role"] as? String ?: "user",
                createdAt = (map["createdAt"] as? Number)?.toLong() ?: System.currentTimeMillis()
            )
        }
    }
}

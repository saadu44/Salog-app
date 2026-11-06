package com.example.util

/** Turns a technical error into words a person understands. Technical text (Firebase, Java, network) is never shown. */
fun friendlyError(e: Throwable?, fallback: String = "Something went wrong. Please try again."): String {
    var t: Throwable? = e
    while (t != null) {
        val n = t.javaClass.simpleName
        if (n.contains("UnknownHost") || n.contains("Timeout") || n.contains("ConnectException") || n.contains("SocketException") || n.contains("SSL")) {
            return "Please check your internet and try again."
        }
        t = t.cause
    }
    val m = e?.message?.trim().orEmpty()
    if (m.isEmpty()) return fallback
    if (m.contains("PERMISSION_DENIED", true) || m.contains("permission", true) && m.contains("denied", true)) return "You are not allowed to do this."
    if (m.contains("UNAVAILABLE", true) || m.contains("offline", true) || m.contains("network", true)) return "Please check your internet and try again."
    val technical = Regex("(Exception|Firebase|Firestore|java\\.|kotlin\\.|android\\.|androidx\\.|com\\.google|null object|NullPointer|index out of|\\bat \\w+\\.)", RegexOption.IGNORE_CASE)
    return if (technical.containsMatchIn(m) || m.length > 140) fallback else m
}

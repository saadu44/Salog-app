package com.example.data.model

data class DisputeMessage(val id: String, val role: String, val text: String, val urls: List<String>, val at: Long)

data class DisputeThread(
    val status: String,
    val reason: String,
    val evidenceUrls: List<String>,
    val resolutionNote: String,
    val messages: List<DisputeMessage>
) {
    val isOpen get() = status == "OPEN"
    val releasedToSeller get() = status == "RESOLVED_RELEASED"
}

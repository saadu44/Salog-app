package com.example.data.model

data class SupportTicket(
    val id: String,
    val topic: String,
    val status: String,
    val lastMessageText: String,
    val lastMessageAt: Long,
    val lastMessageRole: String,
    val createdAt: Long
) {
    val isOpen get() = status == "OPEN"
    val answered get() = lastMessageRole == "ADMIN"
}

data class SupportThread(val ticket: SupportTicket, val messages: List<DisputeMessage>)

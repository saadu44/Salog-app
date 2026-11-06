package com.example.data.payment

enum class PaymentChannel(val code: String, val displayName: String) {
    CARD("card", "Debit / Credit Card"),
    BANK_TRANSFER("bank_transfer", "Pay with Bank Transfer")
}

data class PaystackPaymentRequest(
    val reference: String,
    val amountKobo: Long,
    val amountNgn: Double,
    val email: String,
    val buyerName: String = "",
    val buyerPhone: String = "",
    val channel: PaymentChannel = PaymentChannel.CARD,
    val orderDescription: String = "Salog Buyer Protection Secured Order",
    val orderId: String = ""
)

data class PaystackPaymentResult(
    val isSuccess: Boolean,
    val reference: String,
    val transactionId: String? = null,
    val message: String = "",
    val channel: String = "card"
)

package com.example.data.payment

import com.example.util.CurrencyUtils
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

class PaystackEscrowManager {

    companion object {
        const val ESCROW_VAULT_ACCOUNT = "PAYSTACK_ESCROW_VAULT_NGN"
        const val ESCROW_FEE_PERCENTAGE = 0.015
        private const val BACKEND_URL = com.example.data.network.BackendConfig.BASE_URL + "/verifyPaystackEscrowPayment"
    }

    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    fun createPaymentRequest(
        amountNgn: Double,
        email: String,
        buyerName: String = "",
        buyerPhone: String = "",
        channel: PaymentChannel = PaymentChannel.CARD,
        orderDescription: String = "Salog Buyer Protection Order",
        orderId: String = ""
    ): PaystackPaymentRequest {
        val reference = "REF-${System.currentTimeMillis()}-${UUID.randomUUID().toString().take(6).uppercase()}"
        val amountKobo = CurrencyUtils.toKobo(amountNgn)
        return PaystackPaymentRequest(
            reference = reference,
            amountKobo = amountKobo,
            amountNgn = amountNgn,
            email = email,
            buyerName = buyerName,
            buyerPhone = buyerPhone,
            channel = channel,
            orderDescription = orderDescription,
            orderId = orderId
        )
    }

    suspend fun verifyPayment(
        request: PaystackPaymentRequest,
        onProgressUpdate: (String) -> Unit = {}
    ): PaystackPaymentResult = withContext(Dispatchers.IO) {
        onProgressUpdate("Connecting to Salog Secure Gateway...")

        try {
            val amountKobo = CurrencyUtils.toKobo(request.amountNgn)
            val jsonPayload = JSONObject().apply {
                put("reference", request.reference)
                put("orderId", request.orderId.ifBlank { request.reference })
                put("expectedAmountNgn", request.amountNgn)
                put("amountKobo", amountKobo)
            }

            val body = jsonPayload.toString().toRequestBody("application/json; charset=utf-8".toMediaType())
            val httpRequest = Request.Builder()
                .url(BACKEND_URL)
                .post(body)
                .build()

            onProgressUpdate("Verifying your payment...")
            val response = httpClient.newCall(httpRequest).execute()
            val responseString = response.body?.string().orEmpty()

            if (response.isSuccessful) {
                val resJson = JSONObject(responseString)
                val isVerified = resJson.optBoolean("success", false) &&
                                 resJson.optString("status", "").equals("success", ignoreCase = true)

                if (isVerified) {
                    val msg = resJson.optString("message", "Payment approved. Funds secured in Buyer Protection.")
                    PaystackPaymentResult(
                        isSuccess = true,
                        reference = request.reference,
                        transactionId = resJson.optString("transactionId", "pstk_${System.currentTimeMillis()}"),
                        message = msg,
                        channel = request.channel.code
                    )
                } else {
                    val err = resJson.optString("message", "Transaction verification failed on server.")
                    PaystackPaymentResult(
                        isSuccess = false,
                        reference = request.reference,
                        transactionId = null,
                        message = err,
                        channel = request.channel.code
                    )
                }
            } else {
                val errJson = try { JSONObject(responseString) } catch (e: Exception) { null }
                val errorMsg = errJson?.optString("error") 
                    ?: errJson?.optString("message") 
                    ?: "Server returned error: ${response.code}"

                PaystackPaymentResult(
                    isSuccess = false,
                    reference = request.reference,
                    transactionId = null,
                    message = errorMsg,
                    channel = request.channel.code
                )
            }
        } catch (e: Exception) {
            PaystackPaymentResult(
                isSuccess = false,
                reference = request.reference,
                transactionId = null,
                message = e.localizedMessage ?: "Failed to connect to backend",
                channel = request.channel.code
            )
        }
    }
}

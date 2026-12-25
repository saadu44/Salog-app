package com.example.ui.marketplace

import com.example.util.tr
import kotlinx.coroutines.flow.firstOrNull
import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.data.model.DeliveryAddress
import com.example.data.model.GiglStation
import com.example.data.model.Order
import com.example.data.model.Product
import com.example.data.model.hasVariants
import com.example.data.payment.PaystackConfig
import com.example.data.repository.SalogRepository
import com.example.ui.theme.*
import com.example.util.CurrencyUtils
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlin.math.abs

val PaystackBrandGreen = Color(0xFF0AA564)
val PaystackDarkBg = Color(0xFF081424)

/** Only these hosts may be loaded in the checkout WebView (exact host or a subdomain of paystack). */
private fun isAllowedCheckoutUri(uri: Uri): Boolean {
    if (uri.scheme != "https") return false
    val host = uri.host?.lowercase() ?: return false
    return host == "paystack.co" || host.endsWith(".paystack.co") ||
        host == "paystack.com" || host.endsWith(".paystack.com")
}

/**
 * JavaScript bridge for Paystack WebView interaction.
 */
class PaystackBridge(
    private val webView: WebView,
    private val onPaid: (String) -> Unit,
    private val onClosed: () -> Unit,
    private val onFailed: (String) -> Unit
) {
    @JavascriptInterface
    fun onSuccess(reference: String?) {
        val ref = reference?.trim().orEmpty()
        webView.post { onPaid(ref) }
    }

    @JavascriptInterface
    fun onClose() {
        webView.post { onClosed() }
    }

    @JavascriptInterface
    fun onError(error: String?) {
        val msg = error.orEmpty().take(200)
        webView.post { onFailed(msg) }
    }
}

/**
 * Official Paystack Inline Checkout Modal.
 * Loads Paystack Inline JS securely inside an isolated WebView.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun PaystackInlineCheckoutModal(
    product: Product,
    quantity: Int,
    variant: String = "", // which Size/Color/etc combination, e.g. "Size: M, Color: Blue"; blank for a plain product
    deliveryAddress: DeliveryAddress,
    unitPriceNgn: Double = product.priceNgn,
    subtotalNgn: Double,
    deliveryFeeNgn: Double,
    escrowFeeNgn: Double,
    totalNgn: Double,
    // Only set when product.shipViaGigLogistics is true: the buyer's own chosen GIG Logistics
    // delivery branch, picked in CheckoutSheet before this modal ever opens. Sent to the server so
    // it can be stored on the order alongside deliveryAddress - never used to compute a price here.
    buyerGiglStation: GiglStation? = null,
    buyerGiglStateName: String = "",
    // "" (default) = today's only mode, a branch (buyerGiglStation above); "HOME" = deliver to
    // deliveryAddress instead - that field is already sent below regardless, so nothing else here
    // changes shape.
    buyerGiglPickupMode: String = "",
    repository: SalogRepository,
    backendBaseUrl: String = com.example.data.network.BackendConfig.BASE_URL,
    verifyPayment: (suspend (reference: String, expectedAmountKobo: Long) -> Boolean)? = null,
    onDismiss: () -> Unit,
    onSuccess: (Order) -> Unit
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()
    val currentUser by repository.currentUser.collectAsState(initial = null)

    var isInitializingServerOrder by remember { mutableStateOf(true) }
    // Saved across rotation / process death so we never create a second checkout
    // (and never lose the reference) after the user has already paid.
    var serverAccessCode by rememberSaveable { mutableStateOf<String?>(null) }
    var serverReference by rememberSaveable { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableIntStateOf(0) }
    var isVerifyingPayment by remember { mutableStateOf(false) }
    var verificationStepText by remember { mutableStateOf("Connecting to secure payment...") }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    var paidReference by rememberSaveable { mutableStateOf<String?>(null) }
    // True only when the server confirms the payment was REFUNDED instead of turned into an order (item
    // sold out, price already used, etc.) - that reference will NEVER get an order, so "Retry" must start
    // a fresh checkout instead of re-polling a dead one forever.
    var checkoutDead by remember { mutableStateOf(false) }

    val buyerEmail = remember(currentUser) {
        currentUser?.email?.takeIf { it.isNotBlank() }
            ?: try {
                FirebaseAuth.getInstance().currentUser?.email?.takeIf { it.isNotBlank() }
            } catch (_: Throwable) {
                null
            }
            ?: ""   // never invent an email; the server picks the Paystack email
    }

    val amountKobo = remember(totalNgn) { CurrencyUtils.toKobo(totalNgn) }
    // Mutable (not a plain val): refreshed from the server below, right before checkout becomes
    // interactive, so it is never left showing a key from an earlier app launch. One place to switch
    // between test and live.
    var publicKey by remember { mutableStateOf(com.example.data.payment.PaystackConfig.publicKey) }

    val amountsConsistent = remember(product, quantity, unitPriceNgn, subtotalNgn, deliveryFeeNgn, escrowFeeNgn, totalNgn) {
        val expectedSubtotal = unitPriceNgn * quantity
        val expectedEscrow = com.example.data.payment.FeeConfig.escrowFee(expectedSubtotal)
        // A GIGL listing's delivery fee is a live price CheckoutSheet already fetched from the
        // server (see quoteGiglDelivery) - DeliveryZones has nothing to do with it and would flag
        // every real GIGL order as "inconsistent". Trust the already-quoted deliveryFeeNgn instead;
        // the server re-quotes and re-checks it for real at /api/orders/initialize regardless.
        val expectedDelivery = if (product.shipViaGigLogistics) deliveryFeeNgn
            else com.example.util.DeliveryZones.feeFor(product, deliveryAddress.state) ?: product.deliveryFeeNgn
        val expectedTotal = expectedSubtotal + expectedDelivery + expectedEscrow
        abs(expectedTotal - totalNgn) < 1.0 &&
            abs((subtotalNgn + deliveryFeeNgn + escrowFeeNgn) - totalNgn) < 1.0
    }

    val fatalError: String? = when {
        quantity <= 0 -> "Invalid quantity."
        amountKobo <= 0 -> "Invalid payment amount."
        com.example.data.payment.FeeConfig.orderLimitMessage(subtotalNgn) != null -> com.example.data.payment.FeeConfig.orderLimitMessage(subtotalNgn)
        !amountsConsistent -> "Price calculation mismatch. Please refresh checkout."
        product.hasVariants && variant.isBlank() -> "Please choose an option (e.g. size/color) first."
        else -> null
    }

    LaunchedEffect(product.id, quantity, variant, retryKey) {
        if (fatalError != null) {
            isInitializingServerOrder = false
            return@LaunchedEffect
        }
        // Already paid, or checkout already created: do NOT create a new one.
        if (paidReference != null || serverAccessCode != null) {
            isInitializingServerOrder = false
            return@LaunchedEffect
        }

        isInitializingServerOrder = true
        errorMessage = null
        verificationStepText = "Securing order with Salog Buyer Protection..."

        // Refresh the Paystack public key in parallel with creating the order below, so checkout always
        // opens with whatever key the admin panel currently has set - never a stale one from an earlier
        // app launch or from before the admin's last change - without adding extra wait time on top of
        // the order-creation call.
        val keyRefreshJob = launch {
            repository.refreshPaystackPublicKeyQuick()
            publicKey = com.example.data.payment.PaystackConfig.publicKey
        }

        try {
            val idToken = withTimeoutOrNull(12_000L) {
                FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
            }

            if (idToken.isNullOrBlank()) {
                errorMessage = "Authentication session expired. Please sign in again."
                isInitializingServerOrder = false
                return@LaunchedEffect
            }

            val payload = JSONObject().apply {
                put("productId", product.id)
                put("quantity", quantity)
                put("variant", variant)
                // The server stores these on the order so the seller knows where to ship.
                put("deliveryAddress", deliveryAddress.toFormattedString())
                put("deliveryState", deliveryAddress.state)
                put("buyerPhone", deliveryAddress.phone)
                if (buyerGiglStation != null) {
                    put("buyerGiglStationId", buyerGiglStation.id)
                    put("buyerGiglStationName", buyerGiglStation.name)
                    put("buyerGiglStateName", buyerGiglStateName)
                }
                if (buyerGiglPickupMode.isNotBlank()) put("buyerGiglPickupMode", buyerGiglPickupMode)
            }
            // Same call path as everything else: wakes a sleeping server, retries only when nothing could have been created.
            val init = repository.callRenderBackend("/api/orders/initialize", method = "POST", bodyJson = payload)
                .getOrElse { throw it }
            val result = Triple(init.getString("reference"), init.getString("accessCode"), init.optLong("totalKobo", -1L))

            // The SERVER price is the only price that is charged. If it differs from what
            // the user was shown (e.g. seller changed the price), stop and ask to refresh.
            if (result.third > 0 && abs(result.third - amountKobo.toLong()) > 100L) {
                errorMessage = "The price has changed to ${CurrencyUtils.formatNgn(result.third / 100.0)}. Please refresh checkout."
                isInitializingServerOrder = false
                // One thing that changes the total is the admin changing Salog's fee while the
                // checkout sheet was open. Read the fee again now, so that the total on the sheet
                // behind this dialog is the current one as soon as the buyer goes back to it.
                com.example.data.payment.FeeConfig.refresh(force = true)
                return@LaunchedEffect
            }

            serverReference = result.first
            serverAccessCode = result.second
            keyRefreshJob.join()
            isInitializingServerOrder = false
        } catch (e: Exception) {
            errorMessage = e.message ?: "Could not start checkout. Please check your internet connection and try again."
            isInitializingServerOrder = false
        }
    }

    fun verifyAndCompleteOrder(reference: String) {
        if (isVerifyingPayment) return

        // Trust only the reference created by OUR server. The value coming from the
        // WebView is just a fallback (e.g. after process death).
        val effectiveRef = serverReference?.takeIf { it.isNotBlank() } ?: reference.trim()
        if (effectiveRef.isBlank()) {
            errorMessage = "Missing payment reference. Please contact support."
            return
        }
        paidReference = effectiveRef

        isVerifyingPayment = true
        errorMessage = null
        verificationStepText = "Payment captured! Confirming your order with our server..."

        coroutineScope.launch {
            withContext(NonCancellable) {
                try {
                    if (verifyPayment != null) {
                        val verified = verifyPayment(effectiveRef, amountKobo.toLong())
                        if (!verified) {
                            errorMessage = "Payment received but payment verification is pending. Reference: $effectiveRef"
                            isVerifyingPayment = false
                            return@withContext
                        }
                    }

                    // The order exists ONLY after the Render webhook verified the payment and
                    // wrote it with the Admin SDK. Wait for it (up to ~65s - the Render server can be
                    // asleep on a spin-down plan and take 30-50s to wake and run the webhook, which is
                    // not a failure, just a cold start). Never fabricate it.
                    var matchedOrder: Order? = null
                    for (i in 0 until 60) {
                        if (i == 20) verificationStepText = "Still confirming - our server may be waking up, this can take under a minute..."
                        val exists = try {
                            withTimeoutOrNull(4000L) {
                                FirebaseFirestore.getInstance().collection("orders")
                                    .document(effectiveRef).get().await()
                            }?.exists() == true
                        } catch (_: FirebaseFirestoreException) {
                            // Before the webhook runs the doc does not exist, and the security
                            // rules answer PERMISSION_DENIED for a missing doc. Keep waiting.
                            false
                        }
                        if (exists) {
                            repository.syncOrdersFromFirestore()
                            matchedOrder = repository.getOrderById(effectiveRef).firstOrNull()
                            if (matchedOrder != null) break
                        }
                        delay(1000L)
                    }

                    if (matchedOrder == null) {
                        // Still nothing after ~65s - ask the server directly WHY instead of guessing. This
                        // call also makes the server check with Paystack itself and finish the job right now
                        // if the webhook just never arrived (e.g. it was lost while the server was asleep),
                        // so check for the order ONE more time afterwards before giving up on it.
                        val statusJson = repository.checkoutStatus(effectiveRef).getOrNull()
                        val st = statusJson?.optString("status", "").orEmpty()
                        if (st == "REFUND_GAVE_UP") {
                            errorMessage = "Payment received, but the order could not be placed, and the automatic refund needs a closer look from our team. We've been alerted - contact Salog support if you do not hear back soon. Reference: $effectiveRef."
                            checkoutDead = true
                            isVerifyingPayment = false
                            return@withContext
                        }
                        if (st == "REFUNDED" || st == "REFUND_FAILED" || st == "REFUND_NEEDED" || st == "EXPIRED") {
                            val why = when (statusJson?.optString("reason", "")) {
                                "out_of_stock" -> "the item sold out right before your payment was confirmed"
                                "product_unavailable" -> "the item is no longer available"
                                "offer_already_used" -> "that agreed price was already used for another order"
                                "checkout_too_old" -> "the checkout session took too long and expired"
                                else -> "it could not be completed"
                            }
                            errorMessage = "Payment received, but the order could not be placed - $why. Your money is being refunded and will return to your card/account within a few days. Reference: $effectiveRef."
                            checkoutDead = true
                            isVerifyingPayment = false
                            return@withContext
                        }
                        val caughtUp = try {
                            withTimeoutOrNull(4000L) {
                                FirebaseFirestore.getInstance().collection("orders")
                                    .document(effectiveRef).get().await()
                            }?.exists() == true
                        } catch (_: FirebaseFirestoreException) { false }
                        if (caughtUp) {
                            repository.syncOrdersFromFirestore()
                            matchedOrder = repository.getOrderById(effectiveRef).firstOrNull()
                        }
                    }
                    val finalOrder = matchedOrder
                    if (finalOrder == null) {
                        errorMessage = "Payment received, but your order is still being confirmed. " +
                            "Do NOT pay again. Reference: $effectiveRef. Tap Retry in a moment."
                        isVerifyingPayment = false
                        return@withContext
                    }

                    Toast.makeText(context, tr("Payment verified! Your order is protected."), Toast.LENGTH_LONG).show()
                    onSuccess(finalOrder)
                } catch (e: Exception) {
                    errorMessage = "We could not confirm your payment yet. If money left your account, it is safe: check Order Center in a minute. ${com.example.util.friendlyError(e, "")}".trim()
                    isVerifyingPayment = false
                }
            }
        }
    }

    val latestVerify by rememberUpdatedState<(String) -> Unit> { ref -> verifyAndCompleteOrder(ref) }
    val latestOnDismiss by rememberUpdatedState(onDismiss)

    val quotedKey = remember(publicKey) { JSONObject.quote(publicKey) }
    val quotedAccessCode = remember(serverAccessCode) { JSONObject.quote(serverAccessCode ?: "") }
    val quotedRef = remember(serverReference) { JSONObject.quote(serverReference ?: "") }

    val inlineCheckoutHtml = remember(quotedKey, quotedAccessCode, quotedRef) {
        """
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no">
            <title>Paystack Checkout</title>
            <script src="https://js.paystack.co/v2/inline.js"></script>
            <style>
                body {
                    margin: 0;
                    padding: 0;
                    background-color: #081424;
                    display: flex;
                    justify-content: center;
                    align-items: center;
                    height: 100vh;
                    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
                    color: white;
                }
                .loader {
                    border: 4px solid rgba(255, 255, 255, 0.1);
                    border-radius: 50%;
                    border-top: 4px solid #0AA564;
                    width: 42px;
                    height: 42px;
                    animation: spin 1s linear infinite;
                    margin: 0 auto 16px auto;
                }
                @keyframes spin {
                    0% { transform: rotate(0deg); }
                    100% { transform: rotate(360deg); }
                }
                .status-box {
                    text-align: center;
                    padding: 20px;
                }
            </style>
        </head>
        <body>
            <div class="status-box" id="loadingBox">
                <div class="loader"></div>
                <div style="font-size: 14px; color: #94A3B8;">Connecting to Paystack Secure Checkout...</div>
            </div>

            <script>
                var paymentDone = false;
                function initPaystack() {
                    try {
                        var popup = new PaystackPop();
                        popup.resumeTransaction($quotedAccessCode, {
                            onSuccess: function(transaction) {
                                paymentDone = true;
                                document.getElementById('loadingBox').innerHTML = '<div class="loader"></div><div style="font-size: 14px; color: #0AA564;">Payment Received! Locking Funds in Escrow...</div>';
                                var finalRef = (transaction && (transaction.reference || transaction.trxref)) ? (transaction.reference || transaction.trxref) : $quotedRef;
                                if (window.AndroidPaystack) {
                                    window.AndroidPaystack.onSuccess(finalRef);
                                }
                            },
                            onCancel: function() {
                                if (paymentDone) { return; }
                                if (window.AndroidPaystack) {
                                    window.AndroidPaystack.onClose();
                                }
                            },
                            onError: function(error) {
                                if (window.AndroidPaystack) {
                                    window.AndroidPaystack.onError(String((error && error.message) || error));
                                }
                            }
                        });
                    } catch (err) {
                        var box = document.getElementById('loadingBox');
                        box.textContent = 'Failed to initialize Paystack: ' + err.message;
                        box.style.color = '#EF4444';
                        if (window.AndroidPaystack) {
                            window.AndroidPaystack.onError(String(err.message));
                        }
                    }
                }
                window.onload = initPaystack;
            </script>
        </body>
        </html>
        """.trimIndent()
    }

    Dialog(
        onDismissRequest = { if (!isVerifyingPayment) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.96f)
                .fillMaxHeight(0.95f),
            shape = RoundedCornerShape(20.dp),
            color = PaystackDarkBg,
            border = androidx.compose.foundation.BorderStroke(1.2.dp, PaystackBrandGreen.copy(alpha = 0.6f))
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                // Top Header Bar
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(PaystackBrandGreen),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Lock,
                                contentDescription = null,
                                tint = Color.White,
                                modifier = Modifier.size(18.dp)
                            )
                        }

                        Column {
                            Text(
                                text = tr("Secure Checkout"),
                                color = Color.White,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = tr("Salog Buyer Protection • ${CurrencyUtils.formatNgn(totalNgn)}"),
                                color = SalogTextSecondary,
                                fontSize = 11.sp
                            )
                        }
                    }

                    IconButton(
                        onClick = { if (!isVerifyingPayment) onDismiss() }
                    ) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = tr("Close"),
                            tint = Color.White
                        )
                    }
                }

                HorizontalDivider(color = Color.White.copy(alpha = 0.1f), thickness = 1.dp)

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f)
                ) {
                    if (isInitializingServerOrder || isVerifyingPayment) {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center
                        ) {
                            CircularProgressIndicator(color = PaystackBrandGreen, modifier = Modifier.size(42.dp))
                            Spacer(modifier = Modifier.height(16.dp))
                            Text(
                                text = tr(verificationStepText),
                                color = Color.White,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium
                            )
                        }
                    } else if (fatalError != null) {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center
                        ) {
                            Text(
                                text = tr(fatalError),
                                color = SalogRed,
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            Spacer(modifier = Modifier.height(16.dp))
                            Button(
                                onClick = onDismiss,
                                colors = ButtonDefaults.buttonColors(containerColor = PaystackBrandGreen)
                            ) {
                                Text(tr("Close"), color = Color.White)
                            }
                        }
                    } else if (errorMessage != null) {
                        val alreadyPaid = paidReference
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center
                        ) {
                            Text(
                                text = tr(errorMessage.orEmpty()),
                                color = SalogRed,
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            if (alreadyPaid != null) {
                                Spacer(modifier = Modifier.height(8.dp))
                                Text(
                                    text = tr("Payment reference: $alreadyPaid"),
                                    color = Color.White,
                                    fontSize = 12.sp
                                )
                            }
                            Spacer(modifier = Modifier.height(16.dp))
                            Button(
                                onClick = {
                                    if (checkoutDead) {
                                        errorMessage = null
                                        paidReference = null
                                        checkoutDead = false
                                        serverAccessCode = null
                                        serverReference = null
                                        isInitializingServerOrder = true
                                        retryKey++
                                    } else if (alreadyPaid != null) {
                                        verifyAndCompleteOrder(alreadyPaid)
                                    } else {
                                        errorMessage = null
                                        serverAccessCode = null
                                        serverReference = null
                                        isInitializingServerOrder = true
                                        retryKey++
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = PaystackBrandGreen)
                            ) {
                                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    if (checkoutDead) "Start a New Order" else if (alreadyPaid != null) "Retry Order Confirmation" else "Retry Checkout",
                                    color = Color.White
                                )
                            }
                        }
                    } else if (serverAccessCode != null) {
                        AndroidView(
                            factory = { ctx ->
                                WebView(ctx).apply {
                                    settings.javaScriptEnabled = true
                                    settings.domStorageEnabled = true
                                    settings.allowFileAccess = false
                                    settings.allowContentAccess = false
                                    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                                    settings.loadWithOverviewMode = true
                                    settings.useWideViewPort = true
                                    settings.setSupportZoom(false)

                                    webChromeClient = WebChromeClient()
                                    webViewClient = object : WebViewClient() {
                                        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                                            val uri = request?.url ?: return true
                                            // a frame inside Paystack's page (a card's bank and its 3-D Secure check, on the bank's own address) is left alone
                                            if (request?.isForMainFrame == false && uri.scheme == "https") return false
                                            if (uri.scheme == "tel") {
                                                try {
                                                    ctx.startActivity(
                                                        Intent(Intent.ACTION_DIAL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                                    )
                                                } catch (_: Throwable) {
                                                }
                                                return true
                                            }
                                            return !isAllowedCheckoutUri(uri)
                                        }

                                        override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                                            if (request?.isForMainFrame == true) {
                                                errorMessage = "Network error loading checkout. Please check your connection."
                                            }
                                        }
                                    }

                                    addJavascriptInterface(
                                        PaystackBridge(
                                            webView = this,
                                            onPaid = { ref -> latestVerify(ref) },
                                            onClosed = {
                                                if (!isVerifyingPayment && paidReference == null) latestOnDismiss()
                                            },
                                            onFailed = { msg ->
                                                errorMessage = if (msg.isBlank()) {
                                                    "Failed to start checkout."
                                                } else {
                                                    "Failed to start checkout: $msg"
                                                }
                                            }
                                        ),
                                        "AndroidPaystack"
                                    )

                                    loadDataWithBaseURL("https://salog.ng", inlineCheckoutHtml, "text/html", "UTF-8", null)
                                }
                            },
                            onRelease = { webView ->
                                webView.stopLoading()
                                webView.removeJavascriptInterface("AndroidPaystack")
                                webView.destroy()
                            },
                            modifier = Modifier.fillMaxSize()
                        )
                    }
                }
            }
        }
    }
}
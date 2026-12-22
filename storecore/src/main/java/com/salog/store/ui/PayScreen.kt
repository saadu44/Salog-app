package com.salog.store.ui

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
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.salog.store.StoreLinks
import com.salog.store.T
import kotlinx.coroutines.delay
import org.json.JSONObject

/**
 * Paying, without leaving the app.
 *
 * Until 11 December 2026 the app handed the person to the phone's browser to pay, and they had to
 * find their own way back. Salog itself never did that: it shows Paystack's checkout in a window of
 * its own (PaystackInlineCheckoutModal), and this is the same thing for the shop - Paystack's own
 * script, resuming the payment our server started, inside a WebView that will go nowhere but
 * Paystack.
 *
 * What this screen is told by the page ("paid", "closed") decides nothing about money. When it
 * closes, whichever way, the order's screen asks OUR server, which asks Paystack. A page that lied
 * would only cause that question to be asked.
 *
 * The card is typed into Paystack's page, not into anything of ours: the app never sees it.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun PayDialog(url: String, onDone: () -> Unit) {
    // the payment's access code: the last part of the address our server was given by Paystack
    val code = remember(url) { StoreLinks.accessCode(url) }
    var error by remember { mutableStateOf("") }
    var paid by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    val done by rememberUpdatedState(onDone)
    LaunchedEffect(paid) { if (paid) { delay(1200); done() } }

    // THE WINDOW ITSELF, over the whole screen (Overlay.kt): in the app's own window, where it reaches every edge and keeps
    // clear of the phone's bars and keyboard on every phone. Until 22 December 2026 it was a dialog, whose window
    // Compose sizes from the screen size Android reports: on Android 15 the foot of Paystack's page lay out of reach
    // below the screen, and on some phones under their buttons. A dialog is only where there is no layer to draw on.
    val content: @Composable () -> Unit = {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(T.t("Secure payment", "Biya cikin tsaro"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Text(T.t("Handled by Paystack", "Ta hannun Paystack"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    TextButton(onClick = { done() }) { Text(T.t("Close", "Rufe")) }
                }
                HorizontalDivider()
                when {
                    code.isEmpty() -> Words(T.t("This payment could not be opened. Go back to the order and try again.", "Ba a iya buɗe wannan biyan ba. Koma odar ka sake gwadawa."))
                    paid -> Words(T.t("Payment received. Checking your order...", "An karɓi biya. Ana duba odarka..."))
                    error.isNotEmpty() -> Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(error, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Spacer(Modifier.height(16.dp))
                        Button(onClick = { error = ""; attempt++ }) { Text(T.t("Try again", "Sake gwadawa")) }
                    }
                    else -> key(attempt) {
                        val page = remember(code) { payPage(code) }
                        AndroidView(
                            modifier = Modifier.fillMaxSize(),
                            factory = { ctx ->
                                WebView(ctx).apply {
                                    settings.javaScriptEnabled = true
                                    settings.domStorageEnabled = true
                                    settings.allowFileAccess = false
                                    settings.allowContentAccess = false
                                    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                                    settings.setSupportZoom(false)
                                    webChromeClient = WebChromeClient()
                                    webViewClient = object : WebViewClient() {
                                        // the window goes nowhere but Paystack; a phone number (USSD, a bank's helpline) opens the dialler.
                                        // A frame INSIDE Paystack's page is left alone: a card's bank shows its own check there (3-D Secure,
                                        // a one-time code) from its own address, and stopping that would stop the payment.
                                        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                                            val uri = request?.url ?: return true
                                            if (request?.isForMainFrame == false && uri.scheme == "https") return false
                                            if (uri.scheme == "tel") {
                                                try { ctx.startActivity(Intent(Intent.ACTION_DIAL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { /* no dialler on this phone */ }
                                                return true
                                            }
                                            return !isPaystack(uri)
                                        }
                                        override fun onReceivedError(view: WebView?, request: WebResourceRequest?, e: WebResourceError?) {
                                            if (request?.isForMainFrame == true) error = T.t("The payment page could not be loaded. Check your connection.", "Ba a iya ɗauko shafin biya ba. Duba intanet ɗinka.")
                                        }
                                    }
                                    addJavascriptInterface(PayBridge(this, onPaid = { paid = true }, onClosed = { if (!paid) done() },
                                        onFailed = { error = T.t("The payment could not be started. Try again.", "Ba a iya fara biyan ba. Sake gwadawa.") }), "AndroidPaystack")
                                    loadDataWithBaseURL("https://salogapp.com", page, "text/html", "UTF-8", null)
                                }
                            },
                            onRelease = { w -> w.stopLoading(); w.removeJavascriptInterface("AndroidPaystack"); w.destroy() },
                        )
                    }
                }
            }
        }
    }
    val shown = Overlay {
        BackHandler { done() }
        content()
    }
    if (!shown) Dialog(onDismissRequest = { done() }, properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) { content() }
}

@Composable
private fun Words(text: String) {
    Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(text, textAlign = TextAlign.Center, style = MaterialTheme.typography.titleMedium)
    }
}

private fun isPaystack(uri: Uri): Boolean {
    if (uri.scheme != "https") return false
    val host = uri.host?.lowercase() ?: return false
    return host == "paystack.co" || host.endsWith(".paystack.co") || host == "paystack.com" || host.endsWith(".paystack.com")
}

/** What Paystack's script tells the window. Each call is passed to the screen on the main thread; none of it is believed about money. */
private class PayBridge(private val view: WebView, private val onPaid: () -> Unit, private val onClosed: () -> Unit, private val onFailed: () -> Unit) {
    @JavascriptInterface fun onSuccess(reference: String?) { view.post { onPaid() } }
    @JavascriptInterface fun onClose() { view.post { onClosed() } }
    @JavascriptInterface fun onError(error: String?) { view.post { onFailed() } }
}

/** The page the window shows: Paystack's own script, told to carry on with the payment our server began. */
private fun payPage(accessCode: String): String {
    val code = JSONObject.quote(accessCode)   // a quoted JavaScript string; the code itself has already been checked to be letters, digits, "_" and "-"
    return """
<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<script src="https://js.paystack.co/v2/inline.js"></script>
<style>body{margin:0;display:flex;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;color:#657786;background:#fff}
.s{width:38px;height:38px;border:4px solid #e5e7eb;border-top-color:#6d28d9;border-radius:50%;animation:t 1s linear infinite;margin:0 auto 14px}
@keyframes t{to{transform:rotate(360deg)}}@media(prefers-color-scheme:dark){body{background:#0a0a0a;color:#cbd5e1}.s{border-color:#2a2a2a;border-top-color:#8b5cf6}}</style></head>
<body><div style="text-align:center"><div class="s"></div><div>Paystack</div></div>
<script>
var paid=false;
window.onload=function(){
  try{
    new PaystackPop().resumeTransaction($code,{
      onSuccess:function(){paid=true;if(window.AndroidPaystack)AndroidPaystack.onSuccess('');},
      onCancel:function(){if(!paid&&window.AndroidPaystack)AndroidPaystack.onClose();},
      onError:function(e){if(window.AndroidPaystack)AndroidPaystack.onError(String((e&&e.message)||e));}
    });
  }catch(err){if(window.AndroidPaystack)AndroidPaystack.onError(String(err&&err.message));}
};
</script></body></html>
""".trimIndent()
}

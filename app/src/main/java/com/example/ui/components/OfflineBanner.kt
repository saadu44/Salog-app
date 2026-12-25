package com.example.ui.components

import com.example.util.tr
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Thin bar shown only while the phone has no internet, so people know why things are not loading. */
@Composable
fun OfflineBanner() {
    val context = LocalContext.current
    var online by remember { mutableStateOf(true) }
    DisposableEffect(context) {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        if (cm == null) {
            onDispose { }
        } else {
            fun check(): Boolean = try {
                cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
            } catch (_: Throwable) { true }
            online = check()
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) { online = true }
                override fun onLost(network: Network) { online = check() }
            }
            val registered = try { cm.registerDefaultNetworkCallback(cb); true } catch (_: Throwable) { false }
            onDispose { if (registered) try { cm.unregisterNetworkCallback(cb) } catch (_: Throwable) { } }
        }
    }
    if (!online) {
        Box(
            modifier = Modifier.fillMaxWidth().background(Color(0xFF374151)).padding(vertical = 6.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(tr("No internet. Showing saved content."), color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        }
    }
}

package com.example.ui.marketplace

import com.example.util.tr
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.example.data.network.BackendConfig
import com.google.firebase.auth.FirebaseAuth
import com.salog.store.StoreActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.text.NumberFormat
import java.util.Locale
import java.util.concurrent.TimeUnit

// THE SALOG STORE ROW IN THE MARKETPLACE (10 December 2026).
//
// Salog Store is the company's own wholesale shop. Its screens (module :storecore) are the same
// ones the Salog Store app is made of, and Salog carries them too: this row shows a few of the
// shop's newest goods, and tapping one opens the shop INSIDE Salog, on that product. Someone with
// Salog alone can look, order, pay and follow the order without another app. (Buying on credit is
// not offered here - StoreOptions.inSalog; that is arranged in the Salog Store app.)
//
// What stays apart is the money. Nothing from the shop goes into Salog's own basket: the
// marketplace holds a payment until delivery, the shop is paid directly, and one basket with two
// sets of rules is how money goes astray. The shop has its own basket, checkout and orders, on its
// own screens, in its own colours - so it is plain which of the two one is in.
//
// The row shows nothing at all unless the server says so (GET /api/store/shelf, switched on by the
// company in the shop's admin page), and nothing if the call fails: the marketplace is not the
// place to report that the shop's goods could not be fetched.

/** One of the shop's goods, as much of it as the row shows. */
data class StoreShelfItem(val id: String, val title: String, val image: String, val priceKobo: Long, val unit: String, val unitSize: Int, val minQty: Int)

/** The words of the row, kept apart from the screen so that they can be tested. */
object SalogStoreLinks {
    private val ID = Regex("^[A-Za-z0-9_-]{1,80}$")

    /** Whether this is something the shop could have named a product - the only thing the row will open. */
    fun isProductId(id: String): Boolean = ID.matches(id)

    fun naira(kobo: Long): String {
        val f = NumberFormat.getNumberInstance(Locale.US)
        f.minimumFractionDigits = if (kobo % 100L == 0L) 0 else 2
        f.maximumFractionDigits = 2
        return "₦" + f.format(kobo / 100.0)
    }

    /** "per carton of 24 · from 2": what the price buys, and the least that can be ordered when that is more than one. */
    fun soldBy(unit: String, unitSize: Int, minQty: Int): String {
        val known = setOf("piece", "carton", "dozen", "pack", "bag", "bundle", "roll", "crate")
        val word = if (unit in known) unit else "piece"
        // said in the app's language (25 Dec 2026): a whole sentence with holes ({1} the unit, {2} how many in it, {3} the
        // least that can be ordered), so each language puts them where it says them
        val sentence = when {
            word != "piece" && unitSize > 1 && minQty > 1 -> "per {1} of {2} · from {3}"
            word != "piece" && unitSize > 1 -> "per {1} of {2}"
            minQty > 1 -> "per {1} · from {3}"
            else -> "per {1}"
        }
        return com.example.util.tr(sentence).replace("{1}", com.example.util.tr(word)).replace("{2}", "$unitSize").replace("{3}", "$minQty")
    }
}

private val shelfHttp: OkHttpClient by lazy { OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build() }

/** The goods to show, or an empty list - for "the row is switched off", "nothing to show" and "could not ask" alike. */
private suspend fun loadStoreShelf(): List<StoreShelfItem> = withContext(Dispatchers.IO) {
    try {
        val user = FirebaseAuth.getInstance().currentUser ?: return@withContext emptyList()
        if (!user.isEmailVerified) return@withContext emptyList()
        val token = withTimeoutOrNull(8000L) { user.getIdToken(false).await().token } ?: return@withContext emptyList()
        // App Check: the shop's server may insist that a request comes from the real app (STORE_APP_CHECK). This row is
        // Salog's own request to the shop - the only one not made by the shop's module - so it carries the token too;
        // without one (no Play services, no connection) it goes as before and the server decides.
        val check = try { withTimeoutOrNull(1500L) { com.google.firebase.appcheck.FirebaseAppCheck.getInstance().getAppCheckToken(false).await().token } ?: "" } catch (e: Exception) { "" }
        val request = Request.Builder().url(BackendConfig.BASE_URL + "/api/store/shelf").header("Authorization", "Bearer $token").header("X-Firebase-AppCheck", check).header("X-Lang", com.salog.store.T.lang).get().build()
        shelfHttp.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return@withContext emptyList()
            val body = JSONObject(response.body?.string() ?: "{}")
            if (!body.optBoolean("show")) return@withContext emptyList()
            val list = body.optJSONArray("products") ?: return@withContext emptyList()
            (0 until list.length()).mapNotNull { i ->
                val p = list.optJSONObject(i) ?: return@mapNotNull null
                val id = p.optString("id")
                if (!SalogStoreLinks.isProductId(id) || p.optLong("priceKobo") <= 0L) return@mapNotNull null
                StoreShelfItem(id, p.optString("title"), p.optJSONArray("images")?.optString(0) ?: "", p.optLong("priceKobo"),
                    p.optString("unit", "piece"), p.optInt("unitSize", 1), p.optInt("minQty", 1))
            }
        }
    } catch (e: Exception) { emptyList() }
}

/** Opens the shop inside Salog: on [productId] if one is given, else at its front. */
private fun openSalogStore(context: Context, productId: String?) {
    try {
        context.startActivity(StoreActivity.intentInSalog(context, productId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (e: ActivityNotFoundException) { /* the shop's screen is not in this build: the row simply does nothing */ }
}

private val ShelfGreen = Color(0xFF0F5132)
private val ShelfGreenSoft = Color(0xFFE7F1EB)
private val ShelfInk = Color(0xFF1C1E21)
private val ShelfMuted = Color(0xFF4B5563)
private val ShelfLine = Color(0xFFE5E7EB)

/**
 * The row itself. Takes no room until there is something to show, so the marketplace looks exactly
 * as it did for everyone while the row is switched off.
 */
@Composable
fun SalogStoreShelf(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var goods by remember { mutableStateOf<List<StoreShelfItem>>(emptyList()) }
    LaunchedEffect(Unit) { goods = loadStoreShelf() }
    if (goods.isEmpty()) return

    Column(modifier = modifier.fillMaxWidth().testTag("salog_store_shelf").background(ShelfGreenSoft, RoundedCornerShape(14.dp)).padding(vertical = 12.dp)) {
        Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text(tr("Salog Store"), color = ShelfGreen, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Text(tr("Wholesale, straight from the company"), color = ShelfMuted, fontSize = 12.sp)
            }
            Text(tr("See all"), color = ShelfGreen, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { openSalogStore(context, null) }.padding(horizontal = 10.dp, vertical = 12.dp).testTag("salog_store_see_all"))
        }
        Spacer(Modifier.height(8.dp))
        LazyRow(contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(goods, key = { it.id }) { item ->
                Column(
                    modifier = Modifier.width(132.dp).clip(RoundedCornerShape(12.dp)).background(Color.White).border(1.dp, ShelfLine, RoundedCornerShape(12.dp))
                        .clickable { openSalogStore(context, item.id) }
                ) {
                    if (item.image.isNotEmpty()) AsyncImage(model = item.image, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxWidth().aspectRatio(1f).background(ShelfLine))
                    else Box(Modifier.fillMaxWidth().aspectRatio(1f).background(ShelfLine))
                    Column(Modifier.padding(horizontal = 8.dp, vertical = 8.dp)) {
                        Text(item.title, color = ShelfInk, fontSize = 12.5.sp, lineHeight = 16.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(SalogStoreLinks.naira(item.priceKobo), color = ShelfInk, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                        Text(SalogStoreLinks.soldBy(item.unit, item.unitSize, item.minQty), color = ShelfMuted, fontSize = 11.sp, lineHeight = 14.sp, maxLines = 2)
                    }
                }
            }
        }
    }
}

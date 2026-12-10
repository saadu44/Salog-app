package com.example.ui.marketplace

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
// Salog Store is the company's own wholesale shop - a separate app (module :store) on the same
// accounts and the same server. This row is how someone in Salog finds out it exists: a few of the
// shop's newest goods, each opening that app on the product (or the app's page on Google Play when
// it is not on the phone).
//
// It is deliberately only a doorway. Nothing from the shop goes into Salog's basket: the two are
// paid for in different ways (the marketplace holds the money until delivery; the shop is paid
// directly, or gives credit), and one basket with two sets of rules is how money goes astray.
//
// The row shows nothing at all unless the server says so (GET /api/store/shelf, switched on by the
// company in the shop's admin page), and nothing if the call fails: the marketplace is not the
// place to report that another app's catalogue could not be fetched.

/** One of the shop's goods, as much of it as the row shows. */
data class StoreShelfItem(val id: String, val title: String, val image: String, val priceKobo: Long, val unit: String, val unitSize: Int, val minQty: Int)

/** The words and addresses of the row, kept apart from the screen so that they can be tested. */
object SalogStoreLinks {
    const val STORE_PACKAGE = "com.salog.store"
    private val ID = Regex("^[A-Za-z0-9_-]{1,80}$")

    /** The address that opens one product in the Salog Store app; null for anything that is not a product id. */
    fun productLink(id: String): String? = if (ID.matches(id)) "salogstore://product/$id" else null
    const val HOME_LINK = "salogstore://home"
    const val PLAY_APP_LINK = "market://details?id=$STORE_PACKAGE"
    const val PLAY_WEB_LINK = "https://play.google.com/store/apps/details?id=$STORE_PACKAGE"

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
        val size = if (word != "piece" && unitSize > 1) " of $unitSize" else ""
        val least = if (minQty > 1) " · from $minQty" else ""
        return "per $word$size$least"
    }
}

private val shelfHttp: OkHttpClient by lazy { OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build() }

/** The goods to show, or an empty list - for "the row is switched off", "nothing to show" and "could not ask" alike. */
private suspend fun loadStoreShelf(): List<StoreShelfItem> = withContext(Dispatchers.IO) {
    try {
        val user = FirebaseAuth.getInstance().currentUser ?: return@withContext emptyList()
        if (!user.isEmailVerified) return@withContext emptyList()
        val token = withTimeoutOrNull(8000L) { user.getIdToken(false).await().token } ?: return@withContext emptyList()
        val request = Request.Builder().url(BackendConfig.BASE_URL + "/api/store/shelf").header("Authorization", "Bearer $token").get().build()
        shelfHttp.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return@withContext emptyList()
            val body = JSONObject(response.body?.string() ?: "{}")
            if (!body.optBoolean("show")) return@withContext emptyList()
            val list = body.optJSONArray("products") ?: return@withContext emptyList()
            (0 until list.length()).mapNotNull { i ->
                val p = list.optJSONObject(i) ?: return@mapNotNull null
                val id = p.optString("id")
                if (SalogStoreLinks.productLink(id) == null || p.optLong("priceKobo") <= 0L) return@mapNotNull null
                StoreShelfItem(id, p.optString("title"), p.optJSONArray("images")?.optString(0) ?: "", p.optLong("priceKobo"),
                    p.optString("unit", "piece"), p.optInt("unitSize", 1), p.optInt("minQty", 1))
            }
        }
    } catch (e: Exception) { emptyList() }
}

/** Opens the Salog Store app at [link]; if the app is not on this phone, its page on Google Play. */
private fun openSalogStore(context: Context, link: String) {
    val tries = listOf(
        Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(SalogStoreLinks.STORE_PACKAGE),
        Intent(Intent.ACTION_VIEW, Uri.parse(SalogStoreLinks.PLAY_APP_LINK)),
        Intent(Intent.ACTION_VIEW, Uri.parse(SalogStoreLinks.PLAY_WEB_LINK)),
    )
    for (intent in tries) {
        try { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return } catch (e: ActivityNotFoundException) { /* the next way */ } catch (e: SecurityException) { /* the next way */ }
    }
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
                Text("Salog Store", color = ShelfGreen, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Text("Wholesale, straight from the company", color = ShelfMuted, fontSize = 12.sp)
            }
            Text("See all", color = ShelfGreen, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { openSalogStore(context, SalogStoreLinks.HOME_LINK) }.padding(horizontal = 10.dp, vertical = 12.dp).testTag("salog_store_see_all"))
        }
        Spacer(Modifier.height(8.dp))
        LazyRow(contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(goods, key = { it.id }) { item ->
                Column(
                    modifier = Modifier.width(132.dp).clip(RoundedCornerShape(12.dp)).background(Color.White).border(1.dp, ShelfLine, RoundedCornerShape(12.dp))
                        .clickable { SalogStoreLinks.productLink(item.id)?.let { openSalogStore(context, it) } }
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

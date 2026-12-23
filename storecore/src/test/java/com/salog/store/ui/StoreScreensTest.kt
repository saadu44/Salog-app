package com.salog.store.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.LayoutDirection
import coil.Coil
import coil.ImageLoader
import coil.decode.DataSource
import coil.intercept.Interceptor
import coil.request.ImageResult
import coil.request.SuccessResult
import com.salog.store.Api
import com.salog.store.AppState
import com.salog.store.Catalogue
import com.salog.store.Product
import com.salog.store.ShopConfig
import com.salog.store.ShopFrame
import com.salog.store.StateFee
import com.salog.store.StoreOptions
import com.salog.store.T
import com.salog.store.Tier
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * PICTURES OF THE SHOP'S SCREENS, made for real: each screen drawn under Robolectric's own graphics, as a phone would draw
 * it (a 393 x 852 dp screen, 420 dpi), in its frame, with a shop's worth of goods - and kept as a picture in build/screens,
 * which CI hands over with each build ("store-screens"). How a screen is looked at, and its changes judged, without a
 * phone. The goods' pictures are drawn here too (a sack, a carton, a bottle, a tin): nothing is fetched.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w393dp-h852dp-420dpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class StoreScreensTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private var lang = "en"

    @Before fun shop() {
        lang = T.lang
        val context = rule.activity
        Coil.setImageLoader(ImageLoader.Builder(context).components { add(DrawnPictures(context)) }.build())
        Catalogue.showForTest(CONFIG, GOODS)
        Api.testUid = "screens"
        Api.keepForTest("/api/store/for-you", JSONObject().put("again", JSONArray(listOf("p01", "p04", "p09").map { json(byId(it)) }))
            .put("picked", JSONArray(listOf("p03", "p10", "p07", "p15").map { json(byId(it)) })).put("because", "YOURS"))
        Api.keepForTest("/api/store/me", JSONObject()
            .put("profile", JSONObject().put("shopName", "Bello Stores").put("market", "Kasuwar Singer").put("state", "Kano").put("phone", "08031234567").put("name", "Amina Bello"))
            .put("credit", JSONObject().put("state", "APPROVED").put("limitKobo", 50_000_000).put("termDays", 14).put("owedKobo", 12_000_000).put("availableKobo", 38_000_000))
            .put("creditOffered", true).put("overdue", 0).put("detailsSaved", true))
    }
    @After fun back() { T.lang = lang; Api.testUid = null }

    private fun home(language: String, name: String, config: ShopConfig = CONFIG, basket: Boolean = true, first: () -> Unit = {}) {
        T.lang = language
        // (the bare test activity has a bar with its class name across the top: not part of any screen of the app)
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        val state = AppState(rule.activity, StoreOptions())
        state.config = config
        Catalogue.showForTest(config, GOODS)
        if (basket) {
            state.basket.put(byId("p04"), 3)
            state.basket.put(byId("p09"), 10)
        } else state.basket.clear()
        rule.setContent {
            StoreTheme {
                CompositionLocalProvider(LocalLayoutDirection provides if (T.rtl) LayoutDirection.Rtl else LayoutDirection.Ltr) {
                    OverlayHost { ShopFrame(state) { HomeScreen(state) } }
                }
            }
        }
        rule.waitForIdle()
        first()
        shoot(name)
    }

    @Test fun homeHausa() = home("ha", "home-ha")
    @Test fun homeEnglish() = home("en", "home-en")
    @Test fun homeArabic() = home("ar", "home-ar")
    @Test @Config(qualifiers = "w393dp-h852dp-night-420dpi") fun homeDark() = home("en", "home-en-dark")
    // the whole front page at once: a screen as tall as everything on it
    @Test @Config(qualifiers = "w393dp-h2900dp-xhdpi") fun homeWholeHausa() = home("ha", "home-ha-whole")
    @Test @Config(qualifiers = "w393dp-h2900dp-xhdpi") fun homeWholeEnglish() = home("en", "home-en-whole")

    /** The goods moved up: the shop's line at the top folds away and the search box stays; moved down, the line comes back. */
    @Test fun homeFolds() {
        home("en", "home-en-folded") {
            rule.onNodeWithTag("goods").performTouchInput { swipe(Offset(centerX, centerY + 250f), Offset(centerX, centerY - 450f), 300) }
            rule.waitForIdle()
            rule.onNodeWithText("Salog Store").assertIsNotDisplayed()
            rule.onNodeWithText("Search Salog Store").assertIsDisplayed()
        }
        rule.onNodeWithTag("goods").performTouchInput { swipe(Offset(centerX, centerY - 150f), Offset(centerX, centerY + 250f), 300) }
        rule.waitForIdle()
        rule.onNodeWithText("Salog Store").assertIsDisplayed()
    }

    /** The shop closed for the holiday, and a trader whose payment is late: both said on the band, in red where it is owed. */
    @Test fun homeClosedAndLate() {
        Api.keepForTest("/api/store/me", JSONObject()
            .put("profile", JSONObject().put("shopName", "Bello Stores").put("market", "Kasuwar Singer").put("state", "Kano").put("phone", "08031234567").put("name", "Amina Bello"))
            .put("credit", JSONObject().put("state", "APPROVED").put("limitKobo", 50_000_000).put("termDays", 14).put("owedKobo", 46_500_000).put("availableKobo", 3_500_000))
            .put("creditOffered", true).put("overdue", 2).put("detailsSaved", true))
        home("en", "home-en-closed-late", CONFIG.copy(open = false, closedNote = "Closed for the holiday. We open again on Monday 29 December."), basket = false)
    }

    /** Someone new: no credit, nothing bought before (what is popular is shown instead), an empty basket - and the shop's notice. */
    @Test fun homeNewBuyer() {
        Api.keepForTest("/api/store/me", JSONObject()
            .put("profile", JSONObject().put("shopName", "").put("market", "").put("state", "Kaduna").put("phone", "08035550000").put("name", "Musa"))
            .put("credit", JSONObject().put("state", "NONE").put("limitKobo", 0).put("termDays", 0).put("owedKobo", 0).put("availableKobo", 0))
            .put("creditOffered", true).put("overdue", 0).put("detailsSaved", true))
        Api.keepForTest("/api/store/for-you", JSONObject().put("again", JSONArray())
            .put("picked", JSONArray(listOf("p05", "p12", "p02", "p16").map { json(byId(it)) })).put("because", "POPULAR"))
        home("ha", "home-ha-new", CONFIG.copy(notice = "Sabbin kaya sun iso: man gyada da garin alkama. Ana kawowa Kano a rana guda."), basket = false)
    }

    /** The screen as it stands, kept as build/screens/[name].png. */
    private fun shoot(name: String) {
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(1500)
        rule.waitForIdle()
        // drawn by the views themselves onto a picture (as View.drawToBitmap does): Compose's own capture waits for a frame
        // to be committed to the screen, which never happens under Robolectric (it timed out after 2 seconds in CI)
        val view = rule.activity.window.decorView
        lateinit var picture: Bitmap
        rule.runOnUiThread { picture = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) } }
        val dir = File("build/screens").apply { mkdirs() }
        File(dir, "$name.png").outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue("$name: something was drawn", picture.width > 100 && picture.height > 100)
    }

    /** Every product's picture, drawn: the address names what is in it ("sack-rice", "carton-pasta" ...). */
    private class DrawnPictures(private val context: android.content.Context) : Interceptor {
        override suspend fun intercept(chain: Interceptor.Chain): ImageResult {
            val name = chain.request.data.toString().substringAfterLast('/').substringBefore('.')
            return SuccessResult(drawable = BitmapDrawable(context.resources, draw(name)), request = chain.request, dataSource = DataSource.MEMORY)
        }
    }

    companion object {
        private val CONFIG = ShopConfig(
            storeName = "Salog Store", open = true, closedNote = "",
            categories = listOf("Rice & grains", "Sugar & flour", "Oils", "Pasta & noodles", "Canned food", "Drinks", "Toiletries", "Breakfast"),
            methods = listOf("COMPANY", "GIGL", "PICKUP"), credit = true, pickupAddress = "12 Zoo Road, Kano", pickupNote = "Mon-Sat, 9am-5pm",
            companyFees = listOf(StateFee("Kano", 150_000)), companyOtherKobo = 350_000, companyNote = "",
            contactPhone = "08030000000", contactWhatsapp = "2348030000000", returnDays = 7, stockShow = "FEW",
        )
        private fun p(id: String, title: String, category: String, naira: Long, was: Long, unit: String, size: Int, min: Int, stock: Int, picture: String, tiers: List<Tier> = emptyList()) =
            Product(id = id, title = title, description = "", category = category, priceKobo = naira * 100, compareAtKobo = was * 100, images = listOf("https://img.test/$picture.png"),
                stock = stock, unit = unit, unitSize = size, minQty = min, tiers = tiers)
        private val GOODS = listOf(
            p("p01", "Long grain parboiled rice 50kg", "Rice & grains", 78_500, 84_000, "bag", 1, 1, 120, "sack-rice", listOf(Tier(10, 7_600_000))),
            p("p02", "Granulated sugar 50kg", "Sugar & flour", 69_000, 0, "bag", 1, 1, 6, "sack-sugar"),
            p("p03", "Vegetable oil 25 litres", "Oils", 52_000, 56_500, "piece", 1, 1, 40, "bottle-oil"),
            p("p04", "Spaghetti 500g", "Pasta & noodles", 13_800, 0, "carton", 20, 2, 300, "carton-pasta", listOf(Tier(10, 1_320_000))),
            p("p05", "Instant noodles 70g", "Pasta & noodles", 9_600, 10_400, "carton", 40, 1, 200, "carton-noodles"),
            p("p06", "Tomato paste 70g", "Canned food", 11_250, 0, "carton", 50, 1, 0, "tin-tomato"),
            p("p07", "Evaporated milk 160g", "Canned food", 28_900, 0, "carton", 48, 1, 25, "tin-milk"),
            p("p08", "Semolina 10kg", "Sugar & flour", 12_400, 0, "bag", 1, 2, 80, "sack-semolina"),
            p("p09", "Table water 75cl", "Drinks", 2_150, 0, "pack", 12, 5, 500, "carton-water", listOf(Tier(50, 200_000))),
            p("p10", "Malt drink 33cl", "Drinks", 9_200, 9_900, "crate", 24, 1, 60, "crate-malt"),
            p("p11", "Laundry detergent 900g", "Toiletries", 15_600, 0, "carton", 12, 1, 4, "pack-detergent"),
            p("p12", "Bathing soap 150g", "Toiletries", 21_000, 0, "carton", 72, 1, 35, "carton-soap"),
            p("p13", "Groundnut oil 5 litres", "Oils", 11_800, 0, "piece", 1, 2, 90, "bottle-groundnut"),
            p("p14", "Wheat flour 50kg", "Sugar & flour", 61_000, 0, "bag", 1, 1, 15, "sack-flour"),
            p("p15", "Cornflakes 500g", "Breakfast", 24_300, 26_000, "carton", 12, 1, 22, "carton-flakes"),
            p("p16", "Seasoning cubes", "Canned food", 18_500, 0, "carton", 24, 1, 70, "carton-cubes"),
        )
        private fun byId(id: String) = GOODS.first { it.id == id }
        /** A product as the server writes it (Api.product reads it back). */
        private fun json(p: Product) = JSONObject().put("id", p.id).put("title", p.title).put("description", p.description).put("category", p.category)
            .put("priceKobo", p.priceKobo).put("compareAtKobo", p.compareAtKobo).put("images", JSONArray(p.images)).put("stock", p.stock).put("unit", p.unit)
            .put("unitSize", p.unitSize).put("minQty", p.minQty).put("tiers", JSONArray(p.tiers.map { JSONObject().put("minQty", it.minQty).put("priceKobo", it.priceKobo) }))

        private val pictures = HashMap<String, Bitmap>()
        /** A package on a soft ground, simply drawn: what it is (sack, carton, bottle, tin, pack, crate) and what is written on it. */
        fun draw(name: String): Bitmap = pictures.getOrPut(name) {
            val (shape, what) = name.split('-').let { it[0] to it.getOrElse(1) { "" } }
            val (body, label) = when (what) {
                "rice" -> 0xFFF4F1E8.toInt() to 0xFF2E7D32.toInt(); "sugar" -> 0xFFF7F8FB.toInt() to 0xFF1565C0.toInt()
                "semolina" -> 0xFFF6EBD9.toInt() to 0xFFEF6C00.toInt(); "flour" -> 0xFFFAF6EE.toInt() to 0xFF8D6E63.toInt()
                "oil" -> 0xFFF9C74F.toInt() to 0xFF2E7D32.toInt(); "groundnut" -> 0xFFE9B949.toInt() to 0xFF6D4C41.toInt()
                "pasta" -> 0xFFD62828.toInt() to 0xFFFFD166.toInt(); "noodles" -> 0xFFF77F00.toInt() to 0xFF1D3557.toInt()
                "tomato" -> 0xFFC1121F.toInt() to 0xFF2D6A4F.toInt(); "milk" -> 0xFF1D4ED8.toInt() to 0xFFFFFFFF.toInt()
                "water" -> 0xFF8ECAE6.toInt() to 0xFF023047.toInt(); "malt" -> 0xFF5A189A.toInt() to 0xFFFFB703.toInt()
                "detergent" -> 0xFF7B2CBF.toInt() to 0xFF06D6A0.toInt(); "soap" -> 0xFF2A9D8F.toInt() to 0xFFFFFFFF.toInt()
                "flakes" -> 0xFFE76F51.toInt() to 0xFFFFF3B0.toInt(); else -> 0xFFE63946.toInt() to 0xFFFFE066.toInt()
            }
            val s = 600f
            val bmp = Bitmap.createBitmap(600, 600, Bitmap.Config.ARGB_8888)
            val c = Canvas(bmp)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG)
            // the ground: a soft tint of the package's colour, lighter in the middle
            paint.shader = RadialGradient(s * 0.5f, s * 0.42f, s * 0.75f, mix(body, 0xFFFFFFFF.toInt(), 0.82f), mix(body, 0xFFE9E5DC.toInt(), 0.72f), Shader.TileMode.CLAMP)
            c.drawRect(0f, 0f, s, s, paint); paint.shader = null
            paint.color = 0x22000000; c.drawOval(RectF(s * 0.2f, s * 0.82f, s * 0.8f, s * 0.9f), paint)
            val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD); textAlign = Paint.Align.CENTER; color = label }
            val word = what.uppercase()
            when (shape) {
                "sack" -> {
                    val path = Path().apply {
                        moveTo(s * 0.27f, s * 0.2f); quadTo(s * 0.5f, s * 0.15f, s * 0.73f, s * 0.2f); lineTo(s * 0.77f, s * 0.78f)
                        quadTo(s * 0.5f, s * 0.9f, s * 0.23f, s * 0.78f); close()
                    }
                    paint.shader = LinearGradient(s * 0.23f, 0f, s * 0.77f, 0f, mix(body, 0xFF000000.toInt(), 0.08f), body, Shader.TileMode.MIRROR); c.drawPath(path, paint); paint.shader = null
                    paint.color = label; c.drawRect(s * 0.25f, s * 0.42f, s * 0.75f, s * 0.6f, paint)
                    text.color = 0xFFFFFFFF.toInt(); text.textSize = s * 0.075f; c.drawText(word, s * 0.5f, s * 0.535f, text)
                    paint.color = mix(body, 0xFF000000.toInt(), 0.2f); c.drawRect(s * 0.3f, s * 0.19f, s * 0.7f, s * 0.215f, paint)
                }
                "bottle" -> {
                    val r = RectF(s * 0.3f, s * 0.27f, s * 0.7f, s * 0.84f)
                    paint.shader = LinearGradient(r.left, 0f, r.right, 0f, mix(body, 0xFF000000.toInt(), 0.12f), mix(body, 0xFFFFFFFF.toInt(), 0.25f), Shader.TileMode.MIRROR)
                    c.drawRoundRect(r, s * 0.06f, s * 0.06f, paint); paint.shader = null
                    paint.color = mix(body, 0xFF000000.toInt(), 0.2f); c.drawRoundRect(RectF(s * 0.43f, s * 0.15f, s * 0.57f, s * 0.29f), s * 0.03f, s * 0.03f, paint)
                    paint.color = label; c.drawRect(s * 0.3f, s * 0.47f, s * 0.7f, s * 0.66f, paint)
                    text.color = 0xFFFFFFFF.toInt(); text.textSize = s * 0.07f; c.drawText(word.take(9), s * 0.5f, s * 0.585f, text)
                }
                "tin" -> {
                    paint.color = mix(body, 0xFF000000.toInt(), 0.1f); c.drawRect(s * 0.3f, s * 0.3f, s * 0.7f, s * 0.78f, paint)
                    paint.shader = LinearGradient(s * 0.3f, 0f, s * 0.7f, 0f, body, mix(body, 0xFFFFFFFF.toInt(), 0.3f), Shader.TileMode.MIRROR); c.drawRect(s * 0.3f, s * 0.3f, s * 0.7f, s * 0.78f, paint); paint.shader = null
                    paint.color = 0xFFC9CED6.toInt(); c.drawOval(RectF(s * 0.3f, s * 0.25f, s * 0.7f, s * 0.35f), paint)
                    paint.color = mix(body, 0xFF000000.toInt(), 0.15f); c.drawOval(RectF(s * 0.3f, s * 0.73f, s * 0.7f, s * 0.83f), paint)
                    paint.color = label; c.drawRect(s * 0.3f, s * 0.46f, s * 0.7f, s * 0.6f, paint)
                    text.color = body; text.textSize = s * 0.065f; c.drawText(word, s * 0.5f, s * 0.555f, text)
                }
                else -> {   // carton, pack, crate: a box seen a little from above
                    val front = RectF(s * 0.22f, s * 0.36f, s * 0.68f, s * 0.82f)
                    paint.color = body; c.drawRect(front, paint)
                    paint.color = mix(body, 0xFFFFFFFF.toInt(), 0.25f)
                    c.drawPath(Path().apply { moveTo(front.left, front.top); lineTo(front.left + s * 0.1f, front.top - s * 0.1f); lineTo(front.right + s * 0.1f, front.top - s * 0.1f); lineTo(front.right, front.top); close() }, paint)
                    paint.color = mix(body, 0xFF000000.toInt(), 0.22f)
                    c.drawPath(Path().apply { moveTo(front.right, front.top); lineTo(front.right + s * 0.1f, front.top - s * 0.1f); lineTo(front.right + s * 0.1f, front.bottom - s * 0.1f); lineTo(front.right, front.bottom); close() }, paint)
                    paint.color = label; c.drawRoundRect(RectF(front.left + s * 0.04f, front.top + s * 0.12f, front.right - s * 0.04f, front.top + s * 0.27f), s * 0.02f, s * 0.02f, paint)
                    text.color = body; text.textSize = s * (if (word.length > 7) 0.058f else 0.07f); c.drawText(word, front.centerX(), front.top + s * 0.22f, text)
                    if (shape == "crate") { paint.color = mix(body, 0xFF000000.toInt(), 0.3f); for (i in 1..2) c.drawRect(front.left, front.top + i * front.height() / 3f, front.right, front.top + i * front.height() / 3f + s * 0.012f, paint) }
                }
            }
            bmp
        }
        private fun mix(a: Int, b: Int, t: Float): Int {
            fun ch(x: Int, sh: Int) = (x shr sh) and 0xFF
            fun m(sh: Int) = (ch(a, sh) + (ch(b, sh) - ch(a, sh)) * t).toInt().coerceIn(0, 255)
            return (0xFF shl 24) or (m(16) shl 16) or (m(8) shl 8) or m(0)
        }
    }
}

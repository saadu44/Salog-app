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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.style.TextDirection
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
import com.salog.store.ShopScreens
import com.salog.store.Screen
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

    /** The server's answers for this test, by "METHOD /path" (Api.testAnswers): every screen is drawn from them. */
    private val answers = HashMap<String, JSONObject>()
    /** What the server answers to [path]: kept as last seen too (a GET), so that a screen opens on it at once. */
    private fun answer(path: String, o: JSONObject, method: String = "GET") {
        answers["$method $path"] = o
        if (method == "GET") Api.keepForTest(path, o)
    }

    @Before fun shop() {
        lang = T.lang
        val context = rule.activity
        Coil.setImageLoader(ImageLoader.Builder(context).components { add(DrawnPictures(context)) }.build())
        Catalogue.showForTest(CONFIG, GOODS)
        Api.testUid = "screens"
        Api.testAnswers = answers
        // (Firebase, as on a phone with nobody signed in: the sign-in page and the account page ask it who is signed in)
        try {
            if (com.google.firebase.FirebaseApp.getApps(context).isEmpty()) com.google.firebase.FirebaseApp.initializeApp(context, com.google.firebase.FirebaseOptions.Builder()
                .setApplicationId("1:000000000000:android:0000000000000000").setApiKey("AIzaTestOnlyNotAKey000000000000000000000").setProjectId("salog-screens-test").build())
        } catch (e: Exception) { }
        answer("/api/store/for-you", JSONObject().put("again", JSONArray(listOf("p01", "p04", "p09").map { json(byId(it)) }))
            .put("picked", JSONArray(listOf("p03", "p10", "p07", "p15").map { json(byId(it)) })).put("because", "YOURS"))
        answer("/api/store/me", me())
        // what has happened in this trader's account: orders, what they owe, what they were told, their complaints
        answer("/api/store/orders", JSONObject().put("orders", JSONArray(ORDERS)))
        ORDERS.forEach { o -> answer("/api/store/orders/${o.getString("id")}", JSONObject().put("order", o)) }
        answer("/api/store/orders/$AWAITING/verify", JSONObject().put("order", ORDERS[0]), "POST")
        answer("/api/store/owed", JSONObject().put("orders", JSONArray(listOf(ORDERS[1]))).put("owedKobo", 12_000_000).put("minPartKobo", 500_000))
        answer("/api/store/notices", JSONObject().put("unread", 2).put("notices", JSONArray(listOf(
            notice("n1", "ORDER", "Your order is on its way", "Musa left the shop with it at 10:40. Expected tomorrow.", order = SHIPPED, ago = 5 * HOUR),
            notice("n2", "TICKET", "The shop answered you", "About the missing carton of soap: we will send it with your next order.", ref = "TKT-000123", ago = DAY),
            notice("n3", "PAYMENT", "Payment received", "₦25,000 received towards what you owe. Thank you.", ago = DAY + 2 * HOUR, read = true),
            notice("n4", "BACK_IN_STOCK", "Back in stock: Tomato paste 70g", "The goods you asked about are back in the shop.", ref = "p06", ago = 3 * DAY, read = true),
        ))))
        answer("/api/store/notices/read", JSONObject(), "POST")
        answer("/api/store/tickets", JSONObject().put("unread", 1).put("tickets", JSONArray(listOf(TICKET, JSONObject().put("id", "TKT-000098").put("kind", "TICKET").put("category", "PAYMENT")
            .put("subject", "My transfer is not showing").put("orderId", "").put("status", "RESOLVED").put("createdAt", NOW - 12 * DAY).put("lastMessageAt", NOW - 11 * DAY)
            .put("last", "Found it - it is on your order now. Thank you.").put("unread", 0).put("resolution", "Payment found and added")))))
        answer("/api/store/tickets/TKT-000123", JSONObject().put("ticket", TICKET).put("messages", JSONArray(listOf(
            JSONObject().put("id", "m1").put("from", "BUYER").put("text", "I received 11 cartons of bathing soap, not 12.").put("files", JSONArray()).put("at", NOW - 2 * DAY).put("read", true),
            JSONObject().put("id", "m2").put("from", "STAFF").put("text", "Sorry about that. We checked the packing list: one carton was left at the depot. We will send it with your next order. Is that all right?")
                .put("files", JSONArray()).put("at", NOW - DAY).put("read", false),
        ))))
        answer("/api/store/refunds", JSONObject().put("refunds", JSONArray(listOf(
            JSONObject().put("reference", "RF-2077").put("orderId", DELIVERED).put("why", "RETURN").put("amountKobo", 1_180_000).put("offDebtKobo", 0).put("status", "PROCESSING").put("at", NOW - DAY),
            JSONObject().put("reference", "RF-2041").put("orderId", CANCELLED).put("why", "CANCELLED").put("amountKobo", 3_375_000).put("offDebtKobo", 0).put("status", "REFUNDED").put("at", NOW - 17 * DAY),
        ))))
        answer("/api/store/saved", JSONObject().put("products", JSONArray(listOf("p07", "p11", "p14", "p02").map { json(byId(it)) })))
        GOODS.forEach { g -> answer("/api/store/products/${g.id}", JSONObject().put("product", json(g)).put("waiting", false).put("saved", g.id == "p04")) }
        // the papers: the invoice of the delivered order, the trader's statement, the receipts of what was paid towards the debt
        answer("/api/store/orders/$DELIVERED/invoice", JSONObject().put("invoice", INVOICE))
        answer("/api/store/statement", JSONObject().put("statement", JSONObject().put("at", NOW).put("seller", SELLER).put("buyer", BUYER).put("limitKobo", 50_000_000).put("owedKobo", 12_000_000)
            .put("rows", JSONArray(listOf(row(40, "INVOICE", "INV-000150", 9_800_000, 9_800_000), row(30, "PAYMENT", "RCT-000371", 9_800_000, 0),
                row(3, "INVOICE", "INV-000191", 14_500_000, 14_500_000), row(1, "PAYMENT", "RCT-000420", 2_500_000, 12_000_000))))))
        answer("/api/store/debt-receipts", JSONObject().put("receipts", JSONArray(listOf(
            JSONObject().put("id", "dr1").put("number", "RCT-000420").put("at", NOW - DAY).put("amountKobo", 2_500_000).put("afterKobo", 12_000_000).put("by", "PAYSTACK"),
            JSONObject().put("id", "dr0").put("number", "RCT-000371").put("at", NOW - 30 * DAY).put("amountKobo", 9_800_000).put("afterKobo", 0).put("by", "HAND"),
        ))))
        answer("/api/store/debt-receipts/dr1", JSONObject().put("receipt", JSONObject().put("id", "dr1").put("number", "RCT-000420").put("date", NOW - DAY).put("seller", SELLER).put("buyer", BUYER)
            .put("by", "PAYSTACK").put("method", "").put("reference", "T583920174").put("receivedBy", "")
            .put("rows", JSONArray(listOf(JSONObject().put("orderId", SHIPPED).put("invoiceNo", "INV-000191").put("goods", JSONArray(listOf(
                JSONObject().put("title", "Spaghetti 500g").put("qty", 5).put("unit", "carton"), JSONObject().put("title", "Bathing soap 150g").put("qty", 3).put("unit", "carton"))))
                .put("beforeKobo", 14_500_000).put("paidKobo", 2_500_000).put("afterKobo", 12_000_000))))
            .put("beforeKobo", 14_500_000).put("amountKobo", 2_500_000).put("afterKobo", 12_000_000).put("returnKobo", 0).put("words", "Twenty-five thousand naira only")
            .put("officer", "").put("footer", "Thank you for paying on time.").put("qr", JSONArray())))
    }
    @After fun back() { T.lang = lang; Api.testUid = null; Api.testAnswers = null }

    private fun home(language: String, name: String, config: ShopConfig = CONFIG, basket: Boolean = true, scale: Float = 1f, first: () -> Unit = {}, check: () -> Unit = {}) {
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
                // [scale]: the phone's letters made bigger (Settings > Display > Font size), as the phone itself does it
                val d = LocalDensity.current
                CompositionLocalProvider(LocalLayoutDirection provides if (T.rtl) LayoutDirection.Rtl else LayoutDirection.Ltr, LocalDensity provides Density(d.density, d.fontScale * scale)) {
                    OverlayHost { ShopFrame(state) { HomeScreen(state) } }
                }
            }
        }
        rule.waitForIdle()
        first()
        shoot(name)
        check()   // (after the picture: a screen that fails its check is still there to look at)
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
        home("en", "home-en-folded", first = {
            rule.onNodeWithTag("goods").performTouchInput { swipe(Offset(centerX, centerY + 250f), Offset(centerX, centerY - 450f), 300) }
            rule.waitForIdle()
            rule.onNodeWithText("Salog Store").assertIsNotDisplayed()
            rule.onNodeWithText("Search Salog Store").assertIsDisplayed()
        })
        rule.onNodeWithTag("goods").performTouchInput { swipe(Offset(centerX, centerY - 150f), Offset(centerX, centerY + 250f), 300) }
        rule.waitForIdle()
        rule.onNodeWithText("Salog Store").assertIsDisplayed()
    }

    /** The shop closed for the holiday, and a trader whose payment is late: both said on the band, in red where it is owed. */
    @Test fun homeClosedAndLate() {
        answer("/api/store/me", me(owed = 46_500_000, overdue = 2))
        home("en", "home-en-closed-late", CONFIG.copy(open = false, closedNote = "Closed for the holiday. We open again on Monday 29 December."), basket = false)
    }

    /** Someone new: no credit, nothing bought before (what is popular is shown instead), an empty basket - and the shop's notice. */
    @Test fun homeNewBuyer() {
        answer("/api/store/me", JSONObject()
            .put("profile", JSONObject().put("shopName", "").put("market", "").put("state", "Kaduna").put("phone", "08035550000").put("name", "Musa"))
            .put("credit", JSONObject().put("state", "NONE").put("limitKobo", 0).put("termDays", 0).put("owedKobo", 0).put("availableKobo", 0))
            .put("creditOffered", true).put("overdue", 0).put("detailsSaved", true))
        answer("/api/store/for-you", JSONObject().put("again", JSONArray())
            .put("picked", JSONArray(listOf("p05", "p12", "p02", "p16").map { json(byId(it)) })).put("because", "POPULAR"))
        home("ha", "home-ha-new", CONFIG.copy(notice = "Sabbin kaya sun iso: man gyada da garin alkama. Ana kawowa Kano a rana guda."), basket = false)
    }

    // ---------------------------------------------------------------- every other screen of the shop (23 Dec 2026)

    /**
     * A screen of the shop as it is opened: [stack] the screens open, the first a place at the foot of the screen - drawn
     * through the shop's own routing and frame (ShopScreens), from the answers above.
     */
    private fun page(language: String, name: String, vararg stack: Screen, basket: Boolean = true, scale: Float = 1f, first: () -> Unit = {}, check: () -> Unit = {}) {
        T.lang = language
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        val state = AppState(rule.activity, StoreOptions())
        state.config = CONFIG
        Catalogue.showForTest(CONFIG, GOODS)
        if (basket) {
            state.basket.put(byId("p04"), 3)
            state.basket.put(byId("p09"), 10)
            state.basket.put(byId("p12"), 2)
        } else state.basket.clear()
        state.tab(stack[0])
        stack.drop(1).forEach { state.open(it) }
        rule.setContent {
            StoreTheme {
                val d = LocalDensity.current
                CompositionLocalProvider(LocalLayoutDirection provides if (T.rtl) LayoutDirection.Rtl else LayoutDirection.Ltr, LocalDensity provides Density(d.density, d.fontScale * scale)) {
                    OverlayHost { ShopScreens(state, onSignOut = {}, onLanguage = {}) }
                }
            }
        }
        rule.waitForIdle()
        first()
        shoot(name)
        check()   // (after the picture: a screen that fails its check is still there to look at)
    }

    @Test fun categories() = page("ha", "p-categories", Screen.Categories)
    @Test fun listing() = page("ha", "p-listing", Screen.Categories, Screen.Listing("Pasta & noodles"))
    @Test @Config(qualifiers = "w393dp-h2000dp-xhdpi") fun product() = page("ha", "p-product", Screen.Home, Screen.ProductPage("p04"))
    @Test fun productSoldOut() = page("en", "p-product-soldout", Screen.Home, Screen.ProductPage("p06"))
    @Test fun basket() = page("ha", "p-basket", Screen.Basket)
    @Test fun basketEmpty() = page("ha", "p-basket-empty", Screen.Basket, basket = false)
    @Test @Config(qualifiers = "w393dp-h2000dp-xhdpi") fun checkout() = page("ha", "p-checkout", Screen.Basket, Screen.Checkout)
    @Test fun orders() = page("ha", "p-orders", Screen.Orders)
    @Test @Config(qualifiers = "w393dp-h2400dp-xhdpi") fun orderOnCredit() = page("ha", "p-order-credit", Screen.Orders, Screen.OrderPage(SHIPPED))
    @Test @Config(qualifiers = "w393dp-h2000dp-xhdpi") fun orderToPay() = page("ha", "p-order-pay", Screen.Orders, Screen.OrderPage(AWAITING))
    @Test @Config(qualifiers = "w393dp-h2400dp-xhdpi") fun orderDelivered() = page("en", "p-order-done", Screen.Orders, Screen.OrderPage(DELIVERED))
    @Test fun owed() = page("ha", "p-owed", Screen.Account, Screen.OwedPage)
    @Test @Config(qualifiers = "w393dp-h2400dp-xhdpi") fun account() = page("ha", "p-account", Screen.Account)
    @Test fun notices() = page("ha", "p-notices", Screen.Account, Screen.NoticesPage)
    @Test fun support() = page("ha", "p-support", Screen.Account, Screen.SupportPage)
    @Test fun ticket() = page("en", "p-ticket", Screen.Account, Screen.SupportPage, Screen.TicketPage("TKT-000123"))
    @Test @Config(qualifiers = "w393dp-h2000dp-xhdpi") fun newReport() = page("ha", "p-new-report", Screen.Orders, Screen.OrderPage(DELIVERED), Screen.NewTicketPage(DELIVERED, true))
    @Test fun refunds() = page("ha", "p-refunds", Screen.Account, Screen.RefundsPage)
    @Test fun saved() = page("ha", "p-saved", Screen.Account, Screen.SavedPage)
    @Test fun statement() = page("en", "p-statement", Screen.Account, Screen.StatementPage)
    @Test @Config(qualifiers = "w393dp-h2400dp-xhdpi") fun invoice() = page("en", "p-invoice", Screen.Orders, Screen.OrderPage(DELIVERED), Screen.InvoicePage(DELIVERED))
    @Test fun receipts() = page("ha", "p-receipts", Screen.Account, Screen.DebtReceiptsPage)
    @Test @Config(qualifiers = "w393dp-h2000dp-xhdpi") fun receipt() = page("en", "p-receipt", Screen.Account, Screen.DebtReceiptsPage, Screen.DebtReceiptPage("dr1"))
    @Test @Config(qualifiers = "w393dp-h2000dp-xhdpi") fun returning() = page("ha", "p-return", Screen.Orders, Screen.OrderPage(DELIVERED), Screen.ReturnPage(DELIVERED))

    // at night, and from right to left
    @Test @Config(qualifiers = "w393dp-h2400dp-night-xhdpi") fun orderAtNight() = page("en", "p-order-credit-dark", Screen.Orders, Screen.OrderPage(SHIPPED))
    @Test @Config(qualifiers = "w393dp-h1600dp-night-xhdpi") fun accountAtNight() = page("en", "p-account-dark", Screen.Account)
    @Test @Config(qualifiers = "w393dp-h2400dp-xhdpi") fun orderArabic() = page("ar", "p-order-credit-ar", Screen.Orders, Screen.OrderPage(SHIPPED))
    @Test fun ordersEnglish() = page("en", "p-orders-en", Screen.Orders)

    /** Signing in, before any shop: as someone with no account sees it first. */
    @Test fun signIn() {
        T.lang = "ha"
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        rule.setContent { StoreTheme { OverlayHost { AuthScreen() } } }
        rule.waitForIdle()
        shoot("p-sign-in")
    }
    /** The step after making an account: open the link sent by e-mail. */
    @Test fun verifyEmail() {
        T.lang = "ha"
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        rule.setContent { StoreTheme { OverlayHost { VerifyEmailScreen(onVerified = {}) } } }
        rule.waitForIdle()
        shoot("p-verify-email")
    }

    // ---------------------------------------------------------------- big letters, a small phone, right to left (24 Dec 2026)
    // The phone's letters made one and a half times as big (twice, on the front page) on a 360dp screen, and an Arabic phone:
    // what each screen must still show whole. These were broken (seen in pictures of the screens): the bulk price's quantity
    // stood a letter a line, "WhatsApp" read "Wh / ats / App", "Finished" a syllable a line, a step of an order ran into the
    // next, the report button and the shop's buttons were cut off, at twice the size the line at the top of the front page was
    // cut in half (and, on the first mended screens, the basket's sum read "₦62,9"), "+234..." read "234...+" right to left,
    // and an English message had its full stop at its start, its date "Dec, 06:59 22". Each fails on the old screens but one:
    // bigLettersHome - at one and a half times the old front page was whole too; it stays as a guard.

    /** How every piece of text with these words was laid out on the screen: its lines, and whether it was cut off. */
    private fun laidOut(text: String): List<androidx.compose.ui.text.TextLayoutResult> =
        rule.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes().map { node ->
            val results = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            node.config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action?.invoke(results)
            results.first()
        }.also { assertTrue("\"$text\" is on the screen", it.isNotEmpty()) }

    /**
     * Whether a piece of text is shown whole: not cut at its foot by too little room, not more lines than it may have, no line
     * ending in "...". (Not by its width: the test's account of a text is laid out again at the whole width it was allowed,
     * so any text shorter than its room reads as wider than the room it took - every short word would look cut off.)
     */
    private fun whole(l: androidx.compose.ui.text.TextLayoutResult) = !l.didOverflowHeight && (0 until l.lineCount).none { l.isLineEllipsized(it) }
    private fun told(l: androidx.compose.ui.text.TextLayoutResult) =
        "${l.lineCount} lines, ${l.size.height} of ${kotlin.math.ceil(l.multiParagraph.height).toInt()}px tall shown" + if ((0 until l.lineCount).any { l.isLineEllipsized(it) }) ", cut with ..." else ""

    @Test @Config(qualifiers = "w360dp-h1800dp-hdpi") fun bigLettersBulkPrices() = page("ha", "big-product", Screen.Home, Screen.ProductPage("p04"), scale = 1.5f) {
        laidOut("10 ko fiye").forEach { assertTrue("the bulk quantity on at most two lines, whole (${told(it)})", it.lineCount <= 2 && whole(it)) }
        laidOut("2 – 9").forEach { assertTrue("2 – 9 on one line (it was on ${it.lineCount})", it.lineCount == 1) }
    }
    @Test @Config(qualifiers = "w360dp-h2800dp-hdpi") fun bigLettersAccountLines() = page("ha", "big-account", Screen.Account, scale = 1.5f) {
        listOf("WhatsApp", "Kira shago").forEach { w -> laidOut(w).forEach { assertTrue("$w on one line (it was on ${it.lineCount})", it.lineCount == 1) } }
    }
    @Test @Config(qualifiers = "w360dp-h1400dp-hdpi") fun bigLettersOrderChips() = page("ha", "big-orders", Screen.Orders, scale = 1.5f) {
        listOf("Duka", "Masu gudana", "An gama").forEach { w -> laidOut(w).forEach { assertTrue("$w on one line (it was on ${it.lineCount})", it.lineCount == 1) } }
    }
    @Test @Config(qualifiers = "w360dp-h3400dp-hdpi") fun bigLettersOrderPage() = page("ha", "big-order", Screen.Orders, Screen.OrderPage(SHIPPED), scale = 1.5f) {
        listOf("An yi oda", "Ana shiryawa", "A hanya", "An kawo").forEach { w -> laidOut(w).forEach { assertTrue("the step \"$w\" whole (${told(it)})", whole(it)) } }
        listOf("Kai ƙarar matsalar wannan oda", "Kira shago", "WhatsApp").forEach { w -> laidOut(w).forEach { assertTrue("\"$w\" whole, not cut off (${told(it)})", whole(it)) } }
    }
    @Test @Config(qualifiers = "w360dp-h780dp-xhdpi") fun bigLettersHome() = home("ha", "big-home", scale = 1.5f) {
        laidOut("Kai wa Kano").forEach { assertTrue("where the goods go, whole (${told(it)})", whole(it)) }
        laidOut("₦62,900").forEach { assertTrue("the basket's sum, whole (${told(it)})", whole(it)) }
    }
    @Test @Config(qualifiers = "w360dp-h780dp-xhdpi") fun hugeLettersHome() = home("ha", "big-home-200", scale = 2f) {
        laidOut("Kai wa Kano").forEach { assertTrue("where the goods go, whole at twice the size - the line at the top grows (${told(it)})", whole(it)) }
        laidOut("₦62,900").forEach { assertTrue("the basket's sum, whole at twice the size - it read \"₦62,9\" (${told(it)})", whole(it)) }
    }
    /** Every piece of text holding [part], with how it was laid out. */
    private fun holding(part: String): List<Pair<String, androidx.compose.ui.text.TextLayoutResult>> =
        rule.onAllNodesWithText(part, substring = true, useUnmergedTree = true).fetchSemanticsNodes().map { node ->
            val results = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            node.config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action?.invoke(results)
            results.first().layoutInput.text.text to results.first()
        }.also { assertTrue("\"$part\" is on the screen", it.isNotEmpty()) }

    // Right to left these read what each text is given - a number or a date marked to be read left to right (the marks
    // U+2066 and U+2069 around it), a message told to take its direction from its own first letter - not where the test
    // machine says the letters fell: its measuring puts them left to right whatever the direction (on the old screens it
    // put an English message's full stop after the "12", where the picture of the same screen has it at the start).
    // The pictures (rtl-account, rtl-ticket) show where they fall.
    @Test @Config(qualifiers = "w393dp-h2400dp-xhdpi") fun arabicNumbersReadLeftToRight() = page("ar", "rtl-account", Screen.Account, check = {
        holding("2348030000000").forEach { (text, _) -> assertTrue("the number marked to be read left to right: $text", "\u2066+2348030000000\u2069" in text) }
    })
    @Test fun arabicKeepsAnEnglishMessageLeftToRight() = page("ar", "rtl-ticket", Screen.Account, Screen.SupportPage, Screen.TicketPage("TKT-000123"), check = {
        holding("not 12.").forEach { (_, l) ->
            val d = l.layoutInput.style.textDirection
            assertTrue("the message takes its direction from its own first letter (it was $d)", d == TextDirection.Content || d == TextDirection.ContentOrLtr || d == TextDirection.ContentOrRtl)
        }
        // the message's day and time kept together, as written: "22 Dec, 06:59", not "Dec, 06:59 22"
        holding("\u2066" + java.text.SimpleDateFormat("d MMM, HH:mm", java.util.Locale.US).format(java.util.Date(NOW - 2 * DAY)) + "\u2069")
    })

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
        private val NOW = System.currentTimeMillis()
        private const val HOUR = 3_600_000L
        private const val DAY = 24 * HOUR
        /** The trader: Amina Bello of Bello Stores, Kano - with credit, owing [owed] kobo. */
        private fun me(owed: Long = 12_000_000, overdue: Int = 0) = JSONObject()
            .put("profile", JSONObject().put("shopName", "Bello Stores").put("market", "Kasuwar Singer").put("state", "Kano").put("phone", "08031234567").put("name", "Amina Bello"))
            .put("credit", JSONObject().put("state", "APPROVED").put("limitKobo", 50_000_000).put("termDays", 14).put("owedKobo", owed).put("availableKobo", 50_000_000 - owed))
            .put("creditOffered", true).put("overdue", overdue).put("detailsSaved", true)

        private const val AWAITING = "STO-20261223-7F3A9C2E1B"
        private const val SHIPPED = "STO-20261220-2C8D4E6F0A"
        private const val PREPARING = "STO-20261222-1D3E5F7A9B"
        private const val DELIVERED = "STO-20261212-9E1F3A5B7C"
        private const val CANCELLED = "STO-20261205-4B6C8D0E2F"
        private fun line(id: String, qty: Int) = byId(id).let { p ->
            val each = com.salog.store.Pricing.unitPrice(p.priceKobo, p.tiers, qty)
            JSONObject().put("title", p.title).put("image", p.images.first()).put("qty", qty).put("unitPriceKobo", each).put("lineKobo", each * qty).put("unit", p.unit).put("productId", p.id)
        }
        private val TO_KANO = JSONObject().put("method", "COMPANY").put("state", "Kano").put("city", "Fagge").put("address", "Shop 14, Kasuwar Singer")
        private val AT_SHOP = JSONObject().put("method", "PICKUP").put("address", "12 Zoo Road, Kano")
        private fun order(id: String, status: String, ago: Long, lines: List<JSONObject>, delivery: JSONObject, deliveryKobo: Long, steps: List<Pair<String, Long>>, more: JSONObject.() -> Unit = {}): JSONObject {
            val goods = lines.sumOf { it.getLong("lineKobo") }
            return JSONObject().put("id", id).put("status", status).put("createdAt", NOW - ago).put("items", JSONArray(lines)).put("subtotalKobo", goods).put("deliveryKobo", deliveryKobo)
                .put("totalKobo", goods + deliveryKobo).put("delivery", delivery)
                .put("timeline", JSONArray(steps.map { (st, a) -> JSONObject().put("status", st).put("text", "").put("at", NOW - a) })).apply(more)
        }
        private val ORDERS by lazy { listOf(
            order(AWAITING, "AWAITING_PAYMENT", HOUR, listOf(line("p02", 2), line("p05", 5)), TO_KANO, 150_000, listOf("AWAITING_PAYMENT" to HOUR)) {
                put("payBy", NOW + 5 * HOUR); put("payUrl", "https://checkout.paystack.com/sampleonly01")
            },
            // on credit, on its way: ₦145,000, ₦25,000 paid, ₦120,000 left, due in 11 days
            order(SHIPPED, "SHIPPED", 3 * DAY, listOf(line("p04", 5), line("p12", 3), line("p09", 5)), TO_KANO, 225_000,
                listOf("PAID" to 3 * DAY, "PROCESSING" to 2 * DAY, "SHIPPED" to 5 * HOUR)) {
                put("pay", "CREDIT"); put("creditState", "OWED"); put("creditDueAt", NOW + 11 * DAY); put("creditPaidKobo", 2_500_000); put("creditRemainingKobo", 12_000_000); put("minPartKobo", 500_000)
                put("creditPayments", JSONArray(listOf(JSONObject().put("amountKobo", 2_500_000).put("by", "PAYSTACK").put("at", NOW - DAY)))); put("invoiceNo", "INV-000191")
                put("stage", "OUT_FOR_DELIVERY"); put("track", JSONObject().put("carrier", "Salog delivery - Musa").put("etaAt", NOW + DAY).put("note", "The driver calls before he arrives."))
            },
            order(PREPARING, "PROCESSING", DAY, listOf(line("p10", 2), line("p15", 1)), AT_SHOP, 0, listOf("PAID" to DAY, "PROCESSING" to 20 * HOUR)) { put("invoiceNo", "INV-000193") },
            order(DELIVERED, "DELIVERED", 11 * DAY, listOf(line("p03", 4), line("p13", 6)), AT_SHOP, 0,
                listOf("PAID" to 11 * DAY, "PROCESSING" to 11 * DAY - 3 * HOUR, "READY_FOR_PICKUP" to 10 * DAY, "DELIVERED" to 9 * DAY)) {
                put("invoiceNo", "INV-000184"); put("returnBy", NOW + 3 * DAY)
            },
            order(CANCELLED, "CANCELLED", 18 * DAY, listOf(line("p06", 3)), TO_KANO, 150_000, listOf("PAID" to 18 * DAY, "CANCELLED" to 17 * DAY)) {
                put("cancelReason", "Out of stock at the depot. Your money has been returned.")
            },
        ) }
        private fun notice(id: String, kind: String, title: String, body: String, order: String = "", ref: String = "", ago: Long, read: Boolean = false) =
            JSONObject().put("id", id).put("kind", kind).put("title", title).put("body", body).put("orderId", order).put("ref", ref).put("at", NOW - ago).put("read", read)
        private val TICKET = JSONObject().put("id", "TKT-000123").put("kind", "DISPUTE").put("category", "ORDER").put("subject", "One carton of soap is missing").put("orderId", DELIVERED)
            .put("status", "WAITING_FOR_CUSTOMER").put("createdAt", NOW - 2 * DAY).put("lastMessageAt", NOW - DAY).put("last", "We will send it with your next order. Is that all right?").put("unread", 1).put("resolution", "")
        // (a sample company for the papers: every figure on them is made up for these pictures)
        private val SELLER = JSONObject().put("name", "Salog Store").put("legalName", "Salog Store (sample)").put("address", "12 Zoo Road, Kano").put("phone", "0800 000 0000")
            .put("rcNo", "RC 000000").put("taxId", "00000000-0001").put("email", "store@example.com")
        private val BUYER = JSONObject().put("name", "Amina Bello").put("shopName", "Bello Stores").put("address", "Kasuwar Singer, Kano").put("phone", "0803 123 4567")
        private fun row(daysAgo: Int, kind: String, number: String, amount: Long, balance: Long) =
            JSONObject().put("at", NOW - daysAgo * DAY).put("kind", kind).put("number", number).put("amountKobo", amount).put("balanceKobo", balance)
        private val INVOICE: JSONObject get() {
            val o = ORDERS[3]
            val items = o.getJSONArray("items")
            val lines = (0 until items.length()).map { i -> items.getJSONObject(i).let { l -> JSONObject().put("title", l.getString("title")).put("qty", l.getInt("qty")).put("unit", l.getString("unit"))
                .put("unitPriceKobo", l.getLong("unitPriceKobo")).put("lineKobo", l.getLong("lineKobo")) } }
            val total = o.getLong("totalKobo")
            return JSONObject().put("number", "INV-000184").put("orderId", DELIVERED).put("date", NOW - 11 * DAY).put("status", "PAID").put("onCredit", false).put("dueAt", 0)
                .put("seller", SELLER).put("buyer", BUYER).put("lines", JSONArray(lines)).put("subtotalKobo", total).put("deliveryKobo", 0).put("deliveryMethod", "PICKUP").put("totalKobo", total)
                .put("paidKobo", total).put("balanceKobo", 0).put("title", "SALES RECEIPT").put("words", "Two hundred and seventy-eight thousand, eight hundred naira only")
                .put("receipts", JSONArray(listOf(JSONObject().put("number", "RCT-000412").put("at", NOW - 11 * DAY).put("amountKobo", total).put("by", "PAYSTACK").put("method", "").put("reference", "T583911020"))))
                .put("receiptNo", "RCT-000412").put("footer", "Thank you for buying from Salog Store.")
        }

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

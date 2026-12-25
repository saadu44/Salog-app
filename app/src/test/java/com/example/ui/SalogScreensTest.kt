package com.example.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import coil.Coil
import coil.ImageLoader
import coil.decode.DataSource
import coil.intercept.Interceptor
import coil.request.ImageResult
import coil.request.SuccessResult
import com.example.data.local.AppDatabase
import com.example.data.model.ChatMessage
import com.example.data.model.Comment
import com.example.data.model.Conversation
import com.example.data.model.EscrowStatus
import com.example.data.model.MessageType
import com.example.data.model.NotificationItem
import com.example.data.model.NotificationType
import com.example.data.model.Order
import com.example.data.model.OrderStatus
import com.example.data.model.Post
import com.example.data.model.Product
import com.example.data.model.SalogGroup
import com.example.data.model.SalogPage
import com.example.data.model.User
import com.example.data.repository.SalogRepository
import com.example.ui.home.PostDetailScreen
import com.example.ui.theme.SalogTheme
import kotlinx.coroutines.runBlocking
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
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI

/**
 * SALOG'S OWN SCREENS, DRAWN (24 December 2026): each main screen of the Salog app as a phone shows it - a 393 x 852 dp
 * screen at 420 dpi, in the app's own frame - with a small, made-up world in it (Amina Bello, who sells fabrics in Kano,
 * the people she follows, their posts, a market, her orders and chats), kept as a picture in build/screens (salog-*.png).
 * How a change to a screen is looked at without a phone; the shop's screens have had the same since December
 * (storecore StoreScreensTest).
 *
 * Nothing here reaches a server: every address the app calls is refused at once (NoNetwork), Firestore is shadowed out
 * for every test of this module (ShadowFirebaseFirestore), and pictures are drawn here (DrawnPictures). What a screen
 * shows comes from the phone's own store of posts, goods, orders and chats (Room), filled before each test - the same
 * store the app shows before the server has answered.
 */
@RunWith(RobolectricTestRunner::class)
// A plain Application, not Salog's: see WholeScreenTest (SalogApplication keeps a loop on the main thread that a Compose
// test waits on for ever). Nothing drawn here needs the app's start-up.
@Config(sdk = [34], qualifiers = "w393dp-h852dp-420dpi", application = android.app.Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SalogScreensTest {

    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private lateinit var repo: SalogRepository
    private var proxyBefore: ProxySelector? = null

    @Before fun world() {
        proxyBefore = ProxySelector.getDefault()
        ProxySelector.setDefault(NoNetwork)
        val context = rule.activity
        // a phone with a connection (the app's "No internet" bar reads the phone's own network state)
        try {
            val cm = context.getSystemService(android.net.ConnectivityManager::class.java)
            val caps = org.robolectric.shadows.ShadowNetworkCapabilities.newInstance()
            org.robolectric.Shadows.shadowOf(caps).addCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
            org.robolectric.Shadows.shadowOf(cm).setNetworkCapabilities(cm.activeNetwork, caps)
        } catch (e: Throwable) { }
        Coil.setImageLoader(ImageLoader.Builder(context).components { add(DrawnPictures(context)) }.build())
        // (Firebase, as on a phone whose sign-in has not been checked yet: the screens ask it who is signed in)
        try {
            if (com.google.firebase.FirebaseApp.getApps(context).isEmpty()) com.google.firebase.FirebaseApp.initializeApp(context, com.google.firebase.FirebaseOptions.Builder()
                .setApplicationId("1:000000000000:android:0000000000000000").setApiKey("AIzaTestOnlyNotAKey000000000000000000000").setProjectId("salog-screens-test").build())
        } catch (e: Exception) { }
        // a store of its own for each test (the app keeps one for the whole process)
        try {
            val f = AppDatabase::class.java.getDeclaredField("INSTANCE").apply { isAccessible = true }
            (f.get(null) as? AppDatabase)?.close()
            f.set(null, null)
        } catch (e: Exception) { }
        context.getSharedPreferences("salog_auth_prefs", Context.MODE_PRIVATE).edit()
            .putString("authenticated_user_id", ME.id).putString("authenticated_username", ME.username)
            .putString("authenticated_display_name", ME.displayName).putBoolean("user_has_signed_out", false).commit()
        val db = AppDatabase.getDatabase(context)
        runBlocking {
            db.userDao().insertUser(ME)
            db.postDao().insertPosts(POSTS)
            db.commentDao().insertComments(COMMENTS)
            db.productDao().insertProducts(PRODUCTS)
            ORDERS.forEach { db.orderDao().insertOrder(it) }
            CONVERSATIONS.forEach { db.chatDao().insertConversation(it) }
            MESSAGES.forEach { db.chatDao().insertMessage(it) }
            NOTICES.forEach { db.notificationDao().insertNotification(it) }
            db.communityDao().insertPages(PAGES)
            db.communityDao().insertGroups(GROUPS)
        }
        // chats are "new" when their last message came after the phone first counted (2 hours ago here): Musa's is
        context.getSharedPreferences("salog_chat_read", Context.MODE_PRIVATE).edit().clear().putLong("_baseline", NOW - 2 * HOUR).commit()
        com.example.ui.chat.ChatReadStore::class.java.getDeclaredField("prefs").apply { isAccessible = true }.set(null, null)
        repo = SalogRepository(context)
    }

    @After fun back() {
        ProxySelector.setDefault(proxyBefore)
        com.salog.store.T.lang = "en"
    }

    private fun shoot(name: String) {
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(1500)
        rule.waitForIdle()
        // the pictures are drawn on Coil's own threads: a little real time for them to arrive, then their fade-in
        repeat(4) {
            Thread.sleep(250)
            rule.waitForIdle()
            rule.mainClock.advanceTimeBy(400)
        }
        rule.waitForIdle()
        // drawn by the views themselves onto a picture (as View.drawToBitmap does): Compose's own capture waits for a frame
        // to be committed to the screen, which never happens under Robolectric
        val view = rule.activity.window.decorView
        lateinit var picture: Bitmap
        rule.runOnUiThread {
            picture = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(picture)
            // every window, in the order they opened: the screen, then any dialog or menu over it (an order's details)
            for (root in windowRoots().ifEmpty { listOf(view) }) {
                if (root.width == 0 || root.height == 0) continue
                val at = IntArray(2).also { root.getLocationOnScreen(it) }
                canvas.save()
                canvas.translate(at[0].toFloat(), at[1].toFloat())
                root.draw(canvas)
                canvas.restore()
            }
        }
        val dir = File("build/screens").apply { mkdirs() }
        File(dir, "salog-$name.png").outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue("$name: something was drawn", picture.width > 100 && picture.height > 100)
    }

    /** The root view of each window now open (Android's own list of them). */
    private fun windowRoots(): List<android.view.View> = try {
        val global = Class.forName("android.view.WindowManagerGlobal")
        val instance = global.getMethod("getInstance").invoke(null)
        val views = global.getDeclaredField("mViews").apply { isAccessible = true }.get(instance)
        @Suppress("UNCHECKED_CAST")
        (views as List<android.view.View>).filter { it.isAttachedToWindow && it.visibility == android.view.View.VISIBLE }
    } catch (e: Throwable) { emptyList() }

    /** One screen, in the app's theme: [scale] as the phone's own "font size" setting would make its letters; [lang] the
     *  language it speaks (Arabic laid out from right to left, as MainActivity does it). */
    private fun screen(name: String, dark: Boolean = false, scale: Float = 1f, lang: String = "en", content: @Composable () -> Unit) {
        // (the bare test activity has a bar with its class name across the top: not part of any screen of the app)
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        com.salog.store.T.lang = lang
        rule.setContent {
            val d = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(d.density, d.fontScale * scale),
                androidx.compose.ui.platform.LocalLayoutDirection provides
                    if (com.salog.store.T.rtl) androidx.compose.ui.unit.LayoutDirection.Rtl else androidx.compose.ui.unit.LayoutDirection.Ltr) {
                SalogTheme(darkTheme = dark) {
                    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                        com.salog.store.ui.OverlayHost { content() }
                    }
                }
            }
        }
        shoot(name)
    }

    private fun app(name: String, at: SalogScreen, dark: Boolean = false, scale: Float = 1f, productId: String? = null, chatId: String? = null,
                    orderId: String? = null, pageId: String? = null, lang: String = "en") =
        screen(name, dark, scale, lang) {
            MainApp(repository = repo, isDarkMode = dark, initialScreen = at, initialProductId = productId, initialChatConversationId = chatId,
                initialOrderId = orderId, initialPageId = pageId)
        }

    // ---------------------------------------------------------------- home and posts
    @Test fun home() = app("home", SalogScreen.HOME)
    @Test @Config(qualifiers = NARROW) fun homeNarrow() = app("home-narrow", SalogScreen.HOME)
    @Test fun homeDark() = app("home-dark", SalogScreen.HOME, dark = true)
    @Test @Config(qualifiers = "w360dp-h800dp-hdpi") fun homeBigLetters() = app("home-big", SalogScreen.HOME, scale = 1.5f)
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun post() = screen("post") { PostDetailScreen(postId = "post_1", repository = repo, onBack = {}) }
    @Test fun createPost() = app("create-post", SalogScreen.CREATE_POST)
    @Test fun createPostDark() = app("create-post-dark", SalogScreen.CREATE_POST, dark = true)
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun postDark() = screen("post-dark", dark = true) { PostDetailScreen(postId = "post_1", repository = repo, onBack = {}) }
    @Test fun search() = app("search", SalogScreen.POST_SEARCH)
    @Test @Config(qualifiers = "w360dp-h1500dp-hdpi") fun postBigLetters() = screen("post-big", scale = 1.5f) { PostDetailScreen(postId = "post_1", repository = repo, onBack = {}) }
    @Test @Config(qualifiers = BIG) fun createPostBigLetters() = app("create-post-big", SalogScreen.CREATE_POST, scale = 1.5f)
    @Test fun videos() = app("videos", SalogScreen.VIDEOS)

    // ---------------------------------------------------------------- the market and orders
    @Test fun market() = app("market", SalogScreen.MARKETPLACE)
    @Test fun marketDark() = app("market-dark", SalogScreen.MARKETPLACE, dark = true)
    @Test @Config(qualifiers = "w360dp-h800dp-hdpi") fun marketBigLetters() = app("market-big", SalogScreen.MARKETPLACE, scale = 1.5f)
    @Test @Config(qualifiers = "w393dp-h1800dp-xhdpi") fun product() = app("product", SalogScreen.PRODUCT_DETAIL, productId = "prod_phone")
    @Test fun orders() = app("orders", SalogScreen.ORDER_CENTER)
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun shop() = app("shop", SalogScreen.SELLER_DASHBOARD)
    @Test fun wallet() = app("wallet", SalogScreen.WALLET)
    @Test fun walletDark() = app("wallet-dark", SalogScreen.WALLET, dark = true)
    @Test @Config(qualifiers = "w393dp-h1800dp-xhdpi") fun productDark() = app("product-dark", SalogScreen.PRODUCT_DETAIL, dark = true, productId = "prod_phone")
    @Test fun ordersDark() = app("orders-dark", SalogScreen.ORDER_CENTER, dark = true)
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun orderDetailDark() = app("order-detail-dark", SalogScreen.ORDER_CENTER, dark = true, orderId = "ord_00a1b2")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun shopDark() = app("shop-dark", SalogScreen.SELLER_DASHBOARD, dark = true)
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun orderDetail() = app("order-detail", SalogScreen.ORDER_CENTER, orderId = "ord_00a1b2")
    @Test @Config(qualifiers = NARROW) fun marketNarrow() = app("market-narrow", SalogScreen.MARKETPLACE)
    @Test @Config(qualifiers = "w320dp-h1700dp-xhdpi") fun productNarrow() = app("product-narrow", SalogScreen.PRODUCT_DETAIL, productId = "prod_phone")
    @Test @Config(qualifiers = "w360dp-h1500dp-hdpi") fun productBigLetters() = app("product-big", SalogScreen.PRODUCT_DETAIL, scale = 1.5f, productId = "prod_phone")
    @Test @Config(qualifiers = NARROW) fun ordersNarrow() = app("orders-narrow", SalogScreen.ORDER_CENTER)
    @Test @Config(qualifiers = BIG) fun ordersBigLetters() = app("orders-big", SalogScreen.ORDER_CENTER, scale = 1.5f)
    @Test @Config(qualifiers = BIG) fun shopBigLetters() = app("shop-big", SalogScreen.SELLER_DASHBOARD, scale = 1.5f)
    @Test @Config(qualifiers = BIG) fun walletBigLetters() = app("wallet-big", SalogScreen.WALLET, scale = 1.5f)

    // ---------------------------------------------------------------- chats and notices
    @Test fun chats() = app("chats", SalogScreen.CHAT)
    @Test fun chatsDark() = app("chats-dark", SalogScreen.CHAT, dark = true)
    @Test fun chatDark() = app("chat-dark", SalogScreen.CHAT, dark = true, chatId = "conv_musa")
    @Test fun chat() = app("chat", SalogScreen.CHAT, chatId = "conv_musa")
    @Test @Config(qualifiers = "w360dp-h800dp-hdpi") fun chatBigLetters() = app("chat-big", SalogScreen.CHAT, scale = 1.5f, chatId = "conv_musa")
    @Test fun notices() = app("notices", SalogScreen.NOTIFICATIONS)
    @Test fun noticesDark() = app("notices-dark", SalogScreen.NOTIFICATIONS, dark = true)
    @Test @Config(qualifiers = NARROW) fun chatsNarrow() = app("chats-narrow", SalogScreen.CHAT)
    @Test @Config(qualifiers = NARROW) fun chatNarrow() = app("chat-narrow", SalogScreen.CHAT, chatId = "conv_musa")
    @Test @Config(qualifiers = BIG) fun noticesBigLetters() = app("notices-big", SalogScreen.NOTIFICATIONS, scale = 1.5f)

    // ---------------------------------------------------------------- profile, groups and pages
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun profile() = app("profile", SalogScreen.PROFILE)
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun profileDark() = app("profile-dark", SalogScreen.PROFILE, dark = true)
    @Test fun settings() = screen("settings") { com.example.ui.profile.ProfileSettingsList(onHelp = {}, onBlueTick = {}, onBlocked = {}, onSignOut = {}) }
    @Test fun settingsDark() = screen("settings-dark", dark = true) { com.example.ui.profile.ProfileSettingsList(onHelp = {}, onBlueTick = {}, onBlocked = {}, onSignOut = {}) }
    @Test @Config(qualifiers = "w360dp-h800dp-hdpi") fun profileBigLetters() = app("profile-big", SalogScreen.PROFILE, scale = 1.5f)
    @Test fun groupsAndPages() = app("groups-pages", SalogScreen.GROUPS_PAGES)
    @Test fun groupsAndPagesDark() = app("groups-pages-dark", SalogScreen.GROUPS_PAGES, dark = true)
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun pageDark() = app("page-dark", SalogScreen.GROUPS_PAGES, dark = true, pageId = "page_kfh")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun page() = app("page", SalogScreen.GROUPS_PAGES, pageId = "page_kfh")
    @Test @Config(qualifiers = "w320dp-h1400dp-xhdpi") fun profileNarrow() = app("profile-narrow", SalogScreen.PROFILE)
    @Test @Config(qualifiers = NARROW) fun groupsAndPagesNarrow() = app("groups-pages-narrow", SalogScreen.GROUPS_PAGES)

    // ---------------------------------------------------------------- signing up and in
    @Test fun signUp() {
        val auth = com.example.ui.auth.AuthViewModel(rule.activity.application)
        screen("sign-up") { com.example.ui.auth.SignUpScreen(authViewModel = auth, onNavigateToLogin = {}) }
    }
    @Test fun logIn() {
        val auth = com.example.ui.auth.AuthViewModel(rule.activity.application)
        screen("log-in") { com.example.ui.auth.LoginScreen(authViewModel = auth, onNavigateToSignUp = {}) }
    }
    @Test fun signUpDark() {
        val auth = com.example.ui.auth.AuthViewModel(rule.activity.application)
        screen("sign-up-dark", dark = true) { com.example.ui.auth.SignUpScreen(authViewModel = auth, onNavigateToLogin = {}) }
    }
    @Test fun logInDark() {
        val auth = com.example.ui.auth.AuthViewModel(rule.activity.application)
        screen("log-in-dark", dark = true) { com.example.ui.auth.LoginScreen(authViewModel = auth, onNavigateToSignUp = {}) }
    }
    // ---------------------------------------------------------------- a first look, and other languages
    @Test fun onboarding() = screen("onboarding") { com.example.ui.auth.OnboardingScreen(onGetStarted = {}, onHaveAccount = {}) }
    @Test fun onboardingHausa() = screen("onboarding-ha", lang = "ha") { com.example.ui.auth.OnboardingScreen(onGetStarted = {}, onHaveAccount = {}) }
    @Test fun onboardingDark() = screen("onboarding-dark", dark = true) { com.example.ui.auth.OnboardingScreen(onGetStarted = {}, onHaveAccount = {}) }
    @Test fun onboardingLastHausa() = screen("onboarding-ha-3", lang = "ha") { com.example.ui.auth.OnboardingScreen(onGetStarted = {}, onHaveAccount = {}, startPage = 2) }
    @Test fun homeHausa() = app("home-ha", SalogScreen.HOME, lang = "ha")
    @Test fun homeArabic() = app("home-ar", SalogScreen.HOME, lang = "ar")
    @Test fun marketHausa() = app("market-ha", SalogScreen.MARKETPLACE, lang = "ha")
    @Test fun marketFrench() = app("market-fr", SalogScreen.MARKETPLACE, lang = "fr")
    @Test fun chatsHausa() = app("chats-ha", SalogScreen.CHAT, lang = "ha")
    @Test fun chatArabic() = app("chat-ar", SalogScreen.CHAT, chatId = "conv_musa", lang = "ar")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun profileHausa() = app("profile-ha", SalogScreen.PROFILE, lang = "ha")
    // PHONE NUMBER AND SIGNING IN (25 Dec 2026): a number not yet confirmed (WhatsApp open), and one confirmed
    @Test fun phoneSettings() = screen("phone") { com.example.ui.profile.PhoneSettingsBody(com.example.ui.profile.PhoneState("08031234567", verified = false, whatsapp = true, number = "2348000000000")) }
    @Test fun phoneSettingsConfirmed() = screen("phone-confirmed") { com.example.ui.profile.PhoneSettingsBody(com.example.ui.profile.PhoneState("08031234567", verified = true, whatsapp = true), note = "Your number is confirmed.") }
    @Test fun phoneSettingsWaiting() = screen("phone-waiting", lang = "ha") { com.example.ui.profile.PhoneSettingsBody(com.example.ui.profile.PhoneState("08031234567", verified = false, whatsapp = true), waiting = true) }
    @Test fun phoneSettingsHausa() = screen("phone-ha", lang = "ha") { com.example.ui.profile.PhoneSettingsBody(com.example.ui.profile.PhoneState("08031234567", verified = false, whatsapp = true)) }
    @Test fun phoneSettingsArabic() = screen("phone-ar", lang = "ar") { com.example.ui.profile.PhoneSettingsBody(com.example.ui.profile.PhoneState("+447700900123", verified = true, whatsapp = true)) }
    @Test fun phoneSettingsYoruba() = screen("phone-yo", lang = "yo") { com.example.ui.profile.PhoneSettingsBody(com.example.ui.profile.PhoneState("08031234567", verified = false, whatsapp = false)) }
    @Test fun phoneSettingsIgbo() = screen("phone-ig", lang = "ig") { com.example.ui.profile.PhoneSettingsBody(com.example.ui.profile.PhoneState("08031234567", verified = false, whatsapp = true)) }
    @Test fun phoneSettingsFrench() = screen("phone-fr", lang = "fr") { com.example.ui.profile.PhoneSettingsBody(com.example.ui.profile.PhoneState("", whatsapp = true)) }
    @Test fun phoneWordsHausa() {
        com.salog.store.T.lang = "ha"
        // the message the person sends: in the language, with the code (the server finds the six digits in it)
        val sent = com.example.ui.auth.WhatsAppProof.message("login", "042917")
        assertTrue(sent, sent.startsWith("Lambar tabbatarwa ta Salog: 042917."))
        assertTrue(com.example.ui.auth.WhatsAppProof.message("verify", "042917").contains("042917"))
        assertTrue(com.example.util.tr(com.example.ui.auth.WhatsAppProof.said("other_number")).startsWith("Saƙon ya fito daga wata lambar WhatsApp"))
        // deliveries: a Nigerian mobile number, as at sign-up, kept as GIGL takes it
        assertTrue(com.example.util.nigerianMobile("+234 803 123 4567") == "08031234567")
        assertTrue(com.example.util.nigerianMobile("0803 123 4567") == "08031234567")
        assertTrue(com.example.util.nigerianMobile("12345") == null)
        assertTrue(com.example.util.nigerianMobile("+44 7700 900123") == null)
        com.salog.store.T.lang = "en"
    }
    @Test fun settingsHausa() = screen("settings-ha", lang = "ha") { com.example.ui.profile.ProfileSettingsList(onHelp = {}, onBlueTick = {}, onBlocked = {}, onSignOut = {}) }
    @Test fun settingsArabic() = screen("settings-ar", lang = "ar") { com.example.ui.profile.ProfileSettingsList(onHelp = {}, onBlueTick = {}, onBlocked = {}, onSignOut = {}) }
    @Test fun ordersYoruba() = app("orders-yo", SalogScreen.ORDER_CENTER, lang = "yo")
    @Test fun noticesIgbo() = app("notices-ig", SalogScreen.NOTIFICATIONS, lang = "ig")
    // forms that were white at night until 25 Dec 2026 (their fields typed in the dark theme's light colour)
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun checkoutDark() = screen("checkout-dark", dark = true) {
        com.example.ui.marketplace.CheckoutSheet(product = PRODUCTS[0], quantity = 1, repository = repo, onDismiss = {}, onSuccess = {})
    }
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun checkoutHausa() = screen("checkout-ha", lang = "ha") {
        com.example.ui.marketplace.CheckoutSheet(product = PRODUCTS[0], quantity = 1, repository = repo, onDismiss = {}, onSuccess = {})
    }
    @Test @Config(qualifiers = "w393dp-h1900dp-xhdpi") fun sellDark() = screen("sell-dark", dark = true) {
        com.example.ui.marketplace.ProductUploadDialog(currentUser = ME, onDismissRequest = {}, onProductUploaded = {}, repository = repo)
    }
    @Test @Config(qualifiers = "w393dp-h1900dp-xhdpi") fun sellFrench() = screen("sell-fr", lang = "fr") {
        com.example.ui.marketplace.ProductUploadDialog(currentUser = ME, onDismissRequest = {}, onProductUploaded = {}, repository = repo)
    }
    @Test fun logInHausa() {
        val auth = com.example.ui.auth.AuthViewModel(rule.activity.application)
        screen("log-in-ha", lang = "ha") { com.example.ui.auth.LoginScreen(authViewModel = auth, onNavigateToSignUp = {}) }
    }

    // ---------------------------------------------------------------- every main screen in each language (25 Dec 2026)
    @Test fun tourHomeFr() = app("home-fr", SalogScreen.HOME, lang = "fr")
    @Test fun tourHomeYo() = app("home-yo", SalogScreen.HOME, lang = "yo")
    @Test fun tourHomeIg() = app("home-ig", SalogScreen.HOME, lang = "ig")
    @Test fun tourMarketAr() = app("market-ar", SalogScreen.MARKETPLACE, lang = "ar")
    @Test fun tourMarketYo() = app("market-yo", SalogScreen.MARKETPLACE, lang = "yo")
    @Test fun tourMarketIg() = app("market-ig", SalogScreen.MARKETPLACE, lang = "ig")
    @Test @Config(qualifiers = "w393dp-h1800dp-xhdpi") fun tourProductHa() = app("product-ha", SalogScreen.PRODUCT_DETAIL, productId = "prod_phone", lang = "ha")
    @Test @Config(qualifiers = "w393dp-h1800dp-xhdpi") fun tourProductFr() = app("product-fr", SalogScreen.PRODUCT_DETAIL, productId = "prod_phone", lang = "fr")
    @Test @Config(qualifiers = "w393dp-h1800dp-xhdpi") fun tourProductAr() = app("product-ar", SalogScreen.PRODUCT_DETAIL, productId = "prod_phone", lang = "ar")
    @Test @Config(qualifiers = "w393dp-h1800dp-xhdpi") fun tourProductYo() = app("product-yo", SalogScreen.PRODUCT_DETAIL, productId = "prod_phone", lang = "yo")
    @Test @Config(qualifiers = "w393dp-h1800dp-xhdpi") fun tourProductIg() = app("product-ig", SalogScreen.PRODUCT_DETAIL, productId = "prod_phone", lang = "ig")
    @Test fun tourOrdersHa() = app("orders-ha", SalogScreen.ORDER_CENTER, lang = "ha")
    @Test fun tourOrdersFr() = app("orders-fr", SalogScreen.ORDER_CENTER, lang = "fr")
    @Test fun tourOrdersAr() = app("orders-ar", SalogScreen.ORDER_CENTER, lang = "ar")
    @Test fun tourOrdersIg() = app("orders-ig", SalogScreen.ORDER_CENTER, lang = "ig")
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourOrderDetailHa() = app("order-detail-ha", SalogScreen.ORDER_CENTER, orderId = "ord_00a1b2", lang = "ha")
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourOrderDetailFr() = app("order-detail-fr", SalogScreen.ORDER_CENTER, orderId = "ord_00a1b2", lang = "fr")
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourOrderDetailAr() = app("order-detail-ar", SalogScreen.ORDER_CENTER, orderId = "ord_00a1b2", lang = "ar")
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourOrderDetailYo() = app("order-detail-yo", SalogScreen.ORDER_CENTER, orderId = "ord_00a1b2", lang = "yo")
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourOrderDetailIg() = app("order-detail-ig", SalogScreen.ORDER_CENTER, orderId = "ord_00a1b2", lang = "ig")
    @Test fun tourChatsFr() = app("chats-fr", SalogScreen.CHAT, lang = "fr")
    @Test fun tourChatsAr() = app("chats-ar", SalogScreen.CHAT, lang = "ar")
    @Test fun tourChatsYo() = app("chats-yo", SalogScreen.CHAT, lang = "yo")
    @Test fun tourChatsIg() = app("chats-ig", SalogScreen.CHAT, lang = "ig")
    @Test fun tourChatHa() = app("chat-ha", SalogScreen.CHAT, chatId = "conv_musa", lang = "ha")
    @Test fun tourChatFr() = app("chat-fr", SalogScreen.CHAT, chatId = "conv_musa", lang = "fr")
    @Test fun tourChatYo() = app("chat-yo", SalogScreen.CHAT, chatId = "conv_musa", lang = "yo")
    @Test fun tourChatIg() = app("chat-ig", SalogScreen.CHAT, chatId = "conv_musa", lang = "ig")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourProfileFr() = app("profile-fr", SalogScreen.PROFILE, lang = "fr")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourProfileAr() = app("profile-ar", SalogScreen.PROFILE, lang = "ar")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourProfileYo() = app("profile-yo", SalogScreen.PROFILE, lang = "yo")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourProfileIg() = app("profile-ig", SalogScreen.PROFILE, lang = "ig")
    @Test fun tourSettingsFr() = screen("settings-fr", lang = "fr") { com.example.ui.profile.ProfileSettingsList(onHelp = {}, onBlueTick = {}, onBlocked = {}, onSignOut = {}) }
    @Test fun tourSettingsYo() = screen("settings-yo", lang = "yo") { com.example.ui.profile.ProfileSettingsList(onHelp = {}, onBlueTick = {}, onBlocked = {}, onSignOut = {}) }
    @Test fun tourSettingsIg() = screen("settings-ig", lang = "ig") { com.example.ui.profile.ProfileSettingsList(onHelp = {}, onBlueTick = {}, onBlocked = {}, onSignOut = {}) }
    @Test @Config(qualifiers = "w393dp-h1900dp-xhdpi") fun tourSellHa() = screen("sell-ha", lang = "ha") { com.example.ui.marketplace.ProductUploadDialog(currentUser = ME, onDismissRequest = {}, onProductUploaded = {}, repository = repo) }
    @Test @Config(qualifiers = "w393dp-h1900dp-xhdpi") fun tourSellAr() = screen("sell-ar", lang = "ar") { com.example.ui.marketplace.ProductUploadDialog(currentUser = ME, onDismissRequest = {}, onProductUploaded = {}, repository = repo) }
    @Test @Config(qualifiers = "w393dp-h1900dp-xhdpi") fun tourSellYo() = screen("sell-yo", lang = "yo") { com.example.ui.marketplace.ProductUploadDialog(currentUser = ME, onDismissRequest = {}, onProductUploaded = {}, repository = repo) }
    @Test @Config(qualifiers = "w393dp-h1900dp-xhdpi") fun tourSellIg() = screen("sell-ig", lang = "ig") { com.example.ui.marketplace.ProductUploadDialog(currentUser = ME, onDismissRequest = {}, onProductUploaded = {}, repository = repo) }
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourCheckoutFr() = screen("checkout-fr", lang = "fr") { com.example.ui.marketplace.CheckoutSheet(product = PRODUCTS[0], quantity = 1, repository = repo, onDismiss = {}, onSuccess = {}) }
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourCheckoutAr() = screen("checkout-ar", lang = "ar") { com.example.ui.marketplace.CheckoutSheet(product = PRODUCTS[0], quantity = 1, repository = repo, onDismiss = {}, onSuccess = {}) }
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourCheckoutYo() = screen("checkout-yo", lang = "yo") { com.example.ui.marketplace.CheckoutSheet(product = PRODUCTS[0], quantity = 1, repository = repo, onDismiss = {}, onSuccess = {}) }
    @Test @Config(qualifiers = "w393dp-h1700dp-xhdpi") fun tourCheckoutIg() = screen("checkout-ig", lang = "ig") { com.example.ui.marketplace.CheckoutSheet(product = PRODUCTS[0], quantity = 1, repository = repo, onDismiss = {}, onSuccess = {}) }
    @Test @Config(qualifiers = "w393dp-h1100dp-xhdpi") fun tourSignUpHa() { val auth = com.example.ui.auth.AuthViewModel(rule.activity.application); screen("sign-up-ha", lang = "ha") { com.example.ui.auth.SignUpScreen(authViewModel = auth, onNavigateToLogin = {}) } }
    @Test @Config(qualifiers = "w393dp-h1100dp-xhdpi") fun tourSignUpFr() { val auth = com.example.ui.auth.AuthViewModel(rule.activity.application); screen("sign-up-fr", lang = "fr") { com.example.ui.auth.SignUpScreen(authViewModel = auth, onNavigateToLogin = {}) } }
    @Test @Config(qualifiers = "w393dp-h1100dp-xhdpi") fun tourSignUpAr() { val auth = com.example.ui.auth.AuthViewModel(rule.activity.application); screen("sign-up-ar", lang = "ar") { com.example.ui.auth.SignUpScreen(authViewModel = auth, onNavigateToLogin = {}) } }
    @Test @Config(qualifiers = "w393dp-h1100dp-xhdpi") fun tourSignUpYo() { val auth = com.example.ui.auth.AuthViewModel(rule.activity.application); screen("sign-up-yo", lang = "yo") { com.example.ui.auth.SignUpScreen(authViewModel = auth, onNavigateToLogin = {}) } }
    @Test @Config(qualifiers = "w393dp-h1100dp-xhdpi") fun tourSignUpIg() { val auth = com.example.ui.auth.AuthViewModel(rule.activity.application); screen("sign-up-ig", lang = "ig") { com.example.ui.auth.SignUpScreen(authViewModel = auth, onNavigateToLogin = {}) } }
    @Test fun tourGroupsPagesHa() = app("groups-pages-ha", SalogScreen.GROUPS_PAGES, lang = "ha")
    @Test fun tourGroupsPagesFr() = app("groups-pages-fr", SalogScreen.GROUPS_PAGES, lang = "fr")
    @Test fun tourGroupsPagesAr() = app("groups-pages-ar", SalogScreen.GROUPS_PAGES, lang = "ar")
    @Test fun tourGroupsPagesYo() = app("groups-pages-yo", SalogScreen.GROUPS_PAGES, lang = "yo")
    @Test fun tourGroupsPagesIg() = app("groups-pages-ig", SalogScreen.GROUPS_PAGES, lang = "ig")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourPageHa() = app("page-ha", SalogScreen.GROUPS_PAGES, pageId = "page_kfh", lang = "ha")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourPageFr() = app("page-fr", SalogScreen.GROUPS_PAGES, pageId = "page_kfh", lang = "fr")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourPageAr() = app("page-ar", SalogScreen.GROUPS_PAGES, pageId = "page_kfh", lang = "ar")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourPageYo() = app("page-yo", SalogScreen.GROUPS_PAGES, pageId = "page_kfh", lang = "yo")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourPageIg() = app("page-ig", SalogScreen.GROUPS_PAGES, pageId = "page_kfh", lang = "ig")
    @Test fun tourNoticesHa() = app("notices-ha", SalogScreen.NOTIFICATIONS, lang = "ha")
    @Test fun tourNoticesFr() = app("notices-fr", SalogScreen.NOTIFICATIONS, lang = "fr")
    @Test fun tourNoticesAr() = app("notices-ar", SalogScreen.NOTIFICATIONS, lang = "ar")
    @Test fun tourNoticesYo() = app("notices-yo", SalogScreen.NOTIFICATIONS, lang = "yo")
    @Test fun tourWalletHa() = app("wallet-ha", SalogScreen.WALLET, lang = "ha")
    @Test fun tourWalletFr() = app("wallet-fr", SalogScreen.WALLET, lang = "fr")
    @Test fun tourWalletAr() = app("wallet-ar", SalogScreen.WALLET, lang = "ar")
    @Test fun tourWalletYo() = app("wallet-yo", SalogScreen.WALLET, lang = "yo")
    @Test fun tourWalletIg() = app("wallet-ig", SalogScreen.WALLET, lang = "ig")
    @Test fun tourCreatePostHa() = app("create-post-ha", SalogScreen.CREATE_POST, lang = "ha")
    @Test fun tourCreatePostFr() = app("create-post-fr", SalogScreen.CREATE_POST, lang = "fr")
    @Test fun tourCreatePostAr() = app("create-post-ar", SalogScreen.CREATE_POST, lang = "ar")
    @Test fun tourCreatePostYo() = app("create-post-yo", SalogScreen.CREATE_POST, lang = "yo")
    @Test fun tourCreatePostIg() = app("create-post-ig", SalogScreen.CREATE_POST, lang = "ig")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourShopHa() = app("shop-ha", SalogScreen.SELLER_DASHBOARD, lang = "ha")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourShopFr() = app("shop-fr", SalogScreen.SELLER_DASHBOARD, lang = "fr")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourShopAr() = app("shop-ar", SalogScreen.SELLER_DASHBOARD, lang = "ar")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourShopYo() = app("shop-yo", SalogScreen.SELLER_DASHBOARD, lang = "yo")
    @Test @Config(qualifiers = "w393dp-h1500dp-xhdpi") fun tourShopIg() = app("shop-ig", SalogScreen.SELLER_DASHBOARD, lang = "ig")
    @Test fun tourVideosHa() = app("videos-ha", SalogScreen.VIDEOS, lang = "ha")
    @Test fun tourVideosFr() = app("videos-fr", SalogScreen.VIDEOS, lang = "fr")
    @Test fun tourVideosAr() = app("videos-ar", SalogScreen.VIDEOS, lang = "ar")
    @Test fun tourVideosYo() = app("videos-yo", SalogScreen.VIDEOS, lang = "yo")
    @Test fun tourVideosIg() = app("videos-ig", SalogScreen.VIDEOS, lang = "ig")
    @Test fun tourOnboardingFr() = screen("onboarding-fr", lang = "fr") { com.example.ui.auth.OnboardingScreen(onGetStarted = {}, onHaveAccount = {}) }
    @Test fun tourOnboardingAr() = screen("onboarding-ar", lang = "ar") { com.example.ui.auth.OnboardingScreen(onGetStarted = {}, onHaveAccount = {}) }
    @Test fun tourOnboardingYo() = screen("onboarding-yo", lang = "yo") { com.example.ui.auth.OnboardingScreen(onGetStarted = {}, onHaveAccount = {}) }
    @Test fun tourOnboardingIg() = screen("onboarding-ig", lang = "ig") { com.example.ui.auth.OnboardingScreen(onGetStarted = {}, onHaveAccount = {}) }

    /** Every sentence that has a translation has one in each language, and the {n} of a pattern are all said. */
    @Test fun everyTranslationIsWhole() {
        val text = javaClass.classLoader!!.getResourceAsStream("i18n/salog-strings.json")!!.bufferedReader(Charsets.UTF_8).use { it.readText() }
        val o = org.json.JSONObject(text)
        val langs = o.getJSONArray("langs")
        assertTrue("five languages", langs.length() == 5)
        val exact = o.getJSONObject("exact")
        for (k in exact.keys()) {
            val a = exact.getJSONArray(k)
            assertTrue("$k: one for each language", a.length() == 5)
            for (i in 0 until a.length()) assertTrue("$k: nothing empty", a.getString(i).isNotBlank())
        }
        val ps = o.getJSONArray("patterns")
        for (i in 0 until ps.length()) {
            val p = ps.getJSONObject(i)
            val holes = Regex("\\{\\d\\}").findAll(p.getString("en")).map { it.value }.sorted().toList()
            val tr = p.getJSONArray("tr")
            for (j in 0 until tr.length()) assertTrue("${p.getString("en")}: every {n} said", Regex("\\{\\d\\}").findAll(tr.getString(j)).map { it.value }.sorted().toList() == holes)
        }
        // and the words come back in the language chosen
        com.salog.store.T.lang = "ha"
        assertTrue(com.example.util.tr("Home") == "Gida")
        assertTrue(com.example.util.tr("Block Musa?") == "A toshe Musa?")
        assertTrue(com.example.util.tr("A sentence with no translation") == "A sentence with no translation")
        assertTrue(com.example.util.tr("Following") == "Kana bi")
        assertTrue(com.example.util.trIn("feed", "Following") == "Waɗanda kake bi")
        assertTrue(com.example.util.trIn("feed", "For You") == "Domin ka")
        // what the server writes: Salog's own words in the language, someone's own words as they were written
        assertTrue(com.example.util.ServerWords.title("Halima Yusuf liked your post", NotificationType.LIKE) == "Rubutunka ya samu so daga Halima Yusuf")
        assertTrue(com.example.util.ServerWords.text("Halima Yusuf commented on your post", "Done", NotificationType.COMMENT) == "Done")
        assertTrue(com.example.util.ServerWords.title("Home", NotificationType.INFO, "post_6") == "Home")
        assertTrue(com.example.util.ServerWords.text("Salog Support replied", "Done") == "Done")
        // the app's own words for a photo or a voice message in a chat list; a person's words as they wrote them
        assertTrue(com.example.util.shownPreview("📷 Photo") == "📷 Hoto")
        assertTrue(com.example.util.shownPreview("Done") == "Done")
        // a whole sentence with holes, filled after it is said in the language
        assertTrue(com.example.ui.marketplace.SalogStoreLinks.soldBy("carton", 24, 2) == "kowane kwali na 24 · aƙalla 2")
        assertTrue(com.example.ui.groupspages.timeAgo(System.currentTimeMillis() - 3 * 3600_000L) == "awanni 3 da suka gabata")
        // how long ago a post or a comment was made, short, in the language; a date is already written in it (25 Dec 2026)
        assertTrue(com.example.util.shownAge("5m") == "minti 5")
        assertTrue(com.example.util.shownAge("Just now") == "Yanzu-yanzu")
        assertTrue(com.example.util.shownAge("Dis 3") == "Dis 3")
        // a message of the server inside one of the app's sentences is said in the language too
        assertTrue(com.example.util.tr("Could not send. This listing is not yours to change.") == "Ba a iya aikawa ba. Wannan kaya ba naka ba ne da za ka canja.")
        assertTrue(com.example.util.tr("Find @musa_phones on Salog") == "Nemo @musa_phones a Salog")
        assertTrue(com.example.util.ServerWords.text("Payment released", "₦7,000 for Shea butter 500g is now in your wallet.", NotificationType.ESCROW_RELEASED) == "₦7,000 na Shea butter 500g yanzu yana walat ɗinka.")
        com.salog.store.T.lang = "fr"
        assertTrue(com.example.util.tr("12 items") == "12 articles")
        assertTrue(com.example.util.trIn("category", "Home") == "Maison")
        assertTrue(com.example.util.tr("Home") == "Accueil")
        assertTrue(com.example.util.shownAge("2w") == "2 sem.")
        // Igbo "report" as Mozilla's Igbo terminology has it (to complain about), not "tell a story"
        com.salog.store.T.lang = "ig"
        assertTrue(com.example.util.tr("Report") == "Kpesa")
        // dates in Arabic with the digits Salog uses everywhere else
        com.salog.store.T.lang = "ar"
        assertTrue(com.example.util.appLocale().toLanguageTag() == "ar-u-nu-latn")
        com.salog.store.T.lang = "en"
        assertTrue(com.example.util.tr("Home") == "Home")
        assertTrue(com.example.util.trIn("feed", "Following") == "Following")
    }

    @Test @Config(qualifiers = "w360dp-h1100dp-hdpi") fun signUpBigLetters() {
        val auth = com.example.ui.auth.AuthViewModel(rule.activity.application)
        screen("sign-up-big", scale = 1.5f) { com.example.ui.auth.SignUpScreen(authViewModel = auth, onNavigateToLogin = {}) }
    }

    /** Every call to a server fails at once, as with no connection at all - never a real server, never a wait. */
    private object NoNetwork : ProxySelector() {
        override fun select(uri: URI?): List<Proxy> = listOf(Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", 9)))
        override fun connectFailed(uri: URI?, sa: SocketAddress?, ioe: IOException?) {}
    }

    /** A picture for every address: a colour of its own, and its name - so where a photo goes can be seen. */
    // Answered as if from the memory cache: Coil then skips its fade-in, whose clock does not run in these tests
    // (pictures asked with crossfade(true) - post photos, the market grid, avatars - stayed invisible before).
    private class DrawnPictures(private val context: Context) : Interceptor {
        override suspend fun intercept(chain: Interceptor.Chain): ImageResult {
            val name = chain.request.data.toString().substringBefore('?').substringAfterLast('/').substringBefore('.')
            return SuccessResult(drawable = BitmapDrawable(context.resources, draw(name)), request = chain.request, dataSource = DataSource.MEMORY_CACHE)
        }
        private fun draw(name: String): Bitmap {
            val avatar = name.startsWith("avatar")
            val (w, h) = if (avatar) 240 to 240 else 720 to 720
            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val c = Canvas(bmp)
            val hues = intArrayOf(0xFF6D28D9.toInt(), 0xFF0F766E.toInt(), 0xFFB45309.toInt(), 0xFFBE123C.toInt(), 0xFF1D4ED8.toInt(), 0xFF4D7C0F.toInt(), 0xFF7C2D12.toInt())
            val base = hues[Math.floorMod(name.hashCode(), hues.size)]
            val p = Paint(Paint.ANTI_ALIAS_FLAG)
            p.shader = LinearGradient(0f, 0f, w.toFloat(), h.toFloat(), base, lighter(base), Shader.TileMode.CLAMP)
            c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), p)
            p.shader = null
            p.color = 0x33FFFFFF
            c.drawCircle(w * 0.78f, h * 0.22f, w * 0.18f, p)
            c.drawRoundRect(RectF(w * 0.12f, h * 0.58f, w * 0.62f, h * 0.86f), 24f, 24f, p)
            p.color = 0xFFFFFFFF.toInt()
            p.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            val label = if (avatar) name.removePrefix("avatar-").take(1).uppercase() else name.replace('-', ' ')
            p.textSize = if (avatar) h * 0.42f else h * 0.075f
            p.textAlign = Paint.Align.CENTER
            c.drawText(label, w / 2f, if (avatar) h * 0.64f else h * 0.47f, p)
            return bmp
        }
        private fun lighter(c: Int): Int {
            val r = ((c shr 16) and 0xFF) + (255 - ((c shr 16) and 0xFF)) / 2
            val g = ((c shr 8) and 0xFF) + (255 - ((c shr 8) and 0xFF)) / 2
            val b = (c and 0xFF) + (255 - (c and 0xFF)) / 2
            return (0xFF shl 24) or (r shl 16) or (g shl 8) or b
        }
    }

    companion object {
        /** a small phone (320dp wide - many low-cost phones), normal letters */
        const val NARROW = "w320dp-h700dp-xhdpi"
        /** a common phone (360dp) with the phone's letters set big (x1.5) */
        const val BIG = "w360dp-h800dp-hdpi"

        private val NOW = System.currentTimeMillis()
        private const val MIN = 60_000L
        private const val HOUR = 60 * MIN
        private const val DAY = 24 * HOUR
        private const val R2 = "https://pub-81475201ec2d4af0a23ab93e7baa6dd4.r2.dev/images"
        private fun pic(owner: String, name: String) = "$R2/$owner/202612/$name.jpg"
        private fun pics(owner: String, vararg names: String) = names.joinToString(",", "[", "]") { "\"" + pic(owner, it) + "\"" }

        /** Amina Bello: sells fabrics in Kano, signed in on this phone. */
        val ME = User(id = "amina", username = "amina_bello", displayName = "Amina Bello", email = "amina@example.com",
            avatarUrl = pic("amina", "avatar-amina"), coverUrl = pic("amina", "cover-kano-fabrics"),
            bio = "Ina sayar da atamfa da kayan ado a Kano. Fabrics, laces and accessories - delivery across Nigeria.",
            isSeller = true, followersCount = 1284, followingCount = 312, isVerified = true, joinedDate = "March 2026")

        private fun post(id: String, who: String, name: String, user: String, text: String, ago: Long, media: String = "", type: String = "TEXT",
                         likes: Int = 0, comments: Int = 0, views: Int = 0, page: Pair<String, String>? = null, product: String = "", liked: Boolean = false) =
            Post(id = id, authorId = page?.first ?: who, authorName = page?.second ?: name, authorUsername = user, authorAvatar = pic(who, "avatar-$who"), content = text,
                mediaUrlsJson = media, mediaType = type, likesCount = likes, commentsCount = comments, viewsCount = views, timestamp = NOW - ago,
                isLiked = liked, isPagePost = page != null, pageId = page?.first, pageName = page?.second, productId = product)

        val POSTS = listOf(
            post("post_1", "musa", "Musa Ibrahim", "musa_phones", "Sabbin wayoyi sun iso! Tecno Spark 20 Pro da Infinix Hot 40 - farashi mai sauƙi a Kantin Kwari. Delivery to every state. 📱",
                2 * HOUR, pics("musa", "tecno-spark-20-pro"), "IMAGE", likes = 248, comments = 36, views = 4210, product = "prod_phone"),
            post("post_2", "halima", "Halima Yusuf", "halima_y", "Business tip for small traders: write down what you sell every day, even in a small exercise book. At the end of the month you will know which goods really bring money, and which only take space in your shop.",
                5 * HOUR, likes = 96, comments = 12, views = 1530, liked = true),
            post("post_3", "page_kfh", "Kano Fabrics Hub", "kanofabrics", "New Ankara designs for Sallah 🎉 6 yards - ₦12,500. Send a message to order.",
                9 * HOUR, pics("amina", "ankara-blue", "ankara-gold", "ankara-green"), "COLLAGE", likes = 530, comments = 88, views = 9800, page = "page_kfh" to "Kano Fabrics Hub"),
            post("post_4", "chidi", "Chidinma Okafor", "chidi_ok", "How we pack orders before they leave for Lagos. Every parcel is sealed and labelled.",
                DAY, pics("chidi", "packing-orders"), "IMAGE", likes = 1204, comments = 143, views = 22800),
            post("post_5", "bello", "Bello Musa", "bello_foods", "Rice 50kg bag now ₦78,000. Delivery within Kano the same day.",
                2 * DAY, pics("bello", "rice-50kg"), "IMAGE", likes = 61, comments = 9, views = 870, product = "prod_rice"),
            post("post_6", "amina", "Amina Bello", "amina_bello", "Thank you all for 1,000 followers! Na gode sosai 🙏",
                3 * DAY, likes = 312, comments = 54, views = 3900),
        )

        private fun comment(id: String, who: String, name: String, text: String, ago: Long, parent: String = "", likes: Int = 0, replies: Int = 0) =
            Comment(id = id, postId = "post_1", authorId = who, authorName = name, authorAvatar = pic(who, "avatar-$who"), content = text, timestamp = NOW - ago,
                parentId = parent, likesCount = likes, repliesCount = replies)
        val COMMENTS = listOf(
            comment("c1", "halima", "Halima Yusuf", "Nawa ne Tecno Spark 20 Pro mai 256GB?", 100 * MIN, likes = 4, replies = 1),
            comment("c2", "musa", "Musa Ibrahim", "₦185,000 kawai. Send me a message.", 95 * MIN, parent = "c1", likes = 2),
            comment("c3", "chidi", "Chidinma Okafor", "Do you deliver to Enugu?", 80 * MIN, likes = 1),
            comment("c4", "bello", "Bello Musa", "Good phones, I bought one last month 👍", 60 * MIN, likes = 7),
        )

        private fun product(id: String, title: String, price: Double, seller: String, sellerName: String, category: String, images: String, stock: Int = 10,
                            rating: Float = 0f, reviews: Int = 0, sold: Int = 0, ago: Long = DAY, page: Pair<String, String>? = null, variants: String = "", description: String = "") =
            Product(id = id, title = title, description = description, priceNgn = price, stock = stock, variantsJson = variants, imageUrlsJson = images, sellerId = seller, sellerName = sellerName,
                sellerAvatar = pic(seller, "avatar-$seller"), isPageShop = page != null, pageId = page?.first, pageName = page?.second, category = category,
                deliveryFeeNgn = 2500.0, deliveryDays = "2-4 business days", rating = rating, reviewsCount = reviews, soldCount = sold, createdAt = NOW - ago)
        val PRODUCTS = listOf(
            product("prod_phone", "Tecno Spark 20 Pro, 256GB", 185_000.0, "musa", "Musa Ibrahim", "Phones", pics("musa", "tecno-spark-20-pro", "tecno-back", "tecno-box"), stock = 4,
                rating = 4.6f, reviews = 38, sold = 112, ago = 2 * HOUR, description = "Brand new, sealed in its box. 256GB storage, 8GB RAM, 108MP camera. One year warranty from the shop in Kantin Kwari."),
            product("prod_ankara", "Ankara fabric, 6 yards", 12_500.0, "page_kfh", "Kano Fabrics Hub", "Fashion", pics("amina", "ankara-blue", "ankara-gold"), stock = 40,
                rating = 4.8f, reviews = 91, sold = 640, page = "page_kfh" to "Kano Fabrics Hub",
                variants = """{"attrs":[{"name":"Colour","values":["Blue","Gold","Green"]}],"stock":{"Colour: Blue":15,"Colour: Gold":12,"Colour: Green":13}}"""),
            product("prod_rice", "Rice 50kg bag", 78_000.0, "bello", "Bello Musa", "Food", pics("bello", "rice-50kg"), stock = 25, rating = 4.4f, reviews = 17, sold = 230, ago = 2 * DAY),
            product("prod_kaftan", "Men's kaftan, embroidered", 25_000.0, "amina", "Amina Bello", "Fashion", pics("amina", "kaftan-white"), stock = 12, rating = 4.9f, reviews = 23, sold = 75),
            product("prod_shea", "Shea butter 500g", 3_500.0, "halima", "Halima Yusuf", "Beauty", pics("halima", "shea-butter"), stock = 60, rating = 4.7f, reviews = 52, sold = 410),
            product("prod_fan", "Rechargeable solar fan", 42_000.0, "chidi", "Chidinma Okafor", "Home", pics("chidi", "solar-fan"), stock = 7, rating = 4.2f, reviews = 9, sold = 31),
            product("prod_charger", "Fast phone charger, 33W", 4_500.0, "musa", "Musa Ibrahim", "Phones", pics("musa", "charger-33w"), stock = 80, sold = 520),
            product("prod_sneakers", "Sneakers, sizes 40-45", 32_000.0, "chidi", "Chidinma Okafor", "Fashion", pics("chidi", "sneakers"), stock = 15, rating = 4.5f, reviews = 14, sold = 48,
                variants = """{"attrs":[{"name":"Size","values":["40","41","42","43","44","45"]}],"stock":{"Size: 40":2,"Size: 41":3,"Size: 42":4,"Size: 43":3,"Size: 44":2,"Size: 45":1}}"""),
        )

        private fun order(id: String, product: Product, qty: Int, status: String, escrow: String, buyer: Pair<String, String>, ago: Long, tracking: String = "") = Order(
            id = id, orderNumber = "SLG-" + id.takeLast(6).uppercase(), productId = product.id, productTitle = product.title,
            productImage = product.imageUrlsJson.substringAfter("[\"").substringBefore("\""), unitPriceNgn = product.priceNgn, quantity = qty,
            deliveryFeeNgn = 2500.0, escrowFeeNgn = 150.0, totalNgn = product.priceNgn * qty + 2650.0, buyerId = buyer.first, buyerName = buyer.second,
            buyerPhone = "08031234567", sellerId = product.sellerId, sellerName = product.sellerName, isPageShop = product.isPageShop, pageId = product.pageId,
            pageName = product.pageName, deliveryAddress = "Shop 14, Kasuwar Singer, Fagge, Kano", status = status, trackingNumber = tracking,
            carrier = if (tracking.isBlank()) "Courier" else "GIG Logistics", createdAt = NOW - ago, updatedAt = NOW - ago / 2, escrowStatus = escrow)
        val ORDERS = listOf(
            order("ord_00a1b2", PRODUCTS[0], 1, OrderStatus.SHIPPED, EscrowStatus.LOCKED, "amina" to "Amina Bello", 2 * DAY, tracking = "GIG-5512039"),
            order("ord_00c3d4", PRODUCTS[4], 2, OrderStatus.COMPLETED, "RELEASED", "amina" to "Amina Bello", 9 * DAY),
            order("ord_00e5f6", PRODUCTS[3], 1, OrderStatus.PAID_PENDING_ACCEPTANCE, EscrowStatus.LOCKED, "fatima" to "Fatima Sani", 3 * HOUR),
            order("ord_00g7h8", PRODUCTS[3], 2, OrderStatus.ACCEPTED, EscrowStatus.LOCKED, "kabiru" to "Kabiru Sani", DAY),
        )

        val CONVERSATIONS = listOf(
            Conversation(id = "conv_musa", title = "Musa Ibrahim", avatarUrl = pic("musa", "avatar-musa"), participantIdsJson = "amina,musa",
                lastMessage = "I can do ₦180,000 for you.", lastMessageTimestamp = NOW - 12 * MIN, lastSenderId = "musa", unreadCount = 2, isSellerInquiry = true,
                relatedProductId = "prod_phone", productTitle = "Tecno Spark 20 Pro, 256GB", productPricePi = 185_000.0, productImage = pic("musa", "tecno-spark-20-pro"),
                sellerId = "musa", sellerName = "Musa Ibrahim", buyerId = "amina", buyerName = "Amina Bello", peerId = "musa", peerDisplayName = "Musa Ibrahim",
                peerAvatarUrl = pic("musa", "avatar-musa"), peerUsername = "musa_phones"),
            Conversation(id = "conv_halima", title = "Halima Yusuf", avatarUrl = pic("halima", "avatar-halima"), participantIdsJson = "amina,halima",
                lastMessage = "Na gode, zan zo gobe 🙏", lastMessageTimestamp = NOW - 3 * HOUR, lastSenderId = "halima", peerId = "halima", peerDisplayName = "Halima Yusuf",
                peerAvatarUrl = pic("halima", "avatar-halima"), peerUsername = "halima_y"),
            Conversation(id = "conv_fatima", title = "Fatima Sani", avatarUrl = pic("fatima", "avatar-fatima"), participantIdsJson = "amina,fatima",
                lastMessage = "Has my kaftan left the shop?", lastMessageTimestamp = NOW - DAY, lastSenderId = "fatima", unreadCount = 1, peerId = "fatima",
                peerDisplayName = "Fatima Sani", peerAvatarUrl = pic("fatima", "avatar-fatima"), peerUsername = "fatima_s"),
        )
        private fun msg(id: String, from: String, text: String, ago: Long, type: String = MessageType.TEXT, offer: Double = 0.0, original: Double = 0.0, read: Boolean = true) =
            ChatMessage(id = id, conversationId = "conv_musa", senderId = from, receiverId = if (from == "amina") "musa" else "amina",
                senderName = if (from == "amina") "Amina Bello" else "Musa Ibrahim", messageText = text, messageType = type, offerPricePi = offer, originalPricePi = original,
                timestamp = NOW - ago, isRead = read)
        val MESSAGES = listOf(
            msg("m1", "amina", "Salam, is the Tecno Spark 20 Pro still available?", 2 * HOUR),
            msg("m2", "musa", "Wa alaikum salam. Yes, 4 left, sealed in the box.", 110 * MIN),
            msg("m3", "amina", "Can you deliver to Fagge today?", 100 * MIN),
            msg("m4", "musa", "Yes, same day within Kano. Delivery is ₦2,500.", 90 * MIN),
            msg("m5", "amina", "Offer", 30 * MIN, type = MessageType.PRICE_OFFER, offer = 175_000.0, original = 185_000.0),
            msg("m6", "musa", "I can do ₦180,000 for you.", 12 * MIN, read = false),
        )

        val NOTICES = listOf(
            NotificationItem("n1", "Musa Ibrahim sent you a message", "I can do ₦180,000 for you.", NotificationType.MESSAGE, "conv_musa", NOW - 12 * MIN),
            NotificationItem("n2", "New paid order", "Men's kaftan, embroidered was paid (₦45,000). Accept it within the time limit or the buyer is refunded.", NotificationType.ORDER_NEW, "ord_00e5f6", NOW - 3 * HOUR),
            NotificationItem("n3", "Halima Yusuf liked your post", "Thank you all for 1,000 followers!", NotificationType.LIKE, "post_6", NOW - 5 * HOUR),
            NotificationItem("n4", "Your order has shipped", "Tecno Spark 20 Pro is on its way via GIG Logistics (GIG-48213). Confirm delivery when it arrives.", NotificationType.ORDER_SHIPPED, "ord_00a1b2", NOW - DAY, isRead = true),
            NotificationItem("n5", "Chidinma Okafor started following you", "Tap to see their profile.", NotificationType.FOLLOW, "chidi", NOW - 2 * DAY, isRead = true),
            NotificationItem("n6", "Payment released", "₦7,000 for Shea butter 500g is now in your wallet.", NotificationType.ESCROW_RELEASED, "ord_00c3d4", NOW - 8 * DAY, isRead = true),
        )

        val PAGES = listOf(
            SalogPage("page_kfh", "Kano Fabrics Hub", "kanofabrics", "Fashion", "Ankara, lace and atamfa from Kantin Kwari.", pic("amina", "avatar-kfh"), pic("amina", "cover-fabrics"), 5240, "amina", true),
            SalogPage("page_tech", "Kwari Tech", "kwaritech", "Electronics", "Phones and accessories, Kano.", pic("musa", "avatar-tech"), pic("musa", "cover-phones"), 2210, "musa"),
        )
        val GROUPS = listOf(
            SalogGroup("grp_traders", "Kano Traders", "For everyone who buys and sells in Kano's markets.", 18_400, pic("halima", "avatar-traders"), pic("halima", "cover-market"), true, "Business"),
            SalogGroup("grp_fashion", "Arewa Fashion", "Styles, tailors and fabrics from the North.", 7_350, pic("amina", "avatar-fashion"), pic("amina", "cover-styles"), false, "Fashion"),
        )
    }
}

package com.salog.store

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.rememberCoroutineScope
import androidx.core.content.pm.PackageInfoCompat
import com.salog.store.ui.UpdateScreen
import kotlinx.coroutines.launch
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.automirrored.outlined.List
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.ShoppingCart
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.unit.dp
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.salog.store.ui.AccountScreen
import com.salog.store.ui.AuthScreen
import com.salog.store.ui.BasketScreen
import com.salog.store.ui.CheckoutScreen
import com.salog.store.ui.HomeScreen
import com.salog.store.ui.NotSetUpScreen
import com.salog.store.ui.OrderScreen
import com.salog.store.ui.OrdersScreen
import com.salog.store.ui.ProductScreen
import com.salog.store.ui.StoreTheme
import com.salog.store.ui.VerifyEmailScreen

/** Where the person is. The tabs are roots; a product, the checkout and one order open on top of them. */
sealed class Screen {
    data object Home : Screen()
    /** Every category of the shop: the second place at the foot of the screen. */
    data object Categories : Screen()
    /** The goods of one category. */
    data class Listing(val category: String) : Screen()
    data object Basket : Screen()
    data object Orders : Screen()
    data object Account : Screen()
    data class ProductPage(val id: String) : Screen()
    data object Checkout : Screen()
    /** "Buy now" on a product: the checkout for that one line alone. The basket is neither used nor changed. */
    data class BuyNow(val line: BasketLine) : Screen()
    data class OrderPage(val id: String) : Screen()
    /** "Pay what I owe": every debt, each with its own button to pay it. */
    data object OwedPage : Screen()
    /** The receipt of one payment towards everything owed; and the list of them. */
    data class DebtReceiptPage(val id: String) : Screen()
    data object DebtReceiptsPage : Screen()
    /** The invoice of an order, with its receipts. */
    data class InvoicePage(val orderId: String) : Screen()
    /** A credit note: of a return (the paper for goods the shop took back) - or, with no [returnId], the one that cancels the order's invoice. */
    data class CreditNotePage(val orderId: String, val returnId: String) : Screen()
    /** A trader's account with the shop: what was taken on credit and what was paid. */
    data object StatementPage : Screen()
    /** Asking to return goods of one delivered order. */
    data class ReturnPage(val orderId: String) : Screen()
    // customer service: my complaints; a new one (or, with dispute, a report of an order); one of them; money returned; what I was told
    data object SupportPage : Screen()
    data class NewTicketPage(val orderId: String, val dispute: Boolean) : Screen()
    data class TicketPage(val id: String) : Screen()
    data object RefundsPage : Screen()
    data object NoticesPage : Screen()
    /** Saved for later: products kept aside without being put in the basket. */
    data object SavedPage : Screen()
}

/**
 * The same screens run in two places, and differ in these few things.
 *
 * In the Salog Store app ([inSalog] false): everything - the trader's own page, credit, both languages.
 *
 * Inside Salog ([inSalog] true), opened from its marketplace: buying and paying now, and following
 * one's orders. No credit is offered or asked for there (that is arranged in the Salog Store app),
 * there is no page of one's own (Salog has its own, and "sign out" here would sign the person out of
 * Salog), and the words are English like the rest of Salog. [onClose] is how the shop is left.
 */
class StoreOptions(val inSalog: Boolean = false, val onClose: (() -> Unit)? = null) {
    val offerCredit: Boolean get() = !inSalog
    val ownPage: Boolean get() = !inSalog
}

/** What the screens share: where the person is, their basket, and "the app has come back to the front". */
class AppState(context: Context, val options: StoreOptions = StoreOptions()) {
    val basket = BasketStore(context)
    private val stack = mutableStateListOf<Screen>(Screen.Home)
    val current: Screen get() = stack.last()
    // "back" always leads somewhere inside the shop until its front is reached: from a place at the foot of the screen, to the front
    val canGoBack: Boolean get() = stack.size > 1 || stack.last() !is Screen.Home

    fun open(screen: Screen) { stack.add(screen) }
    fun back() { if (stack.size > 1) stack.removeAt(stack.size - 1) else if (stack.last() !is Screen.Home) tab(Screen.Home) }
    /** A tab: everything opened on top is closed. */
    fun tab(screen: Screen) { stack.clear(); stack.add(screen) }
    /** After an order is made: the checkout is gone from "back", and the order is what is showing. */
    fun finishCheckout(orderId: String) { stack.clear(); stack.add(Screen.Orders); stack.add(Screen.OrderPage(orderId)) }

    /** Goes up by one each time the app returns to the front - an order's screen uses it to ask "has my payment arrived?". */
    var resumes by mutableIntStateOf(0)

    /**
     * A product to open straight away: one someone was sent to from outside (a salogstore:// link), or
     * the one tapped in Salog's marketplace. It waits here because the person may have to sign in first.
     */
    var linkedProduct by mutableStateOf<String?>(null)
    /** An order to open straight away: the one a notice that was tapped is about. */
    var linkedOrder by mutableStateOf<String?>(null)
    /** A complaint to open straight away (a tapped notice about it), and a place ("refunds": the money given back). */
    var linkedTicket by mutableStateOf<String?>(null)
    var linkedPlace by mutableStateOf<String?>(null)

    /** What the shop says about itself (its name, how it delivers, how to reach it), once any screen has asked for it. */
    var config by mutableStateOf<ShopConfig?>(null)
    suspend fun shop(): ShopConfig = config ?: Api.config().also { config = it }
}

/**
 * The payment being made right now, if one is: the address of Paystack's page for it. While it is
 * set, the shop shows the payment window over whatever screen is open (ui/PayScreen.kt).
 */
object Paying {
    var url by mutableStateOf<String?>(null)
}

/**
 * Opens the payment INSIDE the app, as Salog does - not in the phone's browser, where the person
 * was left to find their own way back (changed 11 December 2026). When the window closes, the
 * order's screen asks the server about the payment.
 */
@Suppress("UNUSED_PARAMETER")
fun openPayment(context: Context, url: String) {
    // only Paystack's own pages: the address comes from our server, and if anything ever put another
    // one there, the app must not show the person a page that asks for their card
    if (StoreLinks.accessCode(url).isEmpty()) return
    Paying.url = url
}

/** This build's number (the app's version code: the last part of "1.0.412"). 0 if the phone will not say. */
fun buildNumber(context: Context): Int = try {
    PackageInfoCompat.getLongVersionCode(context.packageManager.getPackageInfo(context.packageName, 0)).toInt()
} catch (e: Exception) { 0 }
fun buildName(context: Context): String = try { context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "" } catch (e: Exception) { "" }

/**
 * The one screen-holder of the shop. Each app declares it in its own manifest: the Salog Store app
 * as what its icon opens; Salog as a screen its marketplace opens with [intentInSalog].
 */
class StoreActivity : ComponentActivity() {
    private var appState: AppState? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        StoreAnalytics.start(this)
        val inSalog = intent?.getBooleanExtra(EXTRA_IN_SALOG, false) == true
        // APP CHECK, in both modes: how this phone proves to the shop's server that it runs the real app.
        // Standalone: set up here. Inside Salog: Salog's first screen sets it up - but the shop can be opened
        // WITHOUT that screen ever having run (a tapped notice, a link, a process started afresh), and would
        // then have no token; so it is set up here too, the same way Salog's release build does it. Only a
        // debuggable Salog build is left alone (it uses the debug provider, which this must not replace).
        val debuggable = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (!(inSalog && debuggable)) try { com.google.firebase.appcheck.FirebaseAppCheck.getInstance().installAppCheckProviderFactory(com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory.getInstance()) } catch (e: Exception) { }
        T.load(this)
        Api.inSalog = inSalog
        Api.init(this)   // where the last answers are kept, so that the shop opens on goods and not on a turning circle
        Api.wake()       // the server is roused now, while the first screen is still being drawn
        if (inSalog) T.hausa = false   // Salog itself is in English; a shop inside it in another language would read as a different product
        val state = AppState(this, StoreOptions(inSalog = inSalog, onClose = if (inSalog) ({ finish() }) else null))
        appState = state
        state.linkedProduct = productIn(intent)
        state.linkedOrder = orderIn(intent)
        state.linkedTicket = ticketIn(intent)
        state.linkedPlace = placeIn(intent)
        // no google-services.json was in the build: there is no Firebase to sign in with
        val firebaseReady = try { FirebaseApp.getApps(this).isNotEmpty() } catch (e: Exception) { false }
        // (Arabic is read from right to left: the whole shop is laid out so while it is the language showing)
        // (OverlayHost: the layer the pictures full screen are drawn on, over every screen - ui/Overlay.kt)
        setContent { StoreTheme { androidx.compose.runtime.CompositionLocalProvider(androidx.compose.ui.platform.LocalLayoutDirection provides if (T.rtl) androidx.compose.ui.unit.LayoutDirection.Rtl else androidx.compose.ui.unit.LayoutDirection.Ltr) { com.salog.store.ui.OverlayHost { if (firebaseReady) Root(state) else NotSetUpScreen() } } } }
    }

    override fun onResume() {
        super.onResume()
        appState?.let { it.resumes = it.resumes + 1 }
    }

    // the shop was already open when another product was asked for
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        productIn(intent)?.let { id -> appState?.linkedProduct = id }
        orderIn(intent)?.let { id -> appState?.linkedOrder = id }
        ticketIn(intent)?.let { id -> appState?.linkedTicket = id }
        placeIn(intent)?.let { p -> appState?.linkedPlace = p }
    }

    /** The complaint a tapped notice is about: only something shaped like a complaint's number. */
    private fun ticketIn(intent: Intent?): String? = intent?.getStringExtra(EXTRA_TICKET)?.takeIf { StoreLinks.isTicketId(it) }
    private fun placeIn(intent: Intent?): String? = intent?.getStringExtra(EXTRA_PLACE)?.takeIf { it == "refunds" }

    /** The order a tapped notice is about. Only something shaped like an order's name is taken. */
    private fun orderIn(intent: Intent?): String? {
        intent?.getStringExtra(EXTRA_ORDER)?.takeIf { StoreLinks.isOrderId(it) }?.let { return it }
        // salogstore://order/<id>: the button on the page Paystack sends a buyer to after paying
        val uri = intent?.data ?: return null
        return if (uri.scheme == "salogstore" && uri.host == "order") uri.lastPathSegment?.takeIf { StoreLinks.isOrderId(it) } else null
    }

    /** The product to open: named by a link (salogstore://product/<id>) or handed over by Salog. Anything that is not a product id is ignored. */
    private fun productIn(intent: Intent?): String? {
        if (intent == null) return null
        val handed = intent.getStringExtra(EXTRA_PRODUCT)
        if (handed != null) return StoreLinks.productId("salogstore", "product", handed)
        val uri = intent.data ?: return null
        return StoreLinks.productId(uri.scheme, uri.host, uri.lastPathSegment, uri.path)
    }

    companion object {
        const val EXTRA_IN_SALOG = "com.salog.store.IN_SALOG"
        const val EXTRA_PRODUCT = "com.salog.store.PRODUCT"
        const val EXTRA_ORDER = "com.salog.store.ORDER"
        const val EXTRA_TICKET = "com.salog.store.TICKET"
        const val EXTRA_PLACE = "com.salog.store.PLACE"

        /** How Salog opens the shop: at [productId] if one is given, else at the shop's front. */
        fun intentInSalog(context: Context, productId: String? = null): Intent =
            Intent(context, StoreActivity::class.java).putExtra(EXTRA_IN_SALOG, true).apply { if (productId != null) putExtra(EXTRA_PRODUCT, productId) }
    }
}

@Composable
private fun Root(state: AppState) {
    val auth = remember { FirebaseAuth.getInstance() }
    var signedIn by remember { mutableStateOf(auth.currentUser != null) }
    var verified by remember { mutableStateOf(auth.currentUser?.isEmailVerified == true) }
    DisposableEffect(auth) {
        val listener = FirebaseAuth.AuthStateListener { a ->
            signedIn = a.currentUser != null
            verified = a.currentUser?.isEmailVerified == true
        }
        auth.addAuthStateListener(listener)
        onDispose { auth.removeAuthStateListener(listener) }
    }
    when {
        !signedIn -> AuthScreen()
        // the server serves only accounts whose e-mail address is verified
        !verified -> VerifyEmailScreen(onVerified = { verified = true })
        else -> Shop(state)
    }
}

@Composable
private fun Shop(state: AppState) {
    val context = LocalContext.current
    // back: first whatever was opened on top; after that the phone's own "back" leaves - out of the
    // app, or, inside Salog, back to its marketplace
    BackHandler(enabled = state.canGoBack) { state.back() }
    // a product to open at once: the shop, with that product on top of it - so that "back" leads to the shop
    val linked = state.linkedProduct
    LaunchedEffect(linked) {
        if (linked != null) { state.tab(Screen.Home); state.open(Screen.ProductPage(linked)); state.linkedProduct = null }
    }
    // the order a notice was about: the list of orders, with that one on top of it
    val linkedOrder = state.linkedOrder
    LaunchedEffect(linkedOrder) {
        if (linkedOrder != null) { state.finishCheckout(linkedOrder); state.linkedOrder = null }
    }
    // a complaint a notice was about: its conversation, over the list of complaints (so that Back leads somewhere sensible);
    // money given back: its list. What was told is marked read - it has been acted on.
    val linkedTicket = state.linkedTicket
    LaunchedEffect(linkedTicket) {
        if (linkedTicket != null) {
            state.tab(Screen.Orders); state.open(Screen.SupportPage); state.open(Screen.TicketPage(linkedTicket)); state.linkedTicket = null
            try { Api.noticesRead() } catch (e: Exception) { }
        }
    }
    val linkedPlace = state.linkedPlace
    LaunchedEffect(linkedPlace) {
        if (linkedPlace == "refunds") {
            state.tab(Screen.Orders); state.open(Screen.SupportPage); state.open(Screen.RefundsPage); state.linkedPlace = null
            try { Api.noticesRead() } catch (e: Exception) { }
        }
    }

    val scope = rememberCoroutineScope()
    // the payment window, over whatever screen is open; when it closes - paid or not - the order's
    // screen asks the server (it watches `resumes`), which asks Paystack
    Paying.url?.let { url -> com.salog.store.ui.PayDialog(url = url, onDone = { Paying.url = null; state.resumes++ }) }
    // ---- only in the Salog Store app itself (inside Salog, Salog's own notices and updates apply)
    val ownApp = !state.options.inSalog
    // notices: on Android 13 and later the person is asked once whether they want them; the phone is
    // registered with the server either way (the answer can be changed in the phone's settings)
    val askNotices = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(ownApp, T.lang) {
        if (!ownApp) return@LaunchedEffect
        Push.register()   // again when the language changes: notices are written in it
        val prefs = context.getSharedPreferences("salog_store", Context.MODE_PRIVATE)
        if (Build.VERSION.SDK_INT >= 33 && !prefs.getBoolean("asked_notices", false)) {
            prefs.edit().putBoolean("asked_notices", true).apply()
            try { askNotices.launch("android.permission.POST_NOTIFICATIONS") } catch (e: Exception) { /* nothing to ask on this phone */ }
        }
    }
    // what the other tabs open on - one's orders, one's own details - is fetched now, side by side, while the
    // goods are being looked at: those tabs then open on it at once, and not on a turning circle
    LaunchedEffect(Unit) {
        launch { try { Api.orders() } catch (e: Exception) { /* the tab asks again when it is opened */ } }
        launch { try { Api.me() } catch (e: Exception) { /* the same */ } }
    }
    // an app too old for the shop: only "update" is shown (see UpdateScreen)
    LaunchedEffect(ownApp) { if (ownApp) try { state.shop() } catch (e: ApiError) { /* asked again by the first screen that needs it */ } }
    val oldest = state.config?.minVersion ?: 0
    if (ownApp && oldest > 0 && buildNumber(context) in 1 until oldest) {
        UpdateScreen(onUpdate = {
            val id = context.packageName
            try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$id")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            catch (e: Exception) {
                try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$id")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e2: Exception) { /* no shop and no browser on this phone */ }
            }
        })
        return
    }
    ShopScreens(state, onSignOut = { scope.launch { Push.forget(); Api.forgetSeen(); state.config = null; FirebaseAuth.getInstance().signOut() } }, onLanguage = { T.choose(context, it) })
}

/**
 * Whatever screen is on top, in the shop's frame. Apart from [Shop] so that every screen of the shop can be drawn - and
 * looked at - without signing in (StoreScreensTest: pictures of the screens, made in CI).
 */
@Composable
internal fun ShopScreens(state: AppState, onSignOut: () -> Unit, onLanguage: (String?) -> Unit) {
    val current = state.current
    ShopFrame(state) {
        when (current) {
            is Screen.Home -> HomeScreen(state)
            is Screen.Categories -> com.salog.store.ui.CategoriesScreen(state)
            is Screen.Listing -> com.salog.store.ui.ListingScreen(state, current.category)
            is Screen.Basket -> BasketScreen(state)
            is Screen.Orders -> OrdersScreen(state)
            is Screen.Account -> AccountScreen(state, onSignOut = onSignOut, onLanguage = onLanguage)
            is Screen.ProductPage -> ProductScreen(state, current.id)
            is Screen.Checkout -> CheckoutScreen(state)
            is Screen.BuyNow -> CheckoutScreen(state, only = current.line)
            is Screen.OrderPage -> OrderScreen(state, current.id)
            is Screen.OwedPage -> com.salog.store.ui.OwedScreen(state)
            is Screen.DebtReceiptPage -> com.salog.store.ui.DebtReceiptScreen(state, current.id)
            is Screen.DebtReceiptsPage -> com.salog.store.ui.DebtReceiptsScreen(state)
            is Screen.InvoicePage -> com.salog.store.ui.InvoiceScreen(state, current.orderId)
            is Screen.CreditNotePage -> com.salog.store.ui.InvoiceScreen(state, current.orderId, current.returnId, note = true)
            is Screen.StatementPage -> com.salog.store.ui.StatementScreen(state)
            is Screen.ReturnPage -> com.salog.store.ui.ReturnScreen(state, current.orderId)
            is Screen.SupportPage -> com.salog.store.ui.SupportScreen(state)
            is Screen.NewTicketPage -> com.salog.store.ui.NewTicketScreen(state, current.orderId, current.dispute)
            is Screen.TicketPage -> com.salog.store.ui.TicketScreen(state, current.id)
            is Screen.RefundsPage -> com.salog.store.ui.RefundsScreen(state)
            is Screen.NoticesPage -> com.salog.store.ui.NoticesScreen(state)
            is Screen.SavedPage -> com.salog.store.ui.SavedScreen(state)
        }
    }
}

/**
 * THE SHOP'S FRAME: the strip behind the clock and the battery, and the places at the foot of the screen (Home,
 * Categories, Basket, Orders, Account) around whatever screen is showing. Apart from [Shop] so that the screens can be
 * drawn in their frame without signing in (StoreScreensTest: pictures of the screens, made in CI).
 */
@Composable
internal fun ShopFrame(state: AppState, content: @Composable () -> Unit) {
    val current = state.current
    val showTabs = current is Screen.Home || current is Screen.Categories || current is Screen.Listing || current is Screen.Basket || current is Screen.Orders || current is Screen.Account
    // The strip behind the clock and the battery wears the colour of what is under it: the brand's on the shop's
    // front (whose top is that colour), white elsewhere (where the top is a white bar) - and its marks are drawn
    // light or dark to be read on it.
    val onFront = current is Screen.Home || current is Screen.Account   // (the account wears the band too: 23 Dec 2026)
    val dark = androidx.compose.foundation.isSystemInDarkTheme()
    val view = androidx.compose.ui.platform.LocalView.current
    androidx.compose.runtime.SideEffect {
        (view.context as? android.app.Activity)?.window?.let { w -> androidx.core.view.WindowCompat.getInsetsController(w, view).isAppearanceLightStatusBars = !dark && !onFront }
    }
    Scaffold(
        topBar = {
            Box(Modifier.fillMaxWidth().windowInsetsTopHeight(androidx.compose.foundation.layout.WindowInsets.statusBars)
                .background(if (onFront) com.salog.store.ui.LocalStoreTones.current.band else MaterialTheme.colorScheme.surface))
        },
        bottomBar = { if (showTabs) ShopTabs(state, current) },
    ) { inner ->
        Box(Modifier.fillMaxSize().padding(inner)) { content() }
    }
}

/**
 * The places at the foot of the screen (23 December 2026), as Salog's own bar and the large shops' are: white, a hairline
 * above, 64dp high rather than Material's 80; the place you are in drawn filled and in the brand's colour, the others in
 * outline and grey - no coloured blob behind the icon. The basket carries how many goods are in it.
 */
@Composable
private fun ShopTabs(state: AppState, current: Screen) {
    androidx.compose.foundation.layout.Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface)) {
        androidx.compose.material3.HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        androidx.compose.foundation.layout.Row(Modifier.fillMaxWidth().windowInsetsPadding(androidx.compose.foundation.layout.WindowInsets.navigationBars)
            .height(64.dp).selectableGroup(), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            Tab(current is Screen.Home, T.t("Home", "Gida"), Icons.Filled.Home, Icons.Outlined.Home) { state.tab(Screen.Home) }
            Tab(current is Screen.Categories || current is Screen.Listing, T.t("Categories", "Rukunai"), Icons.Filled.Menu, Icons.Outlined.Menu) { state.tab(Screen.Categories) }
            Tab(current is Screen.Basket, T.t("Basket", "Kwando"), Icons.Filled.ShoppingCart, Icons.Outlined.ShoppingCart, badge = state.basket.count) { state.tab(Screen.Basket) }
            Tab(current is Screen.Orders, T.t("Orders", "Oda"), Icons.AutoMirrored.Filled.List, Icons.AutoMirrored.Outlined.List) { state.tab(Screen.Orders) }
            if (state.options.ownPage) Tab(current is Screen.Account, T.t("Account", "Asusu"), Icons.Filled.Person, Icons.Outlined.Person) { state.tab(Screen.Account) }
        }
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.Tab(selected: Boolean, label: String, on: androidx.compose.ui.graphics.vector.ImageVector,
                                                            off: androidx.compose.ui.graphics.vector.ImageVector, badge: Int = 0, onClick: () -> Unit) {
    val tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
    androidx.compose.foundation.layout.Column(Modifier.weight(1f).fillMaxHeight().selectable(selected = selected, onClick = onClick, role = androidx.compose.ui.semantics.Role.Tab),
        horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally, verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center) {
        BadgedBox(badge = { if (badge > 0) Badge { Text(if (badge > 99) "99+" else badge.toString()) } }) {
            Icon(if (selected) on else off, null, tint = tint, modifier = Modifier.size(24.dp))
        }
        androidx.compose.foundation.layout.Spacer(Modifier.height(3.dp))
        Text(label, style = MaterialTheme.typography.labelSmall, fontWeight = if (selected) androidx.compose.ui.text.font.FontWeight.Bold else androidx.compose.ui.text.font.FontWeight.Medium,
            color = tint, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
    }
}

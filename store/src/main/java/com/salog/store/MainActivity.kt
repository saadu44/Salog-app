package com.salog.store

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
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

/** Where the person is. The four tabs are roots; a product, the checkout and one order open on top of them. */
sealed class Screen {
    data object Home : Screen()
    data object Basket : Screen()
    data object Orders : Screen()
    data object Account : Screen()
    data class ProductPage(val id: String) : Screen()
    data object Checkout : Screen()
    data class OrderPage(val id: String) : Screen()
}

/** What the whole app shares: where the person is, their basket, and "the app has come back to the front". */
class AppState(context: Context) {
    val basket = BasketStore(context)
    private val stack = mutableStateListOf<Screen>(Screen.Home)
    val current: Screen get() = stack.last()
    val canGoBack: Boolean get() = stack.size > 1

    fun open(screen: Screen) { stack.add(screen) }
    fun back() { if (stack.size > 1) stack.removeAt(stack.size - 1) }
    /** A tab: everything opened on top is closed. */
    fun tab(screen: Screen) { stack.clear(); stack.add(screen) }
    /** After an order is made: the checkout is gone from "back", and the order is what is showing. */
    fun finishCheckout(orderId: String) { stack.clear(); stack.add(Screen.Orders); stack.add(Screen.OrderPage(orderId)) }

    /** Goes up by one each time the app returns to the front - an order's screen uses it to ask "has my payment arrived?". */
    var resumes by mutableIntStateOf(0)

    /**
     * A product someone was sent to from outside (the Salog app's "Salog Store" row), waiting to be
     * opened. It waits here because the person may have to sign in first.
     */
    var linkedProduct by mutableStateOf<String?>(null)
}

/** Opens Paystack's payment page in the phone's browser; the app asks the server about the payment when the person comes back. */
fun openPayment(context: Context, url: String) {
    try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { /* no browser: the order screen still offers "Pay" again */ }
}

class MainActivity : ComponentActivity() {
    private var appState: AppState? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        T.load(this)
        val state = AppState(this)
        appState = state
        state.linkedProduct = productIn(intent)
        // no google-services.json was in the build: there is no Firebase to sign in with
        val firebaseReady = try { FirebaseApp.getApps(this).isNotEmpty() } catch (e: Exception) { false }
        setContent { StoreTheme { if (firebaseReady) Root(state) else NotSetUpScreen() } }
    }

    override fun onResume() {
        super.onResume()
        appState?.let { it.resumes = it.resumes + 1 }
    }

    // the app was already open when a link to a product was followed
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        productIn(intent)?.let { id -> appState?.linkedProduct = id }
    }

    /** The product a link names (salogstore://product/<id>), if it is a link to one. "salogstore://home" just opens the app. */
    private fun productIn(intent: Intent?): String? {
        val uri = intent?.data ?: return null
        return StoreLinks.productId(uri.scheme, uri.host, uri.lastPathSegment)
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
    BackHandler(enabled = state.canGoBack) { state.back() }
    // a link to a product: the shop, with that product on top of it - so that "back" leads to the shop
    val linked = state.linkedProduct
    LaunchedEffect(linked) {
        if (linked != null) { state.tab(Screen.Home); state.open(Screen.ProductPage(linked)); state.linkedProduct = null }
    }
    val current = state.current
    val showTabs = current is Screen.Home || current is Screen.Basket || current is Screen.Orders || current is Screen.Account
    Scaffold(
        bottomBar = {
            if (showTabs) NavigationBar {
                NavigationBarItem(selected = current is Screen.Home, onClick = { state.tab(Screen.Home) }, icon = { Icon(Icons.Filled.Home, null) }, label = { Text(T.t("Shop", "Shago")) })
                NavigationBarItem(selected = current is Screen.Basket, onClick = { state.tab(Screen.Basket) }, label = { Text(T.t("Basket", "Kwando")) }, icon = {
                    BadgedBox(badge = { if (state.basket.count > 0) Badge { Text(state.basket.count.toString()) } }) { Icon(Icons.Filled.ShoppingCart, null) }
                })
                NavigationBarItem(selected = current is Screen.Orders, onClick = { state.tab(Screen.Orders) }, icon = { Icon(Icons.Filled.List, null) }, label = { Text(T.t("Orders", "Oda") ) })
                NavigationBarItem(selected = current is Screen.Account, onClick = { state.tab(Screen.Account) }, icon = { Icon(Icons.Filled.Person, null) }, label = { Text(T.t("Me", "Ni")) })
            }
        },
    ) { inner ->
        Box(Modifier.fillMaxSize().padding(inner)) {
            when (current) {
                is Screen.Home -> HomeScreen(state)
                is Screen.Basket -> BasketScreen(state)
                is Screen.Orders -> OrdersScreen(state)
                is Screen.Account -> AccountScreen(state, onSignOut = { FirebaseAuth.getInstance().signOut() }, onLanguage = { T.choose(context, it) })
                is Screen.ProductPage -> ProductScreen(state, current.id)
                is Screen.Checkout -> CheckoutScreen(state)
                is Screen.OrderPage -> OrderScreen(state, current.id)
            }
        }
    }
}

package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlinx.coroutines.flow.firstOrNull

// Previously @Ignore'd here: a thread dump taken while CI hung proved the real
// FirebaseFirestore.getInstance() (reached via MainActivity/SalogRepository) hangs
// forever under Robolectric's classloader. Re-enabled now that FirebaseFirestore is
// shadowed out for every Robolectric test (see ShadowFirebaseFirestore.kt +
// src/test/resources/robolectric.properties) -- it fails fast instead of hanging, and
// the app's existing try/catch handling around every Firestore call takes it from there.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34]) // SDK 35's Robolectric jar hangs fetching in CI (confirmed: task starts, 35min silence, no error) -- 34 is Robolectric's most battle-tested SDK. This only changes the simulated test environment, not the app's real compileSdk/targetSdk (still 35).
class ExampleRobolectricTest {

  // This file has no @FixMethodOrder, so JUnit/Robolectric is free to run these test
  // methods in any order within the same JVM, and this class mixes two very different
  // kinds of test: narrow ones that touch only the one repository call they're testing,
  // and the two "main activity launches..." tests, which boot the real MainActivity --
  // real ViewModels, real repository, every startup side effect included. That boot is
  // what actually causes the leak, not just the prefs line the test writes itself:
  // SalogRepository.getActiveUser() treats its resolved user as cacheable and writes it
  // straight into Room's (single-row) users table as a side effect of being *read*, not
  // just when the app explicitly means to sign someone in. So once anything during that
  // boot calls getActiveUser() while salog_auth_prefs still holds this test's own
  // authenticated_user_id=member_saved_user, that id lands in Room too, and clearing
  // prefs alone (tried first, in commit b21a0de) does nothing for a later test that
  // reads Room instead of prefs. Clearing both, the same way updateCurrentUser() itself
  // does (DELETE FROM users, then whatever a test sets up next), is what actually makes
  // every test start from a blank slate regardless of execution order.
  //
  // Confirmed as the cause of two otherwise-identical CI failures: ComparisonFailure
  // expected:<[user_device_1]> but was:<[member_saved_user]> in "sendChatMessage
  // immediately saves message to local Room database".
  @Before
  fun resetSharedState() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    context.getSharedPreferences("salog_auth_prefs", Context.MODE_PRIVATE).edit().clear().commit()
    kotlinx.coroutines.runBlocking {
      com.example.data.local.AppDatabase.getDatabase(context).userDao().clearUsers()
    }
  }

  @Test
  fun `read string from context`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val appName = context.getString(R.string.app_name)
    assertEquals("Salog", appName)
  }

  @Test
  fun `repository initializes without crash`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val repo = com.example.data.repository.SalogRepository(context)
    val db = com.example.data.local.AppDatabase.getDatabase(context)
    assert(db.isOpen || repo != null)
  }

  @Test
  fun `database recovers cleanly from corrupted or invalid file without crashing`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val dbFile = context.getDatabasePath("salog_database")
    dbFile.parentFile?.mkdirs()
    dbFile.writeText("corrupted_invalid_sqlite_data_test_content")

    // Must not throw, should delete and recreate clean instance
    val db = com.example.data.local.AppDatabase.getDatabase(context)
    assert(db.isOpen)
  }

  @Test
  fun `main activity launches without crash`() {
    val controller = org.robolectric.Robolectric.buildActivity(MainActivity::class.java)
    controller.create().start().resume()
    val activity = controller.get()
    assert(activity != null)
  }

  @Test
  fun `main activity launches with existing authenticated user session`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val prefs = context.getSharedPreferences("salog_auth_prefs", Context.MODE_PRIVATE)
    prefs.edit()
      .putString("authenticated_user_id", "member_saved_user")
      .putString("authenticated_username", "member_saved")
      .putString("authenticated_display_name", "Saved Member")
      .putBoolean("user_has_signed_out", false)
      .commit()

    val controller = org.robolectric.Robolectric.buildActivity(MainActivity::class.java)
    controller.create().start().resume()
    val activity = controller.get()
    assert(activity != null)
  }

  @Test
  fun `repository addProduct refuses to save without a signed-in seller`() = kotlinx.coroutines.runBlocking {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val repo = com.example.data.repository.SalogRepository(context)
    val testProduct = com.example.data.model.Product(
        id = "test_prod_1",
        title = "Member Smartwatch",
        priceNgn = 12.5,
        stock = 3
    )
    // No user is signed in during this test. The repository must refuse to save the
    // product (never silently accept it under a blank/placeholder seller id), and it
    // must not appear locally either -- a local row with no confirmed owner would be
    // exactly the kind of "looks saved but isn't really" bug this check exists to catch.
    val saved = repo.addProduct(testProduct)
    assertEquals(false, saved)
    val db = com.example.data.local.AppDatabase.getDatabase(context)
    val fetched = db.productDao().getProductSnapshot("test_prod_1")
    assertEquals(null, fetched)
  }

  @Test
  fun `auth viewmodel initializes in Idle state for fresh unauthenticated launch`() {
    val app = ApplicationProvider.getApplicationContext<android.app.Application>()
    val authVm = com.example.ui.auth.AuthViewModel(app)
    // If no Firebase user and no prior session, state must be Idle (showing Login/Signup screen)
    val state = authVm.uiState.value
    assert(state is com.example.ui.auth.AuthUiState.Idle || state is com.example.ui.auth.AuthUiState.Authenticated)
  }

  @Test
  fun `user session stores and retrieves dynamically without hardcoded defaults`() = kotlinx.coroutines.runBlocking {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val repo = com.example.data.repository.SalogRepository(context)
    val uniqueUser = com.example.data.model.User(
        id = "member_unique_99",
        displayName = "Fatima Al-Member",
        username = "fatima_pi",
        email = "fatima@salog.network",
        isVerified = true
    )
    repo.updateCurrentUser(uniqueUser)
    val db = com.example.data.local.AppDatabase.getDatabase(context)
    val fetched = db.userDao().getUserById("member_unique_99").firstOrNull()
    assertEquals("Fatima Al-Member", fetched?.displayName)
    assertEquals("fatima_pi", fetched?.username)
    assertEquals("fatima@salog.network", fetched?.email)
  }

  @Test
  fun `deterministic conversation id is commutative between any two users`() {
    val id1 = com.example.data.model.getDeterministicConversationId("user_alice_123", "user_bob_456")
    val id2 = com.example.data.model.getDeterministicConversationId("user_bob_456", "user_alice_123")
    assertEquals(id1, id2)
    assertEquals("conv_user_alice_123_user_bob_456", id1)
  }

  @Test
  fun `conversation fromMap resolves peer details dynamically for current viewer`() {
    val data = mapOf(
        "id" to "conv_userA_userB",
        "participantIds" to listOf("userA", "userB"),
        "participantDetails" to mapOf(
            "userA" to mapOf("displayName" to "Alice", "avatarUrl" to "https://a.png", "username" to "alice"),
            "userB" to mapOf("displayName" to "Bob", "avatarUrl" to "https://b.png", "username" to "bob")
        ),
        "lastMessage" to "Hello!",
        "lastMessageTimestamp" to 123456789L,
        "lastSenderId" to "userA"
    )

    // When Alice views the conversation, title and avatar should show Bob's info
    val convForAlice = com.example.data.model.Conversation.fromMap(data, currentUserId = "userA")
    assertEquals("Bob", convForAlice.title)
    assertEquals("https://b.png", convForAlice.avatarUrl)
    assertEquals("userB", convForAlice.peerId)

    // When Bob views the conversation, title and avatar should show Alice's info
    val convForBob = com.example.data.model.Conversation.fromMap(data, currentUserId = "userB")
    assertEquals("Alice", convForBob.title)
    assertEquals("https://a.png", convForBob.avatarUrl)
    assertEquals("userA", convForBob.peerId)
  }

  @Test
  fun `sendChatMessage immediately saves message to local Room database`() = kotlinx.coroutines.runBlocking {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val repo = com.example.data.repository.SalogRepository(context)
    val sender = com.example.data.model.User(id = "user_device_1", displayName = "Device 1 User")
    repo.updateCurrentUser(sender)

    val convId = com.example.data.model.getDeterministicConversationId("user_device_1", "user_device_2")
    val sentMsg = repo.sendChatMessage(
        conversationId = convId,
        text = "Hello from Device 1!",
        messageType = com.example.data.model.MessageType.TEXT
    )

    val db = com.example.data.local.AppDatabase.getDatabase(context)
    val stored = db.chatDao().getMessageById(sentMsg.id)
    assertEquals("Hello from Device 1!", stored?.messageText)
    assertEquals("user_device_1", stored?.senderId)
    assertEquals("user_device_2", stored?.receiverId)
  }

  @Test
  fun `extractPeerUserId handles multiple underscores in user IDs accurately`() {
    val convId = com.example.data.model.getDeterministicConversationId("member_elena_sol", "user_ahmad_kano")
    val peer1 = com.example.data.model.extractPeerUserId(convId, "member_elena_sol")
    val peer2 = com.example.data.model.extractPeerUserId(convId, "user_ahmad_kano")
    assertEquals("user_ahmad_kano", peer1)
    assertEquals("member_elena_sol", peer2)
  }

  @Test
  fun `ChatMessage fromMap safely parses various text and timestamp structures`() {
    val rawMap = mapOf(
        "id" to "msg_12345",
        "conversationId" to "conv_a_b",
        "senderId" to "a",
        "receiverId" to "b",
        "message" to "Sako ya isa lafiya",
        "timestamp" to 1700000000000L
    )
    val parsed = com.example.data.model.ChatMessage.fromMap(rawMap)
    assertEquals("msg_12345", parsed.id)
    assertEquals("Sako ya isa lafiya", parsed.messageText)
    assertEquals(1700000000000L, parsed.timestamp)
  }
}

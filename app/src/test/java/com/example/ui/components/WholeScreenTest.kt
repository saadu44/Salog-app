package com.example.ui.components

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.window.Dialog
import com.salog.store.ui.OverlayHost
import com.salog.store.ui.WholeScreen
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * PICTURES AND VIDEOS OVER THE WHOLE SCREEN (storecore ui/ImageViewer.kt WholeScreen, ui/Overlay.kt), as Salog's own
 * viewers now open them (23 December 2026 - they were dialogs, whose windows fell short of the screen's edges on some
 * phones, as the shop's had):
 *  - from the app's own screens they are drawn over its own window, not in a dialog, and the back button closes them;
 *  - from inside a dialog or a sheet - a window ABOVE the app's - they open as a dialog of their own, above that one
 *    (drawn in the app's window they would have been hidden under it);
 *  - with no layer to draw on at all, as a dialog;
 *  - a gallery given no photo (a listing without one: [""]) closes instead of throwing, which closed the app.
 */
@RunWith(RobolectricTestRunner::class)
// A plain Application, not Salog's: SalogApplication.onCreate posts a never-ending Looper.loop() onto the main thread
// (it keeps the app alive through a known Compose error), and a Compose test waits for the main thread to be idle -
// which, with that loop on it, it never is (the first run of this test waited until CI stopped it). Nothing here needs
// the app's start-up: these are the viewers and the layer alone.
@Config(sdk = [34], application = android.app.Application::class)
class WholeScreenTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private fun dialogs() = rule.onAllNodes(isDialog()).fetchSemanticsNodes().size

    @Test
    fun fromTheAppsOwnScreensItIsDrawnOverItsWindowAndBackClosesIt() {
        var closed = 0
        rule.setContent {
            OverlayHost {
                Column {
                    Text("the screen under it")
                    WholeScreen(onClose = { closed++ }) { Text("the picture") }
                }
            }
        }
        rule.onNodeWithText("the picture").assertExists()
        assertEquals("no dialog window", 0, dialogs())
        // what is under it is not read out by the screen reader meanwhile
        rule.onNodeWithText("the screen under it").assertDoesNotExist()
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitForIdle()
        assertEquals(1, closed)
    }

    @Test
    fun fromInsideADialogItOpensAsADialogAboveIt() {
        rule.setContent {
            OverlayHost {
                Dialog(onDismissRequest = {}) {
                    WholeScreen(onClose = {}) { Text("the picture") }
                }
            }
        }
        rule.onNodeWithText("the picture").assertExists()
        assertEquals("the dialog it was opened from, and its own above it", 2, dialogs())
    }

    @Test
    fun withNoLayerToDrawOnItIsADialog() {
        rule.setContent { WholeScreen(onClose = {}) { Text("the picture") } }
        rule.onNodeWithText("the picture").assertExists()
        assertEquals(1, dialogs())
    }

    @Test
    fun aGalleryGivenNoPhotoClosesInsteadOfThrowing() {
        var closed = 0
        rule.setContent { OverlayHost { FullscreenGalleryDialog(photos = listOf("", " "), initialIndex = 0, onDismiss = { closed++ }) } }
        rule.waitForIdle()
        assertEquals(1, closed)
        assertEquals(0, dialogs())
    }
}

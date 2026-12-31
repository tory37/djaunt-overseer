package com.djaunt.overseer.mobile.ui

import android.app.Application
import android.net.Uri
import android.view.ViewGroup
import android.webkit.WebMessage
import android.webkit.WebView
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.TerminalStallStage
import com.djaunt.overseer.mobile.repoDir
import com.djaunt.overseer.mobile.sample.SampleSessionScreen
import com.djaunt.overseer.mobile.sample.SampleTerminal
import com.djaunt.overseer.mobile.screens.TerminalScreenModel
import com.djaunt.overseer.mobile.theme.OverseerTheme
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadows.ShadowWebView

/** Its page never starts, like a web engine that stalled, unless the test plays the page's part. */
@Implements(WebView::class)
class StalledWebView : ShadowWebView() {
    @RealObject
    lateinit var view: WebView
    private var visualStateCallback: WebView.VisualStateCallback? = null

    @Implementation
    override fun loadUrl(url: String) {
        opened += this
    }

    @Implementation
    fun postWebMessage(message: WebMessage, targetOrigin: Uri) = Unit

    @Implementation
    fun postVisualStateCallback(requestId: Long, callback: WebView.VisualStateCallback) {
        visualStateCallback = callback
    }

    fun startPage() = webViewClient.onPageFinished(view, "https://terminal.invalid/index.html")

    fun say(message: String) {
        val port = createdPorts.single().first()
        port.webMessageCallback.onMessage(port, WebMessage(message))
    }

    fun showFrame() = requireNotNull(visualStateCallback).onComplete(0)

    companion object {
        val opened = mutableListOf<StalledWebView>()
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp", shadows = [StalledWebView::class])
class TerminalStallTest {
    @get:Rule
    val compose = createComposeRule()

    private val stalls = mutableListOf<TerminalStallStage>()

    private fun openTerminal() {
        StalledWebView.opened.clear()
        val model = object : TerminalScreenModel by SampleTerminal() {
            override fun reportStall(stage: TerminalStallStage) {
                stalls += stage
            }
        }
        val screen = SampleSessionScreen()
        compose.setContent { PhoneTheme(OverseerTheme.Comic) { TerminalBody(model, Modifier.fillMaxSize(), screen = screen) } }
        compose.waitForIdle()
    }

    private fun startAndWrite(page: StalledWebView) {
        compose.runOnIdle {
            page.startPage()
            page.say("""{"cols":45,"rows":36}""")
        }
        compose.waitForIdle()
        compose.runOnIdle { page.say("""{"drawn":true}""") }
    }

    @Test
    fun aPageThatDrawsItsFirstScreenIsLeftAlone() {
        openTerminal()
        val page = StalledWebView.opened.single()
        startAndWrite(page)
        compose.onNodeWithText("Connecting...").assertIsDisplayed()
        compose.runOnIdle { page.showFrame() }
        compose.onNodeWithText("Connecting...").assertDoesNotExist()
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS * 3)
        assertEquals(1, StalledWebView.opened.size)
    }

    @Test
    fun thePageGetsAHeightToFill() {
        openTerminal()
        assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, StalledWebView.opened.single().view.layoutParams.height)
    }

    @Test
    fun eachStallIsReportedOnceWithTheStageThatNeverCame() {
        openTerminal()
        compose.runOnIdle { StalledWebView.opened.single().startPage() }
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 1_000)
        assertEquals(listOf(TerminalStallStage.Size), stalls)
        startAndWrite(StalledWebView.opened.last())
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 1_000)
        assertEquals(listOf(TerminalStallStage.Size, TerminalStallStage.Draw), stalls)
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS * 3)
        assertEquals(2, stalls.size)
        compose.onNodeWithText("Retry").performClick()
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 1_000)
        assertEquals(listOf(TerminalStallStage.Size, TerminalStallStage.Draw, TerminalStallStage.Page), stalls)
    }

    @Test
    fun aFrameThatComesTooLateDoesNotCancelTheNewPage() {
        openTerminal()
        val page = StalledWebView.opened.single()
        startAndWrite(page)
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 200)
        assertEquals(1, StalledWebView.opened.size)
        compose.runOnIdle { page.showFrame() }
        compose.mainClock.advanceTimeBy(1_000)
        assertEquals(2, StalledWebView.opened.size)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @OptIn(ExperimentalRoborazziApi::class)
    fun aStalledPageIsOpenedAgainOnceAndThenOffersRetry() {
        openTerminal()
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS - 1_000)
        compose.onNodeWithText("Connecting...").assertIsDisplayed()
        assertEquals(1, StalledWebView.opened.size)
        compose.mainClock.advanceTimeBy(2_000)
        assertEquals(2, StalledWebView.opened.size)
        compose.onNodeWithText("Retry").assertDoesNotExist()

        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 1_000)
        compose.onNodeWithText("The terminal view didn’t load.").assertIsDisplayed()
        compose.onNodeWithTag("terminal-page").assertDoesNotExist()
        compose.onNodeWithTag("session-screen").assertIsDisplayed().assertHeightIsAtLeast(460.dp)
        compose.onNodeWithText("Enter").assertIsDisplayed()
        compose.onNodeWithText("Type").assertIsDisplayed()
        captureScreenRoboImage(repoDir.resolve("mobile/screenshots/comic-screen-terminal.png"))
        compose.onNodeWithText("Ctrl").assertDoesNotExist()
        compose.onNodeWithText("Retry").performClick()
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithTag("terminal-page").assertExists()
        compose.onNodeWithTag("session-screen").assertDoesNotExist()
        assertEquals(3, StalledWebView.opened.size)
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 1_000)
        assertEquals(4, StalledWebView.opened.size)
    }
}

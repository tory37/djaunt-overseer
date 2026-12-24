package com.djaunt.overseer.mobile.ui

import android.app.Application
import android.net.Uri
import android.webkit.WebMessage
import android.webkit.WebView
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.djaunt.overseer.mobile.sample.SampleTerminal
import com.djaunt.overseer.mobile.screens.TerminalScreenModel
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadows.ShadowWebView

/** Its page never starts, like a web engine that stalled, unless the test plays the page's part. */
@Implements(WebView::class)
class StalledWebView : ShadowWebView() {
    @RealObject
    private lateinit var view: WebView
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

    private fun openTerminal() {
        StalledWebView.opened.clear()
        val model: TerminalScreenModel = SampleTerminal()
        compose.setContent { PhoneTheme(OverseerTheme.Comic) { TerminalBody(model, Modifier.fillMaxSize()) } }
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
    fun aStalledPageIsOpenedAgainOnceAndThenOffersRetry() {
        openTerminal()
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS - 1_000)
        compose.onNodeWithText("Connecting...").assertIsDisplayed()
        assertEquals(1, StalledWebView.opened.size)
        compose.mainClock.advanceTimeBy(2_000)
        assertEquals(2, StalledWebView.opened.size)
        compose.onNodeWithText("Retry").assertDoesNotExist()

        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 1_000)
        compose.onNodeWithText("Terminal view closed.").assertIsDisplayed()
        compose.onNodeWithTag("terminal-page").assertDoesNotExist()
        compose.onNodeWithText("Retry").performClick()
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithTag("terminal-page").assertExists()
        assertEquals(3, StalledWebView.opened.size)
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 1_000)
        assertEquals(4, StalledWebView.opened.size)
    }
}

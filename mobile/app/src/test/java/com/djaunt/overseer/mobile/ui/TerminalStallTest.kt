package com.djaunt.overseer.mobile.ui

import android.app.Application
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
import org.robolectric.shadows.ShadowWebView

/** Its page never starts, like a web engine that stalled. */
@Implements(WebView::class)
class StalledWebView : ShadowWebView() {
    @Implementation
    override fun loadUrl(url: String) {
        pagesOpened++
    }

    companion object {
        var pagesOpened = 0
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp", shadows = [StalledWebView::class])
class TerminalStallTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun aStalledPageIsOpenedAgainOnceAndThenOffersRetry() {
        StalledWebView.pagesOpened = 0
        val model: TerminalScreenModel = SampleTerminal()
        compose.setContent { PhoneTheme(OverseerTheme.Comic) { TerminalBody(model, Modifier.fillMaxSize()) } }
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS - 1_000)
        compose.onNodeWithText("Connecting...").assertIsDisplayed()
        assertEquals(1, StalledWebView.pagesOpened)
        compose.mainClock.advanceTimeBy(2_000)
        assertEquals(2, StalledWebView.pagesOpened)
        compose.onNodeWithText("Retry").assertDoesNotExist()

        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS + 1_000)
        compose.onNodeWithText("Terminal view closed.").assertIsDisplayed()
        compose.onNodeWithTag("terminal-page").assertDoesNotExist()
        compose.onNodeWithText("Retry").performClick()
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithTag("terminal-page").assertExists()
        assertEquals(3, StalledWebView.pagesOpened)
        compose.mainClock.advanceTimeBy(ENGINE_STALL_MS)
        assertEquals(4, StalledWebView.pagesOpened)
    }
}

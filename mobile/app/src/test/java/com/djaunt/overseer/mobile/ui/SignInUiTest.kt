package com.djaunt.overseer.mobile.ui

import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.ViewModel
import com.djaunt.overseer.mobile.api.ChatMessage
import com.djaunt.overseer.mobile.lock.OwnerCheck
import com.djaunt.overseer.mobile.sample.*
import com.djaunt.overseer.mobile.screens.*
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w360dp-h800dp-port-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SignInUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val nav = PhoneNavigation()
    private val chat = SampleChat(SampleData.chatNeedsSignIn)
    private val sample = SampleClaudeSignIn()
    private var submitted = 0
    private var made = 0

    private inner class Entry : ViewModel(), ClaudeSignInScreenModel by sample {
        override fun submit(code: String) {
            assertEquals("first#second", code)
            submitted++
            sample.submit(code)
        }
    }

    private fun show(fromChat: Boolean = false): StateRestorationTester {
        if (fromChat) nav.chat("1") else nav.go(Page.Settings)
        val models = Models(
            SamplePcList(), SampleSessionList(), SampleGroups(), SamplePairing(), SampleAppLock(),
            SampleUpdates(SampleData.update.copy(isOffered = false, available = null)), SampleNotifications(),
            { chat }, { null }, { null }, { null },
            signIn = { nav.model("sign-in-pc-1") { made++; Entry() } },
        )
        val restoration = StateRestorationTester(compose)
        restoration.setContent {
            PhoneTheme(OverseerTheme.Parchment) {
                Phone(models, nav, {}, OwnerCheck { true }, layer = { _, _ -> })
            }
        }
        return restoration
    }

    private fun tap(text: String) = compose.onNodeWithText(text).performClick()

    @Test fun recreationKeepsTheLinkButDropsTheCodeAndLeavingReleasesTheModel() {
        val restoration = show()
        tap("Sign in to Claude")
        val field = compose.onNodeWithContentDescription("Sign-in code")
        field.performTextInput("discard")
        compose.onNodeWithText("Sign in").assertIsEnabled()
        restoration.emulateSavedInstanceStateRestore()
        assertEquals(1, made)
        field.assertExists()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Back").performClick()
        assertEquals(Page.Settings, nav.page)
        tap("Sign in to Claude")
        compose.waitForIdle()
        assertEquals(2, made)
    }

    @Test fun onlyLatestAssistantCanOfferSignInAndDoneReturnsToChat() {
        val expired = ChatMessage.Assistant("1", null, "Expired", needsSignIn = true)
        val messages = listOf(expired, expired.copy(id = "2", text = "Try again"), ChatMessage.User("3", null, "Hello"))
        val original = SampleData.chatNeedsSignIn.copy(items = chatItemsOf(messages))
        chat.state.value = original
        show(fromChat = true)
        val button = compose.onNodeWithText("Sign in to Claude")
        button.assertIsDisplayed()
        assertTrue(button.fetchSemanticsNode().boundsInRoot.top >= compose.onNodeWithText("Try again").fetchSemanticsNode().boundsInRoot.bottom)
        compose.runOnIdle {
            chat.state.value = original.copy(items = chatItemsOf(messages + ChatMessage.Assistant("4", null, "OK")))
        }
        button.assertDoesNotExist()
        compose.runOnIdle { chat.state.value = original }
        button.performClick()
        compose.runOnIdle { sample.state.value = SignInState.Done }
        compose.onNodeWithText("Send your last prompt again.").assertIsDisplayed()
        tap("Back to chat")
        assertEquals(Page.Chat, nav.page)
        assertEquals("1", nav.session)
    }

    @Test fun linkPasteCheckFailureAndRetry() {
        sample.state.value = SignInState.GettingLink
        show()
        tap("Sign in to Claude")
        compose.onNodeWithText("getting a sign-in link", substring = true).assertIsDisplayed()
        val activity = shadowOf(compose.activity)
        for (url in listOf("http://claude.ai/oauth", "https://claude.ai.example.org/oauth", "https://claude.ai@example.org/oauth")) {
            compose.runOnIdle { sample.state.value = SignInState.NeedsCode(url) }
            tap("Open browser")
            compose.onNodeWithText("This isn’t a Claude sign-in link, so it wasn’t opened.").assertIsDisplayed()
            assertNull(activity.nextStartedActivity)
        }
        compose.runOnIdle { sample.state.value = SampleData.signInLink }
        tap("Open browser")
        val intent = activity.nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals(SampleData.signInLink.url, intent.dataString)
        compose.runOnIdle {
            compose.activity.getSystemService(ClipboardManager::class.java)
                .setPrimaryClip(ClipData.newPlainText("Test", "first#second"))
        }
        tap("Paste")
        tap("Sign in")
        compose.onNodeWithText("The PC is checking the code…").assertIsDisplayed()
        compose.onNodeWithText("Sign in").assertDoesNotExist()
        assertEquals(1, submitted)
        compose.runOnIdle { sample.state.value = SampleData.incompleteCode }
        compose.onNodeWithText("The code is incomplete.").assertExists()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.runOnIdle { sample.state.value = SampleData.signInFailed }
        compose.onNodeWithText("The sign-in link expired.").assertIsDisplayed()
        tap("Get a new link")
        assertEquals(SignInState.GettingLink, sample.state.value)
        compose.runOnIdle { sample.state.value = SignInState.Done }
        compose.onNodeWithText("Send your last prompt again.").assertDoesNotExist()
        tap("Back to settings")
        assertEquals(Page.Settings, nav.page)
    }
}

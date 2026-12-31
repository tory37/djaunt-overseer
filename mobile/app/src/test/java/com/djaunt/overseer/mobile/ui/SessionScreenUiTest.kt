package com.djaunt.overseer.mobile.ui

import android.app.Application
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import com.djaunt.overseer.mobile.api.ScreenKey
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.sample.SampleChat
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.sample.SampleGroups
import com.djaunt.overseer.mobile.sample.SampleSessionScreen
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.SessionScreenModel
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SessionScreenUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val sample = SampleSessionScreen()
    private val calls = mutableListOf<String>()
    private val model = object : SessionScreenModel by sample {
        override fun show() {
            calls += "show"
        }

        override fun hide() {
            calls += "hide"
        }

        override fun refresh() {
            calls += "refresh"
        }

        override fun press(key: ScreenKey) = calls.add(key.name)

        override fun type(text: String): Boolean {
            sample.state.value = SampleData.screenSending
            return calls.add("type $text")
        }
    }

    private fun showPanel() = compose.setContent {
        PhoneTheme(OverseerTheme.Comic) { SessionScreenPanel(model, Modifier.fillMaxWidth()) }
    }

    private fun showChat(state: ChatState, openTerminal: () -> Unit = {}): SampleChat {
        val chat = SampleChat(state.copy(items = emptyList(), hasOlder = false))
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                ChatBody(chat, "", {}, false, {}, openTerminal, {}, {}, {}, groups = SampleGroups(), screen = model)
            }
        }
        return chat
    }

    @Test
    fun everyKeyIsPressedOnce() {
        showPanel()
        for (label in listOf("Up", "Down", "Left", "Right", "Enter", "Esc", "Tab", "Space")) {
            compose.onNodeWithText(label).performClick()
        }
        assertEquals(listOf("show") + ScreenKey.entries.map { it.name }, calls)
        compose.runOnIdle { sample.state.value = SampleData.screenSending }
        compose.onNodeWithText("Enter").assertIsNotEnabled()
    }

    @Test
    fun typedTextStaysInTheFieldUntilThePcHasIt() {
        showPanel()
        val field = compose.onNodeWithContentDescription("Text to type")
        compose.onNodeWithText("Type").assertIsNotEnabled()
        field.performTextInput("my-app")
        compose.onNodeWithText("Type").performClick()
        assertEquals("type my-app", calls.last())
        compose.runOnIdle { sample.state.value = SampleData.screenChanged }
        compose.onNodeWithText("nothing was typed", substring = true).assertIsDisplayed()
        field.assertTextContains("my-app")
        compose.onNodeWithText("Type").performClick()
        compose.runOnIdle { sample.state.value = SampleData.screen }
        compose.onAllNodesWithText("my-app").assertCountEquals(0)
    }

    @Test
    fun anOlderPcIsToldApartFromOneThatDoesNotAnswer() {
        sample.state.value = SampleData.screenHostTooOld
        showPanel()
        compose.onNodeWithText("Update Overseer on the PC to see the screen here.").assertIsDisplayed()
        compose.onNodeWithText("Enter").assertDoesNotExist()
        compose.runOnIdle { sample.state.value = SampleData.screenUnreachable }
        compose.onNodeWithText("PC unreachable.", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Retry").performClick()
        assertEquals("refresh", calls.last())
    }

    @Test
    fun theChatShowsTheScreenAndKeepsTheTerminalAsASecondWay() {
        var isTerminalOpen = false
        val chat = showChat(SampleData.chatWithScreen) { isTerminalOpen = true }
        compose.onNodeWithTag("session-screen").assertIsDisplayed()
        compose.onNodeWithText("Open terminal").performScrollTo().performClick()
        assertTrue(isTerminalOpen)
        compose.runOnIdle { chat.state.value = SampleData.chatWithScreen.copy(session = SampleData.chatWithScreen.session!!.copy(needsScreen = false)) }
        compose.onNodeWithTag("session-screen").assertDoesNotExist()
        assertEquals(listOf("show", "hide"), calls)
        compose.onNode(hasSetTextAction()).assertIsDisplayed()
    }

    @Test
    fun aBlockedPromptShowsTheScreenInPlaceOfItsTerminalButton() {
        showChat(SampleData.chatWithBlockedPrompt)
        compose.onNodeWithTag("session-screen").assertExists()
        compose.onAllNodesWithText("Open terminal").assertCountEquals(1)
        compose.onNodeWithText("Discard").assertExists()
    }

    @Test
    fun anOpenAskIsAnsweredFirst() {
        showChat(SampleData.chatWithScreen.copy(asks = listOf(AskCard(SampleData.permissionAsk))))
        compose.onNodeWithTag("session-screen").assertDoesNotExist()
        assertTrue(calls.isEmpty())
    }
}

package com.djaunt.overseer.mobile.ui

import android.app.Application
import android.text.InputType
import android.view.View
import android.view.inputmethod.EditorInfo
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.ScreenKey
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.sample.SampleChat
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.sample.SampleGroups
import com.djaunt.overseer.mobile.sample.SampleSessionScreen
import com.djaunt.overseer.mobile.screens.ChatItem
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.ScreenContent
import com.djaunt.overseer.mobile.screens.ScreenNotice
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
        val arrows = listOf("Up", "Down", "Left", "Right").map { compose.onNodeWithContentDescription(it) }
        val keys = arrows + listOf("Enter", "Esc", "Tab", "Space").map { compose.onNodeWithText(it) }
        keys.forEach { it.assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp).performClick() }
        assertEquals(listOf("show") + ScreenKey.entries.map { it.name }, calls)
        val positions = keys.map { it.getUnclippedBoundsInRoot() }
        compose.runOnIdle { sample.state.value = SampleData.screenSending }
        assertEquals(positions, keys.map { it.assertIsNotEnabled().getUnclippedBoundsInRoot() })
    }

    @Test
    fun aWideScreenOpensAtTheBottomLeftAndKeepsBothOffsetsOnRefresh() {
        val text = "-".repeat(477) + "\nrow".repeat(40)
        sample.state.value = SampleData.screen.copy(content = ScreenContent.Showing(text))
        showPanel()
        val well = compose.onNodeWithTag("session-screen")
        val bounds = well.getUnclippedBoundsInRoot()
        fun textBounds() = compose.onNodeWithText("row", substring = true, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val initial = textBounds()
        assertTrue(initial.top < bounds.top && initial.bottom <= bounds.bottom)
        assertTrue(initial.left >= bounds.left && initial.right > bounds.right)
        well.performTouchInput { swipeDown(durationMillis = 800) }
        well.performTouchInput { swipeLeft(durationMillis = 800) }
        val scrolled = textBounds()
        assertTrue(scrolled.top > initial.top && scrolled.left < initial.left)
        compose.runOnIdle { sample.state.value = SampleData.screen.copy(content = ScreenContent.Showing("$text\nnext")) }
        assertEquals(scrolled.top, textBounds().top)
        assertEquals(scrolled.left, textBounds().left)
        compose.mainClock.advanceTimeBy(3_100)
        val update = compose.onNodeWithContentDescription("Screen update 1").fetchSemanticsNode()
        assertEquals(LiveRegionMode.Polite, update.config[SemanticsProperties.LiveRegion])
        assertTrue(SemanticsProperties.LiveRegion !in well.fetchSemanticsNode().config)
    }

    @Test
    fun aLongerScreenStaysAtItsEnd() {
        showPanel()
        val well = compose.onNodeWithTag("session-screen").getUnclippedBoundsInRoot()
        for (rows in listOf(40, 60, 41)) {
            compose.runOnIdle { sample.state.value = SampleData.screen.copy(content = ScreenContent.Showing("start" + "\nrow".repeat(rows))) }
            val text = compose.onNodeWithText("row", substring = true, useUnmergedTree = true).getUnclippedBoundsInRoot()
            assertTrue(text.top < well.top && text.bottom <= well.bottom)
        }
    }

    @Test
    fun onlyAScreenThatStandsStillIsAnnounced() {
        showPanel()
        fun announced() = compose.onAllNodes(SemanticsMatcher("says there is an update") { node ->
            node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty().any { it.startsWith("Screen update") }
        })
        repeat(5) { second ->
            compose.runOnIdle { sample.state.value = SampleData.screen.copy(content = ScreenContent.Showing("Working $second s")) }
            compose.mainClock.advanceTimeBy(1_500)
            announced().assertCountEquals(0)
        }
        compose.mainClock.advanceTimeBy(2_000)
        announced().assertCountEquals(1)
        compose.onNodeWithContentDescription("Screen update 1").assertExists()
    }

    @Test
    fun aLongNoticeInLargeTextLeavesTheScreenReadable() {
        val inChat = mutableStateOf(true)
        val reason = "Codex is waiting for an answer. Answer it first, then come back to this screen."
        sample.state.value = SampleData.screen.copy(
            notice = ScreenNotice.InputFailed(HostFailure.Refused(HostErrorCode.NotAtPrompt, reason)),
        )
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 2f)) {
                PhoneTheme(OverseerTheme.Comic) {
                    Column(Modifier.width(328.dp).verticalScroll(rememberScrollState())) {
                        if (inChat.value) {
                            SessionScreenPanel(model, Modifier.fillMaxWidth(), "GPT", 200.dp)
                        } else {
                            SessionScreenPanel(model, Modifier.fillMaxWidth().height(200.dp))
                        }
                    }
                }
            }
        }
        compose.onNodeWithText(reason).assertExists()
        compose.onNodeWithTag("session-screen").assertHeightIsAtLeast(96.dp)
        compose.runOnIdle { inChat.value = false }
        compose.onNodeWithText(reason).assertExists()
        compose.onNodeWithTag("session-screen").assertHeightIsAtLeast(64.dp)
    }

    @Test
    fun theKeyboardNeitherCorrectsNorLearnsWhatIsTyped() {
        lateinit var view: View
        compose.setContent {
            view = LocalView.current
            PhoneTheme(OverseerTheme.Comic) { SessionScreenPanel(model, Modifier.fillMaxWidth()) }
        }
        val field = compose.onNodeWithContentDescription("Text to type")
        field.performClick()
        val keyboard = EditorInfo()
        compose.runOnIdle { view.onCreateInputConnection(keyboard) }
        assertEquals(InputType.TYPE_TEXT_VARIATION_PASSWORD, keyboard.inputType and InputType.TYPE_MASK_VARIATION)
        assertEquals(0, keyboard.inputType and InputType.TYPE_TEXT_FLAG_AUTO_CORRECT)
        field.performTextInput("tok-3n")
        compose.onNodeWithText("tok-3n").assertIsDisplayed()
        assertTrue(SemanticsProperties.Password !in field.fetchSemanticsNode().config)
    }

    @Test
    fun theDraftOutlivesScrollingAwayButNotTheQuestion() {
        lateinit var focus: FocusManager
        val messages = List(40) { ChatItem.Notice("m$it", null, "message $it", false) }
        val asking = SampleData.chatWithScreen.copy(items = messages, hasOlder = false)
        val chat = SampleChat(asking)
        compose.setContent {
            focus = LocalFocusManager.current
            PhoneTheme(OverseerTheme.Comic) {
                ChatBody(chat, "", {}, false, {}, {}, {}, {}, {}, groups = SampleGroups(), screen = model)
            }
        }
        compose.onNodeWithContentDescription("Text to type").performScrollTo().performTextInput("my-app")
        // A focused field is kept, but the user can close the keyboard first.
        compose.runOnIdle { focus.clearFocus() }
        compose.onNodeWithTag("history").performScrollToIndex(0)
        compose.onNodeWithContentDescription("Text to type").assertDoesNotExist()
        compose.onNodeWithTag("history").performScrollToIndex(messages.size)
        compose.onNodeWithContentDescription("Text to type").assertTextContains("my-app")

        compose.runOnIdle { chat.state.value = asking.copy(session = asking.session!!.copy(needsScreen = false)) }
        compose.runOnIdle { chat.state.value = asking }
        compose.onNodeWithText("my-app").assertDoesNotExist()
    }

    @Test
    fun aShorterTerminalKeepsTheLastLineAndTheDraftInReach() {
        val height = mutableStateOf(480.dp)
        val theme = mutableStateOf(OverseerTheme.Comic)
        compose.setContent {
            PhoneTheme(theme.value) { SessionScreenPanel(model, Modifier.fillMaxWidth().height(height.value)) }
        }
        val field = compose.onNodeWithContentDescription("Text to type")
        field.performTextInput("draft")
        compose.runOnIdle { height.value = 200.dp }
        for (design in OverseerTheme.entries) {
            compose.runOnIdle { theme.value = design }
            val well = compose.onNodeWithTag("session-screen").assertHeightIsAtLeast(64.dp).getUnclippedBoundsInRoot()
            val text = compose.onNodeWithText("Press enter", substring = true, useUnmergedTree = true)
            assertTrue(text.getUnclippedBoundsInRoot().bottom <= well.bottom)
            field.performScrollTo().assertIsDisplayed().assertTextContains("draft")
            compose.onNodeWithText("Type").assertIsDisplayed()
        }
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
        val notice = compose.onNodeWithText("nothing was typed", substring = true).assertIsDisplayed()
        assertEquals(LiveRegionMode.Polite, notice.fetchSemanticsNode().config[SemanticsProperties.LiveRegion])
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
        compose.onNodeWithText("GPT · NEEDS AN ANSWER").assertIsDisplayed()
        compose.onNodeWithText("Answer it here").assertIsDisplayed()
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
        compose.onNodeWithText("NEEDS AN ANSWER", substring = true).assertDoesNotExist()
        compose.onNodeWithText("CLAUDE · SCREEN").assertExists()
        compose.onNodeWithText("Answer it here").assertDoesNotExist()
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

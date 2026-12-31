package com.djaunt.overseer.mobile.ui

import android.app.Application
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.AskField
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.QuestionAnswer
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.connection.AskStatus
import com.djaunt.overseer.mobile.sample.SampleChat
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.sample.SampleGroups
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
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
@Config(application = Application::class, qualifiers = "w412dp-h915dp-port-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AskUiTest {
    @get:Rule val compose = createComposeRule()
    private val permission = SampleData.permissionAsk
    private val groups = SampleGroups()
    private val chat = SampleChat()
    private val allowed = mutableListOf<String>()
    private val denied = mutableListOf<Pair<String, String>>()
    private val replies = mutableListOf<List<QuestionAnswer>>()
    private var openedTerminal = false

    // Leave the state unchanged to exercise taps before the connection publishes Sending.
    private val model = object : ChatScreenModel by chat {
        override fun allow(askId: String) { allowed.add(askId) }
        override fun deny(askId: String, message: String) { denied.add(askId to message) }
        override fun answerQuestions(askId: String, answers: List<QuestionAnswer>) { replies.add(answers) }
    }

    private fun show(state: ChatState = SampleData.chatWithPermission): StateRestorationTester {
        chat.state.value = state.copy(items = emptyList(), hasOlder = false)
        val restoration = StateRestorationTester(compose)
        val navigation = PhoneNavigation()
        restoration.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                val entry = requireNotNull(navigation.model("asks") { AskEntry() })
                ChatBody(model, "", {}, false, {}, { openedTerminal = true }, {}, {}, {}, askDrafts = entry.drafts, groups = groups)
            }
        }
        return restoration
    }

    private fun settle() {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(600)
    }

    private fun button(label: String) = compose.onNodeWithText(label)

    private fun confirm() {
        settle()
        button("Allow…").assertIsEnabled().performClick()
        button("Allow once").assertIsDisplayed()
        assertTrue(allowed.isEmpty())
    }

    @Test fun allowingRequiresReviewAndASecondTap() {
        show()
        compose.onNodeWithContentDescription("Quick commands").assertDoesNotExist()
        button("Allow once").assertDoesNotExist()
        confirm()
        for (value in listOf(permission.folder, permission.fields.first().text)) {
            compose.onNode(hasAnyAncestor(isDialog()) and hasText(value, substring = true)).assertExists()
        }
        settle()
        button("Allow once").assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(listOf(permission.askId), allowed) }
    }

    @Test fun trustingAFolderIsNeverCalledOnce() {
        val trust = permission.copy(toolName = "Trust this folder", fields = listOf(AskField("Folder", permission.folder)), isFolderTrust = true)
        val gpt = SampleData.chatWithPermission.session!!.copy(ai = Ai.Gpt)
        show(SampleData.chatWithPermission.copy(session = gpt, asks = listOf(AskCard(trust))))
        compose.onNodeWithText("GPT · FOLDER TRUST").assertExists()
        compose.onNodeWithText("Trust this folder for good?").assertExists()
        compose.onNodeWithText("This choice is permanent. You’ll confirm it first.").assertExists()
        compose.onNodeWithText("Add a denial message").assertDoesNotExist()
        settle()
        button("Allow…").performClick()
        compose.onNodeWithText("GPT will trust this folder for good and won’t ask about it again.").assertExists()
        compose.onAllNodesWithText("once", substring = true).assertCountEquals(0)
        settle()
        button("Always trust").performClick()
        compose.runOnIdle { assertEquals(listOf(trust.askId), allowed) }
    }

    @Test fun ignoresEarlyTapsOnBothStepsAndOnChangedInput() {
        show()
        button("Allow…").performTouchInput { click() }
        button("Allow once").assertDoesNotExist()
        settle()
        val changed = permission.copy(fields = listOf(AskField("command", "npm test -- ledger")))
        compose.runOnIdle { chat.state.value = chat.state.value.copy(asks = listOf(AskCard(changed))) }
        button("Allow…").performTouchInput { click() }
        button("Allow once").assertDoesNotExist()
        confirm()
        button("Allow once").performTouchInput { click() }
        compose.runOnIdle { assertTrue(allowed.isEmpty()) }
        settle()
        button("Allow once").performClick()
        compose.runOnIdle { assertEquals(listOf(permission.askId), allowed) }
    }

    @Test fun cutRequestCanOnlyBeDeniedOrOpenedInTerminal() {
        show(SampleData.chatWithCutPermission)
        settle()
        button("Allow…").assertDoesNotExist()
        button("Allow once").assertDoesNotExist()
        button("Open terminal").performClick()
        assertTrue(openedTerminal)
        button("Deny").performClick()
        compose.runOnIdle { assertEquals(listOf(permission.askId to ""), denied) }
    }

    @Test fun cancelledConfirmationCannotSendAfterReopening() {
        show()
        confirm()
        settle()
        val first = button("Allow once").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        button("Cancel").performClick()
        button("Deny").assertIsNotEnabled()
        confirm()
        compose.runOnIdle {
            first()
            assertTrue(allowed.isEmpty())
        }
        settle()
        button("Allow once").performClick()
        compose.runOnIdle { assertEquals(listOf(permission.askId), allowed) }
    }

    @Test fun goingOfflineDuringReviewRequiresFreshConfirmation() {
        show()
        confirm()
        settle()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(connectionFailure = HostFailure.Unreachable) }
        button("Allow once").assertDoesNotExist()
        button("Allow…").assertIsNotEnabled()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(connectionFailure = null) }
        button("Allow…").assertIsNotEnabled()
        confirm()
        button("Allow once").assertIsNotEnabled()
    }

    @Test fun denyIncludesOptionalMessageInOneTap() {
        show()
        settle()
        button("Add a denial message").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("Run tests only.")
        button("Deny").performClick()
        compose.runOnIdle { assertEquals(listOf(permission.askId to "Run tests only."), denied) }
    }

    @Test fun answerRequiresEveryQuestionAndDoubleTapSendsOnce() {
        show(SampleData.chatWithQuestion)
        settle()
        button("Answer").assertIsNotEnabled()
        button("5 times").performScrollTo().performClick()
        button("Answer").assertIsNotEnabled()
        button("Declined refund").performScrollTo().performClick()
        button("Answer").assertIsEnabled().performTouchInput { doubleClick() }
        compose.runOnIdle {
            assertEquals(listOf(listOf(QuestionAnswer(listOf(0)), QuestionAnswer(listOf(1)))), replies)
        }
    }

    @Test fun closingDuringConfirmationRemovesTheSheetAndSendsNothing() {
        show()
        confirm()
        settle()
        val staleClick = button("Allow once").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { chat.state.value = SampleData.chatWithAskAnsweredOnPc }
        button("Allow once").assertDoesNotExist()
        button("Answered elsewhere or withdrawn").assertExists()
        compose.runOnIdle {
            staleClick()
            assertTrue(allowed.isEmpty())
        }
    }

    @Test fun offlineDisablesPermissionAndQuestionActions() {
        show(SampleData.chatWithPermission.copy(connectionFailure = HostFailure.Unreachable))
        settle()
        button("Allow…").assertIsNotEnabled()
        button("Deny").assertIsNotEnabled()
        compose.runOnIdle { chat.state.value = SampleData.chatWithQuestion }
        settle()
        button("3 times").performScrollTo().performClick()
        button("Last attempt").performScrollTo().performClick()
        button("Answer").assertIsEnabled()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(connectionFailure = HostFailure.Unreachable) }
        settle()
        button("Answer").assertIsNotEnabled()
    }

    @Test fun freeTextSurvivesRecreationAndStaysWithItsOwnAsk() {
        val ask = SampleData.questionAsk.copy(questions = SampleData.questionAsk.questions.take(1))
        val next = ask.copy(askId = "next", askedAtMs = ask.askedAtMs + 1)
        val restoration = show(SampleData.chatWithQuestion.copy(asks = listOf(AskCard(ask), AskCard(next))))
        settle()
        button("1 of 2").assertExists()
        compose.onNode(hasSetTextAction()).performTextInput("Four attempts")
        button("Next").performScrollTo().performClick()
        settle()
        button("Four attempts").assertDoesNotExist()
        button("Answer").assertIsNotEnabled()
        compose.onNode(hasSetTextAction()).performTextInput("Two attempts")
        restoration.emulateSavedInstanceStateRestore()
        settle()
        button("Two attempts").assertExists()
        button("Previous").performScrollTo().performClick()
        settle()
        button("Four attempts").assertExists()
        button("Answer").performClick()
        compose.runOnIdle { assertEquals(listOf(listOf(QuestionAnswer(text = "Four attempts"))), replies) }
    }

    @Test fun missingSessionMetadataDoesNotHideTheAsk() {
        show(SampleData.chatWithPermission.copy(session = null))
        settle()
        button("Allow…").assertIsDisplayed()
        button("Deny").assertIsDisplayed()
    }

    @Test fun aCutFieldAloneBlocksApproval() {
        val partial = permission.copy(fields = listOf(AskField("command", "npm", isCut = true)))
        show(SampleData.chatWithPermission.copy(asks = listOf(AskCard(partial))))
        settle()
        button("Allow…").assertDoesNotExist()
        button("Deny").assertIsEnabled()
        button("Open terminal").assertIsEnabled()
    }

    @Test fun changedCommandInvalidatesAnOpenConfirmation() {
        show()
        confirm()
        settle()
        val stale = button("Allow once").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { chat.state.value = SampleData.chatWithHostilePermission }
        button("Allow once").assertDoesNotExist()
        compose.runOnIdle { stale() }
        confirm()
        val marked = "⟨U+202E⟩"
        compose.onNode(hasAnyAncestor(isDialog()) and hasText(marked, substring = true)
            and hasText("echo done", substring = true)).assertExists()
        compose.onNode(hasAnyAncestor(isDialog()) and hasText("hidden characters", substring = true)).assertExists()
        button("Cancel").performClick()
        compose.runOnIdle { assertTrue(allowed.isEmpty()) }
    }

    @Test fun failedAnswerKeepsSelectionsAndTextForRetry() {
        show(SampleData.chatWithQuestion)
        settle()
        button("3 times").performScrollTo().performClick()
        compose.onAllNodes(hasSetTextAction())[0].performTextInput("Four")
        button("Last attempt").performScrollTo().performClick()
        button("Declined refund").performScrollTo().performClick()
        compose.onAllNodes(hasSetTextAction())[1].performTextInput("Also check timeouts")
        button("Answer").performClick()
        fun change(status: AskStatus) {
            compose.runOnIdle {
                chat.state.value = chat.state.value.copy(asks = listOf(AskCard(SampleData.questionAsk, status)))
            }
            settle()
        }
        change(AskStatus.Sending)
        button("Answer").assertIsNotEnabled()
        button("Deny").assertIsNotEnabled()
        change(AskStatus.Failed(HostFailure.Unreachable))
        button("Answer").assertIsEnabled().performClick()
        val expected = listOf(QuestionAnswer(text = "Four"), QuestionAnswer(listOf(0, 1), "Also check timeouts"))
        compose.runOnIdle { assertEquals(listOf(expected, expected), replies) }
    }
}

package com.djaunt.overseer.mobile.ui

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.sample.SampleChat
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.screens.ChatItem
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
@Config(application = Application::class, qualifiers = "w412dp-h915dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ChatUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val context62 = "Context 62 percent full, 248 thousand tokens"
    private val context93 = "Context 93 percent full, 372 thousand tokens"
    private val activity = SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
    private var windowHeight by mutableStateOf(915.dp)

    @Test
    fun activityAnnouncesOneStateAndHidesUnknownOrCompactingContext() {
        val chat = showComposer(SampleData.chat)
        compose.onNode(activity).assert(hasContentDescription("Claude is working"))
        compose.onNodeWithContentDescription("Context ", substring = true).assertDoesNotExist()
        val field = compose.onNode(hasSetTextAction())
        val workingBounds = field.getUnclippedBoundsInRoot()
        compose.onNodeWithText("Stop").assertIsDisplayed()

        chat.showSession(SampleData.chatNearlyFull)
        compose.onNodeWithContentDescription(context93).assertIsDisplayed().assertHasNoClickAction()
        compose.onNodeWithText("93%", substring = true, useUnmergedTree = true).assertIsDisplayed()
        chat.showSession(SampleData.chatCompacting)
        compose.onNode(activity).assert(hasContentDescription("Claude is compacting the chat"))
        compose.onNodeWithText("Compacting the chat…", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("Context ", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Stop").assertIsDisplayed()

        chat.showSession(SampleData.chatAtRest)
        compose.onNode(activity).assertDoesNotExist()
        compose.onNodeWithText("Compacting the chat…", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithContentDescription(context62).assertIsDisplayed().assertHasNoClickAction()
        compose.onNodeWithText("Send").assertIsDisplayed()
        assertEquals(workingBounds, field.getUnclippedBoundsInRoot())
    }

    @Test
    fun nothingClaimsToWorkWhileThePcIsUnreachable() {
        showComposer(SampleData.chat.copy(connectionFailure = HostFailure.Unreachable))
        compose.onNode(activity).assertDoesNotExist()
    }

    @Test
    fun readOnlySessionAnnouncesTheWorkingAgent() {
        val session = SampleData.chat.session!!.copy(isHosted = false, ai = Ai.Gpt)
        showComposer(SampleData.chat.copy(session = session))
        compose.onNode(activity).assert(hasContentDescription("GPT is working"))
        compose.onNodeWithText("Take over").assertIsDisplayed()
        compose.onNodeWithText("Stop").assertDoesNotExist()
    }

    @Test
    fun sessionListCallsOutCompaction() {
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) { Metadata(SampleData.chatCompacting.session!!) }
        }
        compose.onNodeWithText("Compacting").assertIsDisplayed()
        compose.onNodeWithText("Working").assertDoesNotExist()
    }

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun doubleTextFitsBetweenToolsAndBothActions() {
        val chat = showComposer(SampleData.chatWithContext, fontScale = 2f)
        val field = compose.onNode(hasSetTextAction()).getUnclippedBoundsInRoot()
        val bolt = compose.onNodeWithContentDescription("Quick commands").getUnclippedBoundsInRoot()
        for (label in listOf("Stop", "Send")) {
            if (label == "Send") chat.showSession(SampleData.chatAtRest)
            val meter = compose.onNodeWithContentDescription(context62).assertIsDisplayed().getUnclippedBoundsInRoot()
            val action = compose.onNodeWithText(label).assertIsDisplayed().getUnclippedBoundsInRoot()
            assertTrue(field.bottom <= meter.top && bolt.right <= meter.left)
            assertTrue(meter.right <= action.left && action.right <= 360.dp)
            assertTrue(meter.bottom <= action.bottom && action.bottom <= 800.dp)
        }
    }

    @Test @Config(qualifiers = "w800dp-h600dp-land-mdpi")
    fun compactPromptKeepsTheFieldAndShowsOnlyThePercentage() {
        showComposer(SampleData.chatWithContext)
        val field = compose.onNode(hasSetTextAction())
        val originalId = field.fetchSemanticsNode().id
        val meter = compose.onNodeWithContentDescription(context62)
        assertTrue(field.getUnclippedBoundsInRoot().bottom <= meter.getUnclippedBoundsInRoot().top)
        compose.runOnIdle { windowHeight = 240.dp }
        assertEquals(originalId, field.fetchSemanticsNode().id)
        field.assertWidthIsAtLeast(350.dp)
        compose.onNodeWithText("62%", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Context", substring = true, useUnmergedTree = true).assertDoesNotExist()
        val percent = meter.getUnclippedBoundsInRoot()
        val stop = compose.onNodeWithText("Stop").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(field.getUnclippedBoundsInRoot().right <= percent.left)
        assertTrue(percent.right <= stop.left && stop.right <= 800.dp)
    }

    private fun showComposer(sample: ChatState, fontScale: Float = 1f): SampleChat {
        val chat = SampleChat(sample.copy(items = emptyList(), hasOlder = false))
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
                PhoneTheme(OverseerTheme.Parchment) {
                    Box(Modifier.height(windowHeight)) { ChatBody(chat, "", {}, false, {}, {}, {}, {}, {}) }
                }
            }
        }
        return chat
    }

    private fun SampleChat.showSession(sample: ChatState) {
        compose.runOnIdle { state.value = state.value.copy(session = sample.session) }
    }

    @Test
    fun markdownDrawsBlocksEmphasisAndInlineCode() {
        val source = """
            ### Policy

            Test **five** attempts in `refund.ts`.

            2. Second
            3. Third

            - Check

            | Before | After |
            | --- | --- |
            | Retry | Stop |

            ```kotlin
            val count = 5
            ```
        """.trimIndent()
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                Column(Modifier.verticalScroll(rememberScrollState())) { Markdown(source) }
            }
        }
        for (text in listOf("Policy", "2.", "Second", "3.", "Third", "•", "Check", "Before", "After", "Retry", "Stop", "kotlin", "val count = 5")) {
            compose.onNodeWithText(text).assertExists()
        }
        compose.onNodeWithContentDescription("Copy code").assertExists()
        val spans = compose.onNodeWithText("Test five attempts in refund.ts.").fetchSemanticsNode()
            .config[SemanticsProperties.Text].single().spanStyles
        assertTrue(spans.any { it.item.fontWeight == FontWeight.Bold })
        assertTrue(spans.any { it.item.fontFamily == FontFamily.Monospace })
    }

    @Test
    fun imagesAreOnlyAltTextAndOnlyWebLinksAreActionable() {
        compose.setContent {
            Markdown("![chart](https://example.org/image) [open](https://example.org) <https://example.org/a> <https://claude.ai@example.org/c> [https://claude.ai](https://claude.ai@example.org/b) [ignore](data:text/plain,unsafe)")
        }
        val text = compose.onNodeWithText("chart open (example.org) https://example.org/a https://claude.ai@example.org/c (example.org) https://claude.ai (example.org) ignore").fetchSemanticsNode().config[SemanticsProperties.Text].single()
        val link = text.getLinkAnnotations(0, text.length).first()
        assertEquals("open", text.text.substring(link.start, link.end))
        assertEquals("https://example.org", (link.item as LinkAnnotation.Url).url)
    }

    @Test
    fun blockedPromptOffersTerminalRetryAndDiscard() {
        val chat = SampleChat(SampleData.chatWithBlockedPrompt.copy(items = emptyList(), hasOlder = false))
        var terminalOpened = false
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                ChatHistory(chat.state.collectAsStateWithLifecycle().value, chat, { terminalOpened = true }, Modifier.fillMaxWidth())
            }
        }
        compose.onNodeWithText("Open terminal").performClick()
        assertTrue(terminalOpened)
        compose.onNodeWithText("Retry").assertIsDisplayed()
        compose.onNodeWithText("Discard").performClick()
        compose.onNodeWithText("No messages yet.").assertIsDisplayed()
    }

    @Test
    fun toolResultsStayCollapsedUntilOpened() {
        val tool = SampleData.chat.items.filterIsInstance<ChatItem.ToolUse>().first()
        val chat = SampleChat(SampleData.chat.copy(items = listOf(tool), hasOlder = false))
        showHistory(chat)
        val output = requireNotNull(tool.output)
        compose.onNodeWithText(output).assertDoesNotExist()
        compose.onNodeWithText(tool.summary, substring = true).performClick()
        compose.onNodeWithText(output).assertExists()
    }

    @Test
    fun followsAtBottomAndPreservesTheReadersPlaceUntilJump() {
        val chat = SampleChat(SampleData.chat.copy(items = (1..1000).map(::message), hasOlder = false))
        showHistory(chat)
        compose.onNodeWithText("Message 1000").assertIsDisplayed()
        append(chat, 1001)
        compose.onNodeWithText("Message 1001").assertIsDisplayed()
        compose.onNodeWithTag("history").performScrollToIndex(500)
        val anchor = compose.onNodeWithText("Message 502")
        val before = anchor.fetchSemanticsNode().positionInRoot
        append(chat, 1002)
        assertEquals(before, anchor.fetchSemanticsNode().positionInRoot)
        compose.onNodeWithText("Jump to latest").performClick()
        compose.onNodeWithText("Message 1002").assertIsDisplayed()
        compose.onNodeWithText("Jump to latest").assertDoesNotExist()
    }

    @Test
    fun scrollingUpLoadsAnOlderPageWithoutMovingTheVisibleMessage() {
        val chat = SampleChat(SampleData.chat.copy(items = (101..130).map(::message), hasOlder = true))
        var requests = 0
        showHistory(object : ChatScreenModel by chat {
            override fun loadOlder() { requests++ }
        })
        compose.onNodeWithText("Message 130").assertIsDisplayed()
        assertEquals(0, requests)
        compose.onNodeWithTag("history").performScrollToIndex(1)
        val anchor = compose.onNodeWithText("Message 102")
        val before = anchor.fetchSemanticsNode().positionInRoot
        assertEquals(1, requests)
        compose.runOnIdle {
            chat.state.value = chat.state.value.copy(items = (1..130).map(::message), hasOlder = false)
        }
        assertEquals(before, anchor.fetchSemanticsNode().positionInRoot)
    }

    private fun showHistory(model: ChatScreenModel) {
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                ChatHistory(model.state.collectAsStateWithLifecycle().value, model, {}, Modifier.fillMaxWidth().height(300.dp))
            }
        }
    }

    private fun message(number: Int) = ChatItem.Notice(number.toString(), null, "Message $number", false)

    private fun append(chat: SampleChat, number: Int) {
        compose.runOnIdle {
            chat.state.value = chat.state.value.copy(items = chat.state.value.items + message(number))
        }
    }
}

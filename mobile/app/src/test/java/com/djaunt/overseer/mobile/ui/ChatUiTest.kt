package com.djaunt.overseer.mobile.ui

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.connection.SendStatus
import com.djaunt.overseer.mobile.sample.SampleChat
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.sample.SampleGroups
import com.djaunt.overseer.mobile.screens.ChatItem
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.ChoicesStatus
import com.djaunt.overseer.mobile.screens.SessionAction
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

    private val groups = SampleGroups()
    private val context62 = "Context 62 percent full, 248 thousand tokens"
    private val context93 = "Context 93 percent full, 372 thousand tokens"
    private val activity = SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
    private var windowHeight by mutableStateOf(915.dp)
    private var isMenuOpen by mutableStateOf(false)
    private val removeButton = hasText("Kill and Remove") and hasClickAction()

    private fun showActions(sample: ChatState, back: () -> Unit = {}, remove: () -> Unit = {}): SampleChat {
        val chat = SampleChat(sample.copy(items = emptyList(), hasOlder = false))
        val model = object : ChatScreenModel by chat {
            override fun removeSession() = remove()
        }
        isMenuOpen = true
        compose.setContent {
            PhoneTheme(OverseerTheme.Parchment) {
                ChatBody(model, "Draft", {}, isMenuOpen, { isMenuOpen = false }, {}, {}, {}, back, groups = groups)
            }
        }
        return chat
    }

    @Test
    fun readOnlySessionKeepsItsNoticeAndOffersRemovalOnlyWhenAllowed() {
        val chat = showActions(SampleData.chatReadOnly)
        compose.onNodeWithText("Running outside the host.", substring = true).assertIsDisplayed()
        compose.onNode(removeButton).assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        chat.showSession(SampleData.chatReadOnly.copy(session = SampleData.chatReadOnly.session!!.copy(ai = Ai.Gpt)))
        compose.onNode(removeButton).assertDoesNotExist()
        compose.onNodeWithText("Running outside the host.", substring = true).assertIsDisplayed()
    }

    @Test
    fun removalRequiresASeparateConfirmationAndKeepCancelsIt() {
        var removals = 0
        showActions(SampleData.chat) { removals++ }
        compose.onNode(removeButton).performClick()
        compose.onNodeWithText(SampleData.chat.session!!.title).assertIsDisplayed()
        compose.onNodeWithText("This ends the session now", substring = true).assertIsDisplayed()
        assertEquals(0, removals)
        compose.onNodeWithText("Keep session").performClick()
        compose.onNode(removeButton).assertDoesNotExist()
        assertEquals(0, removals)

        compose.runOnIdle { isMenuOpen = true }
        compose.onNode(removeButton).performClick()
        compose.onNode(removeButton).assertHeightIsAtLeast(48.dp).performClick()
        compose.onNodeWithText("Keep session").assertDoesNotExist()
        assertEquals(1, removals)
    }

    @Test
    fun removalConfirmationClosesWhenTheSessionOrPendingActionChanges() {
        val chat = showActions(SampleData.chatSuspended)
        compose.onNode(removeButton).performClick()
        compose.onNodeWithText("This takes the session off the list", substring = true).assertIsDisplayed()
        val suspended = chat.state.value
        compose.runOnIdle { chat.state.value = suspended.copy(pendingAction = SessionAction.Resume) }
        compose.onNodeWithText("Keep session").assertDoesNotExist()
        compose.runOnIdle { chat.state.value = suspended }
        compose.onNodeWithText("Keep session").assertDoesNotExist()

        compose.runOnIdle { isMenuOpen = true }
        compose.onNode(removeButton).performClick()
        compose.onNodeWithText("Keep session").assertIsDisplayed()
        compose.runOnIdle { chat.state.value = suspended.copy(session = suspended.session!!.copy(state = SessionState.Idle)) }
        compose.onNodeWithText("Keep session").assertDoesNotExist()
    }

    @Test
    fun endingBlocksPromptsAndHidesGoneUntilRemovalSucceeds() {
        var exits = 0
        val chat = showActions(SampleData.chatAtRest.copy(outgoing = SampleData.chatWithFailedPrompt.outgoing), back = { exits++ })
        compose.onNode(removeButton).performClick()
        compose.onNode(removeButton).performClick()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(pendingAction = SessionAction.Remove) }
        compose.onNodeWithText("Ending the session…").assertIsDisplayed().assert(activity)
        compose.onNode(hasText("Send") and isEnabled()).assertDoesNotExist()
        compose.onNode(hasText("Retry") and isEnabled()).assertDoesNotExist()
        compose.onNode(hasContentDescription("Quick commands") and isEnabled()).assertDoesNotExist()
        compose.runOnIdle { chat.state.value = SampleData.chatGone.copy(pendingAction = SessionAction.Remove) }
        compose.onNodeWithText("Session gone").assertDoesNotExist()
        assertEquals(0, exits)
        compose.runOnIdle { chat.state.value = SampleData.chatGone.copy(isRemoved = true) }
        compose.onNodeWithText("Session gone").assertDoesNotExist()
        assertEquals(1, exits)
    }

    @Test
    fun failedRemovalKeepsTheDraftAndShowsTheError() {
        val chat = showActions(SampleData.chatAtRest)
        compose.onNode(removeButton).performClick()
        compose.onNode(removeButton).performClick()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(pendingAction = SessionAction.Remove) }
        compose.onNodeWithText("Ending the session…").assertIsDisplayed()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(pendingAction = null, actionFailure = HostFailure.Unreachable) }
        compose.onNodeWithText("Action failed").assertIsDisplayed()
        compose.onNodeWithContentDescription("Close").performClick()
        compose.onNodeWithText("Draft").assertIsDisplayed()
        compose.onNodeWithText("Send").assert(isEnabled())
    }

    @Test
    fun removalLeavesOnceEvenWhenGoneArrivesLater() {
        var exits = 0
        val chat = showActions(SampleData.chat, back = { exits++ })
        compose.onNode(removeButton).performClick()
        compose.onNode(removeButton).performClick()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(isRemoved = true) }
        compose.runOnIdle { assertEquals(1, exits) }
        compose.runOnIdle { chat.state.value = SampleData.chatGone.copy(isRemoved = true) }
        compose.onNodeWithText("Session gone").assertDoesNotExist()
        assertEquals(1, exits)
    }

    @Test
    fun sessionGoneStillAppearsForAnUnrelatedRemoval() {
        showComposer(SampleData.chatGone)
        compose.onNodeWithText("Session gone").assertIsDisplayed()
    }

    @Test
    fun sendingWhileWorkingGuardsStopAgainstASecondTap() {
        val chat = SampleChat(SampleData.chat.copy(items = emptyList(), hasOlder = false))
        val sent = mutableListOf<String>()
        var stops = 0
        var draft by mutableStateOf("")
        val model = object : ChatScreenModel by chat {
            override fun sendPrompt(text: String) { sent.add(text) }
            override fun stop() { stops++ }
        }
        compose.setContent {
            PhoneTheme(OverseerTheme.Parchment) {
                ChatBody(model, draft, { draft = it }, false, {}, {}, {}, {}, {}, groups = groups)
            }
        }
        val stop = compose.onNodeWithText("Stop")
        val send = compose.onNodeWithText("Send")
        compose.mainClock.advanceTimeBy(600)
        stop.assert(isEnabled())
        compose.onNode(hasSetTextAction()).performTextInput("Follow up")
        stop.assertDoesNotExist()
        chat.showSession(SampleData.chatAtRest)
        compose.onNodeWithText("Follow up").assertIsDisplayed()
        chat.showSession(SampleData.chat)
        val bounds = send.assert(isEnabled()).getUnclippedBoundsInRoot()
        send.performTouchInput { click() }
        assertEquals(bounds, stop.assertIsNotEnabled().getUnclippedBoundsInRoot())
        stop.performTouchInput { click() }
        compose.runOnIdle {
            assertEquals(listOf("Follow up"), sent)
            assertEquals("", draft)
            assertEquals(0, stops)
        }
        compose.mainClock.advanceTimeBy(600)
        stop.assert(isEnabled()).performClick()
        compose.runOnIdle { assertEquals(1, stops) }
        chat.showSession(SampleData.chatAtRest)
        stop.assertDoesNotExist()
        send.assertIsNotEnabled()
    }

    @Test
    fun sentFollowUpShowsQueuedOnlyWhenMarkedByTheOutbox() {
        val prompt = SampleData.chatWithSendingPrompt.outgoing.single().copy(status = SendStatus.Sent)
        val chat = showComposer(SampleData.chat.copy(outgoing = listOf(prompt.copy(isQueued = true))))
        compose.onNodeWithText("Queued").assertIsDisplayed()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(outgoing = listOf(prompt)) }
        compose.onNodeWithText("Queued").assertDoesNotExist()
        compose.onNodeWithText("Sent").assertIsDisplayed()
    }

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

    @Test
    fun theModelOpensItsPickerWhichAlsoOffersTheNewestOfItsOwnFamily() {
        val chat = showComposer(SampleData.chatWithModel)
        val facts = compose.onNode(hasContentDescription("Model Opus 5.6") and hasClickAction())
        facts.assertIsDisplayed().assertHeightIsAtLeast(48.dp).assert(hasContentDescription(context62)).performClick()
        compose.onNodeWithText("For this chat only.", substring = true).assertIsDisplayed()
        compose.onNode(hasText("Opus 5.6") and hasClickAction()).performClick()
        // The sample names only the family it was asked for.
        compose.runOnIdle { assertEquals("Opus", chat.state.value.session!!.model) }
        compose.onNode(hasContentDescription("Model Opus") and hasClickAction()).performClick()
        compose.onNodeWithText("Haiku").performClick()
        compose.runOnIdle { assertEquals("Haiku", chat.state.value.session!!.model) }
        compose.onNodeWithText("For this chat only.", substring = true).assertDoesNotExist()
    }

    @Test
    fun aPickerWithoutModelsSaysWhy() {
        val empty = SampleData.chatWithModel.copy(items = emptyList(), claudeModels = emptyList())
        val chat = showComposer(empty.copy(choices = ChoicesStatus.Loading))
        compose.onNodeWithContentDescription("Model Opus 5.6").performClick()
        compose.onNodeWithText("Loading models…").assertIsDisplayed()
        compose.runOnIdle { chat.state.value = empty.copy(choices = ChoicesStatus.Ready) }
        compose.onNodeWithText("Update Overseer on the PC", substring = true).assertIsDisplayed()
        compose.runOnIdle { chat.state.value = empty.copy(choices = ChoicesStatus.Failed(HostFailure.Unreachable)) }
        compose.onNodeWithText("Retry").assertIsDisplayed()
        compose.runOnIdle { chat.state.value = SampleData.chatWithModel.copy(items = emptyList(), connectionFailure = HostFailure.TailscaleOff) }
        compose.onAllNodesWithText("Turn on Tailscale", substring = true).onLast().assertIsDisplayed()
        compose.onNodeWithText("Haiku").assertIsNotEnabled()
    }

    @Test
    fun theModelCannotChangeDuringATurnOrTwiceAtOnce() {
        val working = SampleData.chatWithModel.session!!.copy(state = SessionState.Working)
        val chat = showComposer(SampleData.chatWithModel.copy(session = working))
        compose.onNodeWithContentDescription("Model Opus 5.6").performClick()
        compose.onNodeWithText("when Claude finishes", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Haiku").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Close").performClick()
        compose.runOnIdle { chat.state.value = SampleData.chatWithModel.copy(items = emptyList(), pendingAction = SessionAction.SwitchModel) }
        compose.onNodeWithContentDescription("Switching the model").assertIsDisplayed()
        compose.onNodeWithText("Send").assertIsNotEnabled()
    }

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun aLongModelNameAtDoubleTextStaysBetweenToolsAndSend() {
        val session = SampleData.chatWithModel.session!!.copy(model = "my-company-gateway/some-very-long-model")
        showComposer(SampleData.chatWithModel.copy(session = session), fontScale = 2f)
        val facts = compose.onNodeWithContentDescription("Model my-company", substring = true).assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(compose.onNodeWithContentDescription("Quick commands").getUnclippedBoundsInRoot().right <= facts.left)
        assertTrue(facts.right <= compose.onNodeWithText("Send").getUnclippedBoundsInRoot().left)
    }

    private fun showComposer(sample: ChatState, fontScale: Float = 1f): SampleChat {
        val chat = SampleChat(sample.copy(items = emptyList(), hasOlder = false))
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
                PhoneTheme(OverseerTheme.Parchment) {
                    Box(Modifier.height(windowHeight)) { ChatBody(chat, "", {}, false, {}, {}, {}, {}, {}, groups = groups) }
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

    /** Pages of 30 messages. A page arrives only when the test says so. */
    private inner class PagedChat(private val chat: SampleChat = SampleChat(SampleData.chat.copy(items = (971..1000).map(::message), hasOlder = true))) :
        ChatScreenModel by chat {
        var requests = 0

        override fun loadOlder() {
            requests++
            chat.state.value = chat.state.value.copy(isLoadingOlder = true, didOlderFail = false)
        }

        fun receivePage() = compose.runOnIdle {
            val oldest = 1000 - chat.state.value.items.size
            chat.state.value = chat.state.value.copy(items = (oldest - 29..oldest).map(::message) + chat.state.value.items)
            chat.state.value = chat.state.value.copy(isLoadingOlder = false)
        }

        fun fail() = compose.runOnIdle { chat.state.value = chat.state.value.copy(isLoadingOlder = false, didOlderFail = true) }
    }

    private fun topOf(text: String) = compose.onNodeWithText(text).fetchSemanticsNode().positionInRoot.y

    @Test
    fun aPageThatArrivesAtTheVeryTopKeepsTheReadersPlaceAndLoadsNoFurther() {
        val chat = PagedChat()
        showHistory(chat)
        compose.onNodeWithTag("history").performScrollToIndex(0)
        compose.onNodeWithText("Loading older messages…").assertIsDisplayed()
        val before = topOf("Message 971")
        chat.receivePage()
        assertEquals(before, topOf("Message 971"))
        compose.onNodeWithText("Loading older messages…").assertDoesNotExist()
        assertEquals(1, chat.requests)
        compose.onNodeWithTag("history").performScrollToIndex(0)
        compose.onNodeWithText("Message 941").assertIsDisplayed()
        assertEquals(2, chat.requests)
    }

    @Test
    fun theLoadingTextNeverCoversAMessageWithLargeText() {
        val chat = PagedChat()
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 2f)) {
                PhoneTheme(OverseerTheme.Comic) {
                    ChatHistory(chat.state.collectAsStateWithLifecycle().value, chat, {}, Modifier.width(320.dp).height(300.dp))
                }
            }
        }
        compose.onNodeWithTag("history").performScrollToIndex(0)
        val loading = compose.onNodeWithText("Loading older messages…").fetchSemanticsNode().boundsInRoot
        assertTrue(loading.bottom <= topOf("Message 971"))
    }

    @Test
    fun aPageThatArrivesDuringADragDoesNotStopIt() {
        val chat = PagedChat()
        showHistory(chat)
        val history = compose.onNodeWithTag("history")
        history.performScrollToIndex(0)
        history.performTouchInput {
            down(center)
            moveBy(Offset(0f, viewConfiguration.touchSlop + 20f))
        }
        val before = topOf("Message 971")
        chat.receivePage()
        history.performTouchInput { moveBy(Offset(0f, 60f)) }
        assertEquals(before + 60f, topOf("Message 971"), 1f)
        history.performTouchInput { up() }
        assertEquals(1, chat.requests)
    }

    @Test
    fun aFailedPageOffersRetryAtTheTopWithoutAskingAgainByItself() {
        val chat = PagedChat()
        showHistory(chat)
        compose.onNodeWithTag("history").performScrollToIndex(0)
        chat.fail()
        assertEquals(1, chat.requests)
        compose.onNodeWithTag("history").performScrollToIndex(0)
        compose.onNodeWithText("Retry older messages").performClick()
        assertEquals(2, chat.requests)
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

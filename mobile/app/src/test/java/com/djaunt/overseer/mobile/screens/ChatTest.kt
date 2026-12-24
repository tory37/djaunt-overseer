package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.ChatMessage
import com.djaunt.overseer.mobile.api.ChatPage
import com.djaunt.overseer.mobile.api.ClaudeModel
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.LiveRequest
import com.djaunt.overseer.mobile.api.PhoneTakeOver
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.api.StartOptions
import com.djaunt.overseer.mobile.api.TakeOverActivity
import com.djaunt.overseer.mobile.api.TakeOverCheck
import com.djaunt.overseer.mobile.api.TakeOverStage
import com.djaunt.overseer.mobile.api.TakeOverTime
import com.djaunt.overseer.mobile.connection.SendStatus
import com.djaunt.overseer.mobile.phoneSession
import com.djaunt.overseer.mobile.recordedAsPasted
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.unanswered
import com.djaunt.overseer.mobile.userMessage
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val SESSION = "s1"

class ChatTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private fun withComputer(test: suspend TestScope.(ConnectionFixture) -> Unit) = runTest(main.dispatcher) {
        val fixture = ConnectionFixture(this, folder.root)
        runCurrent()
        test(fixture)
    }

    private fun page(vararg ids: String, before: String? = null, after: String = "after-${ids.lastOrNull()}") =
        ChatPage(ids.map { userMessage(it) }, before, after)

    private fun TestScope.openChat(pc: ConnectionFixture, firstPage: ChatPage): ChatViewModel {
        pc.api.addPage(null, firstPage)
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        return ChatViewModel(pc.pcId!!, SESSION, pc.api, pc.connection, pc.outbox, pc.askDesk, pc.fileTray).also { runCurrent() }
    }

    private fun TestScope.receive(pc: ConnectionFixture, event: LiveEvent) {
        pc.api.connections.last().receive(event)
        runCurrent()
    }

    private fun idsOf(chat: ChatViewModel) = chat.state.value.items.map { it.key }

    @Test
    fun afterADropItGoesOnFromTheLastMessageItHas() = withComputer { pc ->
        val chat = openChat(pc, page("m1", "m2"))
        assertEquals(ChatStatus.Showing, chat.state.value.status)
        assertEquals(listOf<LiveRequest>(LiveRequest.WatchChat(SESSION, "after-m2")), pc.api.connections.last().sent)
        receive(pc, LiveEvent.Messages(SESSION, listOf(userMessage("m3")), "after-m3"))

        pc.api.connections.last().end()
        runCurrent()
        assertEquals(HostFailure.Unreachable, chat.state.value.connectionFailure)
        assertEquals(listOf("m1", "m2", "m3"), idsOf(chat))
        pc.connection.retryNow()
        runCurrent()
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        runCurrent()
        assertEquals(listOf<LiveRequest>(LiveRequest.WatchChat(SESSION, "after-m3")), pc.api.connections.last().sent)
        receive(pc, LiveEvent.Messages(SESSION, listOf(userMessage("m3"), userMessage("m4")), "after-m4"))
        assertEquals(listOf("m1", "m2", "m3", "m4"), idsOf(chat))
        assertNull(chat.state.value.connectionFailure)
    }

    @Test
    fun aModelSwitchIsForAnIdleClaudeAndShowsWhyItFailed() = withComputer { pc ->
        val chat = openChat(pc, page("m1"))
        val opus = ClaudeModel("opus", "Opus", "")
        pc.api.options = Result.success(StartOptions(emptyList(), listOf(Ai.Claude), emptyList(), claudeModels = listOf(opus)))
        chat.loadChoices()
        runCurrent()
        assertEquals(listOf(opus), chat.state.value.claudeModels)
        assertEquals(ChoicesStatus.Ready, chat.state.value.choices)

        pc.api.actionAnswers += listOf(Result.success(Unit), refused(HostErrorCode.ModelNotSwitched))
        chat.switchModel(opus)
        runCurrent()
        assertNull(chat.state.value.pendingAction)
        assertNull(chat.state.value.actionFailure)
        chat.switchModel(opus)
        runCurrent()
        assertEquals(HostErrorCode.ModelNotSwitched, (chat.state.value.actionFailure as HostFailure.Refused).code)

        receive(pc, LiveEvent.Sessions(listOf(phoneSession(SESSION, state = SessionState.Working))))
        chat.switchModel(opus)
        runCurrent()
        assertEquals(listOf("opus", "opus"), pc.api.modelRequests.map { it.model })
        assertEquals(2, pc.api.modelRequests.map { it.requestId }.toSet().size)
    }

    @Test
    fun olderPagesGoInFrontAndEmptyOnesAreSkipped() = withComputer { pc ->
        val chat = openChat(pc, page("m5", "m6", before = "b5"))
        assertTrue(chat.state.value.hasOlder)
        pc.api.addPage("b5", ChatPage(emptyList(), before = "b3", after = "x"))
        pc.api.addPage("b3", page("m1", "m2", "m5"))
        chat.loadOlder()
        chat.loadOlder()
        runCurrent()
        assertEquals(listOf("m1", "m2", "m5", "m6"), idsOf(chat))
        assertFalse(chat.state.value.hasOlder)
        receive(pc, LiveEvent.Messages(SESSION, listOf(userMessage("m7")), "after-m7"))
        assertEquals(listOf("m1", "m2", "m5", "m6", "m7"), idsOf(chat))
    }

    @Test
    fun aFailedOlderPageCanBeAskedForAgain() = withComputer { pc ->
        val chat = openChat(pc, page("m5", before = "b5"))
        chat.loadOlder()
        runCurrent()
        assertTrue(chat.state.value.didOlderFail)
        pc.api.addPage("b5", page("m1"))
        chat.loadOlder()
        runCurrent()
        assertFalse(chat.state.value.didOlderFail)
        assertEquals(listOf("m1", "m5"), idsOf(chat))
    }

    @Test
    fun aToolRowKeepsItsKeyWhenItsCallArrivesWithAnOlderPage() {
        fun call(id: String, callId: String) = ChatMessage.ToolCall(id, null, callId, "Read", "", "{}")
        fun result(id: String, callId: String) = ChatMessage.ToolResult(id, null, callId, "ok", isError = false)
        fun keysOf(vararg messages: ChatMessage) = chatItemsOf(messages.toList()).map { it.key }
        val newest = arrayOf(result("3", "c1"), userMessage("4"))
        assertEquals(keysOf(*newest), keysOf(call("2", "c1"), *newest))
        assertEquals(keysOf(*newest), keysOf(call("0", "c1"), result("1", "c1"), *newest).takeLast(2))
        val oddIds = keysOf(call("1", ""), call("2", ""), call("3", "c1"), call("4", "c1"), result("5", ""))
        assertEquals(oddIds.size, oddIds.toSet().size)
    }

    @Test
    fun aReplacedChatIsLoadedAgain() = withComputer { pc ->
        val chat = openChat(pc, page("m1", before = "b1"))
        pc.api.addPage(null, page("n1", before = "b2"))
        receive(pc, LiveEvent.ChatReset(SESSION))
        assertEquals(listOf("n1"), idsOf(chat))

        pc.api.refusePage("b2", HostErrorCode.ChatChanged)
        pc.api.addPage(null, page("p1"))
        chat.loadOlder()
        runCurrent()
        assertEquals(listOf("p1"), idsOf(chat))
        assertFalse(chat.state.value.didOlderFail)
    }

    @Test
    fun anEmptyAndAMissingChatAreTheirOwnStates() = withComputer { pc ->
        val chat = openChat(pc, page(after = "start"))
        assertEquals(ChatStatus.Empty, chat.state.value.status)
        receive(pc, LiveEvent.Error(HostErrorCode.NotFound, "gone"))
        assertEquals(ChatStatus.SessionGone, chat.state.value.status)
    }

    @Test
    fun aLoadThatFailsIsTriedAgain() = withComputer { pc ->
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        val chat = ChatViewModel(pc.pcId!!, SESSION, pc.api, pc.connection, pc.outbox, pc.askDesk, pc.fileTray)
        runCurrent()
        assertEquals(ChatStatus.Loading, chat.state.value.status)
        pc.api.addPage(null, page("m1"))
        advanceTimeBy(2_001)
        assertEquals(listOf("m1"), idsOf(chat))
    }

    @Test
    fun aPromptWaitsInTheOutboxUntilTheChatShowsIt() = withComputer { pc ->
        val chat = openChat(pc, page("m1"))
        pc.api.promptAnswers += Result.success(Unit)
        chat.sendPrompt("  ")
        chat.sendPrompt("do it\nnow")
        runCurrent()
        assertEquals(listOf<SendStatus>(SendStatus.Sent), chat.state.value.outgoing.map { it.status })
        receive(pc, LiveEvent.Messages(SESSION, listOf(userMessage("m2", "do it now")), "after-m2"))
        assertTrue(chat.state.value.outgoing.isEmpty())
    }

    @Test
    fun aPromptThatAndroidCutOffComesBackAsFailedWithItsRequestId() = withComputer { pc ->
        pc.api.promptAnswers += Result.success(Unit)
        pc.outbox.send(pc.pcId!!, SESSION, "arrived")
        runCurrent()
        repeat(4) { pc.api.promptAnswers += unanswered<Unit>() }
        pc.outbox.send(pc.pcId, SESSION, "cut off")
        runCurrent()
        val firstId = pc.api.prompts.last().requestId

        val restarted = pc.openOutbox()
        assertEquals(listOf("cut off" to SendStatus.Failed(HostFailure.Unreachable)), restarted.prompts.value.map { it.text to it.status })
        advanceTimeBy(10_000)
        val sentBefore = pc.api.prompts.size
        pc.api.promptAnswers += Result.success(Unit)
        restarted.retry(restarted.prompts.value.single().id)
        runCurrent()
        assertEquals(sentBefore + 1 to firstId, pc.api.prompts.size to pc.api.prompts.last().requestId)
        assertTrue(pc.openOutbox().prompts.value.isEmpty())
    }

    @Test
    fun aPromptThatArrivedBeforeTheAppEndedIsConfirmedByTheFirstPage() = withComputer { pc ->
        pc.phoneNowMs = 1_000_000
        pc.outbox.send(pc.pcId!!, SESSION, "continue")
        runCurrent()
        val restarted = pc.openOutbox()
        fun openChatWith(atMs: Long): Int {
            pc.api.addPage(null, ChatPage(listOf(ChatMessage.User("m1", atMs, "continue")), null, "after-m1"))
            ChatViewModel(pc.pcId, SESSION, pc.api, pc.connection, restarted, pc.askDesk, pc.fileTray)
            runCurrent()
            return restarted.prompts.value.size
        }
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        assertEquals(1, openChatWith(atMs = 900_000))
        assertEquals(0, openChatWith(atMs = 1_000_500))
    }

    @Test
    fun aPromptThatMayHaveArrivedIsConfirmedAlsoWhenTailscaleWentOffMeanwhile() = withComputer { pc ->
        pc.api.promptAnswers += unanswered<Unit>()
        pc.api.promptAnswers += Result.failure(HostException(HostFailure.TailscaleOff))
        pc.api.promptAnswers += Result.failure(HostException(HostFailure.TailscaleOff))
        pc.outbox.send(pc.pcId!!, SESSION, "one")
        advanceTimeBy(5_000)
        pc.outbox.send(pc.pcId, SESSION, "two")
        runCurrent()
        assertEquals(2, pc.outbox.prompts.value.size)
        pc.outbox.confirmShown(pc.pcId, setOf(SESSION), listOf(userMessage("a", "one"), userMessage("b", "two")), areNew = true)
        assertEquals(listOf("two"), pc.outbox.prompts.value.map { it.text })
    }

    @Test
    fun theChatShowsAPastedMessageWithoutClaudesTags() {
        fun shown(text: String) = (chatItemsOf(listOf(userMessage("m", text))).single() as ChatItem.FromUser).text
        val pasted = recordedAsPasted("one\n\n  two $1\nthree")
        assertEquals("one\n\n  two $1\nthree", shown(pasted))
        assertEquals("Look at\n\none\n\n  two $1\nthree\n\nand fix it", shown("Look at\n\n$pasted\n\nand fix it"))
        assertEquals("a\nb", shown(recordedAsPasted("a") + "\n" + recordedAsPasted("b")))
        for (typed in listOf("What is <pasted_content id=\"1\">?", "<pasted_content id=\"1\">\nx\n</pasted_content id=\"2\">")) {
            assertEquals(typed, shown(typed))
        }
    }

    @Test
    fun aPromptThatHoldsPasteTagsItselfIsConfirmed() = withComputer { pc ->
        val prompt = "Explain this:\n" + recordedAsPasted("one\ntwo")
        for (recorded in listOf(prompt, recordedAsPasted(prompt).replaceFirst("8de1", "77aa").replaceAfterLast("id=", "\"77aa\">"))) {
            pc.api.promptAnswers += Result.success(Unit)
            pc.outbox.send(pc.pcId!!, SESSION, prompt)
            runCurrent()
            assertEquals(1, pc.outbox.prompts.value.size)
            pc.outbox.confirmShown(pc.pcId, setOf(SESSION), listOf(userMessage("m", recorded)), areNew = true)
            assertTrue(pc.outbox.prompts.value.isEmpty())
        }
    }

    @Test
    fun aMessageWithTheSameTextNeverDropsAPromptThatWasNotSent() = withComputer { pc ->
        val pcId = pc.pcId!!
        pc.api.promptAnswers += refused<Unit>(HostErrorCode.NotAtPrompt)
        pc.outbox.send(pcId, SESSION, "continue")
        runCurrent()
        pc.outbox.confirmShown(pcId, setOf(SESSION), listOf(userMessage("m", "continue")), areNew = true)
        assertEquals(1, pc.outbox.prompts.value.size)
        pc.outbox.forget("another computer")
        assertEquals(1, pc.outbox.prompts.value.size)
        pc.outbox.forget(pcId)
        assertTrue(pc.openOutbox().prompts.value.isEmpty())
    }

    @Test
    fun aFailedPromptKeepsItsIdOnlyWhileItMayHaveRun() = withComputer { pc ->
        val chat = openChat(pc, page("m1"))
        repeat(4) { pc.api.promptAnswers += unanswered<Unit>() }
        pc.api.promptAnswers += refused<Unit>(HostErrorCode.NotAtPrompt)
        pc.api.promptAnswers += Result.success(Unit)
        chat.sendPrompt("go")
        advanceTimeBy(10_000)
        val prompt = chat.state.value.outgoing.single()
        assertEquals(SendStatus.Failed(HostFailure.Unreachable), prompt.status)
        chat.retryPrompt(prompt.id)
        runCurrent()
        assertTrue((chat.state.value.outgoing.single().status as SendStatus.Failed).needsTerminal)
        chat.retryPrompt(prompt.id)
        runCurrent()
        val ids = pc.api.prompts.map { it.requestId }
        assertEquals(6, ids.size)
        assertEquals(1, ids.take(5).toSet().size)
        assertTrue(ids[5] != ids[0])
    }

    @Test
    fun promptsOfOneSessionGoOutInOrder() = withComputer { pc ->
        val chat = openChat(pc, page("m1"))
        pc.api.promptAnswers += unanswered<Unit>()
        repeat(2) { pc.api.promptAnswers += Result.success(Unit) }
        chat.sendPrompt("first")
        chat.sendPrompt("second")
        advanceTimeBy(5_000)
        assertEquals(listOf("first", "first", "second"), pc.api.prompts.map { it.text })
    }

    @Test
    fun anActionIsSentOnceAndItsFailureShown() = withComputer { pc ->
        val chat = openChat(pc, page("m1"))
        pc.api.actionAnswers += listOf(Result.success(Unit), refused(HostErrorCode.AlreadyRunning), unanswered())
        chat.stop()
        runCurrent()
        assertNull(chat.state.value.actionFailure)
        chat.resume()
        runCurrent()
        assertEquals(HostErrorCode.AlreadyRunning, (chat.state.value.actionFailure as HostFailure.Refused).code)
        chat.suspendSession()
        advanceTimeBy(60_000)
        assertEquals(listOf("stop", "resume", "suspend"), pc.api.actions)
        assertEquals(HostFailure.Unreachable, chat.state.value.actionFailure)
        chat.dismissActionFailure()
        assertNull(chat.state.value.actionFailure)
    }

    @Test
    fun aRemovedSessionIsGoneOnlyOnceTheComputerSaysSo() = withComputer { pc ->
        val chat = openChat(pc, page("m1"))
        pc.api.actionAnswers += listOf(refused(HostErrorCode.CantEnd), refused(HostErrorCode.NotFound), unanswered(), refused(HostErrorCode.NotFound))
        for (code in listOf(HostErrorCode.CantEnd, HostErrorCode.NotFound)) {
            chat.removeSession()
            runCurrent()
            assertEquals(code, (chat.state.value.actionFailure as HostFailure.Refused).code)
            assertFalse(chat.state.value.isRemoved)
        }
        chat.removeSession()
        runCurrent()
        receive(pc, LiveEvent.Sessions(emptyList()))
        assertFalse(chat.state.value.isRemoved)
        chat.removeSession()
        runCurrent()
        assertTrue(chat.state.value.isRemoved)
        assertNull(chat.state.value.actionFailure)
    }

    @Test
    fun aTakeOverKeepsItsRequestIdUntilTheHostAnswers() = withComputer { pc ->
        val chat = openChat(pc, page("m1"))
        pc.api.actionAnswers += listOf(unanswered(), Result.success(Unit), refused(HostErrorCode.TakeOverStarted), Result.success(Unit))
        chat.takeOver(TakeOverTime.WhenIdle)
        runCurrent()
        assertEquals(SessionAction.TakeOver, chat.state.value.pendingAction)
        advanceTimeBy(60_000)
        assertNull(chat.state.value.pendingAction)
        assertNull(chat.state.value.actionFailure)
        chat.cancelTakeOver()
        runCurrent()
        assertEquals(HostErrorCode.TakeOverStarted, (chat.state.value.actionFailure as HostFailure.Refused).code)
        chat.takeOver(TakeOverTime.Now)
        runCurrent()
        assertEquals(listOf("takeOver", "takeOver", "cancelTakeOver", "takeOver"), pc.api.actions)
        assertEquals(listOf(TakeOverTime.WhenIdle, TakeOverTime.WhenIdle, TakeOverTime.Now), pc.api.takeOvers.map { it.time })
        val (first, repeated, next) = pc.api.takeOvers.map { it.requestId }
        assertEquals(first, repeated)
        assertTrue(first != next)
    }

    @Test
    fun theAdviceForATakeOverIsLoadedAgainEachTime() = withComputer { pc ->
        val chat = openChat(pc, page("m1"))
        val check = TakeOverCheck(canTakeOver = true, reason = null, TakeOverActivity.Busy, backgroundWork = null)
        pc.api.takeOverChecks += listOf(Result.success(check), unanswered())
        assertEquals(TakeOverAdvice.Checking, chat.state.value.takeOverAdvice)
        chat.checkTakeOver()
        runCurrent()
        assertEquals(TakeOverAdvice.Checked(check), chat.state.value.takeOverAdvice)
        chat.checkTakeOver()
        runCurrent()
        assertEquals(TakeOverAdvice.Failed(HostFailure.Unreachable), chat.state.value.takeOverAdvice)
    }

    @Test
    fun aSessionThatIsBeingTakenOverCantBeResumedHalfway() {
        fun row(stage: TakeOverStage, state: SessionState) =
            sessionRowOf(phoneSession(SESSION, state = state, isHosted = false, takeOver = PhoneTakeOver(stage)))
        val running = row(TakeOverStage.Running, SessionState.Suspended)
        assertTrue(running.isReadOnly)
        assertFalse(running.canResume)
        val failed = row(TakeOverStage.Failed, SessionState.Suspended)
        assertTrue(failed.canResume)
        assertFalse(failed.isReadOnly)
        assertTrue(row(TakeOverStage.Waiting, SessionState.Working).isReadOnly)
    }

    @Test
    fun aToolCallAndItsResultAreOneRow() {
        val call = ChatMessage.ToolCall("c", 1, "call-1", "Bash", "npm test", "{}")
        val result = ChatMessage.ToolResult("r", 2, "call-1", "failed", isError = true)
        assertEquals(ToolStatus.Unfinished, (chatItemsOf(listOf(call)).single() as ChatItem.ToolUse).status)
        val row = chatItemsOf(listOf(call, result, ChatMessage.Unknown("u"))).single() as ChatItem.ToolUse
        assertEquals(listOf("Bash", "failed", ToolStatus.Failed), listOf(row.name, row.output, row.status))
        assertNull((chatItemsOf(listOf(result)).single() as ChatItem.ToolUse).name)
    }
}

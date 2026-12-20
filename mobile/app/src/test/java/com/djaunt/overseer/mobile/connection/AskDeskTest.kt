package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.AskDecision
import com.djaunt.overseer.mobile.api.AskOutcome
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.api.QuestionAnswer
import com.djaunt.overseer.mobile.phoneSession
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.screens.ChatViewModel
import com.djaunt.overseer.mobile.screens.SessionGroupKind
import com.djaunt.overseer.mobile.screens.sessionGroupsOf
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private val PERMISSION = SampleData.permissionAsk
private val QUESTION = SampleData.questionAsk

class AskDeskTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private fun withAsk(ask: PhoneAsk, test: suspend TestScope.(ConnectionFixture) -> Unit) = runTest(main.dispatcher) {
        val pc = ConnectionFixture(this, folder.root)
        runCurrent()
        pc.api.connections.last().open(listOf(phoneSession("1"), phoneSession("2")))
        receive(pc, LiveEvent.Asks(listOf(ask)))
        test(pc)
    }

    private fun TestScope.receive(pc: ConnectionFixture, event: LiveEvent) {
        pc.api.connections.last().receive(event)
        runCurrent()
    }

    private fun TestScope.close(pc: ConnectionFixture, outcome: AskOutcome) {
        receive(pc, LiveEvent.AskClosed(PERMISSION.askId, "1", outcome))
        receive(pc, LiveEvent.Asks(emptyList()))
    }

    private fun statusesOf(pc: ConnectionFixture) = pc.askDesk.cards.value.map { it.status }

    @Test
    fun anAllowedAskClosesAndThenLeaves() = withAsk(PERMISSION) { pc ->
        assertEquals(listOf<AskStatus>(AskStatus.Waiting), statusesOf(pc))
        pc.api.answerResults += Result.success(Unit)
        pc.askDesk.allow(pc.pcId!!, PERMISSION.askId)
        pc.askDesk.allow(pc.pcId, PERMISSION.askId)
        runCurrent()
        close(pc, AskOutcome.Allowed)
        assertEquals(listOf(AskDecision.Allow), pc.api.answers.map { it.decision })
        assertEquals(listOf<AskStatus>(AskStatus.Closed(AskOutcome.Allowed, isByThisPhone = true)), statusesOf(pc))
        advanceTimeBy(15_001)
        assertTrue(statusesOf(pc).isEmpty())
    }

    @Test
    fun anAnswerElsewhereClosesItHere() = withAsk(PERMISSION) { pc ->
        close(pc, AskOutcome.Denied)
        assertEquals(listOf<AskStatus>(AskStatus.Closed(AskOutcome.Denied)), statusesOf(pc))
        pc.askDesk.allow(pc.pcId!!, PERMISSION.askId)
        runCurrent()
        assertTrue(pc.api.answers.isEmpty())
        pc.askDesk.dismiss(PERMISSION.askId)
        runCurrent()
        assertTrue(statusesOf(pc).isEmpty())
    }

    @Test
    fun losingTheRaceNeverShowsThisPhonesAnswer() = withAsk(PERMISSION) { pc ->
        pc.api.answerResults += refused<Unit>(HostErrorCode.AskGone)
        pc.askDesk.allow(pc.pcId!!, PERMISSION.askId)
        runCurrent()
        assertEquals(listOf<AskStatus>(AskStatus.Closed(AskOutcome.Unknown)), statusesOf(pc))
        close(pc, AskOutcome.Denied)
        assertEquals(listOf<AskStatus>(AskStatus.Closed(AskOutcome.Denied)), statusesOf(pc))
    }

    @Test
    fun aLostAnswerKeepsItsIdAndAChangedOneGetsItsOwn() = withAsk(PERMISSION) { pc ->
        pc.askDesk.allow(pc.pcId!!, PERMISSION.askId)
        advanceTimeBy(10_000)
        assertEquals(listOf<AskStatus>(AskStatus.Failed(HostFailure.Unreachable)), statusesOf(pc))
        pc.askDesk.allow(pc.pcId, PERMISSION.askId)
        advanceTimeBy(10_000)
        pc.api.answerResults += refused<Unit>(HostErrorCode.AskGone)
        pc.askDesk.deny(pc.pcId, PERMISSION.askId, " Use a branch ")
        runCurrent()
        val ids = pc.api.answers.map { it.requestId }
        assertEquals(1, ids.dropLast(1).toSet().size)
        assertFalse(ids.last() in ids.dropLast(1))
        assertEquals("Use a branch", pc.api.answers.last().message)
        assertEquals(listOf<AskStatus>(AskStatus.Closed(AskOutcome.Unknown)), statusesOf(pc))
    }

    @Test
    fun aFailedAnswerGoesWithItsAsk() = withAsk(PERMISSION) { pc ->
        pc.askDesk.allow(pc.pcId!!, PERMISSION.askId)
        advanceTimeBy(10_000)
        receive(pc, LiveEvent.Asks(emptyList()))
        assertTrue(statusesOf(pc).isEmpty())
    }

    @Test
    fun aCutAskCanBeDeniedButNotAllowed() = withAsk(PERMISSION.copy(isCut = true)) { pc ->
        val card = pc.askDesk.cards.value.single()
        assertEquals(listOf(false, true, true), listOf(card.canAllow, card.canDeny, card.needsTerminal))
        pc.askDesk.allow(pc.pcId!!, PERMISSION.askId)
        runCurrent()
        assertTrue(pc.api.answers.isEmpty())
        pc.api.answerResults += Result.success(Unit)
        pc.askDesk.deny(pc.pcId, PERMISSION.askId, "")
        runCurrent()
        assertEquals(listOf(AskDecision.Deny to null), pc.api.answers.map { it.decision to it.message })
    }

    @Test
    fun questionsAreSentOnlyWithAFittingAnswerForEach() = withAsk(QUESTION) { pc ->
        val misfits = listOf(
            emptyList(),
            listOf(QuestionAnswer(listOf(0))),
            listOf(QuestionAnswer(listOf(0, 1)), QuestionAnswer(listOf(0))),
            listOf(QuestionAnswer(listOf(0), "both"), QuestionAnswer(listOf(0))),
            listOf(QuestionAnswer(listOf(5)), QuestionAnswer(listOf(0))),
            listOf(QuestionAnswer(text = " "), QuestionAnswer(listOf(0))),
        )
        misfits.forEach { pc.askDesk.answer(pc.pcId!!, QUESTION.askId, it) }
        pc.askDesk.allow(pc.pcId!!, QUESTION.askId)
        runCurrent()
        assertTrue(pc.api.answers.isEmpty())
        pc.api.answerResults += Result.success(Unit)
        val answers = listOf(QuestionAnswer(text = "Never"), QuestionAnswer(listOf(0, 1), "The timeout"))
        pc.askDesk.answer(pc.pcId, QUESTION.askId, answers)
        runCurrent()
        assertEquals(answers, pc.api.answers.single().answers)
        assertEquals(listOf<AskStatus>(AskStatus.Closed(AskOutcome.Answered, isByThisPhone = true)), statusesOf(pc))
    }

    @Test
    fun aChatShowsOnlyItsOwnAsks() = withAsk(PERMISSION) { pc ->
        fun chatOf(sessionId: String) = ChatViewModel(pc.pcId!!, sessionId, pc.api, pc.connection, pc.outbox, pc.askDesk, pc.fileTray)
        val chat = chatOf("1")
        val otherChat = chatOf("2")
        runCurrent()
        assertEquals(listOf(PERMISSION), chat.state.value.asks.map { it.ask })
        assertTrue(otherChat.state.value.asks.isEmpty())
        pc.api.answerResults += Result.success(Unit)
        chat.allow(PERMISSION.askId)
        runCurrent()
        assertEquals(AskStatus.Closed(AskOutcome.Allowed, isByThisPhone = true), chat.state.value.asks.single().status)
    }

    @Test
    fun aSessionThatAsksNeedsYou() {
        val groups = sessionGroupsOf(listOf(phoneSession("a"), phoneSession("b", needsAnswer = true)), collapsed = emptySet())
        assertEquals(SessionGroupKind.NeedsYou, groups.first().kind)
        assertEquals(listOf("b" to true), groups.first().rows.map { it.id to it.needsAnswer })
    }
}

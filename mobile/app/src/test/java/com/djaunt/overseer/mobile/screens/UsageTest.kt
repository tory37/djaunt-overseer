package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.AiUsage
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.UsageGap
import com.djaunt.overseer.mobile.api.UsageReport
import com.djaunt.overseer.mobile.api.UsageWindow
import com.djaunt.overseer.mobile.api.UsageWindowKind
import com.djaunt.overseer.mobile.connection.ReceivedUsage
import com.djaunt.overseer.mobile.refused
import kotlinx.coroutines.launch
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

private const val MINUTE_MS = 60_000L
private const val HOUR_MS = 60 * MINUTE_MS
private const val PC_NOW_MS = 1_767_323_100_000

class UsageTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private fun report(usedPercent: Double? = 40.0, resetsAtMs: Long? = PC_NOW_MS + HOUR_MS, readAtMs: Long = PC_NOW_MS) = UsageReport(
        readAtMs,
        listOf(
            AiUsage(Ai.Claude, listOf(UsageWindow(UsageWindowKind.Short, 300, null, usedPercent, resetsAtMs, PC_NOW_MS - MINUTE_MS)), null),
            AiUsage(Ai.Antigravity, emptyList(), UsageGap.NotInstalled),
        ),
    )

    private fun rowOf(usage: UsageReport, receivedAtMs: Long, nowMs: Long) =
        usageCardsOf(ReceivedUsage(usage, receivedAtMs), nowMs).first().rows.single()

    private fun withScreen(prepare: (ConnectionFixture) -> Unit, test: suspend TestScope.(ConnectionFixture, UsageViewModel) -> Unit) =
        runTest(main.dispatcher) {
            val pc = ConnectionFixture(this, folder.root)
            prepare(pc)
            runCurrent()
            pc.api.connections.last().open()
            val screen = UsageViewModel(pc.api, pc.connection, nowMs = { pc.phoneNowMs })
            backgroundScope.launch { screen.state.collect { } }
            runCurrent()
            test(pc, screen)
        }

    private fun percentOf(screen: UsageViewModel) = screen.state.value.cards.first().rows.single().usedPercent

    @Test
    fun aPhoneWithAnotherClockShowsTheSameAgeAndTimeLeft() {
        for (clockDifferenceMs in listOf(-3 * HOUR_MS, 0, 7 * HOUR_MS)) {
            val receivedAtMs = PC_NOW_MS + clockDifferenceMs
            val row = rowOf(report(), receivedAtMs, receivedAtMs + MINUTE_MS)
            assertEquals(40.0, row.usedPercent!!, 0.0)
            assertEquals(2 * MINUTE_MS, row.ageMs)
            assertEquals(receivedAtMs + HOUR_MS, row.resetsAtMs)
        }
    }

    @Test
    fun aWindowThatResetsWhileThePhoneIsOfflineLosesItsNumber() {
        assertEquals(40.0, rowOf(report(), 0, HOUR_MS - 1).usedPercent!!, 0.0)
        val reset = rowOf(report(), 0, HOUR_MS)
        assertNull(reset.usedPercent)
        assertNull(reset.resetsAtMs)
        assertEquals(HOUR_MS + MINUTE_MS, reset.ageMs)
        assertEquals(40.0, rowOf(report(resetsAtMs = null), 0, 4 * HOUR_MS).usedPercent!!, 0.0)
        assertNull(rowOf(report(resetsAtMs = null), 0, 5 * HOUR_MS).usedPercent)
    }

    @Test
    fun theReasonForMissingNumbersIsKept() {
        val cards = usageCardsOf(ReceivedUsage(report(), PC_NOW_MS), PC_NOW_MS)
        assertEquals(listOf(Ai.Claude to null, Ai.Antigravity to UsageGap.NotInstalled), cards.map { it.ai to it.gap })
        val newer = UsageReport(0, listOf(AiUsage(Ai.Unknown, emptyList(), null), AiUsage(Ai.Gpt, emptyList(), null)))
        assertEquals(listOf(UsageCard(Ai.Gpt, gap = UsageGap.Unknown)), usageCardsOf(ReceivedUsage(newer, 0), 0))
    }

    @Test
    fun opensWithAFreshAnswerAndThenFollowsTheComputer() = withScreen({ it.api.usageAnswers += Result.success(report()) }) { pc, screen ->
        assertEquals(UsageStatus.Showing, screen.state.value.status)
        assertEquals(40.0, percentOf(screen)!!, 0.0)
        assertEquals(1, pc.api.usageChecks)
        pc.phoneNowMs += MINUTE_MS
        pc.api.connections.last().receive(LiveEvent.Usage(report(50.0, readAtMs = PC_NOW_MS + MINUTE_MS)))
        runCurrent()
        assertEquals(50.0, percentOf(screen)!!, 0.0)
        pc.phoneNowMs += HOUR_MS
        advanceTimeBy(30_001)
        assertNull(percentOf(screen))
    }

    @Test
    fun aFailedRefreshKeepsTheLastNumbers() = withScreen({ it.api.usageAnswers += Result.success(report()) }) { pc, screen ->
        screen.refresh()
        runCurrent()
        assertEquals(HostFailure.Unreachable, screen.state.value.refreshFailure)
        assertEquals(UsageStatus.Showing, screen.state.value.status)
        assertFalse(screen.state.value.isRefreshing)
        assertEquals(40.0, percentOf(screen)!!, 0.0)
        screen.dismissRefreshFailure()
        runCurrent()
        assertNull(screen.state.value.refreshFailure)
        assertEquals(2, pc.api.usageChecks)
    }

    @Test
    fun anOlderComputerSaysThatItMustBeUpdated() = withScreen({ it.api.usageAnswers += refused(HostErrorCode.NotFound) }) { _, screen ->
        assertEquals(UsageStatus.Unavailable(HostFailure.HostTooOld), screen.state.value.status)
        assertTrue(screen.state.value.cards.isEmpty())
    }

    @Test
    fun anotherComputersNumbersAreForgotten() = withScreen({ }) { pc, _ ->
        pc.api.connections.last().receive(LiveEvent.Usage(report()))
        runCurrent()
        pc.api.connections.last().end()
        runCurrent()
        assertEquals(report(), pc.connection.usage.value?.report)
        pc.store.unpair(pc.pcId!!)
        runCurrent()
        assertNull(pc.connection.usage.value)
    }
}

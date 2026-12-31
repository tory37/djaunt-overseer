package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.ScreenKey
import com.djaunt.overseer.mobile.api.ShownScreen
import com.djaunt.overseer.mobile.phoneSession
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.unanswered
import kotlinx.coroutines.CompletableDeferred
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
private const val POLL_MS = 1_500L
private const val GUARD_MS = 500L

class SessionScreenTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private fun withScreen(test: suspend TestScope.(ConnectionFixture, SessionScreenViewModel) -> Unit) = runTest(main.dispatcher) {
        val pc = ConnectionFixture(this, folder.root)
        runCurrent()
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        runCurrent()
        pc.api.screen = { ShownScreen("a", "Trust this folder?") }
        val screen = SessionScreenViewModel(SESSION, pc.api, pc.connection) { testScheduler.currentTime }
        try {
            test(pc, screen)
        } finally {
            // The reads would go on forever in virtual time, also after a failed check.
            screen.hide()
        }
    }

    private fun SessionScreenViewModel.text() = (state.value.content as ScreenContent.Showing).text

    private fun SessionScreenViewModel.failure() = (state.value.content as ScreenContent.Failed).failure

    @Test
    fun itReadsTheScreenOnlyWhileItIsShownAndThePcIsOnline() = withScreen { pc, screen ->
        advanceTimeBy(10 * POLL_MS)
        assertEquals(0, pc.api.screenReads)
        assertEquals(ScreenContent.Loading, screen.state.value.content)

        screen.show()
        runCurrent()
        assertEquals("Trust this folder?", screen.text())
        pc.api.screen = { ShownScreen("b", "Welcome") }
        advanceTimeBy(POLL_MS + 1)
        assertEquals("Welcome" to 2, screen.text() to pc.api.screenReads)

        pc.api.connections.last().end()
        runCurrent()
        pc.isActive.value = false
        advanceTimeBy(10 * POLL_MS)
        assertEquals("Welcome" to 2, screen.text() to pc.api.screenReads)
        pc.isActive.value = true
        runCurrent()
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        runCurrent()
        assertEquals(3, pc.api.screenReads)

        screen.hide()
        advanceTimeBy(10 * POLL_MS)
        assertEquals(3, pc.api.screenReads)
    }

    @Test
    fun aPcThatIsOfflineFromTheStartIsNamedAndTheScreenComesWithIt() = withScreen { pc, screen ->
        pc.api.connections.last().end()
        runCurrent()
        screen.show()
        runCurrent()
        assertEquals(HostFailure.Unreachable, screen.failure())
        assertEquals(0, pc.api.screenReads)
        screen.refresh()
        runCurrent()
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        runCurrent()
        assertEquals("Trust this folder?", screen.text())
    }

    @Test
    fun anInputAnswersTheScreenThatShowedAndOnlyOneGoesOutAtATime() = withScreen { pc, screen ->
        assertFalse(screen.press(ScreenKey.Enter))
        screen.show()
        runCurrent()
        val answer = CompletableDeferred<ShownScreen>()
        pc.api.onScreenInput = { answer.await() }
        assertTrue(screen.press(ScreenKey.Down))
        assertTrue(screen.state.value.isSending)
        assertFalse(screen.press(ScreenKey.Enter))
        assertFalse(screen.type("yes"))
        answer.complete(ShownScreen("b", "Name it"))
        runCurrent()
        assertEquals(SessionScreenState(ScreenContent.Showing("Name it")), screen.state.value)

        pc.api.onScreenInput = { ShownScreen("c", "Name it: app") }
        assertFalse(screen.type(""))
        assertTrue(screen.type("app"))
        runCurrent()
        assertEquals("Name it: app", screen.text())
        assertEquals(listOf("a" to ScreenKey.Down, "b" to null), pc.api.screenInputs.map { it.screenId to it.key })
        assertEquals(listOf(null, "app"), pc.api.screenInputs.map { it.text })
        assertEquals(2, pc.api.screenInputs.map { it.requestId }.toSet().size)
    }

    @Test
    fun aReadFromBeforeAnInputNeverReplacesItsAnswer() = withScreen { pc, screen ->
        screen.show()
        runCurrent()
        val slowRead = CompletableDeferred<ShownScreen>()
        pc.api.screen = { slowRead.await() }
        advanceTimeBy(POLL_MS + 1)
        assertEquals(2, pc.api.screenReads)
        pc.api.onScreenInput = { ShownScreen("b", "Welcome") }
        pc.api.screen = { ShownScreen("c", "Working") }
        screen.press(ScreenKey.Enter)
        slowRead.complete(ShownScreen("a", "Trust this folder?"))
        runCurrent()
        assertEquals("Welcome", screen.text())
        advanceTimeBy(POLL_MS + 1)
        assertEquals("Working", screen.text())
    }

    @Test
    fun aScreenThatChangedIsShownAtOnceAndTheInputIsNotTypedAgain() = withScreen { pc, screen ->
        screen.show()
        runCurrent()
        pc.api.screen = { ShownScreen("b", "Delete everything?") }
        pc.api.onScreenInput = { refused<ShownScreen>(HostErrorCode.ScreenChanged).getOrThrow() }
        screen.press(ScreenKey.Enter)
        runCurrent()
        val changed = SessionScreenState(ScreenContent.Showing("Delete everything?"), notice = ScreenNotice.ScreenChanged)
        assertEquals(changed, screen.state.value)
        advanceTimeBy(10 * POLL_MS)
        assertEquals(changed, screen.state.value)
        assertEquals(1, pc.api.screenInputs.size)

        pc.api.onScreenInput = { ShownScreen("c", "Kept") }
        screen.press(ScreenKey.Escape)
        runCurrent()
        assertEquals("b", pc.api.screenInputs.last().screenId)
        assertNull(screen.state.value.notice)
    }

    @Test
    fun aTapJustAfterAPollChangedTheScreenIsNotSent() = withScreen { pc, screen ->
        screen.show()
        runCurrent()
        pc.api.screen = { ShownScreen("b", "Delete everything?") }
        pc.api.onScreenInput = { ShownScreen("c", "Deleted") }
        advanceTimeBy(POLL_MS + 1)
        assertFalse(screen.press(ScreenKey.Enter))
        assertFalse(screen.press(ScreenKey.Down))
        assertFalse(screen.type("yes"))
        assertEquals(SessionScreenState(ScreenContent.Showing("Delete everything?"), notice = ScreenNotice.ScreenChanged), screen.state.value)
        assertTrue(pc.api.screenInputs.isEmpty())

        advanceTimeBy(GUARD_MS)
        assertTrue(screen.press(ScreenKey.Enter))
        assertEquals("b", pc.api.screenInputs.single().screenId)
    }

    @Test
    fun aPollThatBringsTheSameScreenHoldsNothingBack() = withScreen { pc, screen ->
        screen.show()
        pc.api.onScreenInput = { ShownScreen("b", "Welcome") }
        advanceTimeBy(POLL_MS + 1)
        assertEquals(2, pc.api.screenReads)
        assertTrue(screen.press(ScreenKey.Enter))
    }

    @Test
    fun aDoubleTapDoesNotAnswerTheNextQuestionToo() {
        val answers = listOf<(SessionScreenViewModel) -> Boolean>({ it.press(ScreenKey.Enter) }, { it.press(ScreenKey.Space) }, { it.type("y") })
        for (answer in answers) withScreen { pc, screen ->
            screen.show()
            runCurrent()
            pc.api.onScreenInput = { ShownScreen("b", "Delete everything?") }
            assertTrue(answer(screen))
            runCurrent()
            assertFalse(answer(screen))
            assertEquals(ScreenNotice.ScreenChanged, screen.state.value.notice)
            advanceTimeBy(GUARD_MS)
            assertTrue(answer(screen))
            assertEquals(listOf("a", "b"), pc.api.screenInputs.map { it.screenId })
        }
    }

    @Test
    fun aDoubleTapOnAnInputThatWasRefusedDoesNotAnswerTheNewScreen() = withScreen { pc, screen ->
        screen.show()
        runCurrent()
        pc.api.screen = { ShownScreen("b", "Delete everything?") }
        pc.api.onScreenInput = { refused<ShownScreen>(HostErrorCode.ScreenChanged).getOrThrow() }
        screen.press(ScreenKey.Enter)
        runCurrent()
        assertFalse(screen.press(ScreenKey.Enter))
        assertEquals(1, pc.api.screenInputs.size)
    }

    @Test
    fun arrowsStayQuickAndEnterMayFollowThemAtOnce() = withScreen { pc, screen ->
        screen.show()
        runCurrent()
        var count = 0
        pc.api.onScreenInput = { ShownScreen("after ${++count}", "Choice $count") }
        for (key in listOf(ScreenKey.Down, ScreenKey.Down, ScreenKey.Up, ScreenKey.Enter, ScreenKey.Down, ScreenKey.Enter)) {
            assertTrue(screen.press(key))
            runCurrent()
        }
        assertEquals(6, pc.api.screenInputs.size)
    }

    @Test
    fun aLostInputIsNeverRepeatedOrKeptForLater() = withScreen { pc, screen ->
        screen.show()
        runCurrent()
        pc.api.onScreenInput = { unanswered<ShownScreen>().getOrThrow() }
        screen.press(ScreenKey.Enter)
        advanceTimeBy(60_000)
        assertEquals(ScreenNotice.InputFailed(HostFailure.Unreachable), screen.state.value.notice)
        assertEquals("Trust this folder?", screen.text())
        assertEquals(1, pc.api.screenInputs.size)

        pc.api.connections.last().end()
        runCurrent()
        assertFalse(screen.press(ScreenKey.Enter))
        assertEquals(ScreenNotice.InputFailed(HostFailure.Unreachable), screen.state.value.notice)
        pc.connection.retryNow()
        runCurrent()
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        advanceTimeBy(60_000)
        assertEquals(1, pc.api.screenInputs.size)
    }

    @Test
    fun aFailedReadIsTriedAgain() = withScreen { pc, screen ->
        pc.api.screen = { refused<ShownScreen>(HostErrorCode.NotRunning).getOrThrow() }
        screen.show()
        runCurrent()
        assertEquals(HostErrorCode.NotRunning, (screen.failure() as HostFailure.Refused).code)
        pc.api.screen = { ShownScreen("a", "Ready") }
        advanceTimeBy(POLL_MS + 1)
        assertEquals("Ready", screen.text())
    }

    @Test
    fun anOlderPcSaysSoUntilTheUserAsksAgain() = withScreen { pc, screen ->
        pc.api.screen = { refused<ShownScreen>(HostErrorCode.NotFound).getOrThrow() }
        screen.show()
        advanceTimeBy(10 * POLL_MS)
        assertEquals(HostFailure.HostTooOld, screen.failure())
        assertEquals(1, pc.api.screenReads)
        pc.api.screen = { ShownScreen("a", "Updated") }
        screen.refresh()
        runCurrent()
        assertEquals("Updated", screen.text())
    }

    @Test
    fun aSessionThatIsGoneIsNotTakenForAnOlderPc() = withScreen { pc, screen ->
        pc.api.connections.last().receive(LiveEvent.Sessions(emptyList()))
        pc.api.screen = { refused<ShownScreen>(HostErrorCode.NotFound).getOrThrow() }
        screen.show()
        runCurrent()
        assertEquals(HostErrorCode.NotFound, (screen.failure() as HostFailure.Refused).code)
    }

    @Test
    fun theScreensTextNeverShowsInTheStatesOwnText() = withScreen { _, screen ->
        screen.show()
        runCurrent()
        assertFalse("Trust" in screen.state.value.toString())
    }
}

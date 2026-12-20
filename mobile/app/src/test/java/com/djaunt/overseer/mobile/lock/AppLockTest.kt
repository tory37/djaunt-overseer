package com.djaunt.overseer.mobile.lock

import android.content.Context
import android.content.SharedPreferences
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class)
class AppLockTest {
    private lateinit var preferences: SharedPreferences
    private var canAsk = true

    @Before
    fun start() {
        preferences = ApplicationProvider.getApplicationContext<Context>().getSharedPreferences("lock", Context.MODE_PRIVATE)
    }

    private fun openApp() = AppLock(preferences) { canAsk }

    @Test
    fun itIsOffAtFirstAndThenNeverLocks() {
        val lock = openApp()
        lock.onAppHidden()
        assertEquals(AppLockState(isEnabled = false, gate = LockGate.Open, canAsk = true), lock.state.value)
    }

    @Test
    fun turnedOnItLocksOnLeavingAndOnTheNextStart() = runTest {
        val lock = openApp()
        lock.setEnabled(true)
        assertEquals(LockGate.Open, lock.state.value.gate)
        lock.onAppHidden()
        assertEquals(LockGate.Locked, lock.state.value.gate)
        lock.unlock { false }
        assertEquals(LockGate.Locked, lock.state.value.gate)
        lock.unlock { true }
        assertEquals(LockGate.Open, lock.state.value.gate)
        assertEquals(LockGate.Locked, openApp().state.value.gate)
    }

    @Test
    fun itCannotBeTurnedOffWhileLocked() {
        openApp().setEnabled(true)
        val lock = openApp()
        lock.setEnabled(false)
        assertTrue(lock.state.value.isEnabled)
        assertEquals(LockGate.Locked, openApp().state.value.gate)
    }

    @Test
    fun aPhoneWithoutALockCannotTurnItOnAndAnEnabledOneStaysShut() = runTest {
        canAsk = false
        val lock = openApp()
        lock.setEnabled(true)
        assertFalse(lock.state.value.isEnabled)
        canAsk = true
        lock.setEnabled(true)
        canAsk = false
        val reopened = openApp()
        reopened.unlock { true }
        assertEquals(AppLockState(isEnabled = true, gate = LockGate.Locked, canAsk = false), reopened.state.value)
    }

    @Test
    fun aQuestionSurvivesAndroidHidingTheAppAndACancelledOneLocks() = runTest {
        openApp().setEnabled(true)
        val lock = openApp()
        val answer = CompletableDeferred<Boolean>()
        backgroundScope.launch { lock.unlock { answer.await() } }
        runCurrent()
        lock.onAppHidden()
        assertEquals(LockGate.Asking, lock.state.value.gate)
        answer.complete(true)
        runCurrent()
        assertEquals(LockGate.Open, lock.state.value.gate)

        lock.onAppHidden()
        val question = launch { lock.unlock { CompletableDeferred<Boolean>().await() } }
        runCurrent()
        question.cancel()
        runCurrent()
        assertEquals(LockGate.Locked, lock.state.value.gate)
    }
}

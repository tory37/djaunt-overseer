package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.FileVersion
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PairAnswer
import com.djaunt.overseer.mobile.phoneSession
import com.djaunt.overseer.mobile.testHost
import java.io.IOException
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

private const val A_DAY_MS = 24 * 60 * 60 * 1000L

class HostConnectionTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private fun withComputer(isPaired: Boolean = true, test: suspend TestScope.(ConnectionFixture) -> Unit) = runTest(main.dispatcher) {
        val fixture = ConnectionFixture(this, folder.root, isPaired)
        runCurrent()
        test(fixture)
    }

    @Test
    fun itIsOnlineOnceTheFirstListIsThereAndReconnectsAfterADrop() = withComputer { pc ->
        assertEquals(ConnectionStatus.Connecting, pc.connection.status.value)
        pc.api.connections.single().open(listOf(phoneSession("a")))
        runCurrent()
        assertEquals(ConnectionStatus.Online, pc.connection.status.value)

        pc.api.connections.single().end()
        runCurrent()
        assertEquals(ConnectionStatus.Offline(HostFailure.Unreachable), pc.connection.status.value)
        assertEquals(listOf("a"), pc.connection.sessions.value?.map { it.sessionId })
        assertEquals(42L, pc.connection.lastOnlineAtMs.value)
        assertNull(pc.connection.live.value)

        advanceTimeBy(1_300)
        assertEquals(ConnectionStatus.Offline(HostFailure.Unreachable, isRetrying = true), pc.connection.status.value)
        pc.api.connections[1].open()
        runCurrent()
        assertEquals(ConnectionStatus.Online, pc.connection.status.value)
    }

    @Test
    fun triesSpreadOutAndStayUnderTheLongestDelay() {
        val delays = ReconnectDelays(firstMs = 1_000, longestMs = 30_000)
        repeat(100) {
            assertTrue(delays.afterFailures(0) in 750..1_250)
            assertTrue(delays.afterFailures(3) in 6_000..10_000)
            assertTrue(delays.afterFailures(500) in 22_500..37_500)
        }
    }

    @Test
    fun theUserCanRetryAtOnce() = withComputer { pc ->
        repeat(6) {
            pc.api.connections.last().end()
            runCurrent()
            pc.connection.retryNow()
            runCurrent()
        }
        assertEquals(7, pc.api.connections.size)
        assertEquals(0, testScheduler.currentTime)
    }

    @Test
    fun itEndsInTheBackgroundAndResumesOnReturn() = withComputer { pc ->
        pc.api.connections.single().open(listOf(phoneSession("a")))
        runCurrent()
        pc.isActive.value = false
        runCurrent()
        assertEquals(0, pc.api.openConnections)
        advanceTimeBy(A_DAY_MS)
        assertEquals(1, pc.api.connections.size)
        pc.isActive.value = true
        runCurrent()
        assertEquals(2, pc.api.connections.size)
        assertEquals(listOf("a"), pc.connection.sessions.value?.map { it.sessionId })
    }

    @Test
    fun aRevokedPhoneForgetsItsTokenAndStopsUntilItIsPairedAgain() = withComputer { pc ->
        pc.api.connections.single().end(HostFailure.Revoked)
        runCurrent()
        assertEquals(ConnectionStatus.Offline(HostFailure.Revoked), pc.connection.status.value)
        assertNull(pc.store.tokenOf(pc.pcId!!))
        pc.connection.retryNow()
        advanceTimeBy(A_DAY_MS)
        assertEquals(1, pc.api.connections.size)
        pc.store.add(testHost(), PairAnswer("phone-2", "token", "PC", 1))
        runCurrent()
        assertEquals(2, pc.api.connections.size)
    }

    @Test
    fun aRevokedPhoneLosesTheComputersFilesButKeepsUnsentPrompts() = withComputer { pc ->
        val copy = pc.fileCache.copyOf("s1", "C:\\app\\a.txt", FileVersion(1, null)) {
            it.writeText("a")
            null
        }
        val shared = pc.fileCache.shareableCopyOf(copy, "a.txt")
        pc.api.promptAnswers += Result.failure(HostException(HostFailure.TailscaleOff))
        pc.outbox.send(pc.pcId!!, "s1", "unsent")
        runCurrent()
        assertTrue(copy.isFile && shared.isFile)
        pc.api.connections.single().end(HostFailure.Revoked)
        runCurrent()
        assertFalse(copy.exists() || shared.exists())
        assertNull(pc.store.tokenOf(pc.pcId))
        assertEquals(listOf("unsent"), pc.outbox.prompts.value.map { it.text })
        assertEquals(listOf("unsent"), pc.openOutbox().prompts.value.map { it.text })
    }

    @Test
    fun aRevokedPhoneForgetsItsTokenEvenWhenTheAppIsHiddenOrTheFilesDontClear() {
        val isCleared = CompletableDeferred<Unit>()
        var isClearingFinished = false
        val waiting: suspend () -> Unit = {
            isCleared.await()
            isClearingFinished = true
        }
        val interruptions = listOf(waiting, { throw IOException() })
        for (interruption in interruptions) {
            withComputer { pc ->
                pc.onRevoked = interruption
                pc.api.promptAnswers += Result.failure(HostException(HostFailure.TailscaleOff))
                pc.outbox.send(pc.pcId!!, "s1", "unsent")
                pc.api.connections.single().end(HostFailure.Revoked)
                runCurrent()
                pc.isActive.value = false
                runCurrent()
                isCleared.complete(Unit)
                runCurrent()
                assertNull(pc.store.tokenOf(pc.pcId))
                assertEquals(ConnectionStatus.Offline(HostFailure.Revoked), pc.connection.status.value)
                assertEquals(listOf("unsent"), pc.openOutbox().prompts.value.map { it.text })
            }
            folder.root.listFiles()?.forEach { it.deleteRecursively() }
        }
        assertTrue(isClearingFinished)
    }

    @Test
    fun aVersionMismatchWaitsForTheUser() = withComputer { pc ->
        for (failure in listOf(HostFailure.AppTooOld, HostFailure.HostTooOld)) {
            val triesBefore = pc.api.connections.size
            pc.api.connections.last().end(failure)
            advanceTimeBy(A_DAY_MS)
            assertEquals(ConnectionStatus.Offline(failure), pc.connection.status.value)
            assertEquals(triesBefore, pc.api.connections.size)
            pc.connection.retryNow()
            runCurrent()
            assertEquals(triesBefore + 1, pc.api.connections.size)
        }
    }

    @Test
    fun withTailscaleOffItWaitsForTailscale() = withComputer { pc ->
        pc.isTailscaleOn.value = false
        pc.api.connections.single().end(HostFailure.TailscaleOff)
        advanceTimeBy(A_DAY_MS)
        assertEquals(1, pc.api.connections.size)
        pc.isTailscaleOn.value = true
        runCurrent()
        assertEquals(2, pc.api.connections.size)
    }

    @Test
    fun anotherComputerStartsWithoutTheOldList() = withComputer { pc ->
        pc.api.connections.single().open(listOf(phoneSession("a")))
        runCurrent()
        pc.store.add(testHost().copy(name = "laptop.example.ts.net", address = "100.64.0.9"), PairAnswer("phone-9", "token", "LAPTOP", 1))
        runCurrent()
        assertNull(pc.connection.sessions.value)
        assertEquals(ConnectionStatus.Connecting, pc.connection.status.value)
        assertEquals(1, pc.api.openConnections)
        pc.store.rename(pc.store.state.value.selectedId!!, "Laptop")
        runCurrent()
        assertEquals(2, pc.api.connections.size)
    }

    @Test
    fun withNoComputerNothingConnects() = withComputer(isPaired = false) { pc ->
        assertEquals(ConnectionStatus.NoPc, pc.connection.status.value)
        assertTrue(pc.api.connections.isEmpty())
    }
}

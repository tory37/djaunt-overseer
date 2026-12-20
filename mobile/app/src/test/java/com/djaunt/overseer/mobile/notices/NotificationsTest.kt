package com.djaunt.overseer.mobile.notices

import android.app.Application
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.unanswered
import java.io.IOException
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val TOKEN = "address-1"

private class FakePushAddress(override val isAvailable: Boolean = true) : PushAddress {
    var token = TOKEN
    var isGoogleDown = false
    val calls = mutableListOf<String>()

    override suspend fun get(): String = call("get").let { token }

    override suspend fun forget() = call("forget")

    private fun call(name: String) {
        calls += name
        if (isGoogleDown) throw IOException("down")
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class NotificationsTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val preferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val address = FakePushAddress()
    private val shade = NoticeShade(context)
    private val shown get() = shadowOf(context.getSystemService(NotificationManager::class.java))

    private fun TestScope.notifications(pc: ConnectionFixture, pushAddress: PushAddress = address) =
        Notifications(preferences, pc.store, pc.connection.status, { pc.api }, pushAddress, { shade.isAllowed }, backgroundScope)

    private fun TestScope.connect(pc: ConnectionFixture) {
        runCurrent()
        pc.api.connections.last().open()
        runCurrent()
    }

    @Test
    fun nothingGoesToGoogleOrThePcUntilTheyAreTurnedOn() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        val notifications = notifications(pc)
        connect(pc)
        assertEquals(emptyList<String>() to emptyList<String?>(), address.calls to pc.api.pushTokens)

        notifications.setEnabled(true)
        runCurrent()
        assertEquals(listOf<String?>(TOKEN), pc.api.pushTokens)
        assertEquals(NoticeSetup.Ready, notifications.state.value.setup)
        assertEquals(true, notifications(pc).state.value.isEnabled)
    }

    @Test
    fun theAddressIsSentAgainAfterAReconnectAndAChange() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        val notifications = notifications(pc)
        notifications.setEnabled(true)
        connect(pc)
        pc.api.pushTokens.clear()
        address.token = "address-2"
        notifications.onAddressChanged()
        runCurrent()
        pc.api.connections.last().end()
        testScheduler.advanceTimeBy(5_000)
        connect(pc)
        assertEquals(listOf<String?>("address-2", "address-2"), pc.api.pushTokens)
    }

    @Test
    fun turningThemOffKillsTheAddressEvenWhenGoogleOrThePcIsAwayAtFirst() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        val notifications = notifications(pc)
        notifications.setEnabled(true)
        connect(pc)
        address.isGoogleDown = true
        pc.api.pushAnswers.addLast(unanswered())
        notifications.setEnabled(false)
        runCurrent()
        assertEquals(NoticeSetup.None, notifications.state.value.setup)
        address.isGoogleDown = false
        address.calls.clear()
        repeat(2) {
            pc.api.connections.last().end()
            testScheduler.advanceTimeBy(5_000)
            connect(pc)
        }
        assertEquals(listOf("forget"), address.calls)
        assertNull(pc.api.pushTokens.last())
    }

    @Test
    fun thePcHasNoAddressWhileAndroidBlocksThem() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        shown.setNotificationsEnabled(false)
        val notifications = notifications(pc)
        notifications.setEnabled(true)
        connect(pc)
        assertEquals(emptyList<String?>(), pc.api.pushTokens)
        shown.setNotificationsEnabled(true)
        notifications.checkAllowed()
        runCurrent()
        assertEquals(listOf<String?>(TOKEN), pc.api.pushTokens)
        shown.setNotificationsEnabled(false)
        notifications.checkAllowed()
        runCurrent()
        assertEquals(listOf(TOKEN, null), pc.api.pushTokens)
        assertEquals("forget", address.calls.last())
    }

    @Test
    fun anUnpairedPcIsToldAndTheLastOneEndsTheAddress() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        val notifications = notifications(pc)
        notifications.setEnabled(true)
        connect(pc)
        pc.api.pushTokens.clear()
        pc.store.unpair(pc.pcId!!)
        notifications.onUnpaired(pc.pcId, pc.api)
        runCurrent()
        assertEquals(listOf<String?>(null), pc.api.pushTokens)
        assertEquals("forget", address.calls.last())
        assertEquals(true, notifications.state.value.isEnabled)
    }

    @Test
    fun anUnpairedPcThatDoesNotHearItLosesTheAddress() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        val notifications = notifications(pc)
        notifications.setEnabled(true)
        connect(pc)
        address.calls.clear()
        pc.api.pushTokens.clear()
        pc.api.pushAnswers.addLast(unanswered())
        notifications.onUnpaired("another computer", pc.api)
        runCurrent()
        assertEquals(listOf("forget", "get"), address.calls)
        assertEquals(listOf(null, TOKEN), pc.api.pushTokens)
    }

    @Test
    fun itSaysWhyThePcCantSendAny() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        val notifications = notifications(pc)
        val answers = listOf(
            Result.success(false) to NoticeSetup.NoKeyOnPc,
            refused<Boolean>(HostErrorCode.NotFound) to NoticeSetup.Failed(HostFailure.HostTooOld),
            unanswered<Boolean>() to NoticeSetup.Failed(HostFailure.Unreachable),
        )
        for ((answer, setup) in answers) {
            pc.api.pushAnswers.addLast(answer)
            notifications.setEnabled(true)
            runCurrent()
            assertEquals(setup, notifications.state.value.setup)
            notifications.setEnabled(false)
            runCurrent()
        }
        address.isGoogleDown = true
        notifications.setEnabled(true)
        runCurrent()
        assertEquals(NoticeSetup.GoogleUnreachable, notifications.state.value.setup)
    }

    @Test
    fun aTestSaysHowItWent() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        val notifications = notifications(pc)
        notifications.sendTest()
        assertEquals(NoticeTest.NotSent, notifications.state.value.test)
        notifications.setEnabled(true)
        pc.api.testNotificationAnswers.addAll(listOf(Result.success(Unit), refused(HostErrorCode.CantNotify)))
        notifications.sendTest()
        assertEquals(NoticeTest.Sending, notifications.state.value.test)
        runCurrent()
        assertEquals(NoticeTest.Sent, notifications.state.value.test)
        notifications.sendTest()
        runCurrent()
        val refusal = refused<Unit>(HostErrorCode.CantNotify).exceptionOrNull() as HostException
        assertEquals(NoticeTest.Failed(refusal.failure), notifications.state.value.test)
        notifications.dismissTest()
        assertEquals(NoticeTest.NotSent, notifications.state.value.test)
    }

    @Test
    fun aBuildWithoutFirebaseOffersNone() = runTest {
        val pc = ConnectionFixture(this, folder.root)
        val notifications = notifications(pc, FakePushAddress(isAvailable = false))
        notifications.setEnabled(true)
        connect(pc)
        assertEquals(false, notifications.state.value.isAvailable || notifications.state.value.isEnabled)
        assertEquals(emptyList<String?>(), pc.api.pushTokens)
    }

    @Test
    fun onlyKnownNoticesAreRead() {
        val fields = mapOf("kind" to "needsAnswer", "phoneId" to "p", "sessionId" to "s-1")
        assertEquals(Notice(NoticeKind.NeedsAnswer, "p", "s-1"), noticeOf(fields))
        assertEquals(Notice(NoticeKind.Test, "p", null), noticeOf(mapOf("kind" to "test", "phoneId" to "p")))
        val wrong = listOf(fields - "kind", fields + ("kind" to "party"), fields - "phoneId", fields - "sessionId", fields + ("sessionId" to ".."))
        assertEquals(emptyList<Notice>(), wrong.mapNotNull(::noticeOf))
    }

    @Test
    fun eachSessionHasOneNotificationThatOpensItAndGoesWhenItIsSeen() {
        shown.setNotificationsEnabled(false)
        shade.show(Notice(NoticeKind.Finished, "p", "one"))
        assertEquals(0, shown.size())
        shown.setNotificationsEnabled(true)

        shade.show(Notice(NoticeKind.Finished, "p", "one"))
        shade.show(Notice(NoticeKind.NeedsAnswer, "p", "one"))
        shade.show(Notice(NoticeKind.Finished, "p", "two"))
        assertEquals(listOf("A session needs you", "A session finished"), shown.allNotifications.map { shadowOf(it).contentTitle })
        val opened = shown.allNotifications.map { tappedNoticeOf(shadowOf(it.contentIntent).savedIntent)?.sessionId }
        assertEquals(listOf("one", "two"), opened)

        shade.clear("p", "one")
        assertEquals(listOf("A session finished"), shown.allNotifications.map { shadowOf(it).contentTitle })
    }

    @Test
    fun theRecentAppsDontOpenAnOldNoticeAgain() {
        shade.show(Notice(NoticeKind.Finished, "p", "one"))
        val intent = shadowOf(shown.allNotifications.single().contentIntent).savedIntent
        assertNull(tappedNoticeOf(Intent(intent).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)))
        assertNull(tappedNoticeOf(Intent(Intent.ACTION_MAIN)))
    }
}

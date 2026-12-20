package com.djaunt.overseer.mobile.ui

import android.Manifest
import android.app.Application
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityOptionsCompat
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.lock.OwnerCheck
import com.djaunt.overseer.mobile.notices.*
import com.djaunt.overseer.mobile.sample.*
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp-port-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NotificationsUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val notifications = SampleNotifications()
    private val ready = notifications.state.value
    private val permission = object : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry get() = this
        var requests = 0

        override fun <I, O> onLaunch(
            requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?,
        ) {
            assertTrue(contract is ActivityResultContracts.RequestPermission)
            assertEquals(Manifest.permission.POST_NOTIFICATIONS, input)
            requests++
            dispatchResult(requestCode, false)
        }
    }

    private fun show(initial: NotificationsState = ready, fontScale: Float = 1f, model: NotificationsScreenModel = notifications) {
        notifications.state.value = initial
        val nav = PhoneNavigation().apply { go(Page.Settings) }
        val models = Models(
            SamplePcList(), SampleSessionList(), SampleGroups(), SamplePairing(), SampleAppLock(),
            SampleUpdates(SampleData.update.copy(isOffered = false, available = null)), model,
            { SampleChat() }, { SampleTerminal() }, { SampleNewSession() }, { SampleUsage() },
        )
        compose.setContent {
            CompositionLocalProvider(
                LocalActivityResultRegistryOwner provides permission,
                LocalDensity provides Density(LocalDensity.current.density, fontScale),
            ) {
                PhoneTheme(OverseerTheme.Comic) {
                    Phone(models, nav, {}, OwnerCheck { true }, layer = { _, _ -> })
                }
            }
        }
    }

    @Test fun withoutFirebaseSettingsOmitsTheWholeSection() {
        show(ready.copy(isAvailable = false))
        compose.onNodeWithText("App lock").assertIsDisplayed()
        compose.onAllNodesWithText("Notifications", ignoreCase = true).assertCountEquals(0)
        compose.onNodeWithText("Send a test").assertDoesNotExist()
        compose.runOnIdle { notifications.state.value = ready }
        compose.onNodeWithText("NOTIFICATIONS").assertIsDisplayed()
        compose.onNodeWithText("Notifications").assertIsOn()
    }

    @Test fun switchControlsTheModelAtDoubleFontSize() {
        show(ready.copy(isEnabled = false), fontScale = 2f)
        val toggle = compose.onNodeWithText("Notifications")
        toggle.performScrollTo().assertIsDisplayed().assertHeightIsAtLeast(60.dp).assertIsOff()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Switch))
            .assert(hasText("When a session needs you or finishes"))
        compose.onNodeWithText("Send a test").assertDoesNotExist()
        toggle.performClick().assertIsOn()
        assertTrue(notifications.state.value.isEnabled)
        compose.onNodeWithText("Send a test").performScrollTo().assertIsDisplayed()
        toggle.performScrollTo().performClick().assertIsOff()
        assertEquals(false, notifications.state.value.isEnabled)
        assertEquals(0, permission.requests)
    }

    @Test fun enablingWhenBlockedAsksAndroidAndChecksTheResult() {
        var checks = 0
        val model = object : NotificationsScreenModel by notifications {
            override fun checkAllowed() { checks++ }
        }
        show(ready.copy(isEnabled = false, isAllowed = false), model = model)
        val toggle = compose.onNodeWithText("Notifications")
        toggle.performClick().assertIsOn()
        compose.onNodeWithText("Send a test").assertDoesNotExist()
        compose.onNodeWithText("Open Android settings").performClick()
        val intent = shadowOf(compose.activity).nextStartedActivity
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, intent.action)
        assertEquals(compose.activity.packageName, intent.getStringExtra(Settings.EXTRA_APP_PACKAGE))
        toggle.performClick().assertIsOff()
        compose.onNodeWithText("Open Android settings").assertDoesNotExist()
        assertEquals(1, permission.requests)
        assertEquals(1, checks)
    }

    @Test fun androidBlockTakesPriorityAndSetupShowsOnlyOneHint() {
        val blocked = "Android blocks notifications from Overseer."
        val hints = mapOf(
            NoticeSetup.NoKeyOnPc to "Studio PC has no Firebase key, so it can't send notifications.",
            NoticeSetup.GoogleUnreachable to "Google did not answer. Check your connection, then turn notifications off and on.",
            NoticeSetup.Failed(HostFailure.Unreachable) to HostFailure.Unreachable.messageForUser(),
            NoticeSetup.Working to "Setting up…",
            NoticeSetup.None to null,
            NoticeSetup.Ready to null,
        )
        show()
        fun checkStatus(state: NotificationsState, expected: String?) {
            compose.runOnIdle { notifications.state.value = state }
            for (hint in hints.values.filterNotNull() + blocked) {
                val node = compose.onNodeWithText(hint)
                if (hint == expected) node.assertIsDisplayed() else node.assertDoesNotExist()
            }
            if (expected != blocked) compose.onNodeWithText("Open Android settings").assertDoesNotExist()
            if (state != ready) compose.onNodeWithText("Send a test").assertDoesNotExist()
        }
        val missingKey = ready.copy(setup = NoticeSetup.NoKeyOnPc)
        checkStatus(missingKey.copy(isEnabled = false, isAllowed = false), null)
        checkStatus(missingKey.copy(isAllowed = false), blocked)
        hints.forEach { (setup, hint) -> checkStatus(ready.copy(setup = setup), hint) }
    }

    @Test fun testRowReportsProgressAndResultUntilLeavingSettings() {
        show()
        val send = compose.onNodeWithText("Send a test")
        val sent = "Sent. It should arrive in a few seconds."
        val failure = HostFailure.HostTooOld.messageForUser()
        send.assertTextEquals("Send a test").performClick().assert(hasText(sent))
        assertEquals(NoticeTest.Sent, notifications.state.value.test)
        compose.runOnIdle { notifications.state.value = ready.copy(test = NoticeTest.Sending) }
        send.assert(hasText("Sending…")).assert(SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
        compose.runOnIdle { notifications.state.value = ready.copy(test = NoticeTest.Failed(HostFailure.HostTooOld)) }
        send.assert(hasText(failure)).assert(SemanticsMatcher.expectValue(SemanticsProperties.Error, failure))
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithContentDescription("Settings").performClick()
        send.assertTextEquals("Send a test")
        assertEquals(NoticeTest.NotSent, notifications.state.value.test)
    }
}

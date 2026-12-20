package com.djaunt.overseer.mobile.ui

import android.app.Application
import android.provider.Settings
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.ViewModel
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.UsageWindowKind
import com.djaunt.overseer.mobile.lock.OwnerCheck
import com.djaunt.overseer.mobile.sample.*
import com.djaunt.overseer.mobile.screens.UsageScreenModel
import com.djaunt.overseer.mobile.screens.UsageState
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant
import java.util.TimeZone

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp-port-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class UsageUiTest {
    private class UsageEntry : ViewModel()

    @get:Rule val compose = createComposeRule()
    private val nav = PhoneNavigation()
    private val pcs = SamplePcList()
    private val usage = SampleUsage()
    private var requests = 0
    private val model = object : UsageScreenModel by usage {
        override fun refresh() {
            requests++
            usage.state.value = usage.state.value.copy(isRefreshing = true)
        }
    }

    private fun show(state: UsageState = SampleData.usage, page: Page = Page.Usage) {
        usage.state.value = state
        nav.go(page)
        val models = Models(
            pcs, SampleSessionList(), SampleGroups(), SamplePairing(), SampleAppLock(),
            SampleUpdates(SampleData.update.copy(isOffered = false, available = null)), SampleNotifications(),
            { SampleChat() }, { SampleTerminal() }, { SampleNewSession() }, usage = { model },
        )
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                Phone(models, nav, {}, OwnerCheck { true }, layer = { _, _ -> })
            }
        }
    }

    private fun description(text: String) =
        compose.onNodeWithContentDescription(text, substring = true, ignoreCase = true)

    private fun assertNoZero() {
        compose.onAllNodesWithText("0%", substring = true, useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithContentDescription("0 percent", substring = true).assertCountEquals(0)
    }

    @Test fun resetShortWindowLeavesTheWeeklyNumberIntact() {
        show(SampleData.usageMissing)
        description("GPT, 5 hours, window reset").assertIsDisplayed()
        description("GPT, Weekly, 33 percent used").assertIsDisplayed()
        assertNoZero()
    }

    @Test fun weeklyWindowsCanBeAMinuteShort() {
        val weekly = SampleData.usage.cards.first().rows.last()
        assertEquals("Weekly", weekly.copy(windowMinutes = 10079).windowName())
    }

    @Test fun settingsOpensUsageEvenWhenHomeHasNoShortNumbers() {
        show(SampleData.usageMissing, Page.Home)
        description("Usage, ").assertDoesNotExist()
        compose.onNodeWithContentDescription("Settings").performClick()
        compose.onNodeWithText("Usage").performClick()
        compose.onNodeWithText("Overseer Mobile", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Antigravity").assertExists()
        assertNoZero()
    }

    @Test fun homeDoesNotSubstituteZeroForMissingOrResetLimits() {
        val cards = SampleData.usage.cards.take(1) + SampleData.usageMissing.cards.drop(1)
        show(SampleData.usage.copy(cards = cards), Page.Home)
        description("Usage, ").assertIsDisplayed()
        assertNoZero()
    }

    @Test fun firstReportDoesNotMoveTheSessionUnderTheFinger() {
        show(SampleData.usageLoading, Page.Home)
        val session = compose.onNodeWithText("Fix the refund retry loop")
        val bounds = session.fetchSemanticsNode().boundsInRoot
        session.performTouchInput { down(center) }
        compose.runOnIdle { usage.state.value = SampleData.usage }
        assertEquals(bounds, session.fetchSemanticsNode().boundsInRoot)
        description("Usage, ").assertDoesNotExist()
        session.performTouchInput { up() }
        compose.runOnIdle {
            assertEquals(Page.Chat, nav.page)
            assertEquals("1", nav.session)
            nav.back()
        }
        description("Usage, ").assertIsDisplayed()
    }

    @Test fun homeShowsTheMostUsedShortWindowAcrossGroups() {
        val card = SampleData.usage.cards.single { it.ai == Ai.Antigravity }
        val rows = card.rows.map {
            when {
                it.kind == UsageWindowKind.Weekly -> it.copy(usedPercent = 99.0)
                it.group == "Gemini Models" -> it.copy(usedPercent = 12.0)
                else -> it.copy(usedPercent = 87.5)
            }
        }
        show(SampleData.usage.copy(cards = listOf(card.copy(rows = rows))), Page.Home)
        description("Antigravity, Claude and GPT models, 5 hours, 87.5 percent used").assertIsDisplayed()
        description("99 percent").assertDoesNotExist()
        description("12 percent").assertDoesNotExist()
    }

    @Test fun mixedAgesAppearBesideTheirWindowsWithNoInventedResetTime() {
        val card = SampleData.usage.cards.single { it.ai == Ai.Claude }
        val recent = card.rows.first().copy(resetsAtMs = null)
        val old = recent.copy(kind = UsageWindowKind.Other, windowMinutes = 91, ageMs = 3 * 3_600_000L)
        show(SampleData.usage.copy(cards = listOf(card.copy(rows = listOf(recent, old)))))
        description("5 hours, 42 percent used, Updated 2m ago").assertIsDisplayed()
        description("1 hour 31 minutes, 42 percent used, Old").assertIsDisplayed()
        compose.onNodeWithText("Updated 2m ago", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("3h ago", substring = true, useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodesWithText("Resets ", substring = true, useUnmergedTree = true).assertCountEquals(0)
    }

    @Test @Config(qualifiers = "en-rUS")
    fun resetUsesThePhoneClockAndOnlyNamesTheDayAcrossLocalMidnight() {
        val context = RuntimeEnvironment.getApplication()
        val resolver = context.contentResolver
        val originalClock = Settings.System.getString(resolver, Settings.System.TIME_12_24)
        val originalZone = TimeZone.getDefault()
        val window = SampleData.usage.cards.first().rows.first().copy(
            measuredAtMs = Instant.parse("2026-01-02T22:15:00Z").toEpochMilli(),
            resetsAtMs = Instant.parse("2026-01-03T01:20:00Z").toEpochMilli(),
        )
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("America/Los_Angeles"))
            Settings.System.putString(resolver, Settings.System.TIME_12_24, "24")
            assertEquals("17:20", window.resetTime(context))
            Settings.System.putString(resolver, Settings.System.TIME_12_24, "12")
            assertEquals("5:20PM", window.resetTime(context)?.filterNot { it.isWhitespace() })
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            Settings.System.putString(resolver, Settings.System.TIME_12_24, "24")
            assertEquals("Sat 01:20", window.resetTime(context))
        } finally {
            TimeZone.setDefault(originalZone)
            Settings.System.putString(resolver, Settings.System.TIME_12_24, originalClock)
        }
    }

    @Test fun usageStoreSurvivesNavigationAndClearsWhenTheSelectedPcChanges() {
        show(page = Page.Home)
        fun entry() = requireNotNull(nav.usageOwner.model("usage") { UsageEntry() })
        val original = compose.runOnIdle { entry() }
        description("Usage, ").performClick()
        compose.runOnIdle { nav.back() }
        compose.runOnIdle {
            assertSame(original, entry())
            pcs.select("pc-2")
        }
        compose.runOnIdle { assertNotSame(original, entry()) }
    }

    @Test fun homeOpensUsageAndEachWindowHasOneSpokenSummary() {
        show(page = Page.Home)
        description("Usage, ").assertHasClickAction().performClick()
        description("Claude, 5 hours, 42 percent used, resets at").assertIsDisplayed()
        compose.onAllNodesWithContentDescription("percent used", substring = true).assertCountEquals(8)
        compose.onNodeWithText("Refresh usage").assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(Page.Usage, nav.page)
            assertEquals(0, requests)
        }
    }

    @Test fun refreshingDisablesTheButtonAndIgnoresAnotherTap() {
        show()
        compose.onNodeWithText("Refresh usage").performClick()
        compose.onNodeWithText("Refreshing", substring = true).assertIsNotEnabled().performTouchInput { click() }
        compose.runOnIdle { assertEquals(1, requests) }
    }

    @Test fun failedRefreshShowsTheReasonAndKeepsTheNumbers() {
        show()
        compose.onNodeWithText("Refresh usage").performClick()
        compose.runOnIdle { usage.state.value = SampleData.usageOffline }
        compose.onNodeWithText("PC unreachable", substring = true).assertIsDisplayed()
        description("Claude, 5 hours, 42 percent used").assertIsDisplayed()
        compose.onAllNodesWithContentDescription("percent used", substring = true).assertCountEquals(8)
        compose.onNodeWithText("Refresh usage").assertIsEnabled()
    }

    @Test fun retryRequestsUsageWhenNoReportHasArrived() {
        show(SampleData.usageUnavailable)
        compose.onNodeWithText("Retry").performClick()
        compose.runOnIdle { assertEquals(1, requests) }
    }
}

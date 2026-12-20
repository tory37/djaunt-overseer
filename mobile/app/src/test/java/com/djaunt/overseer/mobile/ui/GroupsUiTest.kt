package com.djaunt.overseer.mobile.ui

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.lock.OwnerCheck
import com.djaunt.overseer.mobile.sample.*
import com.djaunt.overseer.mobile.screens.*
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp-port-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class GroupsUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val nav = PhoneNavigation()
    private val sessions = SampleSessionList()
    private val chat = SampleChat()
    private val sample = SampleGroups()
    private val form = SampleNewSession()
    private val calls = mutableListOf<String>()
    private val groups = object : GroupsScreenModel by sample {
        override fun create(name: String, sessionId: String?) {
            calls += "create $name $sessionId"
            sample.create(name, sessionId)
        }

        override fun rename(groupId: String, name: String) {
            calls += "rename $groupId $name"
            sample.state.value = sample.state.value.copy(edit = GroupEditStatus.Saving)
        }

        override fun delete(groupId: String) {
            calls += "delete $groupId"
            sample.delete(groupId)
        }

        override fun moveUp(groupId: String) {
            calls += "up $groupId"
            sample.moveUp(groupId)
        }

        override fun moveDown(groupId: String) {
            calls += "down $groupId"
            sample.moveDown(groupId)
        }

        override fun moveSession(sessionId: String, groupId: String?) {
            calls += "move $sessionId $groupId"
            sample.moveSession(sessionId, groupId)
        }
    }
    private val create = object : NewSessionScreenModel by form {
        override fun chooseGroup(groupId: String?) {
            calls += "choose $groupId"
            form.chooseGroup(groupId)
        }
    }

    private fun show(): StateRestorationTester {
        val models = Models(
            SamplePcList(), sessions, groups, SamplePairing(), SampleAppLock(),
            SampleUpdates(SampleData.update.copy(isOffered = false, available = null)), SampleNotifications(),
            { chat }, { null }, { create }, { null },
        )
        val restoration = StateRestorationTester(compose)
        restoration.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                Phone(models, nav, {}, OwnerCheck { true }, layer = { _, _ -> })
            }
        }
        return restoration
    }

    private fun button(label: String) = compose.onNode(hasText(label) and hasClickAction())
    private fun tap(label: String) = button(label).performClick()
    private fun icon(label: String) = compose.onNodeWithContentDescription(label)
    private fun actions() = icon("Actions for Checkout").performClick()
    private fun assertFinished(vararg expected: String) {
        compose.onNode(isDialog()).assertDoesNotExist()
        assertEquals(expected.toList(), calls)
        assertEquals(GroupEditStatus.None, sample.state.value.edit)
    }

    @Test fun reorderKeepsTheSheetOpenAndShowsOnlyAvailableDirections() {
        sample.state.value = SampleData.groups.copy(groups = SampleData.groups.groups + PhoneGroup("g3", "Later"))
        show()
        icon("Actions for Checkout").assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        actions()
        button("Move up").assertDoesNotExist()
        tap("Move down")
        tap("Move down")
        button("Move down").assertDoesNotExist()
        tap("Move up")
        button("Move down").assertIsDisplayed()
        icon("Close").performClick()
        assertFinished("down g1", "down g1", "up g1")
    }

    @Test fun deleteCountsNeedsYouEvenWhenCollapsedAndCanBeCancelled() {
        show()
        tap("NEEDS YOU")
        actions()
        tap("Delete group")
        compose.onNodeWithText("Its 3 sessions move to Ungrouped. Nothing is ended.").assertIsDisplayed()
        tap("Keep group")
        assertFinished()
        actions()
        tap("Delete group")
        tap("Delete group")
        assertFinished("delete g1")
    }

    @Test fun emptyGroupCollapsesAndAsksBeforeDeletingBecauseItCanHoldTerminals() {
        show()
        compose.onNodeWithText("No sessions").assertIsDisplayed()
        tap("BACKLOG")
        compose.onNodeWithText("No sessions").assertDoesNotExist()
        icon("Actions for Backlog").performClick()
        tap("Delete group")
        compose.onNodeWithText("Terminals that VS Code shows in it move to Ungrouped. Nothing is ended.").assertIsDisplayed()
        tap("Delete group")
        assertFinished("delete g2")
    }

    @Test fun createIsAvailableOnAnEmptyPcAndRejectsInvalidNames() {
        sessions.state.value = SampleData.sessionListEmpty
        sample.state.value = GroupsState(canEdit = true)
        show()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("New group"))
        tap("New group")
        val field = icon("Group name").assertIsFocused()
        for (name in listOf("   ", "x".repeat(MAX_GROUP_NAME_CHARS + 1))) {
            field.performTextReplacement(name)
            button("Create").assertIsNotEnabled()
            field.performImeAction()
        }
        field.performTextReplacement("Inbox")
        tap("Create")
        assertFinished("create Inbox null")
    }

    @Test fun renameWithDoneWaitsForThePcAndKeepsTheNameOnFailure() {
        val restoration = show()
        actions()
        tap("Rename")
        val field = icon("Group name").assertIsFocused()
        field.assertTextContains("Checkout")
        button("Save").assertIsNotEnabled()
        field.performTextReplacement("Payments")
        restoration.emulateSavedInstanceStateRestore()
        field.assertTextContains("Payments")
        field.performImeAction()
        button("Saving…").assertIsNotEnabled().performClick()
        assertEquals(listOf("rename g1 Payments"), calls)
        compose.runOnIdle {
            sample.state.value = sample.state.value.copy(edit = GroupEditStatus.Failed(HostFailure.Unreachable))
        }
        compose.onNodeWithText(HostFailure.Unreachable.messageForUser()).assertIsDisplayed()
        field.assertTextContains("Payments")
        tap("Save")
        compose.runOnIdle { sample.state.value = sample.state.value.copy(edit = GroupEditStatus.Done()) }
        assertFinished("rename g1 Payments", "rename g1 Payments")
    }

    @Test fun longPressMovesASessionAndTalkBackCanMakeItAGroup() {
        show()
        val session = compose.onNodeWithText("Add webhook signatures")
        session.performTouchInput { longClick() }
        button("Checkout").assertIsSelected().performClick()
        assertFinished()
        session.performTouchInput { longClick() }
        tap("Backlog")
        assertFinished("move 2 g2")
        val action = session.fetchSemanticsNode().config[SemanticsActions.CustomActions].single { it.label == "Move to group" }
        compose.runOnIdle { assertTrue(action.action()) }
        compose.onNode(hasAnyAncestor(isDialog()) and hasText("New group")).performClick()
        icon("Group name").performTextInput("Inbox")
        tap("Create")
        assertFinished("move 2 g2", "create Inbox 2")
    }

    @Test fun anOldResultDoesNotCloseTheNextSheet() {
        show()
        compose.runOnIdle { sample.state.value = sample.state.value.copy(edit = GroupEditStatus.Done("old")) }
        compose.onNodeWithText("Add webhook signatures").performTouchInput { longClick() }
        button("Backlog").assertIsDisplayed()
        icon("Close").performClick()
        assertFinished()
    }

    @Test fun chatCanMoveReadOnlyAndSuspendedSessionsEvenWithManyGroups() {
        sample.state.value = SampleData.groups.copy(groups = SampleData.groups.groups + List(40) { PhoneGroup("id$it", "Team $it") })
        chat.state.value = SampleData.chatReadOnly
        nav.chat("6")
        show()
        icon("Session actions").performClick()
        tap("Move to group")
        button("Team 39").performScrollTo().assertIsDisplayed().performClick()
        assertFinished("move 6 id39")
        compose.runOnIdle {
            chat.state.value = SampleData.chatSuspended
            nav.chat("5")
        }
        icon("Session actions").performClick()
        tap("Move to group")
        button("Ungrouped").performScrollTo().performClick()
        assertFinished("move 6 id39", "move 5 null")
    }

    @Test fun onlyOwnGroupsHaveActionsAndAllEditsDisappearWhenUnavailable() {
        show()
        icon("Actions for Needs you").assertDoesNotExist()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("New group"))
        button("UNGROUPED").assertIsDisplayed()
        icon("Actions for Ungrouped").assertDoesNotExist()
        button("NOT IN SIDEBAR").assertIsDisplayed()
        icon("Actions for Not in sidebar").assertDoesNotExist()
        compose.runOnIdle { sample.state.value = SampleData.groups.copy(canEdit = false) }
        button("New group").assertDoesNotExist()
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        button("CHECKOUT").assertIsDisplayed()
        icon("Actions for Checkout").assertDoesNotExist()
        val row = compose.onNodeWithText("Add webhook signatures")
        row.assert(SemanticsMatcher.keyNotDefined(SemanticsActions.CustomActions))
        row.performClick()
        icon("Session actions").performClick()
        button("Move to group").assertDoesNotExist()
        icon("Close").performClick()
        compose.runOnIdle { nav.go(Page.Create) }
        tap("Ungrouped")
        button("New group").assertDoesNotExist()
        icon("Close").performClick()
        compose.runOnIdle { form.state.value = form.state.value.copy(groups = emptyList()) }
        compose.onNodeWithText("Group").assertDoesNotExist()
        assertFinished()
    }

    @Test fun newSessionHereAppliesOnceAndAGroupCreatedInThePickerIsChosenImmediately() {
        val restoration = show()
        actions()
        tap("New session here")
        tap("Checkout")
        tap("Backlog")
        restoration.emulateSavedInstanceStateRestore()
        tap("C:\\Code\\payments-api")
        icon("Back").performClick()
        button("Backlog").assertIsDisplayed()
        assertFinished("choose g1", "choose g2")
        tap("Backlog")
        tap("New group")
        icon("Group name").performTextInput("Inbox")
        tap("Create")
        assertFinished("choose g1", "choose g2", "create Inbox null", "choose new")
        assertEquals("new", form.state.value.groupId)
        button("Inbox").assertIsDisplayed()
    }
}

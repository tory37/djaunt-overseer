package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.FakeHostApi
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.GroupNameRequest
import com.djaunt.overseer.mobile.api.GroupOrderRequest
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.MoveRequest
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.phoneSession
import com.djaunt.overseer.mobile.recordedAsPasted
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.userMessage
import kotlinx.coroutines.flow.MutableStateFlow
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

private val GROUPS = listOf(PhoneGroup("work", "Work"), PhoneGroup(null, "Ungrouped"), PhoneGroup("play", "Play"))

class GroupsTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private fun withGroups(test: suspend TestScope.(ConnectionFixture, GroupsViewModel) -> Unit) = runTest(main.dispatcher) {
        val fixture = ConnectionFixture(this, folder.root)
        runCurrent()
        fixture.api.connections.single().open()
        fixture.api.connections.single().receive(LiveEvent.Sessions(emptyList(), GROUPS))
        val groups = GroupsViewModel(fixture.connection) { fixture.api }
        runCurrent()
        test(fixture, groups)
    }

    @Test
    fun theListShowsEmptyGroupsInTheSidebarsOrderButNoEmptyUngrouped() {
        val sessions = listOf(
            phoneSession("a", group = "Play", state = SessionState.Ready).copy(groupId = "play"),
            phoneSession("b", group = "Work").copy(groupId = "work"),
            phoneSession("c", group = null),
        )
        val shown = sessionGroupsOf(sessions, collapsed = emptySet(), groups = GROUPS)
        val expected = listOf(
            SessionGroupKind.NeedsYou to listOf("a"),
            SessionGroupKind.Sidebar("Work", "work") to listOf("b"),
            SessionGroupKind.Sidebar("Play", "play") to emptyList(),
            SessionGroupKind.NotInSidebar to listOf("c"),
        )
        assertEquals(expected, shown.map { group -> group.kind to group.rows.map { it.id } })
    }

    @Test
    fun nestedSessionsStayWithTheirParentEvenWhenAChildNeedsAttention() {
        val sessions = listOf(
            phoneSession("child", group = "Ungrouped").copy(parentSessionId = "parent"),
            phoneSession("sibling", group = "Ungrouped").copy(parentSessionId = "parent"),
            phoneSession("parent").copy(groupId = "work"),
            phoneSession("grandchild", group = "Ungrouped").copy(parentSessionId = "child"),
        )
        val shown = sessionGroupsOf(sessions, emptySet(), groups = GROUPS)
        assertEquals(listOf("parent", "child", "grandchild", "sibling"), shown.first().rows.map { it.id })
        assertEquals(listOf(0, 1, 2, 1), shown.first().rows.map { it.depth })
        assertEquals(listOf("work", null, null, null), shown.first().rows.map { it.groupId })
        val waiting = sessionGroupsOf(sessions, emptySet(), needsTerminal = setOf("child"))
        assertEquals(SessionGroupKind.NeedsYou, waiting.single().kind)
        assertEquals(shown.first().rows, waiting.single().rows)
    }

    @Test
    fun missingOrCyclicParentsKeepEachSessionReachableInSubagents() {
        val sessions = listOf(
            phoneSession("child").copy(parentSessionId = "missing"),
            phoneSession("a").copy(parentSessionId = "b"),
            phoneSession("b").copy(parentSessionId = "a"),
            phoneSession("ordinary"),
        )
        val shown = sessionGroupsOf(sessions, setOf(SessionGroupKind.Subagents))
        assertEquals(listOf("ordinary"), shown.first().rows.map { it.id })
        assertEquals(SessionGroupKind.Subagents, shown.last().kind)
        assertTrue(shown.last().isCollapsed)
        assertEquals(listOf("child", "a", "b"), shown.last().rows.map { it.id })
    }

    @Test
    fun onlyKnownGroupsOfAnOnlineComputerCanBeEdited() = withGroups { pc, groups ->
        assertEquals(listOf("Work", "Play"), groups.state.value.groups.map { it.title })
        assertTrue(groups.state.value.canEdit)
        assertTrue(groups.state.value.canMoveDown("work") && groups.state.value.canMoveUp("play"))
        assertFalse(groups.state.value.canMoveUp("work") || groups.state.value.canMoveDown("play"))
        pc.api.connections.single().receive(LiveEvent.Sessions(emptyList()))
        runCurrent()
        assertFalse(groups.state.value.canEdit)
        pc.api.connections.single().receive(LiveEvent.Sessions(emptyList(), GROUPS))
        pc.api.connections.single().end()
        runCurrent()
        assertFalse(groups.state.value.canEdit)
    }

    @Test
    fun aGroupMadeForASessionIsMadeOnceWhenTheMoveFails() = withGroups { pc, groups ->
        pc.api.actionAnswers += listOf(Result.success(Unit), refused(HostErrorCode.NotFound), Result.success(Unit), Result.success(Unit))
        groups.create(" Errands ", sessionId = "a")
        runCurrent()
        assertTrue(groups.state.value.edit is GroupEditStatus.Failed)
        groups.create("Errands", sessionId = "a")
        runCurrent()
        assertEquals(GroupEditStatus.Done("group"), groups.state.value.edit)
        assertEquals(listOf("createGroup", "moveSession", "createGroup", "moveSession"), pc.api.actions)
        val created = pc.api.groupRequests.filterIsInstance<GroupNameRequest>()
        assertEquals("Errands", created.first().name)
        assertEquals(1, created.toSet().size)
        assertEquals("group", pc.api.groupRequests.filterIsInstance<MoveRequest>().last().groupId)
        groups.dismissEdit()
        runCurrent()
        assertEquals(GroupEditStatus.None, groups.state.value.edit)
    }

    @Test
    fun aFormThatClosedLeavesNothingForTheNextOne() = withGroups { pc, groups ->
        pc.api.actionAnswers += listOf(Result.success(Unit), refused(HostErrorCode.NotFound), Result.success(Unit))
        groups.create("Errands", sessionId = "a")
        runCurrent()
        groups.dismissEdit()
        groups.create("Errands")
        groups.dismissEdit()
        runCurrent()
        assertEquals(GroupEditStatus.None, groups.state.value.edit)
        assertEquals(2, pc.api.groupRequests.filterIsInstance<GroupNameRequest>().toSet().size)
    }

    @Test
    fun aGroupMovesPastTheNextOneAndUngroupedStays() = withGroups { pc, groups ->
        pc.api.actionAnswers += Result.success(Unit)
        groups.moveDown("work")
        runCurrent()
        assertEquals(listOf("play", null, "work"), (pc.api.groupRequests.single() as GroupOrderRequest).groupIds)
        groups.moveUp("work")
        runCurrent()
        assertEquals(1, pc.api.groupRequests.size)
    }

    @Test
    fun aNewSessionStartsInItsGroupUntilThatIsGone() = runTest(main.dispatcher) {
        val api = FakeHostApi()
        api.startAnswers += Result.success("new")
        val known = MutableStateFlow<List<PhoneGroup>?>(GROUPS)
        val screen = NewSessionViewModel(api, groups = known)
        runCurrent()
        assertEquals(listOf("Work", "Play"), screen.state.value.groups.map { it.title })
        screen.chooseGroup("fresh")
        known.value = GROUPS + PhoneGroup("fresh", "Fresh")
        runCurrent()
        assertEquals("fresh", screen.state.value.groupId)
        known.value = GROUPS
        runCurrent()
        assertNull(screen.state.value.groupId)
        screen.chooseGroup("work")
        screen.start()
        runCurrent()
        assertEquals("work", api.starts.single().groupId)
    }

    @Test
    fun aStartThatMayHaveHappenedIsAskedForAgainInTheSameGroup() = runTest(main.dispatcher) {
        val api = FakeHostApi()
        val known = MutableStateFlow<List<PhoneGroup>?>(GROUPS)
        val screen = NewSessionViewModel(api, groups = known)
        runCurrent()
        screen.chooseGroup("work")
        screen.start()
        advanceTimeBy(10_000)
        known.value = GROUPS.drop(1)
        runCurrent()
        api.startAnswers += refused<String>(HostErrorCode.GroupGone)
        screen.start()
        runCurrent()
        assertEquals(1, api.starts.toSet().size)
        assertNull(screen.state.value.groupId)
    }

    @Test
    fun aPromptTheChatDoesNotShowWhileTheAiWorksTurnsOutToBeQueued() = runTest(main.dispatcher) {
        val pc = ConnectionFixture(this, folder.root)
        val outbox = pc.openOutbox()
        pc.api.promptAnswers += listOf(Result.success(Unit), Result.success(Unit))
        outbox.send(pc.pcId!!, "a", "second")
        outbox.send(pc.pcId!!, "a", "/compact")
        runCurrent()
        pc.isWorking = true
        advanceTimeBy(60_000)
        assertEquals(listOf("second" to true), outbox.prompts.value.map { it.text to it.isQueued })
    }

    @Test
    fun aPromptSentInTheMiddleOfATurnStaysUntilTheChatShowsIt() = runTest(main.dispatcher) {
        val pc = ConnectionFixture(this, folder.root)
        val outbox = pc.openOutbox()
        pc.api.promptAnswers += listOf(Result.success(Unit), Result.success(Unit))
        pc.isWorking = true
        outbox.send(pc.pcId!!, "a", "first")
        outbox.send(pc.pcId!!, "a", "/compact")
        advanceTimeBy(120_000)
        assertEquals(listOf(true, true), outbox.prompts.value.map { it.isQueued })
        outbox.confirmShown(pc.pcId!!, setOf("a"), listOf(userMessage("1.0", "first")), areNew = true)
        assertEquals(listOf("/compact"), outbox.prompts.value.map { it.text })
        pc.isWorking = false
        advanceTimeBy(20_000)
        assertTrue(outbox.prompts.value.isEmpty())
    }

    @Test
    fun aQueuedPromptOfSeveralLinesLeavesWhenTheChatShowsItAsPasted() = runTest(main.dispatcher) {
        val pc = ConnectionFixture(this, folder.root)
        val outbox = pc.openOutbox()
        val prompt = "Fix these:\n\n- the door\n- the ramp\n- the score"
        pc.api.promptAnswers += Result.success(Unit)
        pc.isWorking = true
        outbox.send(pc.pcId!!, "a", prompt)
        advanceTimeBy(60_000)
        assertEquals(listOf(true), outbox.prompts.value.map { it.isQueued })
        outbox.confirmShown(pc.pcId, setOf("a"), listOf(userMessage("1.0", recordedAsPasted(prompt))), areNew = true)
        assertTrue(outbox.prompts.value.isEmpty())
    }
}

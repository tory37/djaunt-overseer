package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.FakeHostApi
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.ClaudeModel
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.LiveRequest
import com.djaunt.overseer.mobile.api.NewFolder
import com.djaunt.overseer.mobile.api.SavedCommand
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.api.SignInLink
import com.djaunt.overseer.mobile.api.StartOptions
import com.djaunt.overseer.mobile.api.TerminalStallStage
import com.djaunt.overseer.mobile.connection.OutgoingPrompt
import com.djaunt.overseer.mobile.connection.SendStatus
import com.djaunt.overseer.mobile.phoneSession
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.unanswered
import kotlinx.coroutines.flow.MutableStateFlow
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

class SessionScreensTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private fun withComputer(test: suspend TestScope.(ConnectionFixture) -> Unit) = runTest(main.dispatcher) {
        val fixture = ConnectionFixture(this, folder.root)
        runCurrent()
        test(fixture)
    }

    @Test
    fun theListHasItsOwnStateForLoadingEmptyShowingAndOffline() = withComputer { pc ->
        val list = SessionListViewModel(pc.store, pc.connection)
        runCurrent()
        assertEquals(SessionListStatus.Loading, list.state.value.status)
        val connection = pc.api.connections.single()
        connection.open()
        runCurrent()
        assertEquals(SessionListStatus.Empty, list.state.value.status)
        connection.receive(LiveEvent.Sessions(listOf(phoneSession("a", state = SessionState.Working))))
        runCurrent()
        assertEquals(SessionListStatus.Showing, list.state.value.status)
        assertTrue(list.state.value.isAnyWorking)
        connection.end()
        runCurrent()
        assertEquals(SessionListStatus.Unavailable(HostFailure.Unreachable, isRetrying = false), list.state.value.status)
        assertEquals("a", list.state.value.groups.single().rows.single().id)
        pc.store.unpair(pc.pcId!!)
        runCurrent()
        assertEquals(SessionListStatus.NoPc, list.state.value.status)
    }

    @Test
    fun onlyPendingTerminalRequestsOnThisPcPinHostedSessions() = withComputer { pc ->
        val outgoing = MutableStateFlow(emptyList<OutgoingPrompt>())
        val list = SessionListViewModel(pc.store, pc.connection, outgoing)
        val connection = pc.api.connections.single()
        connection.open()
        connection.receive(LiveEvent.Sessions(listOf(
            phoneSession("a").copy(launchId = "started"),
            phoneSession("b"),
            phoneSession("c", isHosted = false),
        )))
        val blocked = SendStatus.Failed(HostFailure.Refused(HostErrorCode.NotAtPrompt, "Input required"))
        val request = OutgoingPrompt("1", pc.pcId!!, "started", "test", blocked)
        outgoing.value = listOf(request, request.copy(pcId = "other", sessionId = "b"), request.copy(sessionId = "c"))
        runCurrent()
        assertEquals(setOf("a"), list.state.value.needsTerminal)
        assertEquals(SessionGroupKind.NeedsYou, list.state.value.groups.first().kind)
        assertEquals("a", list.state.value.groups.first().rows.single().id)
        outgoing.value = listOf(request.copy(status = SendStatus.Sending))
        runCurrent()
        assertTrue(list.state.value.needsTerminal.isEmpty())
        assertFalse(list.state.value.groups.any { it.kind == SessionGroupKind.NeedsYou })
    }

    @Test
    fun aSessionThatNeedsItsScreenNeedsTheUser() {
        val sessions = listOf(phoneSession("a"), phoneSession("b").copy(needsScreen = true))
        val needsYou = sessionGroupsOf(sessions, collapsed = emptySet()).first()
        assertEquals(SessionGroupKind.NeedsYou to listOf("b"), needsYou.kind to needsYou.rows.map { it.id })
        assertTrue(needsYou.rows.single().isAsking)
        assertFalse(needsYou.rows.single().canSwitchModel)
    }

    @Test
    fun aStallThatThePcRefusesToLogIsForgotten() = withComputer { pc ->
        TerminalViewModel("s1", pc.api, pc.connection).reportStall(TerminalStallStage.Draw)
        runCurrent()
        assertEquals(listOf(TerminalStallStage.Draw), pc.api.stalls)
    }

    @Test
    fun groupsKeepTheSidebarsOrderAndReadySessionsComeFirst() {
        val sessions = listOf(
            phoneSession("a", group = "Work"),
            phoneSession("b", group = null),
            phoneSession("c", group = "Work", state = SessionState.Ready),
            phoneSession("d", group = "Play"),
            phoneSession("e", group = "Work"),
        )
        val groups = sessionGroupsOf(sessions, collapsed = setOf(SessionGroupKind.Sidebar("Play")))
        val expected = listOf(
            SessionGroupKind.NeedsYou to listOf("c"),
            SessionGroupKind.Sidebar("Work") to listOf("a", "e"),
            SessionGroupKind.NotInSidebar to listOf("b"),
            SessionGroupKind.Sidebar("Play") to listOf("d"),
        )
        assertEquals(expected, groups.map { group -> group.kind to group.rows.map { it.id } })
        assertEquals(listOf(false, false, false, true), groups.map { it.isCollapsed })
        assertEquals(listOf("a", "c", "e"), sessionsMatching(sessions, "WORK claude app").map { it.id })
        assertTrue(sessionsMatching(sessions, "work gpt").isEmpty())
    }

    @Test
    fun onlyHostedSessionsTakeInputAndOnlySuspendedOnesResume() {
        val outside = sessionRowOf(phoneSession("a", isHosted = false))
        assertTrue(outside.isReadOnly)
        assertFalse(outside.canPrompt || outside.canResume || outside.canOpenTerminal)
        val suspended = sessionRowOf(phoneSession("b", state = SessionState.Suspended, isHosted = false))
        assertTrue(suspended.canResume && suspended.canRemove)
        assertFalse(suspended.isReadOnly || suspended.canPrompt)
        assertTrue(sessionRowOf(phoneSession("c", state = SessionState.Working)).canStop)
    }

    @Test
    fun aNewSessionThatMayHaveStartedIsNeverStartedTwice() = runTest(main.dispatcher) {
        val api = FakeHostApi()
        repeat(4) { api.startAnswers += unanswered<String>() }
        api.startAnswers += Result.success("new")
        val screen = NewSessionViewModel(api)
        runCurrent()
        assertEquals("C:\\Code\\app", screen.state.value.folder)
        assertEquals(Ai.Claude, screen.state.value.ai)
        screen.setName(" Fix it ")
        screen.start()
        screen.start()
        advanceTimeBy(10_000)
        assertEquals(StartStatus.Failed(HostFailure.Unreachable), screen.state.value.start)
        screen.start()
        runCurrent()
        assertEquals(StartStatus.Started("new"), screen.state.value.start)
        assertEquals(5, api.starts.size)
        assertEquals(1, api.starts.toSet().size)
        assertEquals("Fix it", api.starts[0].name)
        assertNull(api.starts[0].prompt)
    }

    @Test
    fun onlyAClaudeSessionStartsOnTheChosenModel() = runTest(main.dispatcher) {
        val api = FakeHostApi()
        val haiku = ClaudeModel("haiku", "Haiku", "")
        repeat(3) { api.startAnswers += refused(HostErrorCode.BadRequest) }
        api.options = Result.success(StartOptions(listOf("C:\\Code\\app"), listOf(Ai.Claude, Ai.Gpt), emptyList(), claudeModels = listOf(haiku)))
        val form = NewSessionViewModel(api)
        runCurrent()
        form.chooseModel("haiku")
        form.start()
        runCurrent()
        form.chooseAi(Ai.Gpt)
        form.start()
        runCurrent()
        form.chooseAi(Ai.Claude)
        form.chooseModel(null)
        form.start()
        runCurrent()
        assertEquals(listOf("haiku", null, null), api.starts.distinctBy { it.requestId }.map { it.model })
    }

    @Test
    fun aChangedFormIsANewRequestAndABadOneCannotStart() = runTest(main.dispatcher) {
        val api = FakeHostApi()
        api.startAnswers += refused<String>(HostErrorCode.FolderMissing)
        api.startAnswers += Result.success("new")
        val screen = NewSessionViewModel(api)
        runCurrent()
        for (name in listOf("--flag", "a\nb", "x".repeat(101))) {
            screen.setName(name)
            assertFalse(screen.state.value.canStart)
        }
        screen.setName("")
        screen.start()
        runCurrent()
        screen.chooseAi(Ai.Gpt)
        screen.start()
        runCurrent()
        assertEquals(listOf(Ai.Claude, Ai.Gpt), api.starts.map { it.cli })
        assertTrue(api.starts[0].requestId != api.starts[1].requestId)
    }

    @Test
    fun aSessionCanStartInAnyProjectOrInANewFolder() = runTest(main.dispatcher) {
        val api = FakeHostApi()
        api.options = Result.success(StartOptions(emptyList(), listOf(Ai.Claude), emptyList(), listOf("C:\\Code\\a", "C:\\Code\\b"), listOf("C:\\Code", "C:\\Code\\Games")))
        api.startAnswers += refused<String>(HostErrorCode.FolderExists)
        api.startAnswers += refused<String>(HostErrorCode.FolderExists)
        val screen = NewSessionViewModel(api)
        runCurrent()
        assertEquals("C:\\Code\\a", screen.state.value.folder)
        screen.makeFolderIn("C:\\Code")
        for (name in listOf("", " ", "a/b", "a:b", "..", "-x", ".git", "x.", "a\nb", "x".repeat(101))) {
            screen.setFolderName(name)
            assertFalse(name, screen.state.value.canStart)
        }
        screen.setFolderName(" My app ")
        screen.makeFolderIn("C:\\Code\\Games")
        screen.start()
        runCurrent()
        screen.chooseFolder("C:\\Code\\b")
        screen.start()
        runCurrent()
        assertEquals(listOf(null, "C:\\Code\\b"), api.starts.map { it.folder })
        assertEquals(listOf(NewFolder("C:\\Code\\Games", "My app"), null), api.starts.map { it.newFolder })
        assertEquals(listOf("C:\\Code\\Games\\maze"), foldersMatching(listOf("C:\\Code\\Games\\maze", "C:\\Code\\a"), "MAZE code"))
    }

    @Test
    fun signingInToClaudeKeepsTheLinkForAHalfCodeAndNeedsANewOneAfterARefusal() = runTest(main.dispatcher) {
        val api = FakeHostApi()
        api.signInLinks += Result.success(SignInLink("one", "https://claude.ai/one"))
        api.signInLinks += Result.success(SignInLink("two", "https://claude.ai/two"))
        api.signInAnswers += refused<Unit>(HostErrorCode.CodeIncomplete)
        api.signInAnswers += refused<Unit>(HostErrorCode.SignInFailed)
        api.signInAnswers += unanswered<Unit>()
        api.signInAnswers += Result.success(Unit)
        val screen = ClaudeSignInViewModel(api)
        runCurrent()
        assertEquals(SignInState.NeedsCode("https://claude.ai/one"), screen.state.value)
        screen.submit(" ")
        screen.submit(" half ")
        runCurrent()
        assertEquals("https://claude.ai/one", (screen.state.value as SignInState.NeedsCode).url)
        assertTrue((screen.state.value as SignInState.NeedsCode).problem is HostFailure.Refused)
        screen.submit("a#b")
        runCurrent()
        assertTrue(screen.state.value is SignInState.Failed)
        screen.start()
        runCurrent()
        screen.submit("c#d")
        advanceTimeBy(5_000)
        assertEquals(SignInState.Done, screen.state.value)
        assertEquals(listOf("half", "a#b", "c#d", "c#d"), api.signInCodes.map { it.code })
        assertEquals(listOf("one", "one", "two", "two"), api.signInCodes.map { it.signInId })
        assertEquals(api.signInCodes[2].requestId, api.signInCodes[3].requestId)
    }

    @Test
    fun aSignInCodeWhoseAnswerGotLostIsSentAgainAsTheSameRequest() = runTest(main.dispatcher) {
        val api = FakeHostApi()
        api.signInLinks += Result.success(SignInLink("one", "https://claude.ai/one"))
        repeat(4) { api.signInAnswers += unanswered<Unit>() }
        api.signInAnswers += Result.success(Unit)
        val screen = ClaudeSignInViewModel(api)
        runCurrent()
        screen.submit("a#b")
        advanceTimeBy(10_000)
        assertEquals(SignInState.NeedsCode("https://claude.ai/one", HostFailure.Unreachable), screen.state.value)
        screen.submit(" a#b")
        runCurrent()
        assertEquals(SignInState.Done, screen.state.value)
        assertEquals(5, api.signInCodes.size)
        assertEquals(1, api.signInCodes.toSet().size)
    }

    @Test
    fun optionsThatCannotBeReadSayWhy() = runTest(main.dispatcher) {
        val api = FakeHostApi().apply { options = unanswered() }
        val screen = NewSessionViewModel(api)
        runCurrent()
        assertEquals(OptionsStatus.Unavailable(HostFailure.Unreachable), screen.state.value.options)
        assertFalse(screen.state.value.canStart)
    }

    @Test
    fun theTerminalAttachesResizesTypesAndComesBackAfterADrop() = withComputer { pc ->
        pc.api.connections.single().open()
        val terminal = TerminalViewModel("s1", pc.api, pc.connection)
        val shown = mutableListOf<TerminalOutput>()
        backgroundScope.launch { terminal.output.collect { shown += it } }
        runCurrent()
        assertEquals(1, pc.api.connections.size)
        assertFalse(terminal.type("too early"))

        terminal.attach(80, 5_000)
        runCurrent()
        val first = pc.api.connections[1]
        first.open()
        first.receive(LiveEvent.Attached("s1"))
        first.receive(LiveEvent.Screen("screen"))
        first.receive(LiveEvent.Output("more"))
        runCurrent()
        assertEquals(TerminalStatus.Attached, terminal.status.value)
        assertEquals(listOf(TerminalOutput.Replace("screen"), TerminalOutput.Append("more")), shown)
        terminal.resize(100, 30)
        terminal.resize(100, 30)
        assertTrue(terminal.press(TerminalKey.Up))
        assertTrue(terminal.type("x".repeat(40_000)))
        val expected = listOf(LiveRequest.Attach("s1", 80, 1_000), LiveRequest.Resize(100, 30), LiveRequest.Input("\u001b[A"))
        assertEquals(expected, first.sent.take(3))
        assertEquals(listOf(32_000, 8_000), first.sent.drop(3).map { (it as LiveRequest.Input).data.length })

        first.end()
        runCurrent()
        assertFalse(terminal.type("lost"))
        advanceTimeBy(1_001)
        pc.api.connections[2].open()
        runCurrent()
        assertEquals(listOf<LiveRequest>(LiveRequest.Attach("s1", 100, 30)), pc.api.connections[2].sent)
        pc.api.connections[2].receive(LiveEvent.Exit(0))
        runCurrent()
        assertEquals(TerminalStatus.Ended(0), terminal.status.value)
        terminal.detach()
        runCurrent()
        assertEquals(1, pc.api.openConnections)
    }

    @Test
    fun controlKeysAndSavedPromptsAreFilledIn() {
        assertEquals("\u0003", controlSequenceOf('c'))
        assertNull(controlSequenceOf('1'))
        val command = SavedCommand("Review", "Review {branch} for { what }. {missing}", listOf("branch", "what", "missing"))
        assertEquals("Review main for bugs and style. ", filledPrompt(command, mapOf("branch" to "main", "what" to "bugs\nand style")))
    }
}

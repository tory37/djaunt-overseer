package com.djaunt.overseer.mobile

import com.djaunt.overseer.mobile.api.AskOutcome
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.api.QuestionAnswer
import com.djaunt.overseer.mobile.api.ScreenInputRequest
import com.djaunt.overseer.mobile.api.ScreenKey
import com.djaunt.overseer.mobile.api.TerminalStallStage
import com.djaunt.overseer.mobile.api.UsageGap
import com.djaunt.overseer.mobile.connection.AskDesk
import com.djaunt.overseer.mobile.connection.AskStatus
import com.djaunt.overseer.mobile.connection.AttachmentStatus
import com.djaunt.overseer.mobile.connection.FileTray
import com.djaunt.overseer.mobile.connection.HostConnection
import com.djaunt.overseer.mobile.connection.OutboxFile
import com.djaunt.overseer.mobile.connection.PromptOutbox
import com.djaunt.overseer.mobile.notices.Notice
import com.djaunt.overseer.mobile.notices.NoticeKind
import com.djaunt.overseer.mobile.notices.noticeOf
import com.djaunt.overseer.mobile.pairing.PairedPc
import com.djaunt.overseer.mobile.pairing.PairedPcStore
import com.djaunt.overseer.mobile.pairing.PairingOffer
import com.djaunt.overseer.mobile.pairing.PairingProblem
import com.djaunt.overseer.mobile.screens.ChatItem
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.ChatStatus
import com.djaunt.overseer.mobile.screens.ChatViewModel
import com.djaunt.overseer.mobile.screens.NewSessionViewModel
import com.djaunt.overseer.mobile.screens.OptionsStatus
import com.djaunt.overseer.mobile.screens.PairingState
import com.djaunt.overseer.mobile.screens.PairingViewModel
import com.djaunt.overseer.mobile.screens.SessionListStatus
import com.djaunt.overseer.mobile.screens.SessionListViewModel
import com.djaunt.overseer.mobile.screens.StartStatus
import com.djaunt.overseer.mobile.screens.TerminalOutput
import com.djaunt.overseer.mobile.screens.TerminalStatus
import com.djaunt.overseer.mobile.screens.TerminalViewModel
import com.djaunt.overseer.mobile.screens.UsageState
import com.djaunt.overseer.mobile.screens.UsageViewModel
import com.djaunt.overseer.mobile.update.hexOf
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.runningFold
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val OLD_SESSION = "0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f"

/** The app's own client and state holders against the real host code. */
class HostEndToEndTest {
    @get:Rule
    val main = MainDispatcherRule(singleThreadDispatcher())

    @get:Rule
    val folder = TemporaryFolder()

    private val client = localClient()
    private val isActive = MutableStateFlow(true)
    private val scope = CoroutineScope(SupervisorJob() + main.dispatcher)
    private lateinit var rig: HostRig
    private lateinit var store: PairedPcStore
    private lateinit var connection: HostConnection
    private lateinit var outbox: PromptOutbox
    private lateinit var askDesk: AskDesk
    private lateinit var fileTray: FileTray

    @Before
    fun start() {
        rig = HostRig()
        store = PairedPcStore(folder.root.resolve("pcs.json"), testCipher())
        connection = HostConnection(store, ::apiOf, isActive, MutableStateFlow(true), onRevoked = {}, scope)
        outbox = PromptOutbox(scope, OutboxFile(folder.root.resolve("outbox.json")), apiOf = { apiOf(selectedPc()) })
        askDesk = AskDesk(scope, connection, apiOf = { apiOf(selectedPc()) })
        fileTray = FileTray(scope, apiOf = { apiOf(selectedPc()) })
    }

    @After
    fun stop() {
        scope.cancel()
        rig.close()
    }

    @Test
    fun pairsListsStartsPromptsResumesAndIsRevoked() {
        pair()
        rig.run("publishSidebar")
        val list = SessionListViewModel(store, connection)
        list.state.awaitState("the empty list") { it.status == SessionListStatus.Empty }

        val newSession = NewSessionViewModel(apiOf(selectedPc()))
        newSession.state.awaitState("the options") { it.options == OptionsStatus.Ready }
        newSession.setName("Fix it")
        newSession.start()
        val started = newSession.state.awaitState("the session") { it.start is StartStatus.Started }.start as StartStatus.Started
        list.state.awaitState("the new session") { state -> state.groups.flatMap { it.rows }.any { it.title == "Fix it" && it.isHosted } }

        val chat = openChat(started.sessionId)
        chat.state.awaitState("the empty chat") { it.status == ChatStatus.Empty }
        chat.sendPrompt("hello")
        chat.state.awaitState("the answer") { textsOf(it) == listOf("hello", "Answer to hello") && it.outgoing.isEmpty() }

        chat.sendPrompt("sent while the line drops")
        rig.run("dropConnections")
        val expected = listOf("hello", "Answer to hello", "sent while the line drops", "Answer to sent while the line drops")
        chat.state.awaitState("the prompt, once") { textsOf(it) == expected && it.connectionFailure == null }
        assertEquals(listOf("hello", "sent while the line drops"), rig.run("submittedPrompts").jsonArray.map { it.jsonPrimitive.content })

        val terminal = TerminalViewModel(started.sessionId, apiOf(selectedPc()), connection)
        terminal.attach(100, 30)
        terminal.status.awaitState("the terminal") { it == TerminalStatus.Attached }
        assertTrue(terminal.type("raw keys"))
        terminal.output.runningFold("") { screen, output -> screenAfter(screen, output) }.awaitState("the echo") { "raw keys" in it }
        terminal.detach()

        val api = apiOf(selectedPc())
        val screen = runBlocking { api.screen(started.sessionId) }
        assertTrue("raw keys" in screen.text)
        val typed = runBlocking { api.sendScreenInput(started.sessionId, ScreenInputRequest("typed", screen.screenId, text = " by text")) }
        assertTrue("raw keys by text" in typed.text)
        val late = runCatching { runBlocking { api.sendScreenInput(started.sessionId, ScreenInputRequest("late", screen.screenId, key = ScreenKey.Enter)) } }
        assertEquals(HostErrorCode.ScreenChanged, ((late.exceptionOrNull() as HostException).failure as HostFailure.Refused).code)
        runBlocking { api.reportTerminalStall(TerminalStallStage.Size) }

        rig.run("revokePhones")
        list.state.awaitState("the revoked phone") { (it.status as? SessionListStatus.Unavailable)?.failure == HostFailure.Revoked }
        assertTrue(selectedPc().needsPairing)
        assertEquals(null, store.tokenOf(selectedPc().id))
        pair()
        list.state.awaitState("the list again") { it.status == SessionListStatus.Showing }
        assertEquals(1, store.state.value.pcs.size)
    }

    @Test
    fun losesAndRepeatsNothingInAChatAcrossDropsAndTheBackground() {
        pair()
        val texts = (1..120).map { "message $it" }
        addMessages(texts)
        rig.run("publishSidebar", "sessionId" to JsonPrimitive(OLD_SESSION), "title" to JsonPrimitive("Old"))
        val chat = openChat(OLD_SESSION)
        chat.state.awaitState("the newest page") { textsOf(it) == texts.takeLast(50) }
        chat.loadOlder()
        chat.state.awaitState("the page before") { textsOf(it) == texts.takeLast(100) && !it.isLoadingOlder }

        rig.run("dropConnections")
        addMessages(listOf("while dropped 1", "while dropped 2"))
        chat.state.awaitState("what came while dropped") { textsOf(it).takeLast(2) == listOf("while dropped 1", "while dropped 2") }

        isActive.value = false
        rig.run("waitForPhone", "isConnected" to JsonPrimitive(false))
        addMessages(listOf("while away"))
        isActive.value = true
        chat.state.awaitState("what came while away") { textsOf(it).last() == "while away" }
        rig.run("waitForPhone", "isConnected" to JsonPrimitive(true))

        chat.loadOlder()
        val all = texts + listOf("while dropped 1", "while dropped 2", "while away")
        val state = chat.state.awaitState("the whole chat") { !it.hasOlder && !it.isLoadingOlder }
        assertEquals(all, textsOf(state))
        assertEquals(all.size, state.items.map { it.key }.toSet().size)
    }

    @Test
    fun answersWhatClaudeAsks() {
        pair()
        rig.run("publishSidebar")
        rig.run("writeTools")
        val newSession = NewSessionViewModel(apiOf(selectedPc()))
        newSession.state.awaitState("the options") { it.options == OptionsStatus.Ready }
        newSession.setPrompt("use-tool push")
        newSession.start()
        val started = newSession.state.awaitState("the session") { it.start is StartStatus.Started }.start as StartStatus.Started
        val chat = openChat(started.sessionId)
        val asking = chat.state.awaitState("the permission request") { it.asks.isNotEmpty() && it.session?.needsAnswer == true }
        val permission = asking.asks.single().ask as PhoneAsk.Permission
        assertEquals("git push", permission.fields.first().text)
        chat.allow(permission.askId)
        val allowed = AskStatus.Closed(AskOutcome.Allowed, isByThisPhone = true)
        chat.state.awaitState("the allowed request") { state -> state.asks.any { it.status == allowed } && state.session?.needsAnswer == false }

        chat.sendPrompt("use-tool question")
        val question = chat.state.awaitState("the question") { state -> state.asks.any { it.canAnswer } }.asks.last().ask
        chat.answerQuestions(question.askId, listOf(QuestionAnswer(text = "Green")))
        val answered = AskStatus.Closed(AskOutcome.Answered, isByThisPhone = true)
        chat.state.awaitState("the answered question") { state -> state.asks.any { it.status == answered } }
        assertEquals(listOf("allow", "allow Green"), rig.run("decisions").jsonArray.map { it.jsonPrimitive.content })
    }

    @Test
    fun sendsAFileWithAPrompt() {
        pair()
        rig.run("publishSidebar")
        val newSession = NewSessionViewModel(apiOf(selectedPc()))
        newSession.state.awaitState("the options") { it.options == OptionsStatus.Ready }
        newSession.start()
        val started = newSession.state.awaitState("the session") { it.start is StartStatus.Started }.start as StartStatus.Started
        val chat = openChat(started.sessionId)
        chat.state.awaitState("the empty chat") { it.status == ChatStatus.Empty }

        val content = ByteArray(3_000_000) { (it * 31).toByte() }
        chat.attach(listOf(TestFile("Café & photo #1.png", content)))
        val attached = chat.state.awaitState("the upload") { it.canSend("") }.attachments.single()
        val path = (attached.status as AttachmentStatus.Ready).path
        assertEquals("Café & photo #1.png", File(path).name)
        assertTrue(content.contentEquals(File(path).readBytes()))

        chat.sendPrompt("look at this")
        chat.state.awaitState("the answer") { it.items.size == 2 && it.outgoing.isEmpty() && it.attachments.isEmpty() }
        val prompt = rig.run("submittedPrompts").jsonArray.single().jsonPrimitive.content
        assertTrue(prompt.startsWith("look at this") && prompt.endsWith("`$path`"))
    }

    @Test
    fun usesACodeOnceAndDownloadsTheOfferedApp() {
        val link = pair()
        val again = PairingViewModel(store, "Phone", ::redeem)
        again.scanned(link)
        again.state.awaitState("the used code") { it == PairingState.Failed(PairingProblem.CodeExpired) }

        val api = apiOf(selectedPc())
        assertEquals(null, runBlocking { api.appRelease() })
        rig.run("publishApp", "versionCode" to JsonPrimitive(9), "sizeBytes" to JsonPrimitive(3_000_000))
        val release = runBlocking { api.appRelease() }
        assertNotNull(release)
        val apk = ByteArrayOutputStream()
        runBlocking { api.downloadApp(apk) { } }
        assertEquals(release!!.sha256, hexOf(MessageDigest.getInstance("SHA-256").digest(apk.toByteArray())))
    }

    @Test
    fun showsUsageLimitsAndTheirChanges() {
        rig.run("writeUsage", "usedPercent" to JsonPrimitive(23.5))
        pair()
        val usage = UsageViewModel(apiOf(selectedPc()), connection)
        val state = usage.state.awaitState("the limits") { usedPercentOf(it) == 23.5 }
        assertEquals(listOf(null, UsageGap.NoData, UsageGap.NotInstalled), state.cards.map { it.gap })
        rig.run("writeUsage", "usedPercent" to JsonPrimitive(60))
        usage.state.awaitState("the change") { usedPercentOf(it) == 60.0 }
    }

    @Test
    fun theHostSendsNoticesThatTheAppReads() {
        pair()
        val api = apiOf(selectedPc())
        assertEquals(true, runBlocking { api.setPushToken("a-registration-token-for-tests") })
        runBlocking { api.testNotification() }
        val sent = rig.run("pushes").jsonArray.single().jsonObject.getValue("data").jsonObject.mapValues { it.value.jsonPrimitive.content }
        assertEquals(Notice(NoticeKind.Test, selectedPc().phoneId, null), noticeOf(sent))

        runBlocking { api.setPushToken(null) }
        val refusal = runCatching { runBlocking { api.testNotification() } }.exceptionOrNull() as HostException
        assertEquals(HostErrorCode.CantNotify, (refusal.failure as HostFailure.Refused).code)
    }

    private fun usedPercentOf(state: UsageState) = state.cards.firstOrNull()?.rows?.firstOrNull()?.usedPercent

    private fun pair(): String {
        val link = rig.run("offerPairing").jsonPrimitive.content
        val pairing = PairingViewModel(store, "Test phone", ::redeem)
        pairing.scanned(link)
        pairing.state.awaitState("the pairing") { it is PairingState.Paired }
        return link
    }

    private suspend fun redeem(offer: PairingOffer, phoneName: String) = client.pair(offer.host, offer.secret, phoneName)

    private fun apiOf(pc: PairedPc) = client.apiOf(pc.host, store.tokenOf(pc.id)!!)

    private fun selectedPc() = store.state.value.selected!!

    private fun openChat(sessionId: String) = ChatViewModel(selectedPc().id, sessionId, apiOf(selectedPc()), connection, outbox, askDesk, fileTray)

    private fun addMessages(texts: List<String>) =
        rig.run("addMessages", "sessionId" to JsonPrimitive(OLD_SESSION), "texts" to JsonArray(texts.map(::JsonPrimitive)))

    private fun textsOf(state: ChatState) = state.items.mapNotNull { (it as? ChatItem.FromUser)?.text ?: (it as? ChatItem.FromAi)?.markdown }

    private fun screenAfter(screen: String, output: TerminalOutput) = when (output) {
        is TerminalOutput.Replace -> output.text
        is TerminalOutput.Append -> screen + output.text
    }
}

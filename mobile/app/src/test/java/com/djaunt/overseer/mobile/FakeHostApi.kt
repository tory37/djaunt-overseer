package com.djaunt.overseer.mobile

import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.AnswerRequest
import com.djaunt.overseer.mobile.api.AppRelease
import com.djaunt.overseer.mobile.api.CancelTakeOverRequest
import com.djaunt.overseer.mobile.api.ChatMessage
import com.djaunt.overseer.mobile.api.ChatPage
import com.djaunt.overseer.mobile.api.FolderListing
import com.djaunt.overseer.mobile.api.GroupNameRequest
import com.djaunt.overseer.mobile.api.GroupOrderRequest
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.MoveRequest
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.LiveRequest
import com.djaunt.overseer.mobile.api.LiveSignal
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.api.PhoneSession
import com.djaunt.overseer.mobile.api.PhoneTakeOver
import com.djaunt.overseer.mobile.api.PromptRequest
import com.djaunt.overseer.mobile.api.ScreenInputRequest
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.api.ShownScreen
import com.djaunt.overseer.mobile.api.SignInCodeRequest
import com.djaunt.overseer.mobile.api.SignInLink
import com.djaunt.overseer.mobile.api.StartOptions
import com.djaunt.overseer.mobile.api.StartRequest
import com.djaunt.overseer.mobile.api.SwitchModelRequest
import com.djaunt.overseer.mobile.api.TakeOverCheck
import com.djaunt.overseer.mobile.api.TakeOverRequest
import com.djaunt.overseer.mobile.api.TerminalStallStage
import com.djaunt.overseer.mobile.api.UsageReport
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.receiveAsFlow

class FakeConnection {
    val sent = mutableListOf<LiveRequest>()
    val signals = Channel<LiveSignal>(Channel.UNLIMITED)
    var isOver = false

    fun open(sessions: List<PhoneSession> = emptyList()) {
        signals.trySend(LiveSignal.Opened { request -> !isOver && sent.add(request) })
        receive(LiveEvent.Sessions(sessions))
    }

    fun receive(event: LiveEvent) {
        signals.trySend(LiveSignal.Received(event))
    }

    fun end(failure: HostFailure = HostFailure.Unreachable) {
        signals.close(HostException(failure))
    }
}

/** Answers from lists the test fills. An empty list means no answer. */
class FakeHostApi : HostApi {
    val connections = mutableListOf<FakeConnection>()
    val openConnections get() = connections.count { !it.isOver }
    val pages = mutableMapOf<String?, ArrayDeque<Result<ChatPage>>>()
    val prompts = mutableListOf<PromptRequest>()
    val promptAnswers = ArrayDeque<Result<Unit>>()
    val modelRequests = mutableListOf<SwitchModelRequest>()
    var screen: suspend () -> ShownScreen = { unanswered<ShownScreen>().getOrThrow() }
    var screenReads = 0
    var onScreenInput: suspend (ScreenInputRequest) -> ShownScreen = { unanswered<ShownScreen>().getOrThrow() }
    val screenInputs = mutableListOf<ScreenInputRequest>()
    val stalls = mutableListOf<TerminalStallStage>()
    val answers = mutableListOf<AnswerRequest>()
    val answerResults = ArrayDeque<Result<Unit>>()
    val uploads = mutableListOf<String>()
    /** A null answer keeps the upload going. */
    val uploadAnswers = ArrayDeque<Result<String>?>()
    val starts = mutableListOf<StartRequest>()
    val startAnswers = ArrayDeque<Result<String>>()
    val signInLinks = ArrayDeque<Result<SignInLink>>()
    val signInCodes = mutableListOf<SignInCodeRequest>()
    val signInAnswers = ArrayDeque<Result<Unit>>()
    val actions = mutableListOf<String>()
    val actionAnswers = ArrayDeque<Result<Unit>>()
    val groupRequests = mutableListOf<Any>()
    val takeOvers = mutableListOf<TakeOverRequest>()
    val takeOverChecks = ArrayDeque<Result<TakeOverCheck>>()
    var options: Result<StartOptions> = Result.success(StartOptions(listOf("C:\\Code\\app"), listOf(Ai.Claude, Ai.Gpt), emptyList()))
    val pushTokens = mutableListOf<String?>()
    /** The computer can send notifications unless one of these says otherwise. */
    val pushAnswers = ArrayDeque<Result<Boolean>>()
    val testNotificationAnswers = ArrayDeque<Result<Unit>>()
    var release: Result<AppRelease?> = Result.success(null)
    var apk: Result<ByteArray> = unanswered()
    var releaseChecks = 0
    val usageAnswers = ArrayDeque<Result<UsageReport>>()
    var usageChecks = 0
    val listings = mutableMapOf<String?, ArrayDeque<Result<FolderListing>>>()
    val listedDirs = mutableListOf<String?>()
    /** The bytes of each file the computer has, by path. */
    val files = mutableMapOf<String, Result<ByteArray>>()
    /** When each file last changed, as the computer answers it. A missing one is an older computer that doesn't say. */
    val filesModifiedAtMs = mutableMapOf<String, Long>()
    val downloads = mutableListOf<String>()

    fun addListing(dir: String?, listing: Result<FolderListing>) = listings.getOrPut(dir) { ArrayDeque() }.addLast(listing)

    fun addPage(before: String?, page: ChatPage) = pages.getOrPut(before) { ArrayDeque() }.addLast(Result.success(page))

    fun refusePage(before: String?, code: HostErrorCode) = pages.getOrPut(before) { ArrayDeque() }.addLast(refused(code))

    override suspend fun startOptions() = options.getOrThrow()

    override suspend fun start(request: StartRequest): String {
        starts += request
        return (startAnswers.removeFirstOrNull() ?: unanswered()).getOrThrow()
    }

    override suspend fun startSignIn() = (signInLinks.removeFirstOrNull() ?: unanswered()).getOrThrow()

    override suspend fun finishSignIn(request: SignInCodeRequest) {
        signInCodes += request
        (signInAnswers.removeFirstOrNull() ?: unanswered()).getOrThrow()
    }

    override suspend fun messages(sessionId: String, before: String?) = (pages[before]?.removeFirstOrNull() ?: unanswered()).getOrThrow()

    override suspend fun prompt(sessionId: String, request: PromptRequest) {
        prompts += request
        (promptAnswers.removeFirstOrNull() ?: unanswered()).getOrThrow()
    }

    override suspend fun screen(sessionId: String): ShownScreen {
        screenReads += 1
        return screen()
    }

    override suspend fun sendScreenInput(sessionId: String, request: ScreenInputRequest): ShownScreen {
        screenInputs += request
        return onScreenInput(request)
    }

    override suspend fun reportTerminalStall(stage: TerminalStallStage) {
        stalls += stage
        refused<Unit>(HostErrorCode.NotFound).getOrThrow()
    }

    override suspend fun switchModel(sessionId: String, request: SwitchModelRequest) {
        modelRequests += request
        act("switchModel")
    }

    override suspend fun uploadFile(name: String, open: () -> InputStream, onProgress: (Long) -> Unit): String {
        uploads += name
        onProgress(open().use { it.readBytes().size.toLong() })
        return (uploadAnswers.removeFirst() ?: awaitCancellation()).getOrThrow()
    }

    override suspend fun answer(ask: PhoneAsk, request: AnswerRequest) {
        answers += request
        (answerResults.removeFirstOrNull() ?: unanswered()).getOrThrow()
    }

    override suspend fun stop(sessionId: String) = act("stop")

    override suspend fun suspendSession(sessionId: String) = act("suspend")

    override suspend fun resume(sessionId: String) = act("resume")

    override suspend fun removeSession(sessionId: String) = act("remove")

    override suspend fun createGroup(request: GroupNameRequest): String {
        groupRequests += request
        act("createGroup")
        return "group"
    }

    override suspend fun renameGroup(groupId: String, request: GroupNameRequest) = editGroup("renameGroup", request)

    override suspend fun deleteGroup(groupId: String, requestId: String) = editGroup("deleteGroup", groupId)

    override suspend fun orderGroups(request: GroupOrderRequest) = editGroup("orderGroups", request)

    override suspend fun moveSession(sessionId: String, request: MoveRequest) = editGroup("moveSession", request)

    private fun editGroup(action: String, request: Any) {
        groupRequests += request
        act(action)
    }

    override suspend fun usage(): UsageReport {
        usageChecks += 1
        return (usageAnswers.removeFirstOrNull() ?: unanswered()).getOrThrow()
    }

    override suspend fun checkTakeOver(sessionId: String) = (takeOverChecks.removeFirstOrNull() ?: unanswered()).getOrThrow()

    override suspend fun takeOver(sessionId: String, request: TakeOverRequest) {
        takeOvers += request
        act("takeOver")
    }

    override suspend fun cancelTakeOver(sessionId: String, request: CancelTakeOverRequest) = act("cancelTakeOver")

    override suspend fun setPushToken(token: String?): Boolean {
        pushTokens += token
        return (pushAnswers.removeFirstOrNull() ?: Result.success(true)).getOrThrow()
    }

    override suspend fun testNotification() = (testNotificationAnswers.removeFirstOrNull() ?: unanswered()).getOrThrow()

    override suspend fun appRelease(): AppRelease? {
        releaseChecks += 1
        return release.getOrThrow()
    }

    override suspend fun downloadApp(output: OutputStream, onProgress: (Long) -> Unit) {
        val bytes = apk.getOrThrow()
        output.write(bytes)
        onProgress(bytes.size.toLong())
    }

    override suspend fun listFiles(sessionId: String, dir: String?): FolderListing {
        listedDirs += dir
        return (listings[dir]?.removeFirstOrNull() ?: unanswered()).getOrThrow()
    }

    override suspend fun downloadFile(sessionId: String, path: String, into: File): Long? {
        downloads += path
        into.writeBytes((files[path] ?: unanswered()).getOrThrow())
        return filesModifiedAtMs[path]
    }

    override fun live(): Flow<LiveSignal> = flow {
        val connection = FakeConnection().also { connections += it }
        try {
            emitAll(connection.signals.receiveAsFlow())
        } finally {
            connection.isOver = true
        }
    }

    private fun act(action: String) {
        actions += action
        (actionAnswers.removeFirstOrNull() ?: unanswered()).getOrThrow()
    }
}

fun <T> unanswered(): Result<T> = Result.failure(HostException(HostFailure.Unreachable))

fun <T> refused(code: HostErrorCode): Result<T> = Result.failure(HostException(HostFailure.Refused(code, "The host said no")))

fun userMessage(id: String, text: String = id) = ChatMessage.User(id, atMs = null, text = text)

/** Claude Code records a prompt of several lines like this. */
fun recordedAsPasted(text: String) = "<pasted_content id=\"8de1\">\n$text\n</pasted_content id=\"8de1\">"

fun phoneSession(
    id: String,
    title: String = id,
    group: String? = "Work",
    state: SessionState = SessionState.Idle,
    isHosted: Boolean = true,
    launchId: String? = null,
    needsAnswer: Boolean = false,
    takeOver: PhoneTakeOver? = null,
) = PhoneSession(id, launchId, title, group, status = null, Ai.Claude, "C:\\Code\\app", state, isHosted, needsAnswer, takeOver = takeOver)

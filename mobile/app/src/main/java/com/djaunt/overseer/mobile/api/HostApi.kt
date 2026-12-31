package com.djaunt.overseer.mobile.api

import java.io.File
import java.io.InputStream
import java.io.OutputStream
import kotlinx.coroutines.flow.Flow

/** One computer's API, as this phone. Every call throws [HostException] when it fails. */
interface HostApi {
    suspend fun startOptions(): StartOptions

    suspend fun start(request: StartRequest): String

    /** Starts Claude's own sign-in on the computer, which can take some seconds. */
    suspend fun startSignIn(): SignInLink

    suspend fun finishSignIn(request: SignInCodeRequest)

    suspend fun messages(sessionId: String, before: String? = null): ChatPage

    suspend fun prompt(sessionId: String, request: PromptRequest)

    /** What a hosted session's terminal shows now. */
    suspend fun screen(sessionId: String): ShownScreen

    /** Answers with the screen after the input, which can take some seconds. */
    suspend fun sendScreenInput(sessionId: String, request: ScreenInputRequest): ShownScreen

    /** For the computer's log. */
    suspend fun reportTerminalStall(stage: TerminalStallStage)

    /** Switches this session only, which can take some seconds. */
    suspend fun switchModel(sessionId: String, request: SwitchModelRequest)

    /** Saves a file on the computer and answers with its path there. [open] runs on a background thread. */
    suspend fun uploadFile(name: String, open: () -> InputStream, onProgress: (sentBytes: Long) -> Unit): String

    suspend fun answer(ask: PhoneAsk, request: AnswerRequest)

    suspend fun stop(sessionId: String)

    suspend fun suspendSession(sessionId: String)

    suspend fun resume(sessionId: String)

    /** Ends it, also outside the host, and takes it off the list on the phone and in VS Code. The chat stays saved on the computer. */
    suspend fun removeSession(sessionId: String)

    /** Answers with the new group's id. */
    suspend fun createGroup(request: GroupNameRequest): String

    suspend fun renameGroup(groupId: String, request: GroupNameRequest)

    suspend fun deleteGroup(groupId: String, requestId: String)

    suspend fun orderGroups(request: GroupOrderRequest)

    suspend fun moveSession(sessionId: String, request: MoveRequest)

    /** The computer reads its usage limits again, which can take some seconds. */
    suspend fun usage(): UsageReport

    suspend fun checkTakeOver(sessionId: String): TakeOverCheck

    /** Returns once it runs or waits. The session list shows the rest. */
    suspend fun takeOver(sessionId: String, request: TakeOverRequest)

    suspend fun cancelTakeOver(sessionId: String, request: CancelTakeOverRequest)

    /** Where Google delivers this phone's notifications, or null for none. Answers whether the computer can send any. */
    suspend fun setPushToken(token: String?): Boolean

    suspend fun testNotification()

    suspend fun appRelease(): AppRelease?

    suspend fun downloadApp(output: OutputStream, onProgress: (receivedBytes: Long) -> Unit)

    /** A [dir] of null is the session's own folder. */
    suspend fun listFiles(sessionId: String, dir: String?): FolderListing

    /** Writes the file into [into], which it replaces. Answers when the file was last changed, if the computer says. */
    suspend fun downloadFile(sessionId: String, path: String, into: File): Long?

    /** Opens the live connection while collected. It never completes: it throws [HostException] when the connection ends. */
    fun live(): Flow<LiveSignal>
}

sealed interface LiveSignal {
    /** [send] answers false when the connection is already over. */
    data class Opened(val send: (LiveRequest) -> Boolean) : LiveSignal

    data class Received(val event: LiveEvent) : LiveSignal
}

/** Its text never shows the token, so it can't end up in a log. */
class AccessToken(val value: String) {
    override fun toString() = "AccessToken"
}

package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.CancelTakeOverRequest
import com.djaunt.overseer.mobile.api.ChatMessage
import com.djaunt.overseer.mobile.api.ClaudeModel
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.LiveRequest
import com.djaunt.overseer.mobile.api.PhoneSession
import com.djaunt.overseer.mobile.api.QuestionAnswer
import com.djaunt.overseer.mobile.api.RepeatableRequest
import com.djaunt.overseer.mobile.api.SavedCommand
import com.djaunt.overseer.mobile.api.SwitchModelRequest
import com.djaunt.overseer.mobile.api.TakeOverCheck
import com.djaunt.overseer.mobile.api.TakeOverRequest
import com.djaunt.overseer.mobile.api.TakeOverTime
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.connection.AskDesk
import com.djaunt.overseer.mobile.connection.Attachment
import com.djaunt.overseer.mobile.connection.AttachmentStatus
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.connection.FileTray
import com.djaunt.overseer.mobile.connection.HostConnection
import com.djaunt.overseer.mobile.connection.LiveChannel
import com.djaunt.overseer.mobile.connection.OutgoingPrompt
import com.djaunt.overseer.mobile.connection.PickedFile
import com.djaunt.overseer.mobile.connection.PromptOutbox
import com.djaunt.overseer.mobile.connection.promptWithFiles
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val WATCH_RETRY_DELAY_MS = 2_000L

sealed interface ChatStatus {
    data object Loading : ChatStatus

    data object Empty : ChatStatus

    data object Showing : ChatStatus

    /** The computer no longer lists this session. After `/clear`, the chat goes on in another one. */
    data object SessionGone : ChatStatus

    /** Nothing is loaded yet, and the computer can't be asked. */
    data class Unavailable(val failure: HostFailure) : ChatStatus
}

enum class SessionAction { SwitchModel, Stop, Suspend, Resume, Remove, TakeOver, CancelTakeOver }

/** Whether [ChatState.commands] and [ChatState.claudeModels] are what the computer offers now. */
sealed interface ChoicesStatus {
    data object Loading : ChoicesStatus

    data object Ready : ChoicesStatus

    data class Failed(val failure: HostFailure) : ChoicesStatus
}

/** What the computer says before the user confirms a take over. */
sealed interface TakeOverAdvice {
    data object Checking : TakeOverAdvice

    data class Checked(val check: TakeOverCheck) : TakeOverAdvice

    data class Failed(val failure: HostFailure) : TakeOverAdvice
}

/**
 * [session] is null until the list has it. [connectionFailure] is set while the chat can't be kept up to date.
 * [pendingAction] is on its way to the computer, and [actionFailure] is how the last one failed.
 * [asks] is what Claude waits for in this session, oldest first, and for a moment how each one ended.
 * [attachments] go with the next prompt. [isRemoved] once the user removed the session here, so its screen can close.
 */
data class ChatState(
    val status: ChatStatus = ChatStatus.Loading,
    val session: SessionRow? = null,
    val items: List<ChatItem> = emptyList(),
    val outgoing: List<OutgoingPrompt> = emptyList(),
    val hasOlder: Boolean = false,
    val isLoadingOlder: Boolean = false,
    val didOlderFail: Boolean = false,
    val connectionFailure: HostFailure? = null,
    val pendingAction: SessionAction? = null,
    val actionFailure: HostFailure? = null,
    val commands: List<SavedCommand> = emptyList(),
    val claudeModels: List<ClaudeModel> = emptyList(),
    val choices: ChoicesStatus = ChoicesStatus.Loading,
    val asks: List<AskCard> = emptyList(),
    val takeOverAdvice: TakeOverAdvice = TakeOverAdvice.Checking,
    val attachments: List<Attachment> = emptyList(),
    val isRemoved: Boolean = false,
) {
    /** Files alone are enough for a prompt, but every one must have arrived. */
    fun canSend(text: String) =
        (text.isNotBlank() || attachments.isNotEmpty()) && attachments.all { it.status is AttachmentStatus.Ready }
}

interface ChatScreenModel {
    val state: StateFlow<ChatState>

    fun loadOlder()

    /** Sends [ChatState.attachments] with it. Does nothing while [ChatState.canSend] is false. */
    fun sendPrompt(text: String)

    /** Uploads them at once. */
    fun attach(files: List<PickedFile>)

    fun retryAttachment(attachmentId: String)

    /** Also ends its upload. */
    fun removeAttachment(attachmentId: String)

    fun retryPrompt(promptId: String)

    fun discardPrompt(promptId: String)

    /** Allows this one use. Does nothing while [AskCard.canAllow] is false. */
    fun allow(askId: String)

    /** Claude reads [message], which can be empty. */
    fun deny(askId: String, message: String = "")

    /** One answer for each question, in order. */
    fun answerQuestions(askId: String, answers: List<QuestionAnswer>)

    /** Takes a closed ask off the screen. It leaves by itself after a while. */
    fun dismissAsk(askId: String)

    /** Ends the current turn, like Escape in the terminal. */
    fun stop()

    fun suspendSession()

    fun resume()

    /** Ends the session at once and takes it off the list, here and in VS Code. Its chat stays saved. Ask the user first. */
    fun removeSession()

    /** Loads [ChatState.takeOverAdvice]. Ask again when the session's state changes. */
    fun checkTakeOver()

    /** Ends the session's program on the computer and goes on with the chat in the host. [SessionRow.takeOver] shows how it goes. */
    fun takeOver(time: TakeOverTime)

    /** Ends a wait. Too late once the take over runs. */
    fun cancelTakeOver()

    fun dismissActionFailure()

    /** Loads [ChatState.commands], the user's saved prompts, and [ChatState.claudeModels]. Fill a prompt in with [filledPrompt]. */
    fun loadChoices()

    /** Changes this chat only. Does nothing while [SessionRow.canSwitchModel] is false. */
    fun switchModel(model: ClaudeModel)

    fun retryConnection()
}

private data class ChatProgress(
    val isGone: Boolean = false,
    val isLoadingOlder: Boolean = false,
    val didOlderFail: Boolean = false,
    val pendingAction: SessionAction? = null,
    val actionFailure: HostFailure? = null,
    val commands: List<SavedCommand> = emptyList(),
    val claudeModels: List<ClaudeModel> = emptyList(),
    val choices: ChoicesStatus = ChoicesStatus.Loading,
    val takeOverAdvice: TakeOverAdvice = TakeOverAdvice.Checking,
    val isRemoved: Boolean = false,
)

private enum class WatchEnd { ChatReplaced, SessionGone, Failed }

/** One session's chat on one computer. Only one may be open at a time, because a connection streams one chat. */
class ChatViewModel(
    private val pcId: String,
    private val sessionId: String,
    private val api: HostApi,
    private val connection: HostConnection,
    private val outbox: PromptOutbox,
    private val askDesk: AskDesk,
    private val fileTray: FileTray,
) : ViewModel(), ChatScreenModel {
    private val feed = MutableStateFlow<ChatFeed?>(null)
    private val progress = MutableStateFlow(ChatProgress())
    private val replacements = MutableSharedFlow<WatchEnd>(extraBufferCapacity = 1)
    private var mustLoad = true
    private var takeOverCheck: Job? = null

    private val sessionAndFailure = combine(connection.sessions, connection.status) { sessions, status ->
        sessions?.find { it.hasId(sessionId) } to (status as? ConnectionStatus.Offline)?.failure
    }

    override val state: StateFlow<ChatState> =
        combine(feed, progress, sessionAndFailure, outbox.prompts, askDesk.cards) { feed, progress, (session, failure), prompts, asks ->
            stateOf(feed, progress, session, failure, prompts, asks)
        }.combine(fileTray.attachments) { state, attachments ->
            state.copy(attachments = attachments.filter { it.pcId == pcId && isThisSession(it.sessionId) })
        }.stateIn(viewModelScope, SharingStarted.Eagerly, ChatState())

    init {
        viewModelScope.launch {
            connection.live.collectLatest { channel -> channel?.let { follow(it) } }
        }
    }

    override fun loadOlder() {
        val before = feed.value?.before
        if (before == null || progress.value.isLoadingOlder) {
            return
        }
        progress.update { it.copy(isLoadingOlder = true, didOlderFail = false) }
        viewModelScope.launch {
            val failure = failureOf { loadOlderThan(before) }
            val isChatReplaced = failure.hasCode(HostErrorCode.ChatChanged)
            if (isChatReplaced) {
                mustLoad = true
                replacements.tryEmit(WatchEnd.ChatReplaced)
            }
            progress.update { it.copy(isLoadingOlder = false, didOlderFail = failure != null && !isChatReplaced) }
        }
    }

    override fun sendPrompt(text: String) {
        val current = state.value
        if (current.canSend(text)) {
            val paths = current.attachments.map { (it.status as AttachmentStatus.Ready).path }
            current.attachments.forEach { fileTray.remove(it.id) }
            outbox.send(pcId, sessionId, promptWithFiles(text, paths))
        }
    }

    override fun attach(files: List<PickedFile>) = fileTray.add(pcId, sessionId, files)

    override fun retryAttachment(attachmentId: String) = fileTray.retry(attachmentId)

    override fun removeAttachment(attachmentId: String) = fileTray.remove(attachmentId)

    override fun retryPrompt(promptId: String) = outbox.retry(promptId)

    override fun discardPrompt(promptId: String) = outbox.discard(promptId)

    override fun allow(askId: String) = askDesk.allow(pcId, askId)

    override fun deny(askId: String, message: String) = askDesk.deny(pcId, askId, message)

    override fun answerQuestions(askId: String, answers: List<QuestionAnswer>) = askDesk.answer(pcId, askId, answers)

    override fun dismissAsk(askId: String) = askDesk.dismiss(askId)

    override fun stop() = act(SessionAction.Stop) { api.stop(sessionId) }

    override fun suspendSession() = act(SessionAction.Suspend) { api.suspendSession(sessionId) }

    override fun resume() = act(SessionAction.Resume) { api.resume(sessionId) }

    override fun removeSession() = act(SessionAction.Remove) {
        try {
            api.removeSession(sessionId)
        } catch (error: HostException) {
            // The answer to an earlier try can get lost after the computer removed it.
            val isListed = connection.sessions.value?.any { it.hasId(sessionId) } != false
            if (isListed || !error.failure.hasCode(HostErrorCode.NotFound)) throw error
        }
        progress.update { it.copy(isRemoved = true) }
    }

    override fun checkTakeOver() {
        takeOverCheck?.cancel()
        progress.update { it.copy(takeOverAdvice = TakeOverAdvice.Checking) }
        takeOverCheck = viewModelScope.launch {
            val advice = try {
                TakeOverAdvice.Checked(api.checkTakeOver(sessionId))
            } catch (error: HostException) {
                TakeOverAdvice.Failed(error.failure)
            }
            progress.update { it.copy(takeOverAdvice = advice) }
        }
    }

    override fun takeOver(time: TakeOverTime) {
        val request = RepeatableRequest()
        act(SessionAction.TakeOver) { request.send { api.takeOver(sessionId, TakeOverRequest(it, time)) } }
    }

    override fun cancelTakeOver() {
        val request = RepeatableRequest()
        act(SessionAction.CancelTakeOver) { request.send { api.cancelTakeOver(sessionId, CancelTakeOverRequest(it)) } }
    }

    override fun dismissActionFailure() = progress.update { it.copy(actionFailure = null) }

    override fun loadChoices() {
        progress.update { it.copy(choices = ChoicesStatus.Loading) }
        viewModelScope.launch {
            val failure = failureOf {
                val options = api.startOptions()
                progress.update { it.copy(commands = options.commands, claudeModels = options.claudeModels) }
            }
            progress.update { it.copy(choices = failure?.let(ChoicesStatus::Failed) ?: ChoicesStatus.Ready) }
        }
    }

    override fun switchModel(model: ClaudeModel) {
        if (state.value.session?.canSwitchModel != true) {
            return
        }
        val request = RepeatableRequest()
        act(SessionAction.SwitchModel) { request.send { api.switchModel(sessionId, SwitchModelRequest(it, model.alias)) } }
    }

    override fun retryConnection() = connection.retryNow()

    private fun act(action: SessionAction, request: suspend () -> Unit) {
        if (progress.value.pendingAction != null) {
            return
        }
        progress.update { it.copy(pendingAction = action, actionFailure = null) }
        viewModelScope.launch {
            val failure = failureOf(request)
            progress.update { it.copy(pendingAction = null, actionFailure = failure) }
        }
    }

    private suspend fun follow(channel: LiveChannel) {
        while (true) {
            val loadFailure = if (mustLoad) failureOf(::loadNewest) else null
            val end = when {
                loadFailure == null -> watch(channel)
                loadFailure.hasCode(HostErrorCode.NotFound) -> WatchEnd.SessionGone
                else -> WatchEnd.Failed
            }
            when (end) {
                WatchEnd.ChatReplaced -> mustLoad = true
                WatchEnd.SessionGone -> {
                    progress.update { it.copy(isGone = true) }
                    return
                }
                WatchEnd.Failed -> delay(WATCH_RETRY_DELAY_MS)
            }
        }
    }

    private suspend fun loadNewest() {
        var loaded = ChatFeed(api.messages(sessionId))
        while (loaded.messages.isEmpty() && loaded.hasOlder) {
            loaded = loaded.withOlder(api.messages(sessionId, loaded.before))
        }
        feed.value = loaded
        confirmShown(loaded.messages, areNew = false)
        mustLoad = false
    }

    private suspend fun loadOlderThan(before: String) {
        var page = api.messages(sessionId, before)
        while (page.messages.isEmpty() && page.before != null) {
            page = api.messages(sessionId, page.before)
        }
        feed.update { if (it?.before == before) it.withOlder(page) else it }
        confirmShown(page.messages, areNew = false)
    }

    private suspend fun watch(channel: LiveChannel): WatchEnd {
        val after = feed.value?.after ?: return WatchEnd.ChatReplaced
        progress.update { it.copy(isGone = false) }
        val events = channel.events.onSubscription { channel.send(LiveRequest.WatchChat(sessionId, after)) }
        return merge(events.mapNotNull { endAfter(it) }, replacements).first()
    }

    private fun endAfter(event: LiveEvent): WatchEnd? = when {
        event is LiveEvent.Messages && event.sessionId == sessionId -> {
            feed.update { it?.withNew(event.messages, event.after) }
            confirmShown(event.messages, areNew = true)
            null
        }
        event is LiveEvent.ChatReset && event.sessionId == sessionId -> WatchEnd.ChatReplaced
        event is LiveEvent.Error -> if (event.code == HostErrorCode.NotFound) WatchEnd.SessionGone else WatchEnd.Failed
        else -> null
    }

    private fun isThisSession(id: String) =
        id == sessionId || connection.sessions.value?.find { it.hasId(sessionId) }?.hasId(id) == true

    private fun confirmShown(messages: List<ChatMessage>, areNew: Boolean) {
        val session = connection.sessions.value?.find { it.hasId(sessionId) }
        val ids = setOfNotNull(sessionId, session?.sessionId, session?.launchId)
        outbox.confirmShown(pcId, ids, messages.filterIsInstance<ChatMessage.User>(), areNew)
    }

    private suspend fun failureOf(request: suspend () -> Unit): HostFailure? = try {
        request()
        null
    } catch (error: HostException) {
        error.failure
    }

    private fun stateOf(
        feed: ChatFeed?,
        progress: ChatProgress,
        session: PhoneSession?,
        failure: HostFailure?,
        prompts: List<OutgoingPrompt>,
        asks: List<AskCard>,
    ) = ChatState(
        status = when {
            progress.isGone -> ChatStatus.SessionGone
            feed == null -> failure?.let { ChatStatus.Unavailable(it) } ?: ChatStatus.Loading
            feed.messages.isEmpty() -> ChatStatus.Empty
            else -> ChatStatus.Showing
        },
        session = session?.let(::sessionRowOf),
        items = chatItemsOf(feed?.messages.orEmpty()),
        outgoing = prompts.filter { it.pcId == pcId && (it.sessionId == sessionId || session?.hasId(it.sessionId) == true) },
        hasOlder = feed?.hasOlder == true,
        isLoadingOlder = progress.isLoadingOlder,
        didOlderFail = progress.didOlderFail,
        connectionFailure = failure,
        pendingAction = progress.pendingAction,
        actionFailure = progress.actionFailure,
        commands = progress.commands,
        claudeModels = progress.claudeModels,
        choices = progress.choices,
        takeOverAdvice = progress.takeOverAdvice,
        isRemoved = progress.isRemoved,
        asks = asks.filter { (ask) -> ask.sessionId == sessionId || session?.hasId(ask.sessionId) == true },
    )
}

private fun HostFailure?.hasCode(code: HostErrorCode) = this is HostFailure.Refused && this.code == code

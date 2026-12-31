package com.djaunt.overseer.mobile.screens

import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.ScreenInputRequest
import com.djaunt.overseer.mobile.api.ScreenKey
import com.djaunt.overseer.mobile.api.ShownScreen
import com.djaunt.overseer.mobile.api.newRequestId
import com.djaunt.overseer.mobile.api.orHostTooOld
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.connection.HostConnection
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val READ_AGAIN_AFTER_MS = 1_500L
private const val UNREAD_FOR_MS = 500L
private val MOVING_KEYS = setOf(ScreenKey.Up, ScreenKey.Down, ScreenKey.Left, ScreenKey.Right, ScreenKey.Tab)

sealed interface ScreenContent {
    data object Loading : ScreenContent

    /** The visible screen with its layout, to be shown as plain text. It is as secret as chat text. */
    data class Showing(val text: String) : ScreenContent {
        override fun toString() = "Showing"
    }

    /** [HostFailure.HostTooOld]: the computer can't send screens yet, but its terminal still opens. */
    data class Failed(val failure: HostFailure) : ScreenContent
}

sealed interface ScreenNotice {
    /** The screen was another one by the time the input arrived, so nothing was typed. */
    data object ScreenChanged : ScreenNotice

    /** After [HostFailure.Unreachable] it may have been typed all the same. */
    data class InputFailed(val failure: HostFailure) : ScreenNotice
}

/** [notice] is about the last input, and stays until the next one. */
data class SessionScreenState(
    val content: ScreenContent = ScreenContent.Loading,
    val isSending: Boolean = false,
    val notice: ScreenNotice? = null,
) {
    val canType: Boolean
        get() = content is ScreenContent.Showing && !isSending
}

/** What a hosted session's terminal shows, as text, and keys to answer it. It needs no web view. */
interface SessionScreenModel {
    val state: StateFlow<SessionScreenState>

    /** Keeps the screen up to date until [hide]. */
    fun show()

    fun hide()

    /** False when it went nowhere: an input is never kept for later or sent twice. */
    fun press(key: ScreenKey): Boolean

    /** Types one line without Enter. False when it went nowhere. */
    fun type(text: String): Boolean

    fun refresh()
}

class SessionScreenViewModel(
    private val sessionId: String,
    private val api: HostApi,
    private val connection: HostConnection,
    private val nowMs: () -> Long = SystemClock::elapsedRealtime,
) : ViewModel(), SessionScreenModel {
    private val _state = MutableStateFlow(SessionScreenState())
    override val state: StateFlow<SessionScreenState> = _state

    private var shownScreen: ShownScreen? = null
    private var changedByItselfAtMs: Long? = null
    private var changedByAnswerAtMs: Long? = null
    private var isWanted = false
    private var reading: Job? = null

    init {
        viewModelScope.launch {
            connection.status.collect { status ->
                if (status is ConnectionStatus.Offline && _state.value.content !is ScreenContent.Showing) {
                    _state.update { it.copy(content = ScreenContent.Failed(status.failure)) }
                }
                keepReading()
            }
        }
    }

    override fun show() {
        isWanted = true
        keepReading()
    }

    override fun hide() {
        isWanted = false
        reading?.cancel()
    }

    override fun press(key: ScreenKey) = send(canAnswer = key !in MOVING_KEYS) { ScreenInputRequest(newRequestId(), it, key = key) }

    override fun type(text: String) =
        text.isNotEmpty() && send(canAnswer = true) { ScreenInputRequest(newRequestId(), it, text = text) }

    override fun refresh() {
        val isOnline = connection.status.value == ConnectionStatus.Online
        _state.update {
            it.copy(content = if (isOnline && it.content is ScreenContent.Failed) ScreenContent.Loading else it.content, notice = null)
        }
        if (isOnline) keepReading() else connection.retryNow()
    }

    private fun send(canAnswer: Boolean, inputFor: (screenId: String) -> ScreenInputRequest): Boolean {
        val answeredScreen = shownScreen
        if (answeredScreen == null || !_state.value.canType) {
            return false
        }
        val status = connection.status.value
        if (status is ConnectionStatus.Offline) {
            _state.update { it.copy(notice = ScreenNotice.InputFailed(status.failure)) }
            return false
        }
        if (isJustNow(changedByItselfAtMs) || canAnswer && isJustNow(changedByAnswerAtMs)) {
            _state.update { it.copy(notice = ScreenNotice.ScreenChanged) }
            return false
        }
        // A read that is still on its way could otherwise put the earlier screen back.
        reading?.cancel()
        _state.update { it.copy(isSending = true, notice = null) }
        viewModelScope.launch {
            val notice = noticeAfter(inputFor(answeredScreen.screenId), canAnswer)
            if (notice == ScreenNotice.ScreenChanged) {
                read()
            }
            _state.update { it.copy(isSending = false, notice = notice) }
            keepReading(firstDelayMs = if (notice is ScreenNotice.InputFailed) 0 else READ_AGAIN_AFTER_MS)
        }
        return true
    }

    /** The user can't have read a screen this new, so the tap was meant for the one before. */
    private fun isJustNow(changedAtMs: Long?) = changedAtMs != null && nowMs() - changedAtMs < UNREAD_FOR_MS

    private suspend fun noticeAfter(input: ScreenInputRequest, canAnswer: Boolean): ScreenNotice? = try {
        val screen = api.sendScreenInput(sessionId, input)
        changedByAnswerAtMs = if (canAnswer && screen.screenId != input.screenId) nowMs() else null
        showScreen(screen)
        null
    } catch (error: HostException) {
        val hasChanged = (error.failure as? HostFailure.Refused)?.code == HostErrorCode.ScreenChanged
        if (hasChanged) ScreenNotice.ScreenChanged else ScreenNotice.InputFailed(error.failure)
    }

    private fun keepReading(firstDelayMs: Long = 0) {
        reading?.cancel()
        if (!isWanted || _state.value.isSending || connection.status.value != ConnectionStatus.Online) {
            return
        }
        reading = viewModelScope.launch {
            delay(firstDelayMs)
            while (read() != HostFailure.HostTooOld) {
                delay(READ_AGAIN_AFTER_MS)
            }
        }
    }

    private suspend fun read(): HostFailure? = try {
        val screen = api.screen(sessionId)
        if (shownScreen != null && shownScreen?.screenId != screen.screenId) {
            changedByItselfAtMs = nowMs()
        }
        showScreen(screen)
        null
    } catch (error: HostException) {
        readFailureOf(error.failure).also { failure -> _state.update { it.copy(content = ScreenContent.Failed(failure)) } }
    }

    // A session that has ended is not found either, but a computer that sent its screen before is new enough.
    private fun readFailureOf(failure: HostFailure): HostFailure {
        val isListed = connection.sessions.value?.any { it.hasId(sessionId) } == true
        return if (shownScreen == null && isListed) failure.orHostTooOld else failure
    }

    private fun showScreen(screen: ShownScreen) {
        shownScreen = screen
        _state.update { it.copy(content = ScreenContent.Showing(screen.text)) }
    }
}

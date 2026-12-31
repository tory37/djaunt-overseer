package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.LiveRequest
import com.djaunt.overseer.mobile.api.LiveSignal
import com.djaunt.overseer.mobile.api.TerminalStallStage
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.connection.HostConnection
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

private const val RECONNECT_DELAY_MS = 1_000L
// The host takes messages of up to 256 KB, and escaping can make a character 6 bytes long.
private const val MAX_INPUT_CHARS = 32_000
private val SIZE_LIMITS = 1..1000

data class TerminalSize(val cols: Int, val rows: Int)

sealed interface TerminalStatus {
    data object Connecting : TerminalStatus

    data object Attached : TerminalStatus

    /** The program ended. [TerminalScreenModel.attach] looks again. */
    data class Ended(val exitCode: Int) : TerminalStatus

    data class Unavailable(val failure: HostFailure) : TerminalStatus
}

sealed interface TerminalOutput {
    /** Clear the terminal, then write this. */
    data class Replace(val text: String) : TerminalOutput

    data class Append(val text: String) : TerminalOutput
}

/** The raw text only: drawing escape sequences is the job of the terminal view that collects [output]. */
interface TerminalScreenModel {
    val status: StateFlow<TerminalStatus>

    /** For one collector. Nothing comes before [attach]. */
    val output: Flow<TerminalOutput>

    /** Shows the session in a terminal of this size. Call it again for a new terminal view: the whole screen comes again. */
    fun attach(cols: Int, rows: Int)

    fun resize(cols: Int, rows: Int)

    /** Types text as it is. False when it went nowhere: keys are never kept for later. */
    fun type(text: String): Boolean

    fun press(key: TerminalKey): Boolean = type(key.sequence)

    /** Call it when the terminal view goes away. The session runs on. */
    fun detach()

    /** Tells the computer's log how far a terminal view came that got stuck. */
    fun reportStall(stage: TerminalStallStage)
}

/** Uses a connection of its own, so a busy terminal never holds up the chat. */
class TerminalViewModel(
    private val sessionId: String,
    private val api: HostApi,
    connection: HostConnection,
    private val reconnectDelayMs: Long = RECONNECT_DELAY_MS,
) : ViewModel(), TerminalScreenModel {
    private val unread = Channel<TerminalOutput>(Channel.UNLIMITED)
    private val isWanted = MutableStateFlow(false)
    private val ownStatus = MutableStateFlow<TerminalStatus>(TerminalStatus.Connecting)
    private var size = TerminalSize(80, 24)
    private var send: ((LiveRequest) -> Boolean)? = null

    override val output: Flow<TerminalOutput> = unread.receiveAsFlow()

    override val status: StateFlow<TerminalStatus> = combine(ownStatus, connection.status) { status, connectionStatus ->
        if (connectionStatus is ConnectionStatus.Offline) TerminalStatus.Unavailable(connectionStatus.failure) else status
    }.stateIn(viewModelScope, SharingStarted.Eagerly, TerminalStatus.Connecting)

    init {
        viewModelScope.launch {
            combine(isWanted, connection.status) { isWanted, connectionStatus -> isWanted && connectionStatus == ConnectionStatus.Online }
                .distinctUntilChanged()
                .collectLatest { canShow -> if (canShow) keepAttached() }
        }
    }

    override fun attach(cols: Int, rows: Int) {
        size = limited(cols, rows)
        while (unread.tryReceive().isSuccess) {
            continue
        }
        isWanted.value = true
        send?.invoke(LiveRequest.Attach(sessionId, size.cols, size.rows))
    }

    override fun resize(cols: Int, rows: Int) {
        val newSize = limited(cols, rows)
        if (newSize != size) {
            size = newSize
            send?.invoke(LiveRequest.Resize(newSize.cols, newSize.rows))
        }
    }

    override fun type(text: String): Boolean {
        val openSend = send.takeIf { ownStatus.value == TerminalStatus.Attached } ?: return false
        return inputPartsOf(text).all { openSend(LiveRequest.Input(it)) }
    }

    override fun detach() {
        isWanted.value = false
    }

    override fun reportStall(stage: TerminalStallStage) {
        viewModelScope.launch {
            try {
                api.reportTerminalStall(stage)
            } catch (_: HostException) {
                // An older computer doesn't know this request, and nothing depends on it.
            }
        }
    }

    private suspend fun keepAttached() {
        while (true) {
            ownStatus.value = TerminalStatus.Connecting
            try {
                api.live().collect { signal ->
                    when (signal) {
                        is LiveSignal.Opened -> {
                            send = signal.send
                            signal.send(LiveRequest.Attach(sessionId, size.cols, size.rows))
                        }
                        is LiveSignal.Received -> show(signal.event)
                    }
                }
            } catch (_: HostException) {
                // The shared connection reports why the computer can't be reached.
            } finally {
                send = null
                ownStatus.value = TerminalStatus.Connecting
            }
            delay(reconnectDelayMs)
        }
    }

    private fun show(event: LiveEvent) {
        when (event) {
            is LiveEvent.Attached -> ownStatus.value = TerminalStatus.Attached
            is LiveEvent.Screen -> unread.trySend(TerminalOutput.Replace(event.data))
            is LiveEvent.Output -> unread.trySend(TerminalOutput.Append(event.data))
            is LiveEvent.Exit -> ownStatus.value = TerminalStatus.Ended(event.exitCode)
            is LiveEvent.Error -> ownStatus.value = TerminalStatus.Unavailable(HostFailure.Refused(event.code, event.message))
            else -> Unit
        }
    }

    private fun limited(cols: Int, rows: Int) = TerminalSize(cols.coerceIn(SIZE_LIMITS), rows.coerceIn(SIZE_LIMITS))
}

private fun inputPartsOf(text: String): List<String> {
    val parts = mutableListOf<String>()
    var start = 0
    while (start < text.length) {
        var end = minOf(start + MAX_INPUT_CHARS, text.length)
        if (end < text.length && text[end - 1].isHighSurrogate()) {
            end -= 1
        }
        parts += text.substring(start, end)
        start = end
    }
    return parts
}

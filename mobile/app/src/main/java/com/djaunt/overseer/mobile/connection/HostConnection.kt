package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.AskOutcome
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.LiveEvent
import com.djaunt.overseer.mobile.api.LiveRequest
import com.djaunt.overseer.mobile.api.LiveSignal
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.api.PhoneSession
import com.djaunt.overseer.mobile.api.UsageReport
import com.djaunt.overseer.mobile.pairing.PairedPc
import com.djaunt.overseer.mobile.pairing.PairedPcStore
import kotlin.math.min
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val CLOSED_ASKS_BUFFERED = 32

sealed interface ConnectionStatus {
    data object NoPc : ConnectionStatus

    /** The first try since the computer was selected or the app came back. */
    data object Connecting : ConnectionStatus

    data object Online : ConnectionStatus

    /** It tries again by itself, except after [HostFailure.Revoked] and the two "too old" failures. */
    data class Offline(val failure: HostFailure, val isRetrying: Boolean = false) : ConnectionStatus
}

/** One open live connection. A listener subscribes to [events] before it sends what makes them come. */
class LiveChannel(val send: (LiveRequest) -> Boolean, val events: SharedFlow<LiveEvent>)

/** [receivedAtMs] is the phone's clock, and [UsageReport.readAtMs] the computer's at about the same moment. */
data class ReceivedUsage(val report: UsageReport, val receivedAtMs: Long)

data class ClosedAsk(val ask: PhoneAsk, val outcome: AskOutcome)

data class ReconnectDelays(val firstMs: Long = 1_000, val longestMs: Long = 30_000) {
    fun afterFailures(count: Int): Long {
        val delayMs = min(longestMs, firstMs shl min(count, 10))
        return delayMs * 3 / 4 + Random.nextLong(delayMs / 2 + 1)
    }
}

/**
 * The live connection to the selected computer. It runs only while [isActive]: in the foreground and unlocked. The phone's
 * screens share it, and everything they show about being connected comes from [status].
 */
class HostConnection(
    private val store: PairedPcStore,
    private val apiOf: (PairedPc) -> HostApi?,
    private val isActive: Flow<Boolean>,
    private val isTailscaleOn: Flow<Boolean>,
    private val onRevoked: suspend () -> Unit,
    scope: CoroutineScope,
    private val delays: ReconnectDelays = ReconnectDelays(),
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val retries = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    private val _status = MutableStateFlow(firstStatusOf(store.state.value.selected))
    private val _sessions = MutableStateFlow<List<PhoneSession>?>(null)
    private val _groups = MutableStateFlow<List<PhoneGroup>?>(null)
    private val _asks = MutableStateFlow<List<PhoneAsk>>(emptyList())
    private val _usage = MutableStateFlow<ReceivedUsage?>(null)
    private val _closedAsks = MutableSharedFlow<ClosedAsk>(extraBufferCapacity = CLOSED_ASKS_BUFFERED)
    private val _lastOnlineAtMs = MutableStateFlow<Long?>(null)
    private val _live = MutableStateFlow<LiveChannel?>(null)
    private var followedPcId: String? = null

    val status: StateFlow<ConnectionStatus> = _status

    /** The selected computer's last known list, kept while it is offline. Null until the first one arrives. */
    val sessions: StateFlow<List<PhoneSession>?> = _sessions

    /** The sidebar's groups in its order, also the empty ones. Null while the computer doesn't know them, and then they can't be edited. */
    val groups: StateFlow<List<PhoneGroup>?> = _groups

    /** What the computer's Claude sessions wait for. Kept while it is offline, like [sessions]. */
    val asks: StateFlow<List<PhoneAsk>> = _asks
    val closedAsks: SharedFlow<ClosedAsk> = _closedAsks

    /** The selected computer's last usage limits, kept while it is offline. Null until some arrive. */
    val usage: StateFlow<ReceivedUsage?> = _usage
    val lastOnlineAtMs: StateFlow<Long?> = _lastOnlineAtMs
    val live: StateFlow<LiveChannel?> = _live

    init {
        scope.launch {
            val selectedPc = store.state
            combine(selectedPc, isActive) { pcs, isActive -> pcs.selected to isActive }
                .distinctUntilChanged { (pc, wasActive), (nextPc, isActive) -> isSameTarget(pc, nextPc) && wasActive == isActive }
                .collectLatest { (pc, isActive) -> serve(pc, isActive) }
        }
    }

    fun retryNow() {
        retries.tryEmit(Unit)
    }

    private fun isSameTarget(pc: PairedPc?, other: PairedPc?) =
        pc?.id == other?.id && pc?.phoneId == other?.phoneId && pc?.host == other?.host && pc?.needsPairing == other?.needsPairing

    private suspend fun serve(pc: PairedPc?, isActive: Boolean) {
        if (pc?.id != followedPcId) {
            followedPcId = pc?.id
            _sessions.value = null
            _groups.value = null
            _asks.value = emptyList()
            _usage.value = null
            _lastOnlineAtMs.value = null
        }
        _status.value = firstStatusOf(pc)
        if (pc == null || pc.needsPairing || !isActive) {
            return
        }
        var failuresInARow = 0
        var api = apiOf(pc)
        while (api == null) {
            if (store.forgetLostToken(pc.id)) {
                return
            }
            _status.value = ConnectionStatus.Offline(HostFailure.Unreachable)
            waitToRetry(HostFailure.Unreachable, failuresInARow)
            failuresInARow += 1
            api = apiOf(pc)
        }
        keepConnected(pc, api)
    }

    private suspend fun keepConnected(pc: PairedPc, api: HostApi) {
        var failuresInARow = 0
        while (true) {
            val failure = followOnce(api) { failuresInARow = 0 }
            if (failure == HostFailure.Revoked) {
                forgetRevoked(pc)
                return
            }
            _status.value = ConnectionStatus.Offline(failure)
            waitToRetry(failure, failuresInARow)
            failuresInARow += 1
            _status.value = ConnectionStatus.Offline(failure, isRetrying = true)
        }
    }

    // A computer that removed its last phone closes its port, so a later start may never hear again that this one was removed.
    private suspend fun forgetRevoked(pc: PairedPc) = withContext(NonCancellable) {
        runCatching { onRevoked() }
        store.forgetToken(pc.id)
    }

    private suspend fun followOnce(api: HostApi, onFirstList: () -> Unit): HostFailure {
        val events = MutableSharedFlow<LiveEvent>()
        try {
            api.live().collect { signal ->
                when (signal) {
                    is LiveSignal.Opened -> _live.value = LiveChannel(signal.send, events)
                    is LiveSignal.Received -> {
                        if (signal.event is LiveEvent.Sessions) {
                            onFirstList()
                            _groups.value = signal.event.groups
                            _sessions.value = signal.event.sessions
                            _status.value = ConnectionStatus.Online
                        }
                        if (signal.event is LiveEvent.Usage) {
                            _usage.value = ReceivedUsage(signal.event.usage, nowMs())
                        }
                        followAsks(signal.event)
                        events.emit(signal.event)
                    }
                }
            }
            return HostFailure.Unreachable
        } catch (error: HostException) {
            return error.failure
        } finally {
            _live.value = null
            if (_status.value == ConnectionStatus.Online) {
                _lastOnlineAtMs.value = nowMs()
            }
        }
    }

    private fun followAsks(event: LiveEvent) {
        if (event is LiveEvent.Asks) {
            _asks.value = event.asks
        } else if (event is LiveEvent.AskClosed) {
            _asks.value.find { it.askId == event.askId }?.let { _closedAsks.tryEmit(ClosedAsk(it, event.outcome)) }
        }
    }

    private suspend fun waitToRetry(failure: HostFailure, failuresInARow: Int) {
        when (failure) {
            HostFailure.TailscaleOff -> merge(retries, isTailscaleOn.filter { it }).first()
            HostFailure.AppTooOld, HostFailure.HostTooOld, HostFailure.Revoked -> retries.first()
            else -> withTimeoutOrNull(delays.afterFailures(failuresInARow)) {
                merge(retries, isTailscaleOn.drop(1).filter { it }).first()
            }
        }
    }
}

private fun firstStatusOf(pc: PairedPc?): ConnectionStatus = when {
    pc == null -> ConnectionStatus.NoPc
    pc.needsPairing -> ConnectionStatus.Offline(HostFailure.Revoked)
    else -> ConnectionStatus.Connecting
}

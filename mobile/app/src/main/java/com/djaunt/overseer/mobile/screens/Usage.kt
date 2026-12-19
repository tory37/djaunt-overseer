package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.AiUsage
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.UsageGap
import com.djaunt.overseer.mobile.api.UsageWindow
import com.djaunt.overseer.mobile.api.UsageWindowKind
import com.djaunt.overseer.mobile.connection.HostConnection
import com.djaunt.overseer.mobile.connection.ReceivedUsage
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val MINUTE_MS = 60_000L
private const val AGE_UPDATE_MS = 30_000L
private const val KEEP_WHILE_UNSEEN_MS = 5_000L

sealed interface UsageStatus {
    data object Loading : UsageStatus

    data object Showing : UsageStatus

    /** Nothing to show yet. [HostFailure.HostTooOld] means that Overseer on the computer doesn't know usage limits. */
    data class Unavailable(val failure: HostFailure) : UsageStatus
}

/**
 * One limit, in the phone's own time. [usedPercent] is null when the window has reset since it was measured: say so, and
 * never show it as 0%. [group] names the models that share the limit, for an AI with more than one set.
 */
data class UsageRow(
    val kind: UsageWindowKind,
    val windowMinutes: Int,
    val group: String?,
    val usedPercent: Double?,
    val resetsAtMs: Long?,
    val measuredAtMs: Long,
    val ageMs: Long,
)

/** [gap] says why there are no [rows], and is null when there are some. */
data class UsageCard(val ai: Ai, val rows: List<UsageRow> = emptyList(), val gap: UsageGap? = null)

/** With [refreshFailure] the cards are the last ones that arrived. */
data class UsageState(
    val status: UsageStatus = UsageStatus.Loading,
    val cards: List<UsageCard> = emptyList(),
    val isRefreshing: Boolean = false,
    val refreshFailure: HostFailure? = null,
)

interface UsageScreenModel {
    val state: StateFlow<UsageState>

    fun refresh()

    fun dismissRefreshFailure()
}

private data class Refresh(val isRunning: Boolean = false, val failure: HostFailure? = null, val answer: ReceivedUsage? = null)

/** Refreshes once when it starts. After that the computer sends every change while the phone is connected. */
class UsageViewModel(
    private val api: HostApi,
    connection: HostConnection,
    private val nowMs: () -> Long = System::currentTimeMillis,
) : ViewModel(), UsageScreenModel {
    private val refresh = MutableStateFlow(Refresh())
    private val ticks = flow {
        while (true) {
            emit(Unit)
            delay(AGE_UPDATE_MS)
        }
    }

    override val state: StateFlow<UsageState> = combine(connection.usage, refresh, ticks) { pushed, refresh, _ -> stateOf(pushed, refresh) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(KEEP_WHILE_UNSEEN_MS), UsageState())

    init {
        refresh()
    }

    override fun refresh() {
        if (refresh.value.isRunning) {
            return
        }
        refresh.update { it.copy(isRunning = true, failure = null) }
        viewModelScope.launch {
            try {
                val report = api.usage()
                refresh.value = Refresh(answer = ReceivedUsage(report, nowMs()))
            } catch (error: HostException) {
                refresh.update { it.copy(isRunning = false, failure = usageFailureOf(error.failure)) }
            }
        }
    }

    override fun dismissRefreshFailure() = refresh.update { it.copy(failure = null) }

    private fun stateOf(pushed: ReceivedUsage?, refresh: Refresh): UsageState {
        val newest = listOfNotNull(pushed, refresh.answer).maxByOrNull { it.receivedAtMs }
        val status = when {
            newest != null -> UsageStatus.Showing
            refresh.failure != null -> UsageStatus.Unavailable(refresh.failure)
            else -> UsageStatus.Loading
        }
        return UsageState(status, newest?.let { usageCardsOf(it, nowMs()) }.orEmpty(), refresh.isRunning, refresh.failure)
    }
}

private fun usageFailureOf(failure: HostFailure) =
    if (failure is HostFailure.Refused && failure.code == HostErrorCode.NotFound) HostFailure.HostTooOld else failure

/** Moves the computer's times to the phone's clock, and takes the number off a window that has reset since it arrived. */
fun usageCardsOf(usage: ReceivedUsage, nowMs: Long): List<UsageCard> {
    val clockDifferenceMs = usage.receivedAtMs - usage.report.readAtMs
    return usage.report.ais.filter { it.ai != Ai.Unknown }.map { ai -> cardOf(ai, clockDifferenceMs, nowMs) }
}

private fun cardOf(usage: AiUsage, clockDifferenceMs: Long, nowMs: Long): UsageCard {
    val rows = usage.windows.map { rowOf(it, clockDifferenceMs, nowMs) }
    return UsageCard(usage.ai, rows, if (rows.isEmpty()) usage.unavailable ?: UsageGap.Unknown else null)
}

private fun rowOf(window: UsageWindow, clockDifferenceMs: Long, nowMs: Long): UsageRow {
    val measuredAtMs = window.measuredAtMs + clockDifferenceMs
    val resetsAtMs = window.resetsAtMs?.plus(clockDifferenceMs)
    val hasReset = nowMs >= (resetsAtMs ?: (measuredAtMs + window.windowMinutes * MINUTE_MS))
    return UsageRow(
        kind = window.kind,
        windowMinutes = window.windowMinutes,
        group = window.group,
        usedPercent = window.usedPercent.takeUnless { hasReset },
        resetsAtMs = resetsAtMs.takeUnless { hasReset },
        measuredAtMs = measuredAtMs,
        ageMs = (nowMs - measuredAtMs).coerceAtLeast(0),
    )
}

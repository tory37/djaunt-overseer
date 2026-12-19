package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PhoneSession
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.connection.HostConnection
import com.djaunt.overseer.mobile.pairing.PairedPcStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update

sealed interface SessionListStatus {
    data object NoPc : SessionListStatus

    data object Loading : SessionListStatus

    data object Empty : SessionListStatus

    data object Showing : SessionListStatus

    /** [SessionListState.groups] still holds the last known list, if there is one. */
    data class Unavailable(val failure: HostFailure, val isRetrying: Boolean) : SessionListStatus
}

/** [matches] answers [query], and is every session while the query is blank. */
data class SessionListState(
    val status: SessionListStatus,
    val pcName: String? = null,
    val groups: List<SessionGroup> = emptyList(),
    val query: String = "",
    val matches: List<SessionRow> = emptyList(),
    val isAnyWorking: Boolean = false,
    val lastOnlineAtMs: Long? = null,
)

interface SessionListScreenModel {
    val state: StateFlow<SessionListState>

    fun retry()

    fun toggleGroup(kind: SessionGroupKind)

    fun search(query: String)
}

private data class ListView(val collapsed: Set<SessionGroupKind> = emptySet(), val query: String = "")

class SessionListViewModel(store: PairedPcStore, private val connection: HostConnection) : ViewModel(), SessionListScreenModel {
    private val view = MutableStateFlow(ListView())

    override val state: StateFlow<SessionListState> = combine(
        store.state,
        connection.status,
        connection.sessions,
        connection.lastOnlineAtMs,
        view,
    ) { paired, status, sessions, lastOnlineAtMs, view -> stateOf(paired.selected?.name, status, sessions, lastOnlineAtMs, view) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, SessionListState(listStatusOf(connection.status.value, connection.sessions.value)))

    override fun retry() = connection.retryNow()

    override fun toggleGroup(kind: SessionGroupKind) = view.update {
        it.copy(collapsed = if (kind in it.collapsed) it.collapsed - kind else it.collapsed + kind)
    }

    override fun search(query: String) = view.update { it.copy(query = query) }

    private fun stateOf(pcName: String?, status: ConnectionStatus, sessions: List<PhoneSession>?, lastOnlineAtMs: Long?, view: ListView) =
        SessionListState(
            status = listStatusOf(status, sessions),
            pcName = pcName,
            groups = sessionGroupsOf(sessions.orEmpty(), view.collapsed),
            query = view.query,
            matches = sessionsMatching(sessions.orEmpty(), view.query),
            isAnyWorking = sessions.orEmpty().any { it.state == SessionState.Working },
            lastOnlineAtMs = lastOnlineAtMs,
        )
}

private fun listStatusOf(status: ConnectionStatus, sessions: List<PhoneSession>?): SessionListStatus = when {
    status == ConnectionStatus.NoPc -> SessionListStatus.NoPc
    status is ConnectionStatus.Offline -> SessionListStatus.Unavailable(status.failure, status.isRetrying)
    sessions == null -> SessionListStatus.Loading
    sessions.isEmpty() -> SessionListStatus.Empty
    else -> SessionListStatus.Showing
}

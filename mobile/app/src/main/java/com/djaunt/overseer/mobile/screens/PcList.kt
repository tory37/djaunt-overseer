package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.connection.HostConnection
import com.djaunt.overseer.mobile.pairing.PairedPcStore
import com.djaunt.overseer.mobile.pairing.PairedPcs
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

/** [connection] is null for a computer that isn't selected, because the app only talks to the selected one. */
data class PcRow(
    val id: String,
    val name: String,
    val computerName: String,
    val address: String,
    val isSelected: Boolean,
    val needsPairing: Boolean,
    val connection: ConnectionStatus?,
)

data class PcListState(val pcs: List<PcRow> = emptyList()) {
    val selected: PcRow?
        get() = pcs.find { it.isSelected }
}

interface PcListScreenModel {
    val state: StateFlow<PcListState>

    fun select(pcId: String)

    /** A blank name brings back the computer's own. The name stays on this phone. */
    fun rename(pcId: String, name: String)

    /** Forgets the computer here. It still lists this phone until it is revoked there. */
    fun unpair(pcId: String)
}

class PcListViewModel(
    private val store: PairedPcStore,
    connection: HostConnection,
    private val onUnpair: (pcId: String) -> Unit,
) : ViewModel(), PcListScreenModel {
    override val state: StateFlow<PcListState> = combine(store.state, connection.status, ::pcListStateOf)
        .stateIn(viewModelScope, SharingStarted.Eagerly, pcListStateOf(store.state.value, connection.status.value))

    override fun select(pcId: String) = store.select(pcId)

    override fun rename(pcId: String, name: String) = store.rename(pcId, name)

    override fun unpair(pcId: String) = onUnpair(pcId)
}

private fun pcListStateOf(paired: PairedPcs, status: ConnectionStatus) = PcListState(
    paired.pcs.map { pc ->
        val isSelected = pc.id == paired.selectedId
        val address = pc.host.name ?: pc.host.address.orEmpty()
        PcRow(pc.id, pc.name, pc.computerName, address, isSelected, pc.needsPairing, status.takeIf { isSelected })
    },
)

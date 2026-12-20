package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PairAnswer
import com.djaunt.overseer.mobile.pairing.PairedPcStore
import com.djaunt.overseer.mobile.pairing.PairingInput
import com.djaunt.overseer.mobile.pairing.PairingOffer
import com.djaunt.overseer.mobile.pairing.PairingProblem
import com.djaunt.overseer.mobile.pairing.parseManualPairing
import com.djaunt.overseer.mobile.pairing.parsePairingLink
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

sealed interface PairingState {
    data object Waiting : PairingState

    data object Pairing : PairingState

    /** The computer is saved and selected. */
    data class Paired(val pcId: String, val pcName: String) : PairingState

    data class Failed(val problem: PairingProblem) : PairingState
}

interface PairingScreenModel {
    val state: StateFlow<PairingState>

    /** Takes every code the camera sees. Only [PairingState.Waiting] acts on one. */
    fun scanned(text: String)

    fun enterByHand(address: String, code: String)

    /** Back to waiting, after a failure or to give up. */
    fun startOver()
}

class PairingViewModel(
    private val store: PairedPcStore,
    private val phoneName: String,
    private val redeem: suspend (PairingOffer, phoneName: String) -> PairAnswer,
) : ViewModel(), PairingScreenModel {
    private val _state = MutableStateFlow<PairingState>(PairingState.Waiting)
    private var pairing: Job? = null
    override val state: StateFlow<PairingState> = _state

    override fun scanned(text: String) = pairOnceWith { parsePairingLink(text) }

    override fun enterByHand(address: String, code: String) = pairOnceWith { parseManualPairing(address, code) }

    override fun startOver() {
        pairing?.cancel()
        _state.value = PairingState.Waiting
    }

    private fun pairOnceWith(read: () -> PairingInput) {
        if (_state.value != PairingState.Waiting) {
            return
        }
        when (val input = read()) {
            is PairingInput.Invalid -> _state.value = PairingState.Failed(input.problem)
            is PairingInput.Valid -> {
                _state.value = PairingState.Pairing
                pairing = viewModelScope.launch { _state.value = resultOf(input.offer) }
            }
        }
    }

    private suspend fun resultOf(offer: PairingOffer): PairingState = try {
        val pc = store.add(offer.host, redeem(offer, phoneName))
        PairingState.Paired(pc.id, pc.name)
    } catch (error: HostException) {
        PairingState.Failed(problemOf(error.failure))
    }

    private fun problemOf(failure: HostFailure): PairingProblem {
        val isCodeUsedUp = failure is HostFailure.Refused && failure.code == HostErrorCode.PairingRefused
        return if (isCodeUsedUp) PairingProblem.CodeExpired else PairingProblem.Failed(failure)
    }
}

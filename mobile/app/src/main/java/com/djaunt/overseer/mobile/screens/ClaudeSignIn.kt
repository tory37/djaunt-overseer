package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.RepeatableRequest
import com.djaunt.overseer.mobile.api.SignInCodeRequest
import com.djaunt.overseer.mobile.api.SignInLink
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

sealed interface SignInState {
    /** The computer gets a link from Claude, which can take some seconds. */
    data object GettingLink : SignInState

    /** Open [url] in the browser, then ask for the code that its last page shows. [problem] is why the last code didn't work. */
    data class NeedsCode(val url: String, val problem: HostFailure? = null) : SignInState

    data object Checking : SignInState

    /** The computer is signed in. The prompt that failed is not sent again by itself. */
    data object Done : SignInState

    /** This link is used up. Only a new start helps. */
    data class Failed(val failure: HostFailure) : SignInState
}

interface ClaudeSignInScreenModel {
    val state: StateFlow<SignInState>

    /** Gets a new link, which ends an earlier one. */
    fun start()

    fun submit(code: String)
}

/** Signs the computer in to Claude from the phone. The code is never saved or logged. */
class ClaudeSignInViewModel(
    private val api: HostApi,
    private val newRequest: () -> RepeatableRequest = ::RepeatableRequest,
) : ViewModel(), ClaudeSignInScreenModel {
    private val _state = MutableStateFlow<SignInState>(SignInState.GettingLink)
    private var link: SignInLink? = null
    private var unanswered: Pair<String, RepeatableRequest>? = null
    override val state: StateFlow<SignInState> = _state

    init {
        getLink()
    }

    override fun start() {
        if (_state.value != SignInState.GettingLink && _state.value != SignInState.Checking) {
            getLink()
        }
    }

    override fun submit(code: String) {
        val current = link
        if (_state.value !is SignInState.NeedsCode || current == null || code.isBlank()) {
            return
        }
        // A code works once. If its answer got lost, the same request gets that answer.
        val request = unanswered?.takeIf { (sentCode) -> sentCode == code.trim() }?.second ?: newRequest()
        unanswered = code.trim() to request
        _state.value = SignInState.Checking
        viewModelScope.launch {
            _state.value = try {
                request.send { requestId -> api.finishSignIn(SignInCodeRequest(requestId, current.signInId, code.trim())) }
                unanswered = null
                SignInState.Done
            } catch (error: HostException) {
                if (error.failure != HostFailure.Unreachable) {
                    unanswered = null
                }
                if (error.isLinkStillGood()) SignInState.NeedsCode(current.url, error.failure) else SignInState.Failed(error.failure)
            }
        }
    }

    private fun getLink() {
        unanswered = null
        _state.value = SignInState.GettingLink
        viewModelScope.launch {
            _state.value = try {
                SignInState.NeedsCode(api.startSignIn().also { link = it }.url)
            } catch (error: HostException) {
                SignInState.Failed(error.failure)
            }
        }
    }

    private fun HostException.isLinkStillGood() =
        failure == HostFailure.Unreachable || (failure as? HostFailure.Refused)?.code == HostErrorCode.CodeIncomplete
}

package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.RepeatableRequest
import com.djaunt.overseer.mobile.api.SavedCommand
import com.djaunt.overseer.mobile.api.StartRequest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

const val MAX_SESSION_NAME_CHARS = 100
const val MAX_FIRST_PROMPT_CHARS = 8_000

sealed interface OptionsStatus {
    data object Loading : OptionsStatus

    data object Ready : OptionsStatus

    data class Unavailable(val failure: HostFailure) : OptionsStatus
}

sealed interface StartStatus {
    data object NotStarted : StartStatus

    data object Starting : StartStatus

    /** Open this session's chat now. */
    data class Started(val sessionId: String) : StartStatus

    data class Failed(val failure: HostFailure) : StartStatus
}

/** [folders] can be empty: the computer offers only folders it used lately. */
data class NewSessionState(
    val options: OptionsStatus = OptionsStatus.Loading,
    val folders: List<String> = emptyList(),
    val ais: List<Ai> = emptyList(),
    val commands: List<SavedCommand> = emptyList(),
    val folder: String? = null,
    val ai: Ai? = null,
    val name: String = "",
    val prompt: String = "",
    val start: StartStatus = StartStatus.NotStarted,
) {
    val isNameAllowed: Boolean
        get() = name.trim().length <= MAX_SESSION_NAME_CHARS && !name.trim().startsWith("-") && name.none { it.isISOControl() }
    val isPromptAllowed: Boolean
        get() = prompt.trim().length <= MAX_FIRST_PROMPT_CHARS
    val canStart: Boolean
        get() = folder != null && ai != null && isNameAllowed && isPromptAllowed && start != StartStatus.Starting && start !is StartStatus.Started
}

interface NewSessionScreenModel {
    val state: StateFlow<NewSessionState>

    fun loadOptions()

    fun chooseFolder(folder: String)

    fun chooseAi(ai: Ai)

    fun setName(name: String)

    fun setPrompt(prompt: String)

    /** Starts the session, or tries again. A try whose answer got lost never starts a second one. */
    fun start()
}

class NewSessionViewModel(
    private val api: HostApi,
    private val newRequest: () -> RepeatableRequest = ::RepeatableRequest,
) : ViewModel(), NewSessionScreenModel {
    private val _state = MutableStateFlow(NewSessionState())
    private var lastTry: Pair<StartRequest, RepeatableRequest>? = null
    override val state: StateFlow<NewSessionState> = _state

    init {
        loadOptions()
    }

    override fun loadOptions() {
        _state.update { it.copy(options = OptionsStatus.Loading) }
        viewModelScope.launch {
            try {
                val (folders, offeredAis, commands) = api.startOptions()
                val ais = offeredAis - Ai.Unknown
                _state.update {
                    it.copy(
                        options = OptionsStatus.Ready,
                        folders = folders,
                        ais = ais,
                        commands = commands,
                        folder = it.folder?.takeIf { folder -> folder in folders } ?: folders.firstOrNull(),
                        ai = it.ai?.takeIf { ai -> ai in ais } ?: ais.firstOrNull(),
                    )
                }
            } catch (error: HostException) {
                _state.update { it.copy(options = OptionsStatus.Unavailable(error.failure)) }
            }
        }
    }

    override fun chooseFolder(folder: String) = _state.update { it.copy(folder = folder) }

    override fun chooseAi(ai: Ai) = _state.update { it.copy(ai = ai) }

    override fun setName(name: String) = _state.update { it.copy(name = name) }

    override fun setPrompt(prompt: String) = _state.update { it.copy(prompt = prompt) }

    override fun start() {
        val form = _state.value
        if (!form.canStart || form.folder == null || form.ai == null) {
            return
        }
        val content = StartRequest("", form.folder, form.ai, form.name.trim().ifEmpty { null }, form.prompt.trim().ifEmpty { null })
        val request = lastTry?.takeIf { (triedContent) -> triedContent == content }?.second ?: newRequest()
        lastTry = content to request
        _state.update { it.copy(start = StartStatus.Starting) }
        viewModelScope.launch {
            val start = try {
                StartStatus.Started(request.send { requestId -> api.start(content.copy(requestId = requestId)) })
            } catch (error: HostException) {
                StartStatus.Failed(error.failure)
            }
            _state.update { it.copy(start = start) }
        }
    }
}

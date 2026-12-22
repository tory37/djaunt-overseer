package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.ClaudeModel
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.NewFolder
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.api.RepeatableRequest
import com.djaunt.overseer.mobile.api.SavedCommand
import com.djaunt.overseer.mobile.api.StartRequest
import com.djaunt.overseer.mobile.api.isAnswerFromHost
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

const val MAX_SESSION_NAME_CHARS = 100
const val MAX_FIRST_PROMPT_CHARS = 8_000
const val MAX_FOLDER_NAME_CHARS = 100
private const val NOT_IN_FOLDER_NAMES = "<>:\"/\\|?*`'"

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

/** The folder to make for the session, in one of the computer's [NewSessionState.places]. */
data class FolderDraft(val place: String, val name: String = "") {
    /** Whether the name looks right. The computer decides, and knows more names that Windows can't have. */
    val isNameAllowed: Boolean
        get() = name.trim().let { name ->
            name.isNotEmpty() && name.length <= MAX_FOLDER_NAME_CHARS && name.first() !in "-.$" && name.last() != '.' &&
                name.none { it.isISOControl() || it in NOT_IN_FOLDER_NAMES }
        }
}

/**
 * [folders] were used lately, and [projects] are all in the user's main folders. Either can be empty, and a folder can be in both.
 * [groups] are the user's own, and the session starts in the one with [groupId], or in Ungrouped when that is null.
 * [modelAlias] is one of [claudeModels], or null for the user's own default. Only Claude takes it.
 * [places] is empty when no folder can be made. The session starts in [newFolder] if there is one, and otherwise in [folder].
 */
data class NewSessionState(
    val options: OptionsStatus = OptionsStatus.Loading,
    val folders: List<String> = emptyList(),
    val projects: List<String> = emptyList(),
    val places: List<String> = emptyList(),
    val newFolder: FolderDraft? = null,
    val ais: List<Ai> = emptyList(),
    val claudeModels: List<ClaudeModel> = emptyList(),
    val commands: List<SavedCommand> = emptyList(),
    val folder: String? = null,
    val ai: Ai? = null,
    val modelAlias: String? = null,
    val name: String = "",
    val prompt: String = "",
    val groups: List<PhoneGroup> = emptyList(),
    val groupId: String? = null,
    val start: StartStatus = StartStatus.NotStarted,
) {
    val isNameAllowed: Boolean
        get() = name.trim().length <= MAX_SESSION_NAME_CHARS && !name.trim().startsWith("-") && name.none { it.isISOControl() }
    val isPromptAllowed: Boolean
        get() = prompt.trim().length <= MAX_FIRST_PROMPT_CHARS
    val canChooseModel: Boolean
        get() = ai == Ai.Claude && claudeModels.isNotEmpty()
    val hasFolder: Boolean
        get() = newFolder?.isNameAllowed ?: (folder != null)
    val canStart: Boolean
        get() = hasFolder && ai != null && isNameAllowed && isPromptAllowed && start != StartStatus.Starting && start !is StartStatus.Started
}

/** The folders whose path has every word of [query], in their own order. */
fun foldersMatching(folders: List<String>, query: String): List<String> {
    val words = query.trim().split(Regex("\\s+"))
    return folders.filter { folder -> words.all { folder.contains(it, ignoreCase = true) } }
}

interface NewSessionScreenModel {
    val state: StateFlow<NewSessionState>

    fun loadOptions()

    /** Also drops a new folder that was being named. */
    fun chooseFolder(folder: String)

    /** Starts in a new folder at [place] instead. Another place keeps the name. */
    fun makeFolderIn(place: String)

    fun setFolderName(name: String)

    fun chooseAi(ai: Ai)

    fun chooseModel(alias: String?)

    fun setName(name: String)

    fun setPrompt(prompt: String)

    /** null is Ungrouped. A group that was made a moment ago can be chosen before [NewSessionState.groups] has it. */
    fun chooseGroup(groupId: String?)

    /** Starts the session, or tries again. A try whose answer got lost never starts a second one. */
    fun start()
}

class NewSessionViewModel(
    private val api: HostApi,
    private val newRequest: () -> RepeatableRequest = ::RepeatableRequest,
    groups: StateFlow<List<PhoneGroup>?> = MutableStateFlow(null),
) : ViewModel(), NewSessionScreenModel {
    private val _state = MutableStateFlow(NewSessionState())
    private var lastTry: Pair<StartRequest, RepeatableRequest>? = null
    override val state: StateFlow<NewSessionState> = _state

    init {
        viewModelScope.launch { groups.collect(::showGroups) }
        loadOptions()
    }

    override fun loadOptions() {
        _state.update { it.copy(options = OptionsStatus.Loading) }
        viewModelScope.launch {
            try {
                val (folders, offeredAis, commands, projects, places, claudeModels) = api.startOptions()
                val ais = offeredAis - Ai.Unknown
                val offeredFolders = folders + projects
                _state.update {
                    it.copy(
                        options = OptionsStatus.Ready,
                        folders = folders,
                        projects = projects,
                        places = places,
                        newFolder = it.newFolder?.takeIf { draft -> draft.place in places },
                        ais = ais,
                        claudeModels = claudeModels,
                        modelAlias = it.modelAlias?.takeIf { alias -> claudeModels.any { model -> model.alias == alias } },
                        commands = commands,
                        folder = it.folder?.takeIf { folder -> folder in offeredFolders } ?: offeredFolders.firstOrNull(),
                        ai = it.ai?.takeIf { ai -> ai in ais } ?: ais.firstOrNull(),
                    )
                }
            } catch (error: HostException) {
                _state.update { it.copy(options = OptionsStatus.Unavailable(error.failure)) }
            }
        }
    }

    override fun chooseFolder(folder: String) = _state.update { it.copy(folder = folder, newFolder = null) }

    override fun makeFolderIn(place: String) =
        _state.update { it.copy(newFolder = it.newFolder?.copy(place = place) ?: FolderDraft(place)) }

    override fun setFolderName(name: String) = _state.update { it.copy(newFolder = it.newFolder?.copy(name = name)) }

    override fun chooseAi(ai: Ai) = _state.update { it.copy(ai = ai) }

    override fun chooseModel(alias: String?) = _state.update { it.copy(modelAlias = alias) }

    override fun setName(name: String) = _state.update { it.copy(name = name) }

    override fun setPrompt(prompt: String) = _state.update { it.copy(prompt = prompt) }

    override fun chooseGroup(groupId: String?) = _state.update { it.copy(groupId = groupId) }

    // A chosen group that was there and went, on the computer for example, can't be started in. But a start that may have
    // happened has to be asked for again as it was, or a second session could start.
    private fun showGroups(all: List<PhoneGroup>?) = _state.update { form ->
        val groups = ownGroupsOf(all)
        fun List<PhoneGroup>.hasChosen() = any { it.groupId == form.groupId }
        val mayHaveStarted = form.start == StartStatus.Starting || (form.start as? StartStatus.Failed)?.failure?.isAnswerFromHost == false
        val isGone = form.groups.hasChosen() && !groups.hasChosen()
        form.copy(groups = groups, groupId = form.groupId.takeUnless { isGone && !mayHaveStarted })
    }

    override fun start() {
        val form = _state.value
        if (!form.canStart || form.ai == null) {
            return
        }
        val newFolder = form.newFolder?.let { NewFolder(it.place, it.name.trim()) }
        val content = StartRequest(
            requestId = "",
            cli = form.ai,
            folder = form.folder.takeIf { newFolder == null },
            newFolder = newFolder,
            name = form.name.trim().ifEmpty { null },
            prompt = form.prompt.trim().ifEmpty { null },
            groupId = form.groupId,
            model = form.modelAlias.takeIf { form.canChooseModel },
        )
        val request = lastTry?.takeIf { (triedContent) -> triedContent == content }?.second ?: newRequest()
        lastTry = content to request
        _state.update { it.copy(start = StartStatus.Starting) }
        viewModelScope.launch {
            val start = try {
                StartStatus.Started(request.send { requestId -> api.start(content.copy(requestId = requestId)) })
            } catch (error: HostException) {
                StartStatus.Failed(error.failure)
            }
            val isGroupGone = ((start as? StartStatus.Failed)?.failure as? HostFailure.Refused)?.code == HostErrorCode.GroupGone
            _state.update { it.copy(start = start, groupId = it.groupId.takeUnless { isGroupGone }) }
        }
    }
}

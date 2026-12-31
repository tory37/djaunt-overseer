package com.djaunt.overseer.mobile.sample

import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.ClaudeModel
import com.djaunt.overseer.mobile.api.AskOutcome
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.FolderListing
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PhoneTakeOver
import com.djaunt.overseer.mobile.api.QuestionAnswer
import com.djaunt.overseer.mobile.api.ScreenKey
import com.djaunt.overseer.mobile.api.TakeOverStage
import com.djaunt.overseer.mobile.api.TakeOverTime
import com.djaunt.overseer.mobile.api.TerminalStallStage
import com.djaunt.overseer.mobile.connection.AskStatus
import com.djaunt.overseer.mobile.connection.AttachmentStatus
import com.djaunt.overseer.mobile.connection.PickedFile
import com.djaunt.overseer.mobile.lock.AppLockScreenModel
import com.djaunt.overseer.mobile.lock.AppLockState
import com.djaunt.overseer.mobile.lock.LockGate
import com.djaunt.overseer.mobile.lock.OwnerCheck
import com.djaunt.overseer.mobile.notices.NoticeSetup
import com.djaunt.overseer.mobile.notices.NoticeTest
import com.djaunt.overseer.mobile.notices.NotificationsScreenModel
import com.djaunt.overseer.mobile.notices.NotificationsState
import com.djaunt.overseer.mobile.screens.SignInState
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.screens.FileContent
import com.djaunt.overseer.mobile.screens.FileViewerState
import com.djaunt.overseer.mobile.screens.FolderDraft
import com.djaunt.overseer.mobile.screens.FolderState
import com.djaunt.overseer.mobile.screens.SessionFilesScreenModel
import com.djaunt.overseer.mobile.screens.downloadedCopy
import com.djaunt.overseer.mobile.screens.GroupEditStatus
import com.djaunt.overseer.mobile.screens.GroupsScreenModel
import com.djaunt.overseer.mobile.screens.GroupsState
import com.djaunt.overseer.mobile.screens.ClaudeSignInScreenModel
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.NewSessionScreenModel
import com.djaunt.overseer.mobile.screens.NewSessionState
import com.djaunt.overseer.mobile.screens.PairingScreenModel
import com.djaunt.overseer.mobile.screens.PairingState
import com.djaunt.overseer.mobile.screens.PcListScreenModel
import com.djaunt.overseer.mobile.screens.PcListState
import com.djaunt.overseer.mobile.screens.SessionGroupKind
import com.djaunt.overseer.mobile.screens.SessionListScreenModel
import com.djaunt.overseer.mobile.screens.SessionListState
import com.djaunt.overseer.mobile.screens.SessionScreenModel
import com.djaunt.overseer.mobile.screens.SessionScreenState
import com.djaunt.overseer.mobile.screens.TerminalOutput
import com.djaunt.overseer.mobile.screens.TerminalScreenModel
import com.djaunt.overseer.mobile.screens.TerminalStatus
import com.djaunt.overseer.mobile.screens.UsageScreenModel
import com.djaunt.overseer.mobile.screens.UsageState
import com.djaunt.overseer.mobile.update.UpdateScreenModel
import com.djaunt.overseer.mobile.update.UpdateState
import java.io.File
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.update

// Each shows one state and needs no computer. Only what a form or a list does by itself works.

class SamplePairing(initial: PairingState = PairingState.Waiting) : PairingScreenModel {
    override val state = MutableStateFlow(initial)

    override fun scanned(text: String) = Unit

    override fun enterByHand(address: String, code: String) = Unit

    override fun startOver() {
        state.value = PairingState.Waiting
    }
}

class SamplePcList(initial: PcListState = SampleData.pcList) : PcListScreenModel {
    override val state = MutableStateFlow(initial)

    override fun select(pcId: String) = state.update { list -> PcListState(list.pcs.map { it.copy(isSelected = it.id == pcId) }) }

    override fun rename(pcId: String, name: String) =
        state.update { list -> PcListState(list.pcs.map { if (it.id == pcId) it.copy(name = name) else it }) }

    override fun unpair(pcId: String) = state.update { list -> PcListState(list.pcs.filter { it.id != pcId }) }
}

class SampleSessionList(initial: SessionListState = SampleData.sessionList) : SessionListScreenModel {
    override val state = MutableStateFlow(initial)

    override fun retry() = Unit

    override fun toggleGroup(kind: SessionGroupKind) = state.update { list ->
        list.copy(groups = list.groups.map { if (it.kind == kind) it.copy(isCollapsed = !it.isCollapsed) else it })
    }

    override fun search(query: String) = state.update { it.copy(query = query) }
}

class SampleGroups(initial: GroupsState = SampleData.groups) : GroupsScreenModel {
    override val state = MutableStateFlow(initial)

    override fun create(name: String, sessionId: String?) =
        state.update { it.copy(groups = listOf(PhoneGroup("new", name.trim())) + it.groups, edit = GroupEditStatus.Done("new")) }

    override fun rename(groupId: String, name: String) =
        change { groups -> groups.map { if (it.groupId == groupId) it.copy(title = name.trim()) else it } }

    override fun delete(groupId: String) = change { groups -> groups.filter { it.groupId != groupId } }

    override fun moveUp(groupId: String) = swap(groupId, -1)

    override fun moveDown(groupId: String) = swap(groupId, 1)

    override fun moveSession(sessionId: String, groupId: String?) = change { it }

    override fun dismissEdit() = state.update { it.copy(edit = GroupEditStatus.None) }

    private fun swap(groupId: String, steps: Int) = change { groups ->
        val from = groups.indexOfFirst { it.groupId == groupId }
        groups.toMutableList().apply { add(from + steps, removeAt(from)) }
    }

    private fun change(edit: (List<PhoneGroup>) -> List<PhoneGroup>) =
        state.update { it.copy(groups = edit(it.groups), edit = GroupEditStatus.Done()) }
}

class SampleChat(initial: ChatState = SampleData.chat) : ChatScreenModel {
    override val state = MutableStateFlow(initial)

    override fun loadOlder() = Unit

    override fun sendPrompt(text: String) = state.update { if (it.canSend(text)) it.copy(attachments = emptyList()) else it }

    override fun attach(files: List<PickedFile>) = Unit

    override fun retryAttachment(attachmentId: String) = state.update { chat ->
        chat.copy(attachments = chat.attachments.map { if (it.id == attachmentId) it.copy(status = AttachmentStatus.Uploading()) else it })
    }

    override fun removeAttachment(attachmentId: String) =
        state.update { chat -> chat.copy(attachments = chat.attachments.filter { it.id != attachmentId }) }

    override fun retryPrompt(promptId: String) = Unit

    override fun discardPrompt(promptId: String) = state.update { chat -> chat.copy(outgoing = chat.outgoing.filter { it.id != promptId }) }

    override fun allow(askId: String) = close(askId, AskOutcome.Allowed)

    override fun deny(askId: String, message: String) = close(askId, AskOutcome.Denied)

    override fun answerQuestions(askId: String, answers: List<QuestionAnswer>) = close(askId, AskOutcome.Answered)

    override fun dismissAsk(askId: String) = state.update { chat -> chat.copy(asks = chat.asks.filter { it.ask.askId != askId }) }

    private fun close(askId: String, outcome: AskOutcome) = state.update { chat ->
        chat.copy(asks = chat.asks.map { if (it.ask.askId == askId) it.copy(status = AskStatus.Closed(outcome, isByThisPhone = true)) else it })
    }

    override fun stop() = Unit

    override fun suspendSession() = Unit

    override fun removeSession() = Unit

    override fun resume() = Unit

    override fun checkTakeOver() = Unit

    override fun takeOver(time: TakeOverTime) = showTakeOver(
        if (time == TakeOverTime.Now) PhoneTakeOver(TakeOverStage.Running) else SampleData.takeOverWait,
    )

    override fun cancelTakeOver() = showTakeOver(null)

    private fun showTakeOver(takeOver: PhoneTakeOver?) = state.update { it.copy(session = it.session?.copy(takeOver = takeOver)) }

    override fun dismissActionFailure() = state.update { it.copy(actionFailure = null) }

    override fun loadChoices() = Unit

    override fun switchModel(model: ClaudeModel) = state.update { it.copy(session = it.session?.copy(model = model.name)) }

    override fun retryConnection() = Unit
}

class SampleNewSession(initial: NewSessionState = SampleData.newSession) : NewSessionScreenModel {
    override val state = MutableStateFlow(initial)

    override fun loadOptions() = Unit

    override fun chooseFolder(folder: String) = state.update { it.copy(folder = folder, newFolder = null) }

    override fun makeFolderIn(place: String) =
        state.update { it.copy(newFolder = it.newFolder?.copy(place = place) ?: FolderDraft(place)) }

    override fun setFolderName(name: String) = state.update { it.copy(newFolder = it.newFolder?.copy(name = name)) }

    override fun chooseAi(ai: Ai) = state.update { it.copy(ai = ai) }

    override fun chooseModel(alias: String?) = state.update { it.copy(modelAlias = alias) }

    override fun setName(name: String) = state.update { it.copy(name = name) }

    override fun setPrompt(prompt: String) = state.update { it.copy(prompt = prompt) }

    override fun chooseGroup(groupId: String?) = state.update { it.copy(groupId = groupId) }

    override fun start() = Unit
}

class SampleClaudeSignIn(initial: SignInState = SampleData.signInLink) : ClaudeSignInScreenModel {
    override val state = MutableStateFlow(initial)

    override fun start() {
        state.value = SignInState.GettingLink
    }

    override fun submit(code: String) {
        state.value = SignInState.Checking
    }
}

class SampleTerminal(initial: TerminalStatus = TerminalStatus.Attached) : TerminalScreenModel {
    override val status = MutableStateFlow(initial)
    override val output: Flow<TerminalOutput> = flowOf(TerminalOutput.Replace(SampleData.TERMINAL_SCREEN))

    override fun attach(cols: Int, rows: Int) = Unit

    override fun resize(cols: Int, rows: Int) = Unit

    override fun type(text: String) = true

    override fun detach() = Unit

    override fun reportStall(stage: TerminalStallStage) = Unit
}

class SampleSessionScreen(initial: SessionScreenState = SampleData.screen) : SessionScreenModel {
    override val state = MutableStateFlow(initial)

    override fun show() = Unit

    override fun hide() = Unit

    override fun press(key: ScreenKey) = true

    override fun type(text: String) = true

    override fun refresh() = Unit
}

/** Opening a file shows its entry in [contents], or keeps loading. [listings] are the folders it can enter, by path. */
class SampleSessionFiles(
    initialFolder: FolderState = SampleData.filesFolder,
    initialViewer: FileViewerState = FileViewerState(),
    private val contents: Map<String, FileContent> = emptyMap(),
    private val listings: Map<String, FolderListing> = mapOf(SampleData.folderListingNested.dir to SampleData.folderListingNested),
) : SessionFilesScreenModel {
    override val folder = MutableStateFlow(initialFolder)
    override val viewer = MutableStateFlow(initialViewer)
    private val firstListing = initialFolder.listing

    override fun showFolder(dir: String?) = folder.update { shown ->
        val listing = if (dir == null || dir == firstListing?.dir) firstListing else listings[dir]
        shown.copy(listing = listing ?: shown.listing, filter = "")
    }

    override fun reloadFolder() = Unit

    override fun goUp(): Boolean {
        val parent = folder.value.listing?.parent ?: return false
        showFolder(parent)
        return true
    }

    override fun filter(text: String) = folder.update { it.copy(filter = text) }

    override fun open(file: FileReference) {
        viewer.value = FileViewerState(file, contents[file.path] ?: FileContent.Loading)
    }

    override fun retryFile() = Unit

    override fun trustPage() = viewer.update { it.copy(isPageTrusted = true) }

    override suspend fun localCopy(file: FileReference): File =
        contents[file.path]?.downloadedCopy ?: throw HostException(HostFailure.Unreachable)

    var newestCopyCount = 0

    override suspend fun newestCopy(path: String): File {
        newestCopyCount += 1
        return contents[path]?.downloadedCopy ?: throw HostException(HostFailure.Unreachable)
    }

    override suspend fun thumbnailCopy(file: FileReference): File? = contents[file.path]?.downloadedCopy

    /** Hands over the copy itself, or fails as a full phone when [isStorageFull]. */
    override suspend fun shareableCopy(localFile: File, name: String): File =
        if (isStorageFull) throw HostException(HostFailure.PhoneStorageFull) else localFile

    var isStorageFull = false
}

class SampleUsage(initial: UsageState = SampleData.usage) : UsageScreenModel {
    override val state = MutableStateFlow(initial)

    override fun refresh() = Unit

    override fun dismissRefreshFailure() = state.update { it.copy(refreshFailure = null) }
}

class SampleUpdates(initial: UpdateState = SampleData.update) : UpdateScreenModel {
    override val state = MutableStateFlow(initial)

    override fun checkNow() = Unit

    override fun dismissCheckResult() = state.update { it.copy(checkResult = null) }

    override fun notNow() = state.update { it.copy(isOffered = false) }

    override fun install() = Unit

    override fun cancelDownload() = Unit
}

class SampleNotifications(
    initial: NotificationsState = NotificationsState(isAvailable = true, isEnabled = true, isAllowed = true, setup = NoticeSetup.Ready),
) : NotificationsScreenModel {
    override val state = MutableStateFlow(initial)

    override fun setEnabled(isEnabled: Boolean) =
        state.update { it.copy(isEnabled = isEnabled, setup = if (isEnabled) NoticeSetup.Ready else NoticeSetup.None) }

    override fun checkAllowed() = Unit

    override fun sendTest() = state.update { it.copy(test = NoticeTest.Sent) }

    override fun dismissTest() = state.update { it.copy(test = NoticeTest.NotSent) }
}

class SampleAppLock(initial: AppLockState = AppLockState(isEnabled = false, gate = LockGate.Open, canAsk = true)) : AppLockScreenModel {
    override val state = MutableStateFlow(initial)

    override fun setEnabled(isEnabled: Boolean) = state.update { it.copy(isEnabled = isEnabled) }

    override suspend fun unlock(ownerCheck: OwnerCheck) = state.update { it.copy(gate = LockGate.Open) }
}

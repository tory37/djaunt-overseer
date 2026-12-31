package com.djaunt.overseer.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.djaunt.overseer.mobile.TappedSession
import com.djaunt.overseer.mobile.api.*
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.lock.*
import com.djaunt.overseer.mobile.notices.NotificationsScreenModel
import com.djaunt.overseer.mobile.screens.*
import com.djaunt.overseer.mobile.theme.OverseerTheme
import com.djaunt.overseer.mobile.update.*
import kotlinx.coroutines.launch

enum class Page { Home, Search, Chat, Terminal, Create, Settings, Usage, SignIn, Pair, File, Files }

/** Full-screen pages of the open session. Moving among them and its chat keeps the chat's models. */
private val SESSION_CHILDREN = setOf(Page.Terminal, Page.File, Page.Files)
private val SESSION_PAGES = SESSION_CHILDREN + Page.Chat

class PhoneNavigation : ViewModel(), ViewModelStoreOwner {
    override val viewModelStore = ViewModelStore()
    var page by mutableStateOf(Page.Home)
        private set
    var session by mutableStateOf("")
        private set
    val pairFields = PairFields()
    private var fromSearch = false
    private var initialGroupId: String? = null

    /** Rises whenever the models are cleared, because a screen that stays would keep a cleared one. */
    var entry by mutableIntStateOf(0)
        private set
    private var usageOrigin = Page.Home
    private var signInOrigin = Page.Settings
    val signingInFromChat get() = signInOrigin == Page.Chat
    private var fileOrigin = Page.Chat
    private var usagePc: String? = null
    private val drafts = mutableStateMapOf<Pair<String, String>, String>()
    internal val usageOwner = object : ViewModelStoreOwner {
        override val viewModelStore = ViewModelStore()
    }

    fun selectUsagePc(id: String?) {
        if (usagePc == id) return
        usageOwner.viewModelStore.clear()
        usagePc = id
    }

    fun draft(pc: String) = drafts[pc to session].orEmpty()
    fun edit(pc: String, text: String) {
        if (text.isEmpty()) drafts.remove(pc to session) else drafts[pc to session] = text
    }
    fun forget(pc: String) { drafts.keys.removeAll { it.first == pc } }

    fun go(next: Page) {
        if (next == Page.SignIn) signInOrigin = if (page == Page.Chat) Page.Chat else Page.Settings
        if (next == Page.Usage) usageOrigin = if (page == Page.Settings) Page.Settings else Page.Home
        if (next == Page.File) fileOrigin = if (page == Page.Files) Page.Files else Page.Chat
        if (next !in SESSION_CHILDREN && !(page in SESSION_CHILDREN && next == Page.Chat)) {
            viewModelStore.clear()
            entry++
        }
        if (next != Page.Pair) pairFields.clear()
        page = next
    }

    fun chat(id: String) {
        fromSearch = page == Page.Search
        session = id
        go(Page.Chat)
    }

    fun create(groupId: String?) {
        initialGroupId = groupId
        go(Page.Create)
    }

    fun initializeGroup(form: NewSessionScreenModel) {
        initialGroupId?.let(form::chooseGroup)
        initialGroupId = null
    }

    /** Opens a session from outside the app's pages, such as from its notification. */
    fun openTapped(tapped: TappedSession) {
        val isShown = page in SESSION_PAGES
        if (!isShown || tapped.isOtherPc || session != tapped.sessionId) chat(tapped.sessionId)
    }

    fun back() = go(when (page) {
        Page.Usage -> usageOrigin
        Page.SignIn -> signInOrigin
        Page.Terminal, Page.Files -> Page.Chat
        Page.File -> fileOrigin
        Page.Chat -> if (fromSearch) Page.Search else Page.Home
        else -> Page.Home
    })

    override fun onCleared() {
        viewModelStore.clear()
        usageOwner.viewModelStore.clear()
    }
}

internal class PairRequired : Exception()

// Reuse the model across rotations for the lifetime of its owner.
internal inline fun <reified T : ViewModel> ViewModelStoreOwner.model(key: String, crossinline make: () -> T?): T? {
    val factory = viewModelFactory { initializer<T> { make() ?: throw PairRequired() } }
    return try {
        ViewModelProvider.create(this, factory)[key, T::class]
    } catch (_: PairRequired) {
        null
    }
}

class Models(
    val pcs: PcListScreenModel,
    val sessions: SessionListScreenModel,
    val groups: GroupsScreenModel,
    val pairing: PairingScreenModel,
    val lock: AppLockScreenModel,
    val updates: UpdateScreenModel,
    val notifications: NotificationsScreenModel,
    val chat: (String) -> ChatScreenModel?,
    val terminal: (String) -> TerminalScreenModel?,
    val create: () -> NewSessionScreenModel?,
    val usage: () -> UsageScreenModel?,
    val signIn: () -> ClaudeSignInScreenModel? = { null },
    val files: (String) -> SessionFilesScreenModel? = { null },
    val screen: (String) -> SessionScreenModel? = { null },
)

@Composable
fun Phone(
    models: Models,
    nav: PhoneNavigation,
    choose: (OverseerTheme) -> Unit,
    unlock: OwnerCheck,
    terminalView: (@Composable (TerminalScreenModel, Modifier) -> Unit)? = null,
    cameraView: (@Composable (Modifier) -> Unit)? = null,
    layer: @Composable (Rect?, HelmetPose) -> Unit = { rect, pose -> HelmetLayer(rect, pose) },
) {
    val lock by models.lock.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val saved = rememberSaveableStateHolder()
    BoxWithConstraints(Modifier.fillMaxSize().background(palette.bg)) {
        if (lock.gate != LockGate.Open) {
            Column(Modifier.align(Alignment.Center).verticalScroll(rememberScrollState()).padding(24.dp),
                Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally) {
                Glyph("lock", palette.accent, 36)
                Title("Overseer locked")
                if (!lock.canAsk) Text("Set a screen lock on your phone, then try again.")
                Action("Unlock", Modifier.fillMaxWidth(), true, lock.gate == LockGate.Locked) {
                    scope.launch { models.lock.unlock(unlock) }
                }
            }
            return@BoxWithConstraints
        }
        CompositionLocalProvider(LocalWindowShort provides (maxHeight < 480.dp)) {
            saved.SaveableStateProvider("open") {
                Unlocked(models, nav, choose, terminalView, cameraView, layer)
            }
        }
    }
}

@Composable
private fun Unlocked(
    models: Models, nav: PhoneNavigation, choose: (OverseerTheme) -> Unit,
    terminalView: (@Composable (TerminalScreenModel, Modifier) -> Unit)?,
    cameraView: (@Composable (Modifier) -> Unit)?,
    layer: @Composable (Rect?, HelmetPose) -> Unit,
) {
    val pcs by models.pcs.state.collectAsStateWithLifecycle()
    val list by models.sessions.state.collectAsStateWithLifecycle()
    val update by models.updates.state.collectAsStateWithLifecycle()
    val pc = pcs.selected
    val name = pc?.name ?: "Choose PC"
    val page = if (pcs.pcs.isEmpty()) Page.Pair else nav.page
    val canConnect = pc != null && !pc.needsPairing
    // The models stay in their stores, so this only makes one that couldn't be made before.
    val isOnline = pc?.connection == ConnectionStatus.Online
    val usage = remember(pc?.id, canConnect, isOnline) {
        nav.selectUsagePc(pc?.id.takeIf { canConnect })
        if (canConnect) models.usage() else null
    }
    val openUsage = { nav.go(Page.Usage) }
    val openSignIn = { nav.go(Page.SignIn) }
    val id = nav.session
    val inSession = page in SESSION_PAGES
    val chat = if (canConnect && inSession) remember(pc.id, id, nav.entry, isOnline) { models.chat(id) } else null
    val files = if (canConnect && inSession) remember(pc.id, id, nav.entry) { models.files(id) } else null
    val screen = if (canConnect && inSession) remember(pc.id, id, nav.entry, isOnline) { models.screen(id) } else null
    val chatState = chat?.state?.collectAsStateWithLifecycle()?.value
    val waiting = chatState?.session?.isAsking == true || chatState?.openAsks?.isNotEmpty() == true ||
        chatState?.hasBlockedPrompt == true
    val pose = when {
        list.status is SessionListStatus.Unavailable || chatState?.connectionFailure != null -> HelmetPose.Offline
        page == Page.Chat && waiting -> HelmetPose.Waiting
        page == Page.Chat -> if (chatState?.session?.state == SessionState.Working) HelmetPose.Talking else HelmetPose.Idle
        list.groups.any { group -> group.rows.any { it.isAsking } } -> HelmetPose.Waiting
        list.isAnyWorking -> HelmetPose.Talking
        waiting || list.needsTerminal.isNotEmpty() -> HelmetPose.Waiting
        else -> HelmetPose.Idle
    }
    var computers by rememberSaveable { mutableStateOf(false) }
    var actions by rememberSaveable { mutableStateOf(false) }
    val pair = {
        computers = false
        models.pairing.startOver()
        nav.go(Page.Pair)
    }
    val back = {
        if (page == Page.Search) models.sessions.search("")
        if (page == Page.Pair) models.pairing.startOver()
        nav.back()
    }
    val dismiss = {
        when (update.install) {
            is InstallStep.Downloading -> models.updates.cancelDownload()
            else -> models.updates.notNow()
        }
    }
    BackHandler(update.isOffered || nav.page != Page.Home) { if (update.isOffered) dismiss() else back() }
    val saved = rememberSaveableStateHolder()
    Scene(pose, layer) {
        if (update.isOffered && update.available != null) {
            UpdateOffer(models.updates, dismiss)
            return@Scene
        }
        saved.SaveableStateProvider("${pc?.id}-$page-${if (inSession) id else ""}") {
            when (page) {
                Page.Pair -> PairPhone(models.pairing, if (pcs.pcs.isEmpty()) null else back, { nav.go(Page.Home) }, cameraView, nav.pairFields)
                Page.Home, Page.Search -> Home(
                    models.sessions, page == Page.Search, name, nav::chat, { computers = true }, pair,
                    models.updates::checkNow, { nav.go(Page.Settings) }, nav::create,
                    { if (page == Page.Search) back() else nav.go(Page.Search) },
                    usage, openUsage, groups = models.groups,
                )
                Page.Settings -> Preferences(models.lock, models.updates, models.notifications, name, choose,
                    { computers = true }, openUsage, openSignIn, back)
                Page.SignIn -> {
                    val model = if (canConnect) remember(pc.id, nav.entry) { models.signIn() } else null
                    if (model == null) Repair(back, pair)
                    else ClaudeSignIn(model, name, nav.signingInFromChat, back)
                }
                Page.Usage -> if (usage == null) Repair(back, pair)
                    else Usage(usage, back, (list.status as? SessionListStatus.Unavailable)?.failure)
                Page.Create -> {
                    val form = if (canConnect) remember(pc.id) { models.create() } else null
                    if (form == null) Repair(back, pair)
                    else {
                        LaunchedEffect(form) { nav.initializeGroup(form) }
                        CreateSession(form, name, nav::chat, back, pair, models.updates::checkNow, models.groups)
                    }
                }
                Page.Chat -> if (chat == null || pc == null) Repair(back, pair) else Column {
                    val row = chatState?.session
                    Header(row?.title ?: "Chat", back, sub = { row?.let { Metadata(it, waiting) } }, menu = { actions = true }) {
                        if (files != null && row?.folderName != null) Tool("folder", "Files") { nav.go(Page.Files) }
                    }
                    val chips = files?.let { model ->
                        remember(model) { FileChipActions({ model.open(it); nav.go(Page.File) }, model::thumbnailCopy) }
                    }
                    CompositionLocalProvider(LocalFileChips provides chips) {
                        ChatBody(chat, nav.draft(pc.id), { nav.edit(pc.id, it) }, actions, { actions = false },
                            { nav.go(Page.Terminal) }, pair, models.updates::checkNow, back, name,
                            requireNotNull(nav.model("asks-${pc.id}-$id") { AskEntry() }).drafts, nav.viewModelScope, openSignIn,
                            groups = models.groups, screen = screen)
                    }
                }
                Page.File -> if (files == null) Repair(back, pair) else FileViewer(files, back, pair, models.updates::checkNow)
                Page.Files -> if (files == null) Repair(back, pair) else FileBrowser(files, back, {
                    files.open(it)
                    nav.go(Page.File)
                }, pair, models.updates::checkNow)
                Page.Terminal -> {
                    val terminal = if (canConnect) remember(pc.id, id, nav.entry, isOnline) { models.terminal(id) } else null
                    if (terminal == null) Repair(back, pair) else Column {
                        Header("Terminal", back, sub = { Text(chatState?.session?.folderName ?: name, style = type.label, color = palette.muted) })
                        TerminalBody(terminal, Modifier.weight(1f).fillMaxWidth(), terminalView, screen)
                    }
                }
            }
        }
        if (computers) PcSheet(models.pcs, page == Page.Settings, { computers = false }, pair, nav::forget)
        update.checkResult?.let { Sheet("App update", models.updates::dismissCheckResult) { Text(it.label()) } }
    }
}

@Composable
private fun Repair(back: () -> Unit, pair: () -> Unit) {
    Column {
        Header("Pair again", back)
        Problem(HostFailure.Revoked, back, pair, {})
    }
}

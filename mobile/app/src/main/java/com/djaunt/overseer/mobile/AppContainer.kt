package com.djaunt.overseer.mobile

import android.content.Context
import android.os.Build
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostClient
import com.djaunt.overseer.mobile.api.HostRouter
import com.djaunt.overseer.mobile.api.TailscaleWatch
import com.djaunt.overseer.mobile.api.UnmeteredCheck
import com.djaunt.overseer.mobile.connection.AskDesk
import com.djaunt.overseer.mobile.connection.FileCache
import com.djaunt.overseer.mobile.connection.FileTray
import com.djaunt.overseer.mobile.connection.HostConnection
import com.djaunt.overseer.mobile.connection.OutboxFile
import com.djaunt.overseer.mobile.connection.PromptOutbox
import com.djaunt.overseer.mobile.lock.AppLock
import com.djaunt.overseer.mobile.lock.LockGate
import com.djaunt.overseer.mobile.lock.canAskPhoneOwner
import com.djaunt.overseer.mobile.notices.FirebasePushAddress
import com.djaunt.overseer.mobile.notices.Notice
import com.djaunt.overseer.mobile.notices.NoticeShade
import com.djaunt.overseer.mobile.notices.Notifications
import com.djaunt.overseer.mobile.pairing.PairedPc
import com.djaunt.overseer.mobile.pairing.PairedPcStore
import com.djaunt.overseer.mobile.pairing.TokenCipher
import com.djaunt.overseer.mobile.screens.ChatViewModel
import com.djaunt.overseer.mobile.screens.ClaudeSignInViewModel
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.screens.GroupsViewModel
import com.djaunt.overseer.mobile.screens.NewSessionViewModel
import com.djaunt.overseer.mobile.screens.PairingViewModel
import com.djaunt.overseer.mobile.screens.PcListViewModel
import com.djaunt.overseer.mobile.screens.SessionFilesViewModel
import com.djaunt.overseer.mobile.screens.THUMBNAIL_DOWNLOADS_AT_ONCE
import com.djaunt.overseer.mobile.screens.SessionListViewModel
import com.djaunt.overseer.mobile.screens.SessionScreenViewModel
import com.djaunt.overseer.mobile.screens.TerminalViewModel
import com.djaunt.overseer.mobile.screens.UsageViewModel
import com.djaunt.overseer.mobile.theme.ThemeChoice
import com.djaunt.overseer.mobile.update.AndroidAppInstaller
import com.djaunt.overseer.mobile.update.AppUpdater
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.sync.Semaphore

/** A session to show because the user tapped its notification. [isOtherPc]: its computer wasn't the selected one until now. */
data class TappedSession(val sessionId: String, val isOtherPc: Boolean)

/** Everything that lives as long as the app, and the view models its screens ask for. */
class AppContainer(context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val preferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val tailscale = TailscaleWatch(context)
    private val client = HostClient(HostRouter(tailscale.vpn, scope + Dispatchers.IO))
    private val store = PairedPcStore(File(context.noBackupFilesDir, "paired-pcs.json"), TokenCipher())
    private val isInFront = MutableStateFlow(false)

    val theme = ThemeChoice(preferences)
    val appLock = AppLock(preferences, canAskOwner = { canAskPhoneOwner(context) })

    private val isUsable = combine(isInFront, appLock.state) { isInFront, lock -> isInFront && lock.gate == LockGate.Open }
    private val fileCache = FileCache(File(context.cacheDir, "files"), File(context.cacheDir, "shared")).also { scope.launch { it.sweep() } }
    private val connection = HostConnection(store, ::apiOf, isUsable, tailscale.isOn, onRevoked = fileCache::clear, scope)
    private val outbox = PromptOutbox(scope, OutboxFile(File(context.noBackupFilesDir, "outbox.json")), apiOf = { pcId -> pcWithId(pcId)?.let(::apiOf) }, ::isWorking)

    private val askDesk = AskDesk(scope, connection, apiOf = { pcId -> pcWithId(pcId)?.let(::apiOf) })
    private val fileTray = FileTray(scope, apiOf = { pcId -> pcWithId(pcId)?.let(::apiOf) })
    private val unmetered = UnmeteredCheck(context)
    private val thumbnailDownloads = Semaphore(THUMBNAIL_DOWNLOADS_AT_ONCE)

    private val noticeShade = NoticeShade(context)
    private val _tappedSession = MutableStateFlow<TappedSession?>(null)
    val tappedSession: StateFlow<TappedSession?> = _tappedSession
    val notifications =
        Notifications(preferences, store, connection.status, ::apiOf, FirebasePushAddress(context), { noticeShade.isAllowed }, scope)

    val updater = AppUpdater(
        preferences = context.getSharedPreferences("updates", Context.MODE_PRIVATE),
        downloadDir = File(context.cacheDir, "updates"),
        installer = AndroidAppInstaller(context),
        selectedApi = { store.state.value.selected?.let(::apiOf) },
        scope = scope,
    )

    /** Call once, when the app starts. */
    fun followAppLifecycle() = ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
        override fun onStart(owner: LifecycleOwner) {
            isInFront.value = true
            updater.onAppOpened()
            notifications.checkAllowed()
        }

        override fun onStop(owner: LifecycleOwner) {
            isInFront.value = false
            appLock.onAppHidden()
        }
    })

    fun pairing() = PairingViewModel(store, Build.MODEL) { offer, phoneName -> client.pair(offer.host, offer.secret, phoneName) }

    fun pcList() = PcListViewModel(store, connection, ::unpair)

    fun sessionList() = SessionListViewModel(store, connection, outbox.prompts)

    val selectedPcId: String?
        get() = store.state.value.selectedId

    /** This and the next three are for the selected computer, and null when it has to be paired again. */
    fun chat(sessionId: String): ChatViewModel? {
        val pc = store.state.value.selected ?: return null
        return apiOf(pc)?.let { ChatViewModel(pc.id, sessionId, it, connection, outbox, askDesk, fileTray) }
    }

    fun newSession(): NewSessionViewModel? = selectedApi()?.let { NewSessionViewModel(it, groups = connection.groups) }

    fun groups() = GroupsViewModel(connection, ::selectedApi)

    fun claudeSignIn(): ClaudeSignInViewModel? = selectedApi()?.let { ClaudeSignInViewModel(it) }

    fun terminal(sessionId: String): TerminalViewModel? = selectedApi()?.let { TerminalViewModel(sessionId, it, connection) }

    fun sessionScreen(sessionId: String): SessionScreenViewModel? = selectedApi()?.let { SessionScreenViewModel(sessionId, it, connection) }

    fun sessionFiles(sessionId: String): SessionFilesViewModel? = selectedApi()?.let { SessionFilesViewModel(sessionId, it, fileCache, unmetered::isUnmetered, thumbnailDownloads) }

    fun usage(): UsageViewModel? = selectedApi()?.let { UsageViewModel(it, connection) }

    /** A computer that was unpaired here, or that missed that they were turned off, may still send some. */
    fun showNotice(notice: Notice) {
        if (notifications.state.value.isEnabled && pcOf(notice) != null) {
            noticeShade.show(notice)
        }
    }

    /** Selects the computer of a tapped notification and offers its session as [tappedSession]. */
    fun openNotice(notice: Notice) {
        val pc = pcOf(notice) ?: return
        val sessionId = notice.sessionId ?: return
        val isOtherPc = store.state.value.selectedId != pc.id
        store.select(pc.id)
        _tappedSession.value = TappedSession(sessionId, isOtherPc)
    }

    fun onTappedSessionShown() {
        _tappedSession.value = null
    }

    fun onSessionSeen(sessionId: String) {
        store.state.value.selected?.let { noticeShade.clear(it.phoneId, sessionId) }
    }

    private fun isWorking(pcId: String, sessionId: String) =
        selectedPcId == pcId && connection.sessions.value?.any { it.hasId(sessionId) && it.state == SessionState.Working } == true

    private fun unpair(pcId: String) {
        val api = pcWithId(pcId)?.let(::apiOf)
        store.unpair(pcId)
        scope.launch { fileCache.clear() }
        outbox.forget(pcId)
        notifications.onUnpaired(pcId, api)
    }

    private fun pcOf(notice: Notice) = store.state.value.pcs.find { it.phoneId == notice.phoneId }

    private fun selectedApi(): HostApi? = store.state.value.selected?.let(::apiOf)

    private fun apiOf(pc: PairedPc): HostApi? = store.tokenOf(pc.id)?.let { client.apiOf(pc.host, it) }

    private fun pcWithId(pcId: String) = store.state.value.pcs.find { it.id == pcId }
}

package com.djaunt.overseer.mobile.notices

import android.content.SharedPreferences
import androidx.core.content.edit
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.orHostTooOld
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.pairing.PairedPc
import com.djaunt.overseer.mobile.pairing.PairedPcStore
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private const val KEY_ENABLED = "notifications"
private const val KEY_HAS_ADDRESS = "notifications_address"

/** Whether the selected computer can send notifications to this phone. */
sealed interface NoticeSetup {
    /** Off, no computer, or not tried yet. */
    data object None : NoticeSetup

    data object Working : NoticeSetup

    data object Ready : NoticeSetup

    /** The computer has no Firebase key, so it can't send any. */
    data object NoKeyOnPc : NoticeSetup

    data object GoogleUnreachable : NoticeSetup

    /** Tried again the next time the computer connects. */
    data class Failed(val failure: HostFailure) : NoticeSetup
}

sealed interface NoticeTest {
    data object NotSent : NoticeTest

    data object Sending : NoticeTest

    /** Google took it. The notification itself follows within seconds. */
    data object Sent : NoticeTest

    data class Failed(val failure: HostFailure) : NoticeTest
}

/**
 * [isAvailable] is false in a build without Firebase: offer nothing then. [isAllowed] is Android's own switch for this app.
 * While it is off, nothing shows, whatever [isEnabled] says.
 */
data class NotificationsState(
    val isAvailable: Boolean,
    val isEnabled: Boolean,
    val isAllowed: Boolean,
    val setup: NoticeSetup = NoticeSetup.None,
    val test: NoticeTest = NoticeTest.NotSent,
)

interface NotificationsScreenModel {
    val state: StateFlow<NotificationsState>

    fun setEnabled(isEnabled: Boolean)

    /** Reads Android's switch again, after asking for the permission or coming back from its settings. */
    fun checkAllowed()

    fun sendTest()

    fun dismissTest()
}

/**
 * Keeps every paired computer informed of this phone's address at Google, or without one while notifications are off here or in
 * Android. A computer that has the address lets Claude wait for an answer from this phone.
 */
class Notifications(
    private val preferences: SharedPreferences,
    private val store: PairedPcStore,
    private val connection: StateFlow<ConnectionStatus>,
    private val apiOf: (PairedPc) -> HostApi?,
    private val address: PushAddress,
    private val isAllowedByAndroid: () -> Boolean,
    private val scope: CoroutineScope,
) : NotificationsScreenModel {
    private val turn = Mutex()
    private val setupByPc = mutableMapOf<String, NoticeSetup>()
    private val _state = MutableStateFlow(
        NotificationsState(address.isAvailable, address.isAvailable && preferences.getBoolean(KEY_ENABLED, false), isAllowedByAndroid()),
    )
    override val state: StateFlow<NotificationsState> = _state

    private val isEnabled
        get() = _state.value.isEnabled

    private val canShow
        get() = isEnabled && _state.value.isAllowed

    init {
        if (address.isAvailable) {
            scope.launch {
                connection.collect { status -> if (status == ConnectionStatus.Online) update(listOfNotNull(store.state.value.selected)) }
            }
            scope.launch { store.state.collect { showSetup() } }
        }
    }

    override fun setEnabled(isEnabled: Boolean) {
        if (!address.isAvailable || isEnabled == this.isEnabled) {
            return
        }
        preferences.edit { putBoolean(KEY_ENABLED, isEnabled) }
        setupByPc.clear()
        _state.update { it.copy(isEnabled = isEnabled, isAllowed = isAllowedByAndroid(), test = NoticeTest.NotSent) }
        showSetup()
        scope.launch { update(store.state.value.pcs) }
    }

    override fun checkAllowed() {
        val isAllowed = isAllowedByAndroid()
        if (isAllowed == _state.value.isAllowed) {
            return
        }
        _state.update { it.copy(isAllowed = isAllowed) }
        if (address.isAvailable) {
            scope.launch { update(store.state.value.pcs) }
        }
    }

    /** [api] is how to reach the computer, which the app has forgotten by now. */
    fun onUnpaired(pcId: String, api: HostApi?) {
        setupByPc.remove(pcId)
        scope.launch {
            turn.withLock {
                if (preferences.getBoolean(KEY_HAS_ADDRESS, false)) {
                    val otherPcs = store.state.value.pcs
                    // A computer that doesn't hear it must not go on reaching this phone.
                    if (!tellNoAddress(api) || otherPcs.isEmpty()) {
                        killAddress()
                        if (canShow && otherPcs.isNotEmpty()) register(otherPcs)
                    }
                }
            }
        }
    }

    override fun sendTest() {
        val api = store.state.value.selected?.let(apiOf)
        if (!isEnabled || api == null || _state.value.test == NoticeTest.Sending) {
            return
        }
        _state.update { it.copy(test = NoticeTest.Sending) }
        scope.launch {
            val result = try {
                api.testNotification()
                NoticeTest.Sent
            } catch (error: HostException) {
                NoticeTest.Failed(error.failure.orHostTooOld)
            }
            _state.update { if (it.test == NoticeTest.Sending) it.copy(test = result) else it }
        }
    }

    override fun dismissTest() = _state.update { it.copy(test = NoticeTest.NotSent) }

    /** Google gives a new address now and then. */
    fun onAddressChanged() {
        scope.launch {
            if (canShow) {
                update(store.state.value.pcs)
            }
        }
    }

    private suspend fun update(pcs: List<PairedPc>) = turn.withLock {
        if (canShow) {
            register(pcs)
        } else if (preferences.getBoolean(KEY_HAS_ADDRESS, false)) {
            forgetAddress(pcs)
        }
    }

    private suspend fun register(pcs: List<PairedPc>) {
        pcs.filter { setupByPc[it.id] != NoticeSetup.Ready }.forEach { setUp(it, NoticeSetup.Working) }
        preferences.edit { putBoolean(KEY_HAS_ADDRESS, true) }
        val token = try {
            address.get()
        } catch (_: IOException) {
            pcs.forEach { setUp(it, NoticeSetup.GoogleUnreachable) }
            return
        }
        for (pc in pcs) {
            val api = apiOf(pc)
            val setup = try {
                when {
                    api == null -> NoticeSetup.Failed(HostFailure.Revoked)
                    api.setPushToken(token) -> NoticeSetup.Ready
                    else -> NoticeSetup.NoKeyOnPc
                }
            } catch (error: HostException) {
                NoticeSetup.Failed(error.failure.orHostTooOld)
            }
            setUp(pc, setup)
        }
    }

    /** Without its address no computer can reach this phone, also one that is off now. Telling them only tidies up. */
    private suspend fun forgetAddress(pcs: List<PairedPc>) {
        setupByPc.clear()
        showSetup()
        killAddress()
        pcs.forEach { tellNoAddress(apiOf(it)) }
    }

    private suspend fun killAddress() {
        try {
            address.forget()
            preferences.edit { putBoolean(KEY_HAS_ADDRESS, false) }
        } catch (_: IOException) {
            // The next connection tries again.
        }
    }

    /** False when the computer doesn't know. It finds out once Google calls the address dead. */
    private suspend fun tellNoAddress(api: HostApi?): Boolean = try {
        api?.setPushToken(null)
        api != null
    } catch (_: HostException) {
        false
    }

    private fun setUp(pc: PairedPc, setup: NoticeSetup) {
        if (isEnabled) {
            setupByPc[pc.id] = setup
            showSetup()
        }
    }

    private fun showSetup() = _state.update { it.copy(setup = setupByPc[store.state.value.selectedId] ?: NoticeSetup.None) }
}

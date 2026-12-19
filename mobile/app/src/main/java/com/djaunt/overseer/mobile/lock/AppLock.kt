package com.djaunt.overseer.mobile.lock

import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

private const val KEY_ENABLED = "app_lock"

enum class LockGate {
    Open,
    Locked,

    /** Android is asking for the fingerprint or the phone's PIN. */
    Asking,
}

/**
 * Show nothing of the app unless [gate] is Open. [canAsk] is false while the phone has no fingerprint, PIN, pattern or
 * password: the lock can't be turned on then, and one that is on stays shut until the phone gets one.
 */
data class AppLockState(val isEnabled: Boolean, val gate: LockGate, val canAsk: Boolean)

/** Asks the person holding the phone to prove that it is theirs. */
fun interface OwnerCheck {
    suspend fun confirm(): Boolean
}

interface AppLockScreenModel {
    val state: StateFlow<AppLockState>

    fun setEnabled(isEnabled: Boolean)

    suspend fun unlock(ownerCheck: OwnerCheck)
}

class AppLock(private val preferences: SharedPreferences, private val canAskOwner: () -> Boolean) : AppLockScreenModel {
    private val _state: MutableStateFlow<AppLockState>
    override val state: StateFlow<AppLockState>
        get() = _state

    init {
        val isEnabled = preferences.getBoolean(KEY_ENABLED, false)
        _state = MutableStateFlow(AppLockState(isEnabled, if (isEnabled) LockGate.Locked else LockGate.Open, canAskOwner()))
    }

    override fun setEnabled(isEnabled: Boolean) {
        val canAsk = canAskOwner()
        val isAllowed = _state.value.gate == LockGate.Open && (canAsk || !isEnabled)
        _state.update { it.copy(canAsk = canAsk, isEnabled = if (isAllowed) isEnabled else it.isEnabled) }
        preferences.edit { putBoolean(KEY_ENABLED, _state.value.isEnabled) }
    }

    override suspend fun unlock(ownerCheck: OwnerCheck) {
        _state.update { it.copy(canAsk = canAskOwner()) }
        if (_state.value.gate != LockGate.Locked || !_state.value.canAsk) {
            return
        }
        _state.update { it.copy(gate = LockGate.Asking) }
        var isOwner = false
        try {
            isOwner = ownerCheck.confirm()
        } finally {
            _state.update { it.copy(gate = if (isOwner) LockGate.Open else LockGate.Locked) }
        }
    }

    /** Android's PIN screen also sends the app to the background, so a running question goes on. */
    fun onAppHidden() = _state.update { if (it.isEnabled && it.gate == LockGate.Open) it.copy(gate = LockGate.Locked) else it }
}

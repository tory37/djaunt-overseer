package com.djaunt.overseer.mobile.theme

import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

private const val KEY_THEME = "theme"

class ThemeChoice(private val preferences: SharedPreferences) {
    private val _current = MutableStateFlow(OverseerTheme.entries.find { it.name == preferences.getString(KEY_THEME, null) } ?: OverseerTheme.Comic)
    val current: StateFlow<OverseerTheme> = _current

    fun choose(theme: OverseerTheme) {
        preferences.edit { putString(KEY_THEME, theme.name) }
        _current.value = theme
    }
}

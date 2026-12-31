package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.ScreenKey
import com.djaunt.overseer.mobile.screens.ScreenContent
import com.djaunt.overseer.mobile.screens.ScreenNotice
import com.djaunt.overseer.mobile.screens.SessionScreenModel
import kotlinx.coroutines.flow.first

private const val MAX_TYPED_CHARS = 4_000
private val LINE_BREAKS = Regex("[\r\n]+")

private val ScreenKey.label: String
    get() = if (this == ScreenKey.Escape) "Esc" else name

private fun ScreenNotice.message() = when (this) {
    ScreenNotice.ScreenChanged -> "The screen changed, so nothing was typed. Check it and try again."
    is ScreenNotice.InputFailed -> when (failure) {
        HostFailure.Unreachable -> "No answer from the PC. The input may have arrived, so check the screen first."
        else -> failure.messageForUser()
    }
}

private fun ScreenContent.Failed.message() =
    if (failure == HostFailure.HostTooOld) "Update Overseer on the PC to see the screen here." else failure.messageForUser()

/** Reads the screen only while it is on the phone's own screen. */
@Composable
fun SessionScreenPanel(model: SessionScreenModel, modifier: Modifier = Modifier) {
    val state by model.state.collectAsStateWithLifecycle()
    // Not saveable: Android would write it to disk, and it can be a password.
    var draft by remember(model) { mutableStateOf("") }
    var isDraftSent by remember(model) { mutableStateOf(false) }
    LifecycleStartEffect(model) {
        model.show()
        onStopOrDispose { model.hide() }
    }
    if (isDraftSent) {
        LaunchedEffect(model) {
            if (model.state.first { !it.isSending }.notice == null) draft = ""
            isDraftSent = false
        }
    }
    Column(modifier, Arrangement.spacedBy(8.dp)) {
        state.notice?.let {
            Text(it.message(), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = palette.warn, style = type.control)
        }
        when (val content = state.content) {
            ScreenContent.Loading -> Text("Loading the screen…", color = palette.muted, style = type.control)
            is ScreenContent.Failed -> {
                Text(content.message(), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = palette.warn, style = type.control)
                Action("Retry", icon = "retry", onClick = model::refresh)
            }
            is ScreenContent.Showing -> {
                ScreenText(content.text)
                ScreenKeys(state.canType) { model.press(it) }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    val edit = { text: String -> draft = text.replace(LINE_BREAKS, " ").take(MAX_TYPED_CHARS) }
                    Field(draft, edit, "Text to type", Modifier.weight(1f), enabled = !isDraftSent)
                    Action("Type", enabled = state.canType && draft.isNotEmpty()) { isDraftSent = model.type(draft) }
                }
            }
        }
    }
}

@Composable
private fun ScreenText(text: String) {
    val maxHeight = if (LocalWindowShort.current) 160.dp else 360.dp
    Box(
        Modifier.fillMaxWidth().heightIn(max = maxHeight).background(palette.bg, corner).border(1.dp, palette.line, corner)
            .testTag("session-screen").verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(12.dp),
    ) {
        Text(text, color = palette.text, style = type.code, softWrap = false)
    }
}

@Composable
private fun ScreenKeys(enabled: Boolean, press: (ScreenKey) -> Unit) {
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        maxItemsInEachRow = if (largeText) 2 else 4,
    ) {
        ScreenKey.entries.forEach { key ->
            Action(key.label, Modifier.weight(1f), enabled = enabled) { press(key) }
        }
    }
}

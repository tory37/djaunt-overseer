package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.screens.TerminalKey
import com.djaunt.overseer.mobile.screens.TerminalScreenModel
import com.djaunt.overseer.mobile.screens.TerminalStatus
import com.djaunt.overseer.mobile.screens.controlSequenceOf

@Composable
fun TerminalBody(model: TerminalScreenModel, modifier: Modifier, standIn: (@Composable (TerminalScreenModel, Modifier) -> Unit)? = null) {
    val status by model.status.collectAsStateWithLifecycle()
    var ctrl by rememberSaveable { mutableStateOf(false) }
    var failed by remember(model) { mutableStateOf(false) }
    var closed by remember(model) { mutableStateOf(false) }
    var attempt by remember(model) { mutableIntStateOf(0) }

    fun typeInput(text: String) {
        val input = if (ctrl) controlInput(text) else text
        ctrl = false
        failed = !model.type(input)
    }

    val message = when (val state = status) {
        is TerminalStatus.Ended -> "Terminal closed. Exit code ${state.exitCode}."
        is TerminalStatus.Unavailable -> state.failure.messageForUser()
        TerminalStatus.Connecting -> "Connecting..."
        TerminalStatus.Attached -> if (failed) "Input did not reach the PC." else null
    }
    BoxWithConstraints(modifier.background(palette.bg)) {
        val compact = maxHeight < 240.dp
        val statusHeight = (maxHeight / 3).coerceAtLeast(48.dp)
        Column {
            if (message != null || closed) {
                Row(
                    Modifier.fillMaxWidth().heightIn(max = statusHeight).verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        if (closed) "Terminal view closed." else message.orEmpty(),
                        modifier = Modifier.weight(1f).padding(vertical = 8.dp)
                            .semantics { liveRegion = LiveRegionMode.Polite },
                        color = palette.text,
                        style = type.control,
                    )
                    if (closed || status is TerminalStatus.Ended || status is TerminalStatus.Unavailable) {
                        Action("Retry") {
                            closed = false
                            failed = false
                            attempt++
                        }
                    }
                }
            }
            val screen = Modifier.fillMaxWidth().weight(1f).padding(horizontal = 16.dp, vertical = if (compact) 0.dp else 16.dp)
            when {
                standIn != null -> standIn(model, screen)
                closed -> Box(screen)
                else -> key(model, attempt) {
                    val scope = rememberCoroutineScope()
                    val colors = palette
                    val fontSize = with(LocalDensity.current) { type.code.fontSize.toDp().value }
                    val page = remember {
                        TerminalPage(model, scope, colors, fontSize, ::typeInput) { closed = true }
                    }
                    AndroidView(
                        factory = page::open,
                        modifier = screen,
                        onReset = null,
                        onRelease = {
                            page.close()
                            it.destroy()
                        },
                    )
                }
            }
            TerminalKeys(ctrl, compact) { key ->
                when (key) {
                    Key.Control -> ctrl = !ctrl
                    Key.Space -> typeInput(" ")
                    else -> {
                        ctrl = false
                        failed = !model.press(requireNotNull(key.code))
                    }
                }
            }
        }
    }
}

internal fun controlInput(text: String): String {
    if (text == " ") return "\u0000"
    return text.singleOrNull()?.let(::controlSequenceOf) ?: text
}

private enum class Key(val label: String, val code: TerminalKey? = null, val icon: String? = null) {
    Escape("Esc", TerminalKey.Escape),
    Tab("Tab", TerminalKey.Tab),
    Control("Ctrl"),
    Left("Left", TerminalKey.Left, "back"),
    Up("Up", TerminalKey.Up, "up"),
    Down("Down", TerminalKey.Down, "latest"),
    Right("Right", TerminalKey.Right, "forward"),
    Space("Space"),
    Enter("Enter", TerminalKey.Enter),
}

@Composable
private fun TerminalKeys(ctrl: Boolean, compact: Boolean, press: (Key) -> Unit) {
    val gap = 4.dp
    val rows = if (compact) listOf(Key.entries) else Key.entries.chunked(5)
    BoxWithConstraints(Modifier.fillMaxWidth().background(palette.surface).padding(horizontal = 16.dp).padding(top = 8.dp)) {
        val count = rows.first().size
        val cell = maxOf((maxWidth - gap * (count - 1)) / count, 48.dp)
        val minLabelWidth = with(LocalDensity.current) { type.control.fontSize.toDp() * 3.3f }
        Column(Modifier.horizontalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(gap)) {
            rows.forEach { keys ->
                Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                    keys.forEach { key ->
                        val width = when {
                            key == Key.Enter && !compact -> cell * 2 + gap
                            key.icon != null -> cell
                            else -> maxOf(cell, minLabelWidth)
                        }
                        TerminalButton(key, ctrl, Modifier.width(width)) { press(key) }
                    }
                }
            }
        }
    }
}

@Composable
private fun TerminalButton(key: Key, ctrl: Boolean, modifier: Modifier, press: () -> Unit) {
    if (key == Key.Enter) {
        Action(key.label, modifier, primary = true, onClick = press)
        return
    }
    val active = key == Key.Control && ctrl
    val color = if (active) palette.onAccent else palette.text
    Box(
        modifier.heightIn(min = 48.dp).clip(corner)
            .background(if (active) palette.accent else palette.raised)
            .clickable(role = Role.Button, onClick = press)
            .semantics {
                if (key.icon != null) contentDescription = key.label
                if (key == Key.Control) selected = active
            },
        contentAlignment = Alignment.Center,
    ) {
        if (key.icon != null) {
            Glyph(key.icon, color)
        } else {
            Text(key.label, color = color, style = type.control, textDecoration = if (active) TextDecoration.Underline else null)
        }
    }
}

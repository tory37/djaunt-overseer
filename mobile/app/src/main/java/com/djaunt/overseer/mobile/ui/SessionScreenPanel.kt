package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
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
private val polite = Modifier.semantics { liveRegion = LiveRegionMode.Polite }

private fun ScreenNotice.message() = when (this) {
    ScreenNotice.ScreenChanged -> "The screen changed, so nothing was typed."
    is ScreenNotice.InputFailed -> when (failure) {
        HostFailure.Unreachable -> "Input may have arrived. Check before retrying."
        else -> failure.messageForUser()
    }
}

private fun ScreenContent.Failed.message() =
    if (failure == HostFailure.HostTooOld) "Update Overseer on the PC to see the screen here." else failure.messageForUser()

@Composable
fun SessionScreenPanel(
    model: SessionScreenModel,
    modifier: Modifier = Modifier,
    aiName: String? = null,
    chatHeight: Dp = Dp.Infinity,
    canOpen: Boolean = false,
    openTerminal: (() -> Unit)? = null,
) {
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
    val chat = aiName != null
    BoxWithConstraints(if (chat) modifier.requestFrame() else modifier) {
        val wide = maxWidth >= 520.dp
        val height = if (chat) chatHeight - 32.dp else maxHeight
        val labelHeight = with(LocalDensity.current) { type.control.lineHeight.toDp() } + 16.dp
        val keyHeight = maxOf(56.dp, labelHeight)
        val secondaryHeight = maxOf(48.dp, labelHeight)
        val content = state.content
        if (content !is ScreenContent.Showing) {
            val scroll = if (chat) Modifier else Modifier.verticalScroll(rememberScrollState())
            Column(scroll.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
                if (aiName != null) ScreenHeading(aiName)
                InputNotice(state.notice)
                if (content is ScreenContent.Failed) {
                    Text(content.message(), polite, color = palette.warn, style = type.control)
                    Action("Retry", Modifier.fillMaxWidth(), icon = "retry", onClick = model::refresh)
                } else {
                    Text("Loading screen…", polite, color = palette.muted, style = type.control)
                }
                if (openTerminal != null) TerminalLink(canOpen, openTerminal)
            }
            return@BoxWithConstraints
        }

        val keysHeight = keyHeight + 4.dp + secondaryHeight
        val displayHeight = when {
            !chat -> height
            wide -> height.coerceAtLeast(200.dp)
            else -> (height - keysHeight - 12.dp).coerceAtLeast(200.dp)
        }
        val display: @Composable (Modifier) -> Unit = { area ->
            Column(area, Arrangement.spacedBy(12.dp)) {
                if (aiName != null) ScreenHeading(aiName)
                if (state.notice != null) {
                    InputNotice(state.notice)
                } else if (chat) {
                    Text(if (state.isSending) "Sending…" else "Answer it here", polite, style = type.row)
                }
                val lines = with(LocalDensity.current) { type.code.lineHeight.toDp() } * 12 + 24.dp
                ScreenText(content.text, Modifier.weight(1f, fill = !chat).height(lines))
            }
        }
        val controls: @Composable (Modifier) -> Unit = { area ->
            Column(area, Arrangement.spacedBy(12.dp)) {
                ScreenKeys(state.canType, keyHeight, secondaryHeight) { model.press(it) }
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    val hint = if (!chat && state.isSending) "Sending…" else "Type without Enter"
                    Text(hint, polite, color = palette.muted, style = type.label)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        val edit = { text: String -> draft = text.replace(LINE_BREAKS, " ").take(MAX_TYPED_CHARS) }
                        Field(draft, edit, "Text to type", Modifier.weight(1f), enabled = !isDraftSent)
                        Action("Type", Modifier.widthIn(min = 64.dp), enabled = state.canType && draft.isNotEmpty()) {
                            isDraftSent = model.type(draft)
                        }
                    }
                }
                if (openTerminal != null) TerminalLink(canOpen, openTerminal)
            }
        }
        val keys = if (chat) Modifier else Modifier.verticalScroll(rememberScrollState())
        if (wide) {
            val controlWidth = (maxWidth * 0.42f).coerceIn(296.dp, 400.dp)
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp)) {
                display(Modifier.weight(1f).heightIn(max = displayHeight))
                controls(keys.width(controlWidth))
            }
        } else {
            Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
                display(if (chat) Modifier.heightIn(max = displayHeight) else Modifier.weight(1f))
                controls(Modifier.heightIn(max = if (chat) Dp.Infinity else (height - 80.dp).coerceAtLeast(keyHeight)).then(keys))
            }
        }
    }
}

@Composable
private fun Modifier.requestFrame(): Modifier {
    val depth = LocalDesign.current.shadowOffsetDp.dp
    val ink = palette.ink
    return drawBehind {
        if (depth > 0.dp) drawRect(ink, Offset(depth.toPx(), depth.toPx()), size)
    }.background(palette.surface, corner).border(1.dp, palette.line, corner).padding(16.dp)
}

@Composable
private fun ScreenHeading(aiName: String) {
    Row(Modifier.semantics(mergeDescendants = true) {
        heading()
        liveRegion = LiveRegionMode.Polite
    }, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Glyph("terminal", palette.accent)
        Text("$aiName · Needs an answer".uppercase(), color = palette.accent, style = type.label,
            fontWeight = FontWeight.Bold, letterSpacing = 0.06.em)
    }
}

@Composable
private fun InputNotice(notice: ScreenNotice?) {
    if (notice == null) return
    val color = if (notice == ScreenNotice.ScreenChanged) palette.info else palette.warn
    Text(notice.message(), polite, color = color, style = type.control)
}

@Composable
private fun TerminalLink(enabled: Boolean, open: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(corner).clickable(enabled, role = Role.Button, onClick = open),
        Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
    ) {
        val color = if (enabled) palette.info else palette.muted
        Glyph("terminal", color)
        Text("Open terminal", color = color, style = type.control)
    }
}

@Composable
private fun ScreenText(text: String, modifier: Modifier) {
    val vertical = rememberScrollState(Int.MAX_VALUE)
    val horizontal = rememberScrollState()
    val colors = palette
    var previousHeight by remember { mutableIntStateOf(0) }
    LaunchedEffect(vertical.viewportSize) {
        val lostHeight = previousHeight - vertical.viewportSize
        if (lostHeight > 0 && vertical.maxValue - vertical.value <= lostHeight) {
            vertical.scrollTo(vertical.maxValue)
        }
        previousHeight = vertical.viewportSize
    }
    var revision by remember { mutableIntStateOf(0) }
    LaunchedEffect(text) { revision++ }
    Box(modifier.fillMaxWidth().clip(corner).background(colors.raised)) {
        Box(
            Modifier.fillMaxSize().testTag("session-screen").verticalScroll(vertical).horizontalScroll(horizontal).padding(12.dp),
        ) {
            Text(text, color = colors.text, style = type.code, softWrap = false)
        }
        Spacer(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(8.dp)
                .semantics {
                    liveRegion = LiveRegionMode.Polite
                    if (revision > 1) contentDescription = "Screen update ${revision - 1}"
                }.drawBehind {
                    val range = horizontal.maxValue
                    if (range <= 0) return@drawBehind
                    val thumb = maxOf(24.dp.toPx(), size.width * size.width / (size.width + range))
                    val left = (size.width - thumb) * horizontal.value / range
                    drawRect(colors.line, size = Size(size.width, 4.dp.toPx()))
                    drawRect(colors.muted, Offset(left, 0f), Size(thumb, 4.dp.toPx()))
                },
        )
    }
}

@Composable
private fun ScreenKeys(enabled: Boolean, keyHeight: Dp, secondaryHeight: Dp, press: (ScreenKey) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
            val arrow = Modifier.weight(1f).height(keyHeight)
            Arrow("up", ScreenKey.Up, arrow, enabled, press)
            Arrow("latest", ScreenKey.Down, arrow, enabled, press)
            Action("Esc", Modifier.weight(1.3f).height(keyHeight), enabled = enabled) { press(ScreenKey.Escape) }
            Action("Enter", Modifier.weight(2.1f).height(keyHeight), primary = true, enabled = enabled) { press(ScreenKey.Enter) }
        }
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
            val arrow = Modifier.weight(1f).height(secondaryHeight)
            Arrow("back", ScreenKey.Left, arrow, enabled, press)
            Arrow("forward", ScreenKey.Right, arrow, enabled, press)
            Action("Tab", Modifier.weight(1.3f).height(secondaryHeight), enabled = enabled) { press(ScreenKey.Tab) }
            Action("Space", Modifier.weight(2.1f).height(secondaryHeight), enabled = enabled) { press(ScreenKey.Space) }
        }
    }
}

@Composable
private fun Arrow(icon: String, key: ScreenKey, modifier: Modifier, enabled: Boolean, press: (ScreenKey) -> Unit) {
    val main = key == ScreenKey.Up || key == ScreenKey.Down
    val style = if (main) Modifier.background(palette.raised) else Modifier.border(1.dp, palette.line, corner)
    Box(
        modifier.clip(corner).then(style).clickable(enabled, role = Role.Button) { press(key) }
            .semantics { contentDescription = key.name },
        contentAlignment = Alignment.Center,
    ) {
        Glyph(icon, if (enabled) palette.text else palette.muted, if (main) 24 else 20)
    }
}

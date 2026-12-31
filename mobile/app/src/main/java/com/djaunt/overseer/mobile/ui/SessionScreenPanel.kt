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
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Constraints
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first

private const val MAX_TYPED_CHARS = 4_000
private const val MIN_LINES = 3
private const val STANDS_STILL_MS = 3_000L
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

/** Kept in memory only, because Android would write saved state to disk and this can be a password. */
class ScreenDraft {
    var text by mutableStateOf("")
    var isSent by mutableStateOf(false)
}

/** [needsAnswer] is false when the session may have gone on since. */
@Composable
fun SessionScreenPanel(
    model: SessionScreenModel,
    modifier: Modifier = Modifier,
    aiName: String? = null,
    chatHeight: Dp = Dp.Infinity,
    canOpen: Boolean = false,
    openTerminal: (() -> Unit)? = null,
    needsAnswer: Boolean = true,
    draft: ScreenDraft = remember(model) { ScreenDraft() },
) {
    val state by model.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(model) {
        model.show()
        onStopOrDispose { model.hide() }
    }
    if (draft.isSent) {
        LaunchedEffect(model, draft) {
            if (model.state.first { !it.isSending }.notice == null) draft.text = ""
            draft.isSent = false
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
                if (aiName != null) ScreenHeading(aiName, needsAnswer)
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
            if (aiName == null) {
                ScreenText(content.text, area)
            } else {
                val line = with(LocalDensity.current) { type.code.lineHeight.toDp() }
                HeadedScreen(displayHeight, line * MIN_LINES + 24.dp, area, header = {
                    ScreenHeading(aiName, needsAnswer)
                    val title = if (needsAnswer) "Answer it here" else "What its terminal shows"
                    if (state.notice != null) {
                        InputNotice(state.notice)
                    } else {
                        Text(if (state.isSending) "Sending…" else title, polite, style = type.row)
                    }
                }) {
                    ScreenText(content.text, Modifier.height(line * 12 + 24.dp))
                }
            }
        }
        val controls: @Composable (Modifier) -> Unit = { area ->
            Column(area, Arrangement.spacedBy(12.dp)) {
                ScreenKeys(state.canType, keyHeight, secondaryHeight) { model.press(it) }
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (!chat && state.notice != null) {
                        InputNotice(state.notice)
                    } else {
                        val hint = if (!chat && state.isSending) "Sending…" else "Type without Enter"
                        Text(hint, polite, color = palette.muted, style = type.label)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        val edit = { text: String -> draft.text = text.replace(LINE_BREAKS, " ").take(MAX_TYPED_CHARS) }
                        Field(draft.text, edit, "Text to type", Modifier.weight(1f), enabled = !draft.isSent, isExact = true)
                        Action("Type", Modifier.widthIn(min = 64.dp), enabled = state.canType && draft.text.isNotEmpty()) {
                            draft.isSent = model.type(draft.text)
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
                display(if (chat) Modifier.weight(1f) else Modifier.weight(1f).height(displayHeight))
                controls(keys.width(controlWidth))
            }
        } else {
            Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
                display(if (chat) Modifier else Modifier.weight(1f))
                controls(Modifier.heightIn(max = if (chat) Dp.Infinity else (height - 80.dp).coerceAtLeast(keyHeight)).then(keys))
            }
        }
    }
}

/** Fits [maxHeight], unless a long header would leave the screen less than [minScreen]. */
@Composable
private fun HeadedScreen(
    maxHeight: Dp, minScreen: Dp, modifier: Modifier, header: @Composable () -> Unit, screen: @Composable () -> Unit,
) {
    Layout(listOf({ Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { header() } }, screen), modifier) { (headers, screens), constraints ->
        val free = constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity)
        val top = headers.single().measure(free)
        val screenTop = top.height + 12.dp.roundToPx()
        val room = maxOf(maxHeight.roundToPx() - screenTop, minScreen.roundToPx())
        val shown = screens.single().measure(free.copy(maxHeight = room))
        layout(constraints.maxWidth, screenTop + shown.height) {
            top.placeRelative(0, 0)
            shown.placeRelative(0, screenTop)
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
private fun ScreenHeading(aiName: String, needsAnswer: Boolean) {
    Row(Modifier.semantics(mergeDescendants = true) {
        heading()
        liveRegion = LiveRegionMode.Polite
    }, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Glyph("terminal", palette.accent)
        Text("$aiName · ${if (needsAnswer) "Needs an answer" else "Screen"}".uppercase(), color = palette.accent, style = type.label,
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
    var previousEnd by remember { mutableIntStateOf(0) }
    LaunchedEffect(vertical.maxValue) {
        val wasAtEnd = vertical.value >= previousEnd
        previousEnd = vertical.maxValue
        if (wasAtEnd) vertical.scrollTo(vertical.maxValue)
    }
    var announcedText by remember { mutableStateOf(text) }
    var updates by remember { mutableIntStateOf(0) }
    LaunchedEffect(text) {
        if (text == announcedText) return@LaunchedEffect
        // A spinner or a timer would make TalkBack speak after every read.
        delay(STANDS_STILL_MS)
        announcedText = text
        updates++
    }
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
                    if (updates > 0) contentDescription = "Screen update $updates"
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

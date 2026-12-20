package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.ContextUse
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.ChatStatus
import com.djaunt.overseer.mobile.screens.GroupsScreenModel
import com.djaunt.overseer.mobile.screens.SessionAction
import com.djaunt.overseer.mobile.screens.SessionRow
import kotlinx.coroutines.CoroutineScope

@Composable
internal fun ChatBody(
    model: ChatScreenModel,
    draft: String,
    edit: (String) -> Unit,
    menu: Boolean,
    closeMenu: () -> Unit,
    terminal: () -> Unit,
    pair: () -> Unit,
    update: () -> Unit,
    back: () -> Unit,
    pcName: String = "this PC",
    askDrafts: AskDrafts = remember(model) { AskDrafts() },
    pickerScope: CoroutineScope = rememberCoroutineScope(),
    signIn: () -> Unit = {},
    groups: GroupsScreenModel,
) {
    val state by model.state.collectAsStateWithLifecycle()
    if (state.isRemoved) {
        LaunchedEffect(model) {
            closeMenu()
            back()
        }
        return
    }
    val session = state.session
    val isEnding = state.pendingAction == SessionAction.Remove
    var commands by rememberSaveable { mutableStateOf(false) }
    var picking by rememberSaveable { mutableStateOf(false) }
    val hasCards = state.asks.isNotEmpty()
    val canCompose = !isEnding && !hasCards && session?.canPrompt == true && !session.isSuspended &&
        (state.status == ChatStatus.Showing || state.status == ChatStatus.Empty)
    LaunchedEffect(canCompose) {
        if (!canCompose) {
            commands = false
            picking = false
        }
    }
    AttachmentPicker(model, pickerScope, picking && canCompose) { picking = false }
    // The live chat can disappear before the PC replies to the removal request.
    val display = if (isEnding || (hasCards && state.status != ChatStatus.SessionGone)) ChatStatus.Showing else state.status
    when (val status = display) {
        ChatStatus.SessionGone -> Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Title("Session gone")
            Text("This session is no longer on the PC.")
            Action("Back to sessions", Modifier.fillMaxWidth(), primary = true, onClick = back)
        }
        ChatStatus.Loading -> Text("Loading messages…", Modifier.padding(16.dp), color = palette.muted)
        is ChatStatus.Unavailable -> Column(Modifier.verticalScroll(rememberScrollState())) {
            Problem(status.failure, model::retryConnection, pair, update)
        }
        ChatStatus.Empty, ChatStatus.Showing -> BoxWithConstraints(Modifier.fillMaxSize()) {
            val warningLimit = maxHeight / 3
            val available = if (state.connectionFailure == null) maxHeight else maxHeight - warningLimit
            val compact = maxWidth >= 600.dp && available < 420.dp
            Column {
                state.connectionFailure?.let {
                    Column(Modifier.heightIn(max = warningLimit).verticalScroll(rememberScrollState())) {
                        Problem(it, model::retryConnection, pair, update)
                    }
                }
                Conversation(state, model, terminal, pcName, askDrafts, signIn)
                if (isEnding) {
                    Text("Ending the session…", Modifier.fillMaxWidth().background(palette.surface)
                        .padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite }, color = palette.muted)
                } else if (session != null && !hasCards) {
                    Composer(model, state, session, draft, edit, compact, available, { picking = true }) {
                        model.loadCommands()
                        commands = true
                    }
                }
            }
        }
    }
    val removable = state.removableSession
    var isConfirming by remember(removable?.id) { mutableStateOf(false) }
    var isMoving by rememberSaveable(session?.id) { mutableStateOf(false) }
    if (isMoving && session != null && state.status != ChatStatus.SessionGone) {
        MoveToGroup(groups, session) { isMoving = false }
    } else if (isConfirming && removable != null) {
        ConfirmRemoval(removable, { isConfirming = false }) {
            if (isConfirming && model.state.value.removableSession?.id == removable.id) {
                isConfirming = false
                model.removeSession()
            }
        }
    } else if (menu) {
        Sheet("Session actions", closeMenu) {
            when {
                state.pendingAction != null -> Text("Waiting for the PC…")
                state.status == ChatStatus.SessionGone -> Text("Session gone.")
                session == null -> Text("Session unavailable.")
                session.isReadOnly -> Text("Running outside the host. Take it over to send prompts.")
                else -> {
                    if (session.canResume) CommandRow("play", "Resume") {
                        closeMenu()
                        model.resume()
                    }
                    if (session.canSuspend) CommandRow("pause", "Suspend") {
                        closeMenu()
                        model.suspendSession()
                    }
                    if (session.canOpenTerminal) CommandRow("terminal", "Open terminal") {
                        closeMenu()
                        terminal()
                    }
                }
            }
            val groupState by groups.state.collectAsStateWithLifecycle()
            if (groupState.canEdit && session != null && state.status != ChatStatus.SessionGone && state.pendingAction == null) {
                CommandRow("folder", "Move to group") {
                    closeMenu()
                    groups.dismissEdit()
                    isMoving = true
                }
            }
            if (removable != null) {
                HorizontalDivider(Modifier.padding(vertical = 12.dp), color = palette.line)
                CommandRow("trash", "Kill and Remove", isDestructive = true) {
                    closeMenu()
                    isConfirming = true
                }
            }
        }
    }
    if (commands && canCompose) {
        CommandSheet(state.commands, "Send", { commands = false }, model::sendPrompt, state::canSend)
    }
    state.actionFailure?.let {
        Sheet("Action failed", model::dismissActionFailure) { Text(it.messageForUser()) }
    }
}

private val ChatState.removableSession: SessionRow?
    get() = session?.takeIf { it.canRemove && pendingAction == null && status != ChatStatus.SessionGone && !isRemoved }

@Composable
private fun ConfirmRemoval(session: SessionRow, close: () -> Unit, confirm: () -> Unit) {
    Sheet("Kill and Remove", close) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(session.title, style = type.row)
            Text(if (session.isSuspended) {
                "This takes the session off the list here and in VS Code. The chat stays saved on the PC."
            } else {
                "This ends the session now, even in the middle of a turn, and takes it off the list here and in VS Code. " +
                    "The chat stays saved on the PC."
            })
            Action("Kill and Remove", Modifier.fillMaxWidth(), isDestructive = true, onClick = confirm)
            Action("Keep session", Modifier.fillMaxWidth(), onClick = close)
        }
    }
}

@Composable
private fun Composer(
    model: ChatScreenModel,
    state: ChatState,
    session: SessionRow,
    draft: String,
    edit: (String) -> Unit,
    compact: Boolean,
    available: Dp,
    attach: () -> Unit,
    commands: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().background(palette.surface)) {
        Chomper(session, isOnline = state.connectionFailure == null)
        TakeOverProblem(session)
        when {
            session.isReadOnly -> TakeOverFooter(model, state, session)
            session.canResume -> Action(
                "Resume session", Modifier.fillMaxWidth().padding(16.dp, 12.dp), primary = true,
                enabled = state.pendingAction == null, icon = "play", onClick = model::resume,
            )
            session.canPrompt && !session.isSuspended -> {
                if (state.attachments.isNotEmpty()) {
                    AttachedFiles(state.attachments, model, available)
                }
                val hint = if (compact && largeText) "Message…" else "Message ${session.ai.displayName}…"
                val lines = when {
                    compact -> if (largeText || available < 220.dp) 1 else 2
                    available < 310.dp || (state.attachments.isNotEmpty() && largeText) -> 2
                    else -> 4
                }
                PromptRow(
                    compact,
                    context = session.context.takeUnless { session.isCompacting },
                    field = { Field(draft, edit, hint, lines = lines, singleLine = false) },
                    tools = {
                        Tool("plus", "Attach files", attach)
                        Tool("bolt", "Quick commands", commands)
                    },
                    button = {
                        val button = Modifier.width(promptButtonWidth())
                        if (session.canStop && draft.isBlank() && state.attachments.isEmpty()) {
                            val canStop = tapsReady() && state.pendingAction == null
                            Action("Stop", button, enabled = canStop, icon = "stop", onClick = model::stop)
                        } else {
                            Action("Send", button, primary = true, enabled = state.canSend(draft) && state.pendingAction == null, icon = "send") {
                                val current = model.state.value
                                if (current.pendingAction == null && current.canSend(draft)) {
                                    model.sendPrompt(draft)
                                    edit("")
                                }
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun promptButtonWidth(): Dp {
    val measurer = rememberTextMeasurer()
    val style = type.control.copy(fontWeight = FontWeight.Bold)
    val labelWidth = maxOf(measurer.measure("Send", style).size.width, measurer.measure("Stop", style).size.width)
    val iconAndPadding = 20.dp + 8.dp + 16.dp
    return maxOf(92.dp, with(LocalDensity.current) { labelWidth.toDp() } + iconAndPadding)
}

// The keyboard can make a wide screen short enough for the compact form. The field is the same node in both forms, because a
// new one would lose focus and close the keyboard again.
@Composable
private fun PromptRow(
    compact: Boolean,
    context: ContextUse?,
    field: @Composable () -> Unit,
    tools: @Composable RowScope.() -> Unit,
    button: @Composable () -> Unit,
) {
    Layout(
        content = {
            Box { field() }
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), content = tools)
            Box { if (context != null) ContextMeter(context, compact) }
            Box { button() }
        },
        modifier = Modifier.fillMaxWidth().padding(16.dp, 4.dp),
    ) { (fieldPart, toolsPart, meterPart, buttonPart), constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val gap = 4.dp.roundToPx()
        val width = constraints.maxWidth
        val toolRow = toolsPart.measure(loose)
        val action = buttonPart.measure(loose)
        val freeWidth = (width - toolRow.width - action.width - 2 * gap).coerceAtLeast(0)
        val reserved = if (compact) 200.dp.roundToPx() + gap else 0
        val meter = meterPart.measure(loose.copy(maxWidth = (freeWidth - reserved).coerceAtLeast(0)))
        val meterSpace = if (meter.width > 0) meter.width + gap else 0
        val fieldWidth = if (compact) freeWidth - meterSpace else width
        val prompt = fieldPart.measure(loose.copy(minWidth = fieldWidth, maxWidth = fieldWidth))
        val rowHeight = maxOf(toolRow.height, action.height, meter.height, if (compact) prompt.height else 0)
        val rowTop = if (compact) 0 else 4.dp.roundToPx() + prompt.height + 4.dp.roundToPx()
        fun centered(height: Int) = rowTop + (rowHeight - height) / 2
        layout(width, rowTop + rowHeight) {
            if (compact) {
                prompt.placeRelative(toolRow.width + gap, centered(prompt.height))
            } else {
                prompt.placeRelative(0, 4.dp.roundToPx())
            }
            toolRow.placeRelative(0, centered(toolRow.height))
            val meterX = if (compact) width - action.width - gap - meter.width
                else toolRow.width + gap + (freeWidth - meter.width) / 2
            meter.placeRelative(meterX, centered(meter.height))
            action.placeRelative(width - action.width, centered(action.height))
        }
    }
}

@Composable
private fun ContextMeter(context: ContextUse, compact: Boolean) {
    val percent = context.usedPercent.toInt().coerceIn(0, 100)
    val color = when {
        context.usedPercent >= 92 -> palette.bad
        context.usedPercent >= 80 -> palette.warn
        else -> palette.muted
    }
    val style = type.label
    val measurer = rememberTextMeasurer()
    BoxWithConstraints {
        fun fits(text: String) = measurer.measure(text, style).size.width <= constraints.maxWidth
        val label = when {
            !compact && fits("Context $percent%") -> "Context $percent%"
            fits("$percent%") -> "$percent%"
            else -> return@BoxWithConstraints
        }
        val tokens = if (context.tokens >= 1000) "${context.tokens / 1000} thousand" else context.tokens.toString()
        Column(
            Modifier.width(IntrinsicSize.Max).clearAndSetSemantics {
                contentDescription = "Context $percent percent full, $tokens tokens"
            },
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(label, color = color, style = style, maxLines = 1)
            if (!compact) {
                Box(Modifier.fillMaxWidth().height(4.dp).background(palette.line)) {
                    Box(Modifier.fillMaxWidth(percent / 100f).height(4.dp).background(color))
                }
            }
        }
    }
}

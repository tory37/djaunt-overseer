package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.ChatStatus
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
) {
    val state by model.state.collectAsStateWithLifecycle()
    val session = state.session
    var commands by rememberSaveable { mutableStateOf(false) }
    var picking by rememberSaveable { mutableStateOf(false) }
    val hasCards = state.asks.isNotEmpty()
    val canCompose = !hasCards && session?.canPrompt == true && !session.isSuspended &&
        (state.status == ChatStatus.Showing || state.status == ChatStatus.Empty)
    LaunchedEffect(canCompose) {
        if (!canCompose) {
            commands = false
            picking = false
        }
    }
    AttachmentPicker(model, pickerScope, picking && canCompose) { picking = false }
    val display = if (hasCards && state.status != ChatStatus.SessionGone) ChatStatus.Showing else state.status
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
                if (session != null && !hasCards) {
                    Composer(model, state, session, draft, edit, compact, available, { picking = true }) {
                        model.loadCommands()
                        commands = true
                    }
                }
            }
        }
    }
    if (menu) {
        Sheet("Session actions", closeMenu) {
            when {
                state.status == ChatStatus.SessionGone -> Text("Session gone.")
                session == null -> Text("Session unavailable.")
                session.isReadOnly -> Text("Running outside the host. Take it over to manage it here.")
                state.pendingAction != null -> Text("Waiting for the PC…")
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
        }
    }
    if (commands && canCompose) {
        CommandSheet(state.commands, "Send", { commands = false }, model::sendPrompt, state::canSend)
    }
    state.actionFailure?.let {
        Sheet("Action failed", model::dismissActionFailure) { Text(it.messageForUser()) }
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
        RuleLine()
        TakeOverProblem(session)
        when {
            session.isReadOnly -> TakeOverFooter(model, state, session)
            session.canResume -> Action(
                "Resume session", Modifier.fillMaxWidth().padding(16.dp, 12.dp), primary = true,
                enabled = state.pendingAction == null, icon = "play", onClick = model::resume,
            )
            session.canPrompt && !session.isSuspended -> {
                if (state.attachments.isNotEmpty()) {
                    AttachedFiles(state.attachments, model, available, session.canStop)
                }
                val hint = if (compact && largeText) "Message…" else "Message ${session.ai.displayName}…"
                val lines = when {
                    compact -> if (largeText || available < 220.dp) 1 else 2
                    available < 310.dp || (state.attachments.isNotEmpty() && largeText) -> 2
                    else -> 4
                }
                PromptRow(
                    compact,
                    field = { Field(draft, edit, hint, lines = lines, singleLine = false) },
                    tools = {
                        Tool("plus", "Attach files", attach)
                        Tool("bolt", "Quick commands", commands)
                    },
                    button = {
                        val button = Modifier.widthIn(min = 92.dp)
                        if (session.canStop) {
                            Action("Stop", button, enabled = state.pendingAction == null, icon = "stop", onClick = model::stop)
                        } else {
                            Action("Send", button, primary = true, enabled = state.canSend(draft) && state.pendingAction == null, icon = "send") {
                                model.sendPrompt(draft)
                                edit("")
                            }
                        }
                    },
                )
            }
        }
    }
}

// The keyboard can make a wide screen short enough for the compact form. The field is the same node in both forms, because a
// new one would lose focus and close the keyboard again.
@Composable
private fun PromptRow(
    compact: Boolean,
    field: @Composable () -> Unit,
    tools: @Composable RowScope.() -> Unit,
    button: @Composable () -> Unit,
) {
    Layout(
        content = {
            Box { field() }
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), content = tools)
            Box { button() }
        },
        modifier = Modifier.fillMaxWidth().padding(16.dp, 4.dp),
    ) { (fieldPart, toolsPart, buttonPart), constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val gap = 4.dp.roundToPx()
        val width = constraints.maxWidth
        val toolRow = toolsPart.measure(loose)
        val action = buttonPart.measure(loose)
        val fieldWidth = if (compact) (width - toolRow.width - action.width - 2 * gap).coerceAtLeast(0) else width
        val prompt = fieldPart.measure(loose.copy(minWidth = fieldWidth, maxWidth = fieldWidth))
        val rowHeight = maxOf(toolRow.height, action.height, if (compact) prompt.height else 0)
        val rowTop = if (compact) 0 else 4.dp.roundToPx() + prompt.height + 4.dp.roundToPx()
        fun centered(height: Int) = rowTop + (rowHeight - height) / 2
        layout(width, rowTop + rowHeight) {
            if (compact) {
                prompt.placeRelative(toolRow.width + gap, centered(prompt.height))
            } else {
                prompt.placeRelative(0, 4.dp.roundToPx())
            }
            toolRow.placeRelative(0, centered(toolRow.height))
            action.placeRelative(width - action.width, centered(action.height))
        }
    }
}

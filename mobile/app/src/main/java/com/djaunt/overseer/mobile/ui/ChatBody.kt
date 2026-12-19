package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.ChatStatus
import com.djaunt.overseer.mobile.screens.SessionRow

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
) {
    val state by model.state.collectAsStateWithLifecycle()
    val session = state.session
    var commands by rememberSaveable { mutableStateOf(false) }
    val pending = state.openAsks.isNotEmpty()
    val hasCards = state.asks.isNotEmpty()
    LaunchedEffect(pending) { if (pending) commands = false }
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
            val compact = maxHeight < 310.dp
            val warningLimit = maxHeight / 3
            Column {
                state.connectionFailure?.let {
                    Column(Modifier.heightIn(max = warningLimit).verticalScroll(rememberScrollState())) {
                        Problem(it, model::retryConnection, pair, update)
                    }
                }
                Conversation(state, model, terminal, pcName, askDrafts)
                if (session != null && !hasCards) {
                    Composer(model, state, session, draft, edit, compact) {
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
                session.isReadOnly -> Text("Running outside the host. Use the PC to manage this session.")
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
    if (commands && !pending && session?.canPrompt == true && state.status != ChatStatus.SessionGone) {
        CommandSheet(state.commands, "Send", { commands = false }, model::sendPrompt)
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
    commands: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().background(palette.surface)) {
        RuleLine()
        when {
            session.isReadOnly -> Column(Modifier.padding(16.dp, 8.dp)) {
                Text("Read only", style = type.row, color = palette.warn)
                Text("Running outside the host. Reply on the PC.", style = type.control, color = palette.muted)
            }
            session.canResume -> Action(
                "Resume session", Modifier.fillMaxWidth().padding(16.dp, 12.dp), primary = true,
                enabled = state.pendingAction == null, icon = "play", onClick = model::resume,
            )
            session.canPrompt -> {
                val hint = "Message ${session.ai.displayName}…"
                if (!compact) Field(draft, edit, hint, Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp), lines = 4)
                Row(
                    Modifier.fillMaxWidth().padding(16.dp, 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Tool("bolt", "Quick commands", commands)
                    if (compact) Field(draft, edit, hint, Modifier.weight(1f), lines = 2)
                    else Spacer(Modifier.weight(1f))
                    val button = Modifier.widthIn(min = 92.dp)
                    if (session.canStop) {
                        Action("Stop", button, enabled = state.pendingAction == null, icon = "stop", onClick = model::stop)
                    } else {
                        Action("Send", button, primary = true, enabled = draft.isNotBlank() && state.pendingAction == null, icon = "send") {
                            model.sendPrompt(draft)
                            edit("")
                        }
                    }
                }
            }
        }
    }
}

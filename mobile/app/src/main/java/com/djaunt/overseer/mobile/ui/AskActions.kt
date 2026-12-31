package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import com.djaunt.overseer.mobile.api.AskOutcome
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.api.QuestionAnswer
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.connection.AskStatus
import com.djaunt.overseer.mobile.connection.SendStatus
import com.djaunt.overseer.mobile.connection.accepts
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.SessionAction
import com.djaunt.overseer.mobile.screens.SessionScreenModel
import kotlinx.coroutines.delay

private const val TAP_GUARD_MS = 500L
internal const val MAX_DENIAL_LENGTH = 4_000

internal val ChatState.openAsks get() = asks.filterNot { it.status is AskStatus.Closed }

internal val ChatState.hasBlockedPrompt get() = outgoing.any { (it.status as? SendStatus.Failed)?.needsTerminal == true }

/** An open ask comes first: the computer types nothing until it is answered. */
internal val ChatState.offersScreen
    get() = openAsks.isEmpty() && session?.canOpenTerminal == true && (session.needsScreen || hasBlockedPrompt)

internal class AskEntry : ViewModel() {
    val drafts = AskDrafts()
}

internal class AskDrafts {
    val entries = mutableMapOf<PhoneAsk, AskDraft>()
    var selected by mutableStateOf<String?>(null)
}

internal class AskDraft(ask: PhoneAsk) {
    var showMessage by mutableStateOf(false)
    var message by mutableStateOf("")
    val answers = List((ask as? PhoneAsk.Question)?.questions.orEmpty().size) { QuestionAnswer() }.toMutableStateList()
}

internal fun AskStatus.Closed.summary() = when (outcome) {
    AskOutcome.Allowed -> if (isByThisPhone) "Allowed" else "Allowed elsewhere"
    AskOutcome.Denied -> if (isByThisPhone) "Denied" else "Denied elsewhere"
    AskOutcome.Answered -> if (isByThisPhone) "Answered" else "Answered elsewhere"
    AskOutcome.Withdrawn -> "Answered elsewhere or withdrawn"
    AskOutcome.MovedToTerminal -> "Moved to terminal"
    AskOutcome.Expired -> "Request expired. Check the terminal."
    AskOutcome.Unknown -> "Request closed. The result is unknown."
}

@Composable
internal fun ColumnScope.Conversation(
    state: ChatState,
    model: ChatScreenModel,
    terminal: () -> Unit,
    pcName: String,
    drafts: AskDrafts,
    signIn: () -> Unit,
    screen: SessionScreenModel?,
) {
    val pending = state.openAsks
    val current = pending.find { it.ask.askId == drafts.selected } ?: pending.firstOrNull()
    val closed = state.asks.filter { it.status is AskStatus.Closed }
    val isEnding = state.pendingAction == SessionAction.Remove
    val card = if (isEnding) null else current ?: closed.lastOrNull()
    val offeredScreen = screen?.takeIf { !isEnding && state.offersScreen }
    val request = if (card == null && offeredScreen == null) null else OpenRequest(card, offeredScreen != null)
    val aiName = state.session?.ai?.displayName ?: "AI"
    val draft = card?.let { drafts.entries.getOrPut(it.ask) { AskDraft(it.ask) } }
    val offline = state.connectionFailure != null
    val canOpen = !offline && state.session?.canOpenTerminal == true
    LaunchedEffect(state.asks) {
        drafts.entries.keys.retainAll(state.asks.map { it.ask }.toSet())
        if (drafts.selected != current?.ask?.askId) drafts.selected = null
    }

    ChatHistory(state, model, terminal, Modifier.weight(1f).fillMaxWidth(), request, signIn) {
        if (card != null && draft != null) key(card.ask) {
            Column(Modifier.semantics { isTraversalGroup = true }, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                closed.filterNot { it == card }.forEach {
                    val summary = (it.status as AskStatus.Closed).summary()
                    Text("Previous request · $summary", Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        color = palette.info, style = type.control)
                }
                if (pending.size > 1) {
                    val index = pending.indexOf(card)
                    val enabled = !offline && card.status != AskStatus.Sending
                    FlowRow(Modifier.semantics {
                        isTraversalGroup = true
                        traversalIndex = 1f
                    },
                        verticalArrangement = Arrangement.spacedBy(8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text("${index + 1} of ${pending.size}", Modifier.align(Alignment.CenterVertically)
                            .semantics { liveRegion = LiveRegionMode.Polite }, style = type.row)
                        if (index > 0) Action("Previous", icon = "back", enabled = enabled) {
                            drafts.selected = pending[index - 1].ask.askId
                        }
                        if (index < pending.lastIndex) Action("Next", icon = "forward", enabled = enabled) {
                            drafts.selected = pending[index + 1].ask.askId
                        }
                    }
                }
                AskPaper(card, draft, aiName, online = !offline)
            }
        }
        if (offeredScreen != null) {
            Column(Modifier.padding(top = if (card == null) 0.dp else 16.dp), Arrangement.spacedBy(12.dp)) {
                Text("$aiName may be asking something. Answer it here.", style = type.row)
                SessionScreenPanel(offeredScreen, Modifier.fillMaxWidth())
                Action("Open terminal", Modifier.fillMaxWidth(), enabled = canOpen, icon = "terminal", onClick = terminal)
            }
        }
    }
    if (current == null && card != null) {
        val outcome = (card.status as AskStatus.Closed).outcome
        val inTerminal = outcome == AskOutcome.Expired || outcome == AskOutcome.MovedToTerminal
        Dock {
            Action("Back to chat", Modifier.weight(1f), primary = !inTerminal || offeredScreen != null) { model.dismissAsk(card.ask.askId) }
            if (inTerminal && offeredScreen == null) Action("Open terminal", Modifier.weight(1f), true, canOpen, onClick = terminal)
        }
    } else if (current != null && draft != null) {
        key(current, offline, pcName, model) {
            AskActions(current, draft, model, aiName, pcName, offline, canOpen, terminal)
        }
    }
}

@Composable
internal fun tapsReady(): Boolean {
    var ready by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        withFrameNanos { }
        delay(TAP_GUARD_MS)
        ready = true
    }
    return ready
}

@Composable
private fun AskActions(
    card: AskCard,
    draft: AskDraft,
    model: ChatScreenModel,
    aiName: String,
    pcName: String,
    offline: Boolean,
    canOpen: Boolean,
    terminal: () -> Unit,
) {
    val ask = card.ask
    var confirming by remember { mutableStateOf(false) }
    var submitted by remember { mutableStateOf(false) }
    // A fast retry can fail identically before Compose observes the intermediate Sending state.
    LaunchedEffect(submitted) {
        if (submitted && card.status is AskStatus.Failed) {
            delay(TAP_GUARD_MS)
            submitted = false
        }
    }
    val ready = key(confirming) { tapsReady() } && !submitted && !offline && card.status != AskStatus.Sending
    fun current(): Boolean {
        val latest = model.state.value
        return ready && !submitted && latest.connectionFailure == null && card in latest.asks
    }
    fun submit(send: () -> Unit) {
        if (!current()) return
        submitted = true
        confirming = false
        send()
    }
    val cut = ask is PhoneAsk.Permission && ask.incomplete
    val allow = card.canAllow && !cut
    Dock {
        if (card.canDeny || card.status == AskStatus.Sending && ask !is PhoneAsk.Unknown) {
            Action("Deny", Modifier.weight(1f), enabled = ready && card.canDeny && draft.message.length <= MAX_DENIAL_LENGTH,
                icon = if (largeText) null else "x") {
                submit { model.deny(ask.askId, draft.message) }
            }
        }
        val button = Modifier.weight(if (largeText) 1.4f else 1f)
        when {
            card.needsTerminal || cut -> Action("Open terminal", button, true, ready && canOpen) {
                if (current() && canOpen) terminal()
            }
            ask is PhoneAsk.Permission -> Action("Allow…", button, true, ready && allow, "shield") {
                if (current() && allow) confirming = true
            }
            ask is PhoneAsk.Question -> {
                val complete = ask.questions.isNotEmpty() && ask.questions.indices.all { ask.questions[it].accepts(draft.answers[it]) }
                Action("Answer", button, primary = complete, enabled = ready && card.canAnswer && complete, icon = "send") {
                    submit { model.answerQuestions(ask.askId, draft.answers.toList()) }
                }
            }
        }
    }
    if (confirming && allow && ask is PhoneAsk.Permission) {
        val close = { confirming = false }
        val title = when {
            ask.isFolderTrust -> "Always trust on $pcName?"
            ask.toolName == "ExitPlanMode" -> "Approve plan on $pcName?"
            else -> "Run once on $pcName?"
        }
        Sheet(title, close) {
            val armed = tapsReady()
            var visible by remember { mutableStateOf(true) }
            DisposableEffect(Unit) { onDispose { visible = false } }
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                val scope = when {
                    ask.isFolderTrust -> "$aiName will trust this folder for good and won’t ask about it again."
                    ask.toolName == "ExitPlanMode" -> "$aiName can proceed with this plan."
                    ask.fields.any { it.name == "command" } -> "$aiName can run this command once."
                    else -> "$aiName can use this tool once."
                }
                Text(scope, style = type.body)
                PermissionDetails(ask, confirm = true)
                Action(if (ask.isFolderTrust) "Always trust" else "Allow once", Modifier.fillMaxWidth(), true, armed && ready, "shield") {
                    if (visible && armed && confirming) submit { model.allow(ask.askId) }
                }
                Action("Cancel", Modifier.fillMaxWidth(), onClick = close)
            }
        }
    }
}

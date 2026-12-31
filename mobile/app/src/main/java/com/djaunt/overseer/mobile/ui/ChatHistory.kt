package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.connection.OutgoingPrompt
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.connection.SendStatus
import com.djaunt.overseer.mobile.screens.ChatItem
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.SessionAction
import com.djaunt.overseer.mobile.screens.ToolStatus
import java.text.DateFormat
import java.util.Date

private const val ROWS_LEFT_WHEN_LOADING_OLDER = 10

// Compare the previous layout with the incoming content before LazyColumn measures it.
private class HistoryAnchor {
    var lastMessage: ChatItem? = null
    var lastPrompt: OutgoingPrompt? = null
    var height: Int? = null
}

/** What the session waits for, below its messages. The chat scrolls to it whenever it changes. */
internal data class OpenRequest(val ask: AskCard?, val hasScreen: Boolean)

@Composable
internal fun ChatHistory(
    state: ChatState,
    model: ChatScreenModel,
    terminal: () -> Unit,
    modifier: Modifier = Modifier,
    request: OpenRequest? = null,
    signIn: () -> Unit = {},
    card: @Composable (Dp) -> Unit = {},
) {
    val lastMessage = state.items.lastOrNull()
    val lastAnswer = state.items.lastOrNull { it is ChatItem.FromAi } as? ChatItem.FromAi
    val lastPrompt = state.outgoing.lastOrNull()
    val empty = lastMessage == null && lastPrompt == null && request == null
    val canRetryOlder = state.hasOlder && state.didOlderFail
    val tail = state.items.size + state.outgoing.size + (if (canRetryOlder) 1 else 0) + (if (empty) 1 else 0)
    val list = rememberLazyListState(initialFirstVisibleItemIndex = tail)
    LaunchedEffect(request) {
        if (request != null) list.scrollToItem(tail)
    }
    val showJump by remember(request) {
        derivedStateOf {
            list.canScrollForward && (request == null || list.layoutInfo.visibleItemsInfo.none { it.key == "request" })
        }
    }
    val anchor = remember { HistoryAnchor() }
    val documents = remember { MarkdownDocuments() }
    val nearTop by remember { derivedStateOf { list.firstVisibleItemIndex <= ROWS_LEFT_WHEN_LOADING_OLDER } }
    val isAtTop by remember { derivedStateOf { list.layoutInfo.totalItemsCount > 0 && !list.canScrollBackward } }
    // Stays after the last page, because taking the space away would move the text the user reads.
    var hasLoadingSpace by remember { mutableStateOf(false) }
    if (state.hasOlder && !hasLoadingSpace) hasLoadingSpace = true
    val loadingSpace = if (hasLoadingSpace) with(LocalDensity.current) { type.control.lineHeight.toDp() } + 12.dp else 0.dp
    if (nearTop && state.hasOlder && !state.didOlderFail && !state.isLoadingOlder) {
        LaunchedEffect(state.items.firstOrNull()?.key) {
            // A page that just arrived counts only once the list has laid it out.
            withFrameNanos {}
            if (nearTop) model.loadOlder()
        }
    }
    BoxWithConstraints(modifier) {
        val height = constraints.maxHeight
        val requestHeight = maxHeight - 16.dp - loadingSpace
        SideEffect {
            val changed = anchor.height != height || anchor.lastMessage != lastMessage || anchor.lastPrompt != lastPrompt
            if (request == null && anchor.height != null && changed && !list.canScrollForward) {
                list.requestScrollToItem(tail)
            }
            anchor.height = height
            anchor.lastMessage = lastMessage
            anchor.lastPrompt = lastPrompt
        }
        Column {
            Box(Modifier.weight(1f)) {
                LazyColumn(
                    Modifier.fillMaxSize().testTag("history"),
                    state = list,
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp + loadingSpace),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    if (canRetryOlder) {
                        item(key = "history-start") {
                            Action("Retry older messages", Modifier.fillMaxWidth(), onClick = model::loadOlder)
                        }
                    }
                    if (empty) {
                        item { Text("No messages yet.", color = palette.muted, style = type.body) }
                    }
                    items(state.items, key = { it.key }, contentType = { it.javaClass }) {
                        Message(it, state.session?.ai?.displayName ?: "AI", documents)
                        if (lastAnswer?.needsSignIn == true && it.key == lastAnswer.key && state.pendingAction != SessionAction.Remove) {
                            Action("Sign in to Claude", Modifier.fillMaxWidth().padding(top = 12.dp), primary = true, onClick = signIn)
                        }
                    }
                    items(state.outgoing, key = { "outgoing-${it.id}" }) {
                        Outgoing(it, model, state, terminal.takeIf { request?.hasScreen != true })
                    }
                    if (request != null) item(key = "request") { card(requestHeight) }
                    item(key = "history-end") { Spacer(Modifier.height(1.dp)) }
                }
                // Not a row of the list: the list would keep it in view and push the messages the user reads away.
                if (isAtTop && state.hasOlder && !state.didOlderFail) {
                    Text(
                        "Loading older messages…",
                        Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp),
                        color = palette.muted, style = type.control, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (showJump) {
                HorizontalDivider(color = palette.line)
                Row(
                    Modifier.fillMaxWidth().background(palette.surface)
                        .clickable(role = Role.Button) { list.requestScrollToItem(tail) }.heightIn(min = 48.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Glyph("latest", palette.info)
                    Text(if (request == null) "Jump to latest" else "View request", color = palette.info, style = type.control)
                }
            }
        }
    }
}

@Composable
private fun Message(item: ChatItem, ai: String, documents: MarkdownDocuments) {
    Column(Modifier.fillMaxWidth()) {
        when (item) {
            is ChatItem.FromUser -> {
                UserBubble(item.text)
                Truncated(item.isTruncated)
            }
            is ChatItem.FromAi -> {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Glyph("terminal", palette.info)
                    Text(ai.uppercase(), style = type.label, color = palette.info, letterSpacing = 1.sp)
                    item.atMs?.let {
                        val time = remember(it) { DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(it)) }
                        Text(time, style = type.label, color = palette.muted)
                    }
                }
                Spacer(Modifier.height(16.dp))
                Markdown(item.markdown, documents)
                Truncated(item.isTruncated)
                FileChips(item.files, Modifier.padding(top = 12.dp))
            }
            is ChatItem.Notice -> {
                Text(item.text, style = type.control, color = palette.muted)
                Truncated(item.isTruncated)
            }
            is ChatItem.ToolUse -> {
                ToolCall(item)
                FileChips(item.files, Modifier.padding(top = 8.dp))
            }
        }
    }
}

@Composable
private fun Truncated(truncated: Boolean) {
    if (truncated) Text("Truncated on PC", color = palette.warn, style = type.label)
}

@Composable
private fun UserBubble(text: String) {
    val colors = palette
    val isComic = comic
    val shape = if (isComic) RoundedCornerShape(20.dp) else corner
    Column(Modifier.fillMaxWidth().padding(start = 38.dp), horizontalAlignment = Alignment.End) {
        Text(
            text,
            Modifier.drawBehind {
                if (isComic) {
                    val edge = size.width - 24.dp.toPx()
                    val tail = Path().apply {
                        moveTo(edge - 12.dp.toPx(), size.height - 1.dp.toPx())
                        lineTo(edge, size.height - 1.dp.toPx())
                        lineTo(edge, size.height + 11.dp.toPx())
                        close()
                    }
                    translate(3.dp.toPx(), 3.dp.toPx()) {
                        drawRoundRect(colors.ink, cornerRadius = androidx.compose.ui.geometry.CornerRadius(20.dp.toPx()))
                    }
                    drawPath(tail, colors.raised)
                }
            }.background(colors.raised, shape).padding(horizontal = 16.dp, vertical = 12.dp),
            style = type.body, color = colors.text,
        )
        if (isComic) Spacer(Modifier.height(8.dp))
    }
}

@Composable
private fun ToolCall(item: ChatItem.ToolUse) {
    var open by rememberSaveable { mutableStateOf(false) }
    val statusColor = when (item.status) {
        ToolStatus.Done -> palette.good
        ToolStatus.Failed -> palette.bad
        ToolStatus.Unfinished -> palette.muted
    }
    Column(Modifier.fillMaxWidth().background(palette.surface, corner).border(1.dp, palette.line, corner)) {
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }
                .semantics { stateDescription = if (open) "Expanded" else "Collapsed" }
                .heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Glyph("terminal", statusColor, 18)
            Column(Modifier.weight(1f)) {
                Text(listOfNotNull(item.name, item.summary.ifBlank { null }).joinToString(" ").ifBlank { "Tool result" },
                    color = palette.text, style = type.control)
                Text(item.status.name, style = type.label, color = statusColor)
            }
            Glyph(if (open) "down" else "right", palette.muted, 18)
        }
        if (open) {
            if (item.input.isNotBlank()) CodeBlock("Input", item.input)
            item.output?.let { CodeBlock("Output", it) }
            Truncated(item.isTruncated)
        }
    }
}

@Composable
private fun Outgoing(prompt: OutgoingPrompt, model: ChatScreenModel, state: ChatState, terminal: (() -> Unit)?) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.End) {
        UserBubble(prompt.text)
        when (val status = prompt.status) {
            SendStatus.Sending -> Text("Sending…", style = type.control, color = palette.muted)
            SendStatus.Sent -> Text(if (prompt.isQueued) "Queued" else "Sent", style = type.control, color = palette.good)
            is SendStatus.Failed -> {
                val reason = (status.failure as? HostFailure.Refused)?.message
                Text(reason ?: "Send failed", style = type.control, color = palette.bad)
                if (state.pendingAction == SessionAction.Remove) return@Column
                if (terminal != null && status.needsTerminal && state.session?.canOpenTerminal == true) {
                    Action("Open terminal", Modifier.fillMaxWidth(), primary = true, icon = "terminal", onClick = terminal)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Action("Discard", Modifier.weight(1f)) { model.discardPrompt(prompt.id) }
                    if (state.session?.canPrompt == true) {
                        Action("Retry", Modifier.weight(1f), icon = "retry") { model.retryPrompt(prompt.id) }
                    }
                }
            }
        }
    }
}

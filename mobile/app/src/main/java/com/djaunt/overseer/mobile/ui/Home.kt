package com.djaunt.overseer.mobile.ui

import android.text.format.DateUtils
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.*
import com.djaunt.overseer.mobile.screens.*

private val SessionRow.visual get() = when {
    isAsking -> "question" to "Needs answer"
    isCompacting -> "work" to "Compacting"
    isReadOnly -> "eye" to "Read only"
    state == SessionState.Working -> "work" to "Working"
    state == SessionState.Ready -> "ready" to "Ready"
    state == SessionState.Suspended -> "pause" to "Suspended"
    state == SessionState.Idle -> "idle" to "Idle"
    else -> "question" to "Unknown"
}

@Composable
private fun SessionRow.tint() = when {
    isAsking -> palette.accent
    isCompacting || isReadOnly -> palette.warn
    state == SessionState.Working -> palette.info
    state == SessionState.Ready -> palette.good
    else -> palette.muted
}

@Composable
fun Metadata(row: SessionRow, waiting: Boolean = false) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(if (waiting) "Needs answer" else row.visual.second, color = if (waiting) palette.accent else row.tint(), style = type.label)
        Text(listOfNotNull(row.ai.displayName, row.folderName).joinToString(" · "), color = palette.muted, style = type.label, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun SessionEntry(row: SessionRow, pinned: Boolean, online: Boolean, waiting: Boolean,
    select: (String) -> Unit, move: ((SessionRow) -> Unit)?,
) {
    val interaction = if (move == null) {
        Modifier.clickable(online, role = Role.Button) { select(row.id) }
    } else {
        Modifier.combinedClickable(role = Role.Button, onLongClick = { move(row) }, onClick = { select(row.id) })
            .semantics {
                customActions = listOf(CustomAccessibilityAction("Move to group") {
                    move(row)
                    true
                })
            }
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 76.dp).background(if (!online) palette.bg else if (pinned) palette.raised else palette.surface)
        .then(interaction).padding(start = 16.dp * row.depth.coerceAtMost(3)).padding(16.dp, 12.dp), Arrangement.spacedBy(12.dp)) {
        if (waiting) Glyph("question", palette.accent, 22)
        else Glyph(row.visual.first, if (online) row.tint() else palette.muted, 22)
        Column(Modifier.weight(1f), Arrangement.spacedBy(6.dp)) {
            Text(row.title, color = if (online) palette.text else palette.muted, style = type.row, maxLines = 2, overflow = TextOverflow.Ellipsis)
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Box(Modifier.padding(end = 8.dp, top = 2.dp)) { Metadata(row, waiting) }
                row.status?.let {
                    Text(it, Modifier.border(1.dp, palette.line, corner).padding(6.dp, 1.dp), palette.muted, style = type.label)
                }
            }
        }
    }
    RuleLine()
}

@Composable
private fun GroupHeader(group: SessionGroup, online: Boolean, actions: (() -> Unit)?, toggle: () -> Unit) {
    val label = when (val kind = group.kind) {
        SessionGroupKind.NeedsYou -> "Needs you"
        SessionGroupKind.NotInSidebar -> "Not in sidebar"
        SessionGroupKind.Subagents -> "Subagents"
        is SessionGroupKind.Sidebar -> kind.title
    }
    val pinned = group.kind == SessionGroupKind.NeedsYou
    val accent = palette.accent
    val tint = if (pinned && online) accent else palette.muted
    val banner = comic && pinned && online
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).heightIn(min = 48.dp)
            .semantics { stateDescription = if (group.isCollapsed) "Collapsed" else "Expanded" }
            .clickable(role = Role.Button, onClick = toggle).padding(16.dp, 4.dp),
            Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            Glyph(if (pinned) "pin" else "folder", tint, 18)
            val shape = if (!banner) Modifier else Modifier.drawBehind {
                drawPath(Path().apply {
                    lineTo(size.width, 0f)
                    lineTo(size.width - 10.dp.toPx(), size.height)
                    lineTo(0f, size.height)
                    close()
                }, accent)
            }.padding(start = 8.dp, end = 18.dp, top = 4.dp, bottom = 4.dp)
            Row(Modifier.weight(1f), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                Text(label.uppercase(), Modifier.weight(1f, false).then(shape), if (banner) palette.onAccent else tint,
                    style = type.control, fontWeight = FontWeight.Bold, letterSpacing = 0.08.em)
                Text(group.rows.size.toString(), Modifier.background(palette.raised, corner).padding(horizontal = 6.dp), tint, style = type.label)
            }
            Glyph(if (group.isCollapsed) "right" else "down", tint, 18)
        }
        if (actions != null) Tool("more", "Actions for $label", actions)
    }
}

@Composable
fun Home(
    model: SessionListScreenModel, search: Boolean, pc: String,
    open: (String) -> Unit, switch: () -> Unit, pair: () -> Unit, update: () -> Unit,
    settings: () -> Unit, create: (String?) -> Unit, toggleSearch: () -> Unit,
    usage: UsageScreenModel?, openUsage: () -> Unit, groups: GroupsScreenModel,
) {
    val list by model.state.collectAsStateWithLifecycle()
    val status = list.status
    val online = status == SessionListStatus.Empty || status == SessionListStatus.Showing
    val groupState by groups.state.collectAsStateWithLifecycle()
    val canEdit = online && groupState.canEdit
    var sheet by rememberSaveable { mutableStateOf<GroupSheet?>(null) }
    val show: (GroupSheet) -> Unit = {
        groups.dismissEdit()
        sheet = it
    }
    val move: ((SessionRow) -> Unit)? = if (canEdit) { row -> show(GroupSheet.Move(row.id)) } else null
    val close = { sheet = null }
    when (val current = sheet) {
        GroupSheet.New -> GroupNameForm(groups, close = close)
        is GroupSheet.Move -> {
            val session = list.groups.firstNotNullOfOrNull { section -> section.rows.find { it.id == current.sessionId } }
            if (session != null) MoveToGroup(groups, session, close)
            else LaunchedEffect(Unit) { close() }
        }
        is GroupSheet.Actions -> GroupActions(groups, current.groupId, list.groups, create, close)
        null -> Unit
    }
    val outage = (status as? SessionListStatus.Unavailable)?.failure
    val scrollBrand = LocalWindowShort.current || largeText
    val report = usage?.state?.collectAsStateWithLifecycle()
    var held by remember(usage) { mutableStateOf<UsageState?>(null) }
    val brand = @Composable {
        Masthead(pc, online, status == SessionListStatus.Empty, switch)
        CompactUsage((held ?: report?.value)?.cards.orEmpty(), openUsage)
    }
    // Keep session targets in place if usage arrives between finger down and up.
    Column(Modifier.fillMaxSize().pointerInput(report) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            held = report?.value
            do {
                val event = awaitPointerEvent(PointerEventPass.Final)
            } while (event.changes.any { it.pressed })
            held = null
        }
    }) {
        if (search) {
            Header("Search", toggleSearch)
            Box(Modifier.padding(16.dp, 8.dp)) { Field(list.query, model::search, "Search title, AI, folder or status") }
        } else if (!scrollBrand) brand()
        LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
            if (scrollBrand && !search) item { Column { brand() } }
            when (status) {
                SessionListStatus.NoPc -> item { Action("Pair a PC", Modifier.padding(16.dp), true, onClick = pair) }
                SessionListStatus.Loading -> {
                    item { Text("Loading sessions…", Modifier.padding(16.dp), palette.muted) }
                    items(6) {
                        Column(Modifier.padding(16.dp), Arrangement.spacedBy(8.dp)) {
                            Spacer(Modifier.fillMaxWidth(0.65f).height(16.dp).background(palette.raised))
                            Spacer(Modifier.fillMaxWidth(0.4f).height(12.dp).background(palette.surface))
                        }
                    }
                }
                SessionListStatus.Empty -> item {
                    Illustration()
                    EmptyHint()
                }
                is SessionListStatus.Unavailable -> item {
                    if (status.failure == HostFailure.Revoked) {
                        Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) {
                            Blank("lock", "Phone access revoked", "$pc removed this phone. Pair again to see sessions.")
                        }
                    } else {
                        val message = status.failure.messageForUser()
                        Column(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Glyph("alert", palette.warn)
                                Text(message.substringBefore(". "), color = palette.warn, style = type.row)
                            }
                            if (". " in message) Text(message.substringAfter(". "))
                        }
                    }
                    list.lastOnlineAtMs?.let {
                        val age = DateUtils.getRelativeTimeSpanString(it, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)
                        Text("Last synced $age", Modifier.padding(16.dp, 4.dp), palette.muted, style = type.label)
                    }
                    if (status.isRetrying) Text("Reconnecting…", Modifier.padding(16.dp), palette.muted)
                }
                SessionListStatus.Showing -> Unit
            }
            if (outage == HostFailure.Revoked) return@LazyColumn
            if (search) {
                if (list.matches.isEmpty() && online) item { Text("No matching sessions", Modifier.padding(16.dp)) }
                items(list.matches, key = { it.id }) { SessionEntry(it, false, online, it.id in list.needsTerminal, open, move) }
            } else {
                for (group in list.groups) {
                    val groupId = (group.kind as? SessionGroupKind.Sidebar)?.groupId
                    item {
                        val actions: (() -> Unit)? = if (canEdit && groupId != null) {
                            { show(GroupSheet.Actions(groupId)) }
                        } else null
                        GroupHeader(group, online, actions) { model.toggleGroup(group.kind) }
                    }
                    if (group.isCollapsed) continue
                    if (group.rows.isEmpty()) item {
                        Text("No sessions", Modifier.padding(16.dp, 8.dp), palette.muted, style = type.label)
                    }
                    items(group.rows, key = { it.id }) {
                        SessionEntry(it, group.kind == SessionGroupKind.NeedsYou, online, it.id in list.needsTerminal, open, move)
                    }
                }
                if (canEdit) item {
                    Box(Modifier.padding(horizontal = 16.dp)) {
                        CommandRow("plus", "New group") { show(GroupSheet.New) }
                    }
                }
            }
        }
        if (outage != null && !search) Dock {
            when (outage) {
                HostFailure.Revoked -> Action("Pair again", Modifier.weight(1f), true, icon = "qr", onClick = pair)
                HostFailure.AppTooOld -> Action("Check for updates", Modifier.weight(1f), true, icon = "download", onClick = update)
                else -> Action("Retry", Modifier.weight(1f), true, icon = "retry", onClick = model::retry)
            }
            Box(Modifier.border(1.dp, palette.line, corner)) { Tool("settings", "Settings", settings) }
        } else if (!search) Dock {
            Box(Modifier.border(1.dp, palette.line, corner).padding(horizontal = 4.dp)) { Tool("search", "Search sessions", toggleSearch) }
            Action("New session", Modifier.weight(1f).testTag("create-session"), true, online, if (largeText) null else "plus", onClick = { create(null) })
            Box(Modifier.border(1.dp, palette.line, corner).padding(horizontal = 4.dp)) { Tool("settings", "Settings", settings) }
        }
    }
}

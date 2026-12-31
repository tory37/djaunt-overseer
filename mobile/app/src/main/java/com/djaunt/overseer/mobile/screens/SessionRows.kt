package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.ContextUse
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.api.PhoneSession
import com.djaunt.overseer.mobile.api.PhoneTakeOver
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.api.TakeOverStage

/** [status] is the workflow badge the user set in the sidebar. [context] and [model] are null while the computer doesn't know them. [groupId] is null in Ungrouped. With [needsAnswer], the chat has an ask the user can answer, and with [needsScreen] the session asks something only its screen shows. */
data class SessionRow(
    val id: String,
    val title: String,
    val ai: Ai,
    val folderName: String?,
    val status: String?,
    val state: SessionState,
    val isHosted: Boolean,
    val needsAnswer: Boolean = false,
    val needsScreen: Boolean = false,
    val isCompacting: Boolean = false,
    val context: ContextUse? = null,
    val model: String? = null,
    val takeOver: PhoneTakeOver? = null,
    val groupId: String? = null,
) {
    val isSuspended: Boolean
        get() = state == SessionState.Suspended
    val isAsking: Boolean
        get() = needsAnswer || needsScreen

    private val isBeingTakenOver: Boolean
        get() = takeOver?.stage == TakeOverStage.Running

    /** It runs outside the host, so the phone can only read its chat or take it over. */
    val isReadOnly: Boolean
        get() = !isHosted && (!isSuspended || isBeingTakenOver)
    val canPrompt: Boolean
        get() = isHosted
    val canSwitchModel: Boolean
        get() = isHosted && ai == Ai.Claude && state != SessionState.Working && !isAsking
    val canStop: Boolean
        get() = isHosted && state == SessionState.Working
    val canSuspend: Boolean
        get() = isHosted
    val canResume: Boolean
        get() = !isHosted && isSuspended && !isBeingTakenOver
    val canOpenTerminal: Boolean
        get() = isHosted

    /** Outside the host, the computer can prove only which program runs a Claude session. */
    val canRemove: Boolean
        get() = !isBeingTakenOver && (isHosted || isSuspended || ai == Ai.Claude)
}

sealed interface SessionGroupKind {
    /** Waiting for an answer, or finished and not looked at yet. These rows leave their own group until they are read. */
    data object NeedsYou : SessionGroupKind

    /** Without a [groupId] it can't be edited: it is Ungrouped, or the computer doesn't know its groups. */
    data class Sidebar(val title: String, val groupId: String? = null) : SessionGroupKind

    /** Started from a phone while VS Code was closed, so the sidebar hasn't placed them yet. */
    data object NotInSidebar : SessionGroupKind
}

data class SessionGroup(val kind: SessionGroupKind, val rows: List<SessionRow>, val isCollapsed: Boolean = false)

fun folderNameOf(folder: String): String = folder.trimEnd('\\', '/').substringAfterLast('\\').substringAfterLast('/').ifEmpty { folder }

fun sessionRowOf(session: PhoneSession) = SessionRow(
    id = session.sessionId,
    title = session.title,
    ai = session.ai,
    folderName = session.folder?.let(::folderNameOf),
    status = session.status,
    state = session.state,
    isHosted = session.isHosted,
    needsAnswer = session.needsAnswer,
    needsScreen = session.needsScreen,
    isCompacting = session.isCompacting,
    context = session.context,
    model = session.model,
    takeOver = session.takeOver,
    groupId = session.groupId,
)

/** Keeps the sidebar's order, inside each group and between them. The user's own [groups] show also when they are empty. */
fun sessionGroupsOf(
    sessions: List<PhoneSession>,
    collapsed: Set<SessionGroupKind>,
    needsTerminal: Set<String> = emptySet(),
    groups: List<PhoneGroup> = emptyList(),
): List<SessionGroup> {
    val (waiting, others) = sessions.partition {
        it.needsAnswer || it.needsScreen || it.state == SessionState.Ready || it.sessionId in needsTerminal
    }
    val needsYou = waiting.map { SessionGroupKind.NeedsYou to it }
    val placed = others.map { session ->
        val kind = session.group?.let { SessionGroupKind.Sidebar(it, session.groupId) } ?: SessionGroupKind.NotInSidebar
        kind to session
    }
    val rowsByKind = (needsYou + placed).groupBy({ (kind) -> kind }, { (_, session) -> sessionRowOf(session) })
    val sidebar = groups.map { SessionGroupKind.Sidebar(it.title, it.groupId) }.filter { it.groupId != null || it in rowsByKind }
    val needsYouFirst = listOf(SessionGroupKind.NeedsYou).filter { it in rowsByKind }
    return (needsYouFirst + sidebar + rowsByKind.keys).distinct()
        .map { kind -> SessionGroup(kind, rowsByKind[kind].orEmpty(), kind in collapsed) }
}

/** Every word must be in the title, the AI's name, the folder, the group or the status. */
fun sessionsMatching(sessions: List<PhoneSession>, query: String): List<SessionRow> {
    val words = query.split(' ').filter { it.isNotBlank() }
    return sessions.filter { session ->
        val searched = listOfNotNull(session.title, session.ai.displayName, session.folder?.let(::folderNameOf), session.group, session.status)
        words.all { word -> searched.any { it.contains(word, ignoreCase = true) } }
    }.map(::sessionRowOf)
}

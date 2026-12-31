package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.connection.AskStatus

private val hidden = Regex("⟨U\\+[0-9A-F]{4,6}⟩")

@Composable
internal fun marked(value: String): AnnotatedString {
    val colors = palette
    return remember(value, colors) {
        buildAnnotatedString {
            append(value)
            val highlight = SpanStyle(
                color = colors.onAccent, background = colors.accent,
                fontWeight = FontWeight.Bold, textDecoration = TextDecoration.Underline,
            )
            hidden.findAll(value).forEach { addStyle(highlight, it.range.first, it.range.last + 1) }
        }
    }
}

private fun PhoneAsk.hasMarks(): Boolean {
    fun contains(value: String?) = value != null && hidden.containsMatchIn(value)
    return contains(folder) || contains(agentName) || when (this) {
        is PhoneAsk.Permission -> contains(toolName) || fields.any { contains(it.name) || contains(it.text) }
        is PhoneAsk.Question -> questions.any { question ->
            contains(question.header) || contains(question.question) || question.options.any {
                contains(it.label) || contains(it.description) || contains(it.preview)
            }
        }
        is PhoneAsk.Unknown -> false
    }
}

internal val PhoneAsk.Permission.incomplete get() = isCut || fields.any { it.isCut }
private val PhoneAsk.Permission.plan get() = toolName == "ExitPlanMode"

@Composable
private fun RequestHeading(ask: PhoneAsk, aiName: String) {
    val permission = ask is PhoneAsk.Permission
    val label = when {
        ask is PhoneAsk.Question -> "Question"
        ask is PhoneAsk.Permission && ask.plan -> "Plan approval"
        ask is PhoneAsk.Permission && ask.isFolderTrust -> "Folder trust"
        ask is PhoneAsk.Permission && ask.fields.any { it.name == "command" } -> "Command request"
        permission -> "Permission request"
        else -> "Terminal request"
    }
    Row(Modifier.semantics(mergeDescendants = true) {
        heading()
        liveRegion = LiveRegionMode.Polite
    },
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Glyph(if (permission) "shield" else "question", palette.accent)
        Text("$aiName · $label".uppercase(), color = palette.accent, style = type.label,
            fontWeight = FontWeight.Bold, letterSpacing = 0.06.em)
    }
}

@Composable
private fun RequestSource(ask: PhoneAsk) {
    ask.agentName?.let { Text(marked("Agent · $it"), style = type.control) }
    if (remember(ask) { ask.hasMarks() }) {
        Text("Underlined codes such as ⟨U+202E⟩ mark hidden characters. They can change how text reads.",
            color = palette.warn, style = type.control)
    }
}

@Composable
private fun Folder(ask: PhoneAsk) {
    Column {
        Text("Working folder", style = type.label, color = palette.muted)
        Text(marked(ask.folder.ifEmpty { "Not supplied" }), style = type.code)
    }
}

@Composable
internal fun PermissionDetails(ask: PhoneAsk.Permission, confirm: Boolean = false) {
    RequestSource(ask)
    if (!ask.isFolderTrust) Text(marked("Tool · " + ask.toolName), style = type.control)
    if (confirm && !ask.isFolderTrust) Folder(ask)
    ask.fields.forEach { field ->
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
            val label = when (field.name) {
                "command" -> "Command"
                "description" -> "Description"
                "plan" -> "Plan"
                else -> field.name
            }
            Text(marked(label), style = type.label, color = palette.muted)
            when {
                field.text.isEmpty() -> Text(if (field.isCut) "Omitted" else "Empty", style = type.control)
                ask.plan && field.name == "plan" && !confirm && !hidden.containsMatchIn(field.text) ->
                    Markdown(field.text, linksEnabled = false)
                field.name == "description" -> Text(marked(field.text), style = type.body)
                else -> Text(marked(field.text), Modifier.fillMaxWidth().background(palette.raised, corner).padding(12.dp),
                    style = type.code)
            }
        }
    }
    if (!confirm && !ask.isFolderTrust) Folder(ask)
}

@Composable
internal fun AskPaper(card: AskCard, draft: AskDraft, aiName: String, online: Boolean) {
    val ask = card.ask
    val enabled = online && card.canDeny
    val depth = LocalDesign.current.shadowOffsetDp.dp
    val ink = palette.ink
    Column(
        Modifier.fillMaxWidth().drawBehind {
            if (depth > 0.dp) drawRect(ink, Offset(depth.toPx(), depth.toPx()), size)
        }.background(palette.surface, corner).border(1.dp, palette.line, corner).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        RequestHeading(ask, aiName)
        val status = card.status
        val notice = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
        when (status) {
            is AskStatus.Closed -> HintBubble(status.summary(), notice.padding(bottom = 8.dp))
            is AskStatus.Failed -> Text("Couldn’t confirm delivery. " + status.failure.messageForUser() +
                " Retry with the same answer.", notice, color = palette.warn, style = type.row)
            AskStatus.Sending -> Text("Sending answer…", notice, style = type.row)
            AskStatus.Waiting -> if (ask is PhoneAsk.Permission && !ask.incomplete) {
                val title = when {
                    ask.plan -> "Approve this plan?"
                    ask.isFolderTrust -> "Trust this folder for good?"
                    ask.fields.any { it.name == "command" } -> "Allow this command?"
                    else -> "Allow this action?"
                }
                Text(title, notice, style = type.row)
            }
        }
        when (ask) {
            is PhoneAsk.Permission -> {
                if (ask.incomplete) Text("Too long to show in full. Open the terminal to review it.",
                    color = palette.warn, style = type.row)
                Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(12.dp)) {
                    PermissionDetails(ask)
                }
                if (card.canAllow && !ask.incomplete) {
                    val scope = if (ask.isFolderTrust) "This choice is permanent. You’ll confirm it first." else "Permission applies once. You’ll confirm before it runs."
                    Text(scope, color = palette.muted, style = type.label)
                }
            }
            is PhoneAsk.Question -> {
                RequestSource(ask)
                if (status is AskStatus.Closed) {
                    ask.questions.forEach { Text(marked(it.question), style = type.row) }
                } else {
                    AskQuestions(ask, draft, enabled)
                }
            }
            is PhoneAsk.Unknown -> {
                RequestSource(ask)
                Text("Open the terminal to review this request.")
                Folder(ask)
            }
        }
        // Claude never reads a message about this one.
        if (card.canDeny && !(ask is PhoneAsk.Permission && ask.isFolderTrust)) {
            if (draft.showMessage) {
                Field(draft.message, { draft.message = it }, "Message if denied", lines = 4, enabled = enabled)
                if (draft.message.length > MAX_DENIAL_LENGTH) {
                    Text("Shorten the message to 4,000 characters.", color = palette.warn, style = type.control)
                }
            } else {
                Action("Add a denial message", Modifier.fillMaxWidth(), enabled = enabled) { draft.showMessage = true }
            }
        }
    }
}

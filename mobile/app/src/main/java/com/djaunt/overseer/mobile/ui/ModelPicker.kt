package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.ClaudeModel
import com.djaunt.overseer.mobile.api.ContextUse
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.SessionAction

/** Between the tools and Send: the chat's model above how full its context is. With a model, all of it opens the picker. */
@Composable
internal fun ChatFacts(model: String?, isSwitching: Boolean, context: ContextUse?, compact: Boolean, pickModel: () -> Unit) {
    if (model == null) {
        if (context != null) ContextMeter(context, compact)
        return
    }
    Column(
        Modifier.widthIn(min = 48.dp).heightIn(min = 48.dp)
            .clickable(onClickLabel = "Switch model", role = Role.Button, onClick = pickModel).padding(horizontal = 4.dp),
        Arrangement.spacedBy(2.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
    ) {
        Row(
            Modifier.clearAndSetSemantics { contentDescription = if (isSwitching) "Switching the model" else "Model $model" },
            Arrangement.spacedBy(4.dp), Alignment.CenterVertically,
        ) {
            Text(
                if (isSwitching) "Switching…" else model, Modifier.weight(1f, fill = false),
                style = type.label, color = if (isSwitching) palette.muted else palette.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Glyph("down", palette.muted, size = 12)
        }
        if (context != null) ContextMeter(context, compact)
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

@Composable
internal fun ModelSheet(state: ChatState, close: () -> Unit, switchModel: (ClaudeModel) -> Unit) {
    val session = state.session
    val hint = when {
        state.pendingAction == SessionAction.SwitchModel -> "Switching…"
        session?.canSwitchModel != true -> "You can switch when Claude finishes this turn."
        else -> "For this chat only. Your default for new sessions stays the same."
    }
    Sheet("Model", close) {
        Text(hint, color = palette.muted, style = type.body)
        if (state.claudeModels.isEmpty()) {
            Text("Loading models… If none appear, update Overseer on the PC.", Modifier.padding(vertical = 12.dp))
        }
        val canChoose = session?.canSwitchModel == true && state.pendingAction == null && state.connectionFailure == null
        state.claudeModels.forEach { model ->
            val isCurrent = model.isFamilyOf(session?.model)
            Option(
                if (isCurrent) session?.model ?: model.name else model.name, note = model.description,
                checked = isCurrent, isEnabled = canChoose,
            ) {
                close()
                if (!isCurrent) switchModel(model)
            }
        }
        Text(
            "After a switch, Claude reads the whole chat again. The next answer is slower and uses more of your limit.",
            Modifier.padding(top = 8.dp), color = palette.muted, style = type.label,
        )
    }
}

/** Null is the user's own default on the computer. */
@Composable
internal fun NewSessionModelSheet(models: List<ClaudeModel>, chosen: String?, close: () -> Unit, choose: (String?) -> Unit) {
    Sheet("Model", close) {
        Option("Default", note = "What Claude starts with on the PC", checked = chosen == null) { choose(null); close() }
        models.forEach { Option(it.name, note = it.description, checked = it.alias == chosen) { choose(it.alias); close() } }
    }
}

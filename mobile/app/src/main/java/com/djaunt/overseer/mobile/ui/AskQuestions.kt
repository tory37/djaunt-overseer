package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.AskOption
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.api.QuestionAnswer

@Composable
internal fun AskQuestions(ask: PhoneAsk.Question, draft: AskDraft, enabled: Boolean) {
    ask.questions.forEachIndexed { index, question ->
        val answer = draft.answers[index]
        val multiple = question.isMultiSelect
        val instruction = when {
            question.options.isEmpty() -> "Write an answer"
            multiple -> "Choose any"
            else -> "Choose one"
        }
        val title = if (question.header.isEmpty()) instruction else "${question.header} · $instruction"
        if (index > 0) RuleLine()
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(marked(title), style = type.label, color = palette.accent)
            Text(marked(question.question), Modifier.semantics { heading() }, style = type.row)
            Column(if (multiple) Modifier else Modifier.selectableGroup()) {
                question.options.forEachIndexed { optionIndex, option ->
                    val selected = optionIndex in answer.selected
                    Choice(option, multiple, selected, enabled) {
                        val current = draft.answers[index]
                        draft.answers[index] = when {
                            !multiple -> QuestionAnswer(selected = listOf(optionIndex))
                            optionIndex in current.selected -> current.copy(selected = current.selected - optionIndex)
                            else -> current.copy(selected = current.selected + optionIndex)
                        }
                    }
                    RuleLine()
                }
            }
            if (question.options.isNotEmpty()) {
                Text(if (multiple) "Add a note" else "Or write an answer", style = type.control)
            }
            val hint = if (ask.questions.size == 1) "Your answer…" else "Answer for question ${index + 1}…"
            Field(
                answer.text.orEmpty(),
                edit = { text ->
                    val choices = if (multiple) draft.answers[index].selected else emptyList()
                    draft.answers[index] = QuestionAnswer(choices, text.ifEmpty { null })
                },
                hint = hint,
                modifier = Modifier.heightIn(min = 74.dp),
                lines = Int.MAX_VALUE,
                enabled = enabled,
            )
        }
    }
}

@Composable
private fun Choice(option: AskOption, multiple: Boolean, selected: Boolean, enabled: Boolean, choose: () -> Unit) {
    val control = if (multiple) {
        Modifier.toggleable(selected, enabled, Role.Checkbox) { choose() }
    } else {
        Modifier.selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = choose)
    }
    Row(
        control.fillMaxWidth().heightIn(min = 48.dp).padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (multiple) {
            Checkbox(
                checked = selected, onCheckedChange = null, enabled = enabled,
                colors = CheckboxDefaults.colors(
                    checkedColor = palette.accent, uncheckedColor = palette.text, checkmarkColor = palette.onAccent,
                    disabledCheckedColor = palette.muted, disabledUncheckedColor = palette.muted,
                ),
            )
        } else {
            RadioButton(
                selected = selected, onClick = null, enabled = enabled,
                colors = RadioButtonDefaults.colors(
                    selectedColor = palette.accent, unselectedColor = palette.text,
                    disabledSelectedColor = palette.muted, disabledUnselectedColor = palette.muted,
                ),
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(marked(option.label), style = type.row)
            if (option.description.isNotEmpty()) {
                Text(marked(option.description), style = type.label, color = palette.muted)
            }
            option.preview?.let {
                Text(marked(it), Modifier.fillMaxWidth().background(palette.raised).padding(8.dp), style = type.code)
            }
        }
    }
}

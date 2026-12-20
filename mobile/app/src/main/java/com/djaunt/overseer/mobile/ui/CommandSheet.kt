package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.SavedCommand
import com.djaunt.overseer.mobile.screens.filledPrompt

@Composable
fun CommandSheet(
    commands: List<SavedCommand>,
    confirm: String,
    dismiss: () -> Unit,
    submit: (String) -> Unit,
    canSubmit: (String) -> Boolean = { true },
) {
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    val command = commands.find { it.name == selected }
    Sheet(command?.name ?: "Quick commands", { if (command == null) dismiss() else selected = null }) {
        if (command == null) {
            if (commands.isEmpty()) Text("No saved commands yet.", color = palette.muted, style = type.body)
            commands.forEach {
                CommandRow("bolt", it.name) { selected = it.name }
            }
        } else {
            var values by rememberSaveable(command) { mutableStateOf<Map<String, String>>(emptyMap()) }
            val prompt = filledPrompt(command, values)
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                command.parameters.distinct().forEach { parameter ->
                    Text(parameter, color = palette.muted, style = type.control)
                    Field(values[parameter].orEmpty(), {
                        values = values + (parameter to it)
                    }, parameter, Modifier.fillMaxWidth())
                }
                Text(prompt, color = palette.text, style = type.body)
                val ready = prompt.isNotBlank() && canSubmit(prompt) && command.parameters.all { !values[it].isNullOrBlank() }
                Action(confirm, Modifier.fillMaxWidth(), primary = true, enabled = ready) {
                    dismiss()
                    submit(prompt)
                }
            }
        }
    }
}

@Composable
internal fun CommandRow(
    icon: String, label: String, isDestructive: Boolean = false, isEnabled: Boolean = true, onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(isEnabled, role = Role.Button, onClick = onClick)
            .heightIn(min = 56.dp).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        val color = when {
            !isEnabled -> palette.muted
            isDestructive -> palette.bad
            else -> palette.text
        }
        Glyph(icon, if (isDestructive) color else palette.muted)
        Text(label, style = type.control, color = color)
    }
}

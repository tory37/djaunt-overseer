package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.screens.*

internal sealed interface GroupSheet : java.io.Serializable {
    data object New : GroupSheet
    data class Move(val sessionId: String) : GroupSheet
    data class Actions(val groupId: String) : GroupSheet
}

@Composable
internal fun GroupActions(
    model: GroupsScreenModel, groupId: String, sections: List<SessionGroup>,
    create: (String) -> Unit, close: () -> Unit,
) {
    val state by model.state.collectAsStateWithLifecycle()
    val group = state.groups.find { it.groupId == groupId }
    val edit = state.edit
    var isRenaming by rememberSaveable { mutableStateOf(false) }
    var isConfirming by rememberSaveable { mutableStateOf(false) }
    var isDeleting by rememberSaveable { mutableStateOf(false) }
    if (isRenaming && group != null) {
        GroupNameForm(model, group = group, close = close)
        return
    }

    val isSaving = edit == GroupEditStatus.Saving
    LaunchedEffect(edit, group) {
        if (edit is GroupEditStatus.Done || (group == null && !isSaving)) {
            model.dismissEdit()
            if (isDeleting || group == null) close()
        }
    }
    if (group == null) return
    val dismiss = {
        if (!isSaving) {
            model.dismissEdit()
            close()
        }
    }
    val count = sections.sumOf { section -> section.rows.count { it.groupId == groupId } }
    fun delete() {
        isDeleting = true
        model.delete(groupId)
    }

    Sheet(if (isConfirming) "Delete group" else group.title, dismiss) {
        GroupEditMessage(edit)
        if (!state.canEdit) {
            Text("Reconnect to edit groups.", color = palette.muted)
            return@Sheet
        }
        if (isConfirming) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(group.title, style = type.row)
                val contents = when (count) {
                    0 -> "Terminals that VS Code shows in it move"
                    1 -> "Its 1 session moves"
                    else -> "Its $count sessions move"
                }
                Text("$contents to Ungrouped. Nothing is ended.")
                Action("Delete group", Modifier.fillMaxWidth(), enabled = !isSaving, isDestructive = true, onClick = ::delete)
                Action("Keep group", Modifier.fillMaxWidth(), enabled = !isSaving, onClick = dismiss)
            }
            return@Sheet
        }
        CommandRow("plus", "New session here", isEnabled = !isSaving) {
            dismiss()
            create(groupId)
        }
        CommandRow("edit", "Rename", isEnabled = !isSaving) {
            model.dismissEdit()
            isRenaming = true
        }
        if (state.canMoveUp(groupId)) CommandRow("up", "Move up", isEnabled = !isSaving) {
            isDeleting = false
            model.moveUp(groupId)
        }
        if (state.canMoveDown(groupId)) CommandRow("moveDown", "Move down", isEnabled = !isSaving) {
            isDeleting = false
            model.moveDown(groupId)
        }
        RuleLine()
        CommandRow("trash", "Delete group", isDestructive = true, isEnabled = !isSaving) {
            isConfirming = true
        }
    }
}

package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.screens.*

@Composable
internal fun GroupNameForm(
    model: GroupsScreenModel, group: PhoneGroup? = null, sessionId: String? = null,
    onCreated: (String) -> Unit = {}, close: () -> Unit,
) {
    val state by model.state.collectAsStateWithLifecycle()
    var name by rememberSaveable { mutableStateOf(group?.title.orEmpty()) }
    val edit = state.edit
    val isSaving = edit == GroupEditStatus.Saving
    val canSave = state.canEdit && !isSaving && edit !is GroupEditStatus.Done &&
        isGroupNameAllowed(name) && name.trim() != group?.title
    val save = {
        if (canSave) {
            if (group == null) model.create(name.trim(), sessionId)
            else model.rename(requireNotNull(group.groupId), name.trim())
        }
    }
    val dismiss = {
        if (!isSaving) {
            model.dismissEdit()
            close()
        }
    }
    if (edit is GroupEditStatus.Done) LaunchedEffect(edit) {
        edit.createdGroupId?.let(onCreated)
        dismiss()
    }
    Sheet(if (group == null) "New group" else "Rename group", dismiss) {
        val focus = remember { FocusRequester() }
        val keyboard = LocalSoftwareKeyboardController.current
        Column(Modifier.padding(top = 8.dp), Arrangement.spacedBy(12.dp)) {
            Field(name, { name = it }, "Group name", Modifier.focusRequester(focus), enabled = !isSaving, onDone = save)
            if (name.isNotBlank() && !isGroupNameAllowed(name)) {
                Text("Use up to $MAX_GROUP_NAME_CHARS characters without line breaks.", color = palette.bad)
            }
            if (!isSaving) GroupEditMessage(edit)
            val label = when {
                isSaving -> "Saving…"
                group == null -> "Create"
                else -> "Save"
            }
            Action(label, Modifier.fillMaxWidth(), primary = true, enabled = canSave, onClick = save)
        }
        if (!isSaving) LaunchedEffect(Unit) {
            focus.requestFocus()
            keyboard?.show()
        }
    }
}

@Composable
internal fun GroupEditMessage(edit: GroupEditStatus) {
    val announcement = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
    when (edit) {
        GroupEditStatus.Saving -> Text("Saving…", announcement, palette.muted)
        is GroupEditStatus.Failed -> Text(edit.failure.messageForUser(), announcement, palette.bad)
        else -> Unit
    }
}

@Composable
internal fun MoveToGroup(model: GroupsScreenModel, session: SessionRow, close: () -> Unit) {
    val state by model.state.collectAsStateWithLifecycle()
    var isCreating by rememberSaveable { mutableStateOf(false) }
    if (isCreating) {
        GroupNameForm(model, sessionId = session.id, close = close)
        return
    }
    val edit = state.edit
    val isSaving = edit == GroupEditStatus.Saving
    val dismiss = {
        if (!isSaving) {
            model.dismissEdit()
            close()
        }
    }
    if (edit is GroupEditStatus.Done) LaunchedEffect(edit) { dismiss() }
    Sheet("Move to group", dismiss) {
        GroupEditMessage(edit)
        GroupChoices(state.groups, session.groupId, state.canEdit, isEnabled = state.canEdit && !isSaving,
            create = {
                model.dismissEdit()
                isCreating = true
            },
        ) { groupId ->
            if (groupId == session.groupId) dismiss() else model.moveSession(session.id, groupId)
        }
    }
}

@Composable
internal fun GroupChoices(
    groups: List<PhoneGroup>, currentId: String?, canCreate: Boolean, isEnabled: Boolean = true,
    create: () -> Unit, choose: (String?) -> Unit,
) {
    groups.forEach { group ->
        Option(group.title, checked = group.groupId == currentId, isEnabled = isEnabled) { choose(group.groupId) }
    }
    Option("Ungrouped", checked = currentId == null, isEnabled = isEnabled) { choose(null) }
    if (canCreate) {
        Option("New group", "plus", isEnabled = isEnabled, onClick = create)
    }
}

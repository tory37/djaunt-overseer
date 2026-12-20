package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.screens.*

internal val FolderDraft.path get() = place.trimEnd('\\', '/') + "\\" + name.trim()

private fun parentOf(path: String): String {
    val folder = path.trimEnd('\\', '/')
    return folder.dropLast(folderNameOf(folder).length).trimEnd('\\', '/').let {
        if (it.endsWith(':')) "$it\\" else it
    }
}

@Composable
internal fun FolderPicker(form: NewSessionState, model: NewSessionScreenModel, close: () -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val recent = remember(form.folders, query) { foldersMatching(form.folders, query) }
    val groups = remember(form.projects, query) { foldersMatching(form.projects, query).groupBy(::parentOf) }
    val selected = form.folder.takeIf { form.newFolder == null }
    val choose = { path: String -> model.chooseFolder(path); close() }

    Column(Modifier.fillMaxSize().imePadding()) {
        Header("Folder", close)
        Field(query, { query = it }, "Search folders", Modifier.padding(16.dp, 12.dp))
        key(query) {
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 16.dp)) {
                if (form.places.isNotEmpty()) item {
                    Action("New folder", Modifier.fillMaxWidth(), icon = "plus") {
                        model.makeFolderIn(form.newFolder?.place ?: form.places.first())
                        close()
                    }
                }
                if (recent.isEmpty() && groups.isEmpty()) item {
                    Text(if (query.isBlank()) "No folders yet." else "No matching folders.", Modifier.padding(top = 16.dp))
                }
                if (form.projects.isEmpty()) item {
                    Text("On your PC, add a folder under Mobile in Overseer settings to list all its projects here.",
                        Modifier.padding(top = 12.dp), style = type.label, color = palette.muted)
                }
                if (recent.isNotEmpty()) {
                    item { GroupLabel("Recent") }
                    items(recent) { path ->
                        Option(folderNameOf(path), "folder", parentOf(path), path == selected) { choose(path) }
                    }
                }
                groups.forEach { (parent, projects) ->
                    item { GroupLabel(parent) }
                    items(projects) { path ->
                        Option(folderNameOf(path), "folder", parent, path == selected) { choose(path) }
                    }
                }
            }
        }
    }
}

@Composable
private fun GroupLabel(label: String) {
    Text(label, Modifier.padding(top = 16.dp, bottom = 4.dp).semantics { heading() },
        style = type.row, color = palette.info)
}

package com.djaunt.overseer.mobile.ui

import android.text.format.DateUtils
import android.text.format.Formatter
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.FolderEntry
import com.djaunt.overseer.mobile.api.FolderListing
import com.djaunt.overseer.mobile.screens.SessionFilesScreenModel

@Composable
internal fun FileBrowser(
    model: SessionFilesScreenModel,
    back: () -> Unit,
    open: (FileReference) -> Unit,
    pair: () -> Unit,
    update: () -> Unit,
) {
    val state by model.folder.collectAsStateWithLifecycle()
    LaunchedEffect(model) { model.reloadFolder() }
    val goUp = { if (!model.goUp()) back() }
    BackHandler(onBack = goUp)
    val listing = state.listing
    Column {
        Header("Files", goUp, sub = {
            listing?.let { Text(shownPathOf(it), style = type.label, color = palette.muted, maxLines = 1, overflow = TextOverflow.StartEllipsis) }
        })
        Column(Modifier.background(palette.surface).padding(16.dp, 12.dp)) {
            Field(state.filter, model::filter, "Filter by name")
        }
        RuleLine()
        val failure = state.failure
        when {
            failure != null -> Column(Modifier.verticalScroll(rememberScrollState())) {
                Problem(failure, model::reloadFolder, pair, update)
            }
            listing == null -> Text("Loading files…", Modifier.padding(16.dp), color = palette.muted)
            else -> Entries(listing, state.shownEntries, state.filter, state.isLoading, model::showFolder, open)
        }
    }
}

@Composable
private fun Entries(
    listing: FolderListing,
    entries: List<FolderEntry>,
    filter: String,
    isLoading: Boolean,
    openFolder: (String) -> Unit,
    open: (FileReference) -> Unit,
) {
    LazyColumn(Modifier.fillMaxSize().testTag("files")) {
        if (isLoading) {
            item(key = "loading") { Text("Opening…", Modifier.padding(16.dp, 8.dp), color = palette.muted, style = type.label) }
        }
        when {
            listing.entries.isEmpty() -> item(key = "empty") { Blank("folder", "Empty folder") }
            entries.isEmpty() -> item(key = "no-match") { Blank("search", "No matches", "Nothing here is named like “${filter.trim()}”.") }
        }
        items(entries, key = { it.path }) { entry ->
            EntryRow(entry) { if (entry.isFolder) openFolder(entry.path) else open(entry.asReference()) }
        }
        if (listing.isCut) {
            item(key = "cut") {
                Text("This folder has over 2,000 items. Only the first 2,000 show here.",
                    Modifier.padding(16.dp), color = palette.warn, style = type.label)
            }
        }
    }
}

@Composable
private fun EntryRow(entry: FolderEntry, select: () -> Unit) {
    val context = LocalContext.current
    val age = DateUtils.getRelativeTimeSpanString(entry.modifiedAtMs, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)
    val size = if (entry.isFolder) "Folder" else Formatter.formatShortFileSize(context, entry.sizeBytes)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).background(palette.surface).clickable(role = Role.Button, onClick = select)
            .padding(16.dp, 10.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Glyph(if (entry.isFolder) "folder" else entry.kind.glyph(), if (entry.isFolder) palette.info else palette.muted, 22)
        Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
            Text(entry.name, color = palette.text, style = type.row, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            Text("$size · $age", color = palette.muted, style = type.label, maxLines = 1)
        }
        if (entry.isFolder) Glyph("right", palette.muted, 18)
    }
    RuleLine()
}

/** The folder shown, from the session's own folder down. */
internal fun shownPathOf(listing: FolderListing): String {
    val separator = if ('\\' in listing.folder) "\\" else "/"
    val folderName = listing.folder.trimEnd('\\', '/').substringAfterLast('\\').substringAfterLast('/')
    val relativePath = listing.dir.removePrefix(listing.folder).trim('\\', '/')
    return if (relativePath.isEmpty()) folderName else "$folderName$separator$relativePath"
}

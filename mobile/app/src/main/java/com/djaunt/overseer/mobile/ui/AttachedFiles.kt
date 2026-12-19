package com.djaunt.overseer.mobile.ui

import android.text.format.Formatter
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.connection.Attachment
import com.djaunt.overseer.mobile.connection.AttachmentStatus
import com.djaunt.overseer.mobile.screens.ChatScreenModel

@Composable
internal fun AttachedFiles(files: List<Attachment>, model: ChatScreenModel, available: Dp, working: Boolean) {
    val grid = rememberLazyGridState()
    val failed = files.count { it.status is AttachmentStatus.Failed }
    val uploading = files.any { it.status is AttachmentStatus.Uploading }
    val wait = when {
        failed == 1 -> "1 upload failed"
        failed > 1 -> "$failed uploads failed"
        uploading && !working -> "Waiting for uploads…"
        else -> null
    }
    val rowHeight = with(LocalDensity.current) { type.control.lineHeight.toDp() + type.label.lineHeight.toDp() + 16.dp }
    val limit = (available * 0.4f).coerceIn(48.dp, 252.dp)
    val rows = (limit / rowHeight).toInt().coerceAtLeast(1)
    val height = minOf(limit, rowHeight * rows)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        LazyVerticalGrid(
            columns = GridCells.Adaptive(380.dp),
            state = grid,
            modifier = Modifier.weight(1f).heightIn(max = height).testTag("attachments"),
        ) {
            items(files, key = { it.id }) { file ->
                Column {
                    FileRow(file, model, rowHeight)
                    RuleLine()
                }
            }
        }
        if (available < 220.dp && wait != null) {
            TrayHint(wait, failed, Modifier.fillMaxWidth(0.32f).padding(horizontal = 8.dp))
        }
    }
    if (available >= 220.dp) {
        val hint = wait ?: if (grid.canScrollForward || grid.canScrollBackward) "${files.size} files attached" else return
        TrayHint(hint, failed, Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
    }
}

@Composable
private fun TrayHint(hint: String, failed: Int, modifier: Modifier) {
    Text(hint, modifier.clearAndSetSemantics {
        contentDescription = hint
        if (failed > 0) liveRegion = LiveRegionMode.Polite
    }, style = type.label, color = if (failed > 0) palette.bad else palette.muted)
}

@Composable
private fun FileRow(file: Attachment, model: ChatScreenModel, rowHeight: Dp) {
    val context = LocalContext.current
    fun size(bytes: Long) = Formatter.formatShortFileSize(context, bytes)
    val status = file.status
    val failure = (status as? AttachmentStatus.Failed)?.failure
    val total = file.sizeBytes?.takeIf { it >= 0 }
    val progress = if (status is AttachmentStatus.Uploading && total != null && total > 0) {
        (status.sentBytes.toDouble() / total).coerceIn(0.0, 1.0)
    } else null
    val detail = when (status) {
        is AttachmentStatus.Ready -> total?.let { "Ready · ${size(it)}" } ?: "Ready"
        is AttachmentStatus.Uploading -> when {
            progress == null -> "Uploading · ${size(status.sentBytes)} sent"
            largeText -> "Uploading · ${(progress * 100).toInt()}%"
            else -> "Uploading · ${(progress * 100).toInt()}% of ${size(requireNotNull(total))}"
        }
        is AttachmentStatus.Failed -> when (status.failure) {
            HostFailure.FileTooLarge -> "Over 50 MB"
            HostFailure.Unreachable -> "PC unreachable"
            HostFailure.HostTooOld -> "Update Overseer on the PC."
            else -> status.failure.messageForUser()
        }
    }
    val failedSize = if (failure != null) total?.let { size(it) } else null
    val summary = if (failure == null) detail else listOfNotNull(failedSize, "upload failed", detail).joinToString(", ")
    val color = if (failure != null) palette.bad else palette.muted
    Row(
        Modifier.fillMaxWidth().heightIn(min = rowHeight - 1.dp).padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).clearAndSetSemantics {
            contentDescription = "${file.name}, $summary"
        }.padding(vertical = 4.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(file.name, Modifier.weight(1f, fill = false), style = type.control, maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis)
                if (failedSize != null) Text(failedSize, color = palette.muted, style = type.label)
            }
            Text(detail, style = type.label, color = color)
            if (progress != null) {
                Box(Modifier.padding(top = 4.dp).fillMaxWidth().height(4.dp).background(palette.line)) {
                    Spacer(Modifier.fillMaxHeight().fillMaxWidth(progress.toFloat()).background(palette.info))
                }
            }
        }
        if (failure != null && failure != HostFailure.FileTooLarge) {
            Tool("retry", "Retry ${file.name}") { model.retryAttachment(file.id) }
        }
        Tool("x", "Remove ${file.name}") { model.removeAttachment(file.id) }
    }
}

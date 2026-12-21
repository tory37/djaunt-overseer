package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.FileKind
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.HostException
import java.io.File

private val THUMBNAIL_SIZE = 28.dp

/** What the chat's file chips can do: open a file in the viewer, and get a copy of an image for its thumbnail when that is cheap. */
internal class FileChipActions(val open: (FileReference) -> Unit, val thumbnailCopy: suspend (FileReference) -> File?)

/** Null where nothing can open a file, such as a preview: the chips then only name their files. */
internal val LocalFileChips = staticCompositionLocalOf<FileChipActions?> { null }

internal fun FileKind.glyph() = when (this) {
    FileKind.Image -> "photo"
    FileKind.Text -> "file"
    FileKind.Other -> "blankFile"
}

@Composable
internal fun FileChips(files: List<FileReference>, modifier: Modifier = Modifier) {
    if (files.isEmpty()) return
    val actions = LocalFileChips.current
    FlowRow(modifier.fillMaxWidth().testTag("file-chips"), Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp)) {
        files.forEach { FileChip(it, actions) }
    }
}

@Composable
private fun FileChip(file: FileReference, actions: FileChipActions?) {
    val shape = corner
    val opening = if (actions == null) Modifier else Modifier.clickable(onClickLabel = "Open", role = Role.Button) { actions.open(file) }
    Row(
        Modifier.heightIn(min = 48.dp).widthIn(max = 260.dp).clip(shape).background(palette.surface)
            .border(1.dp, palette.line, shape).then(opening).padding(start = 8.dp, end = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(THUMBNAIL_SIZE), contentAlignment = Alignment.Center) {
            if (file.kind == FileKind.Image && actions != null) Thumbnail(file, actions) else Glyph(file.kind.glyph(), palette.info, 18)
        }
        Text(file.name, color = palette.text, style = type.control, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
    }
}

@Composable
private fun Thumbnail(file: FileReference, actions: FileChipActions) {
    val sizePx = with(LocalDensity.current) { THUMBNAIL_SIZE.roundToPx() }
    val thumbnail by produceState<ImageBitmap?>(null, file, actions) {
        value = try {
            actions.thumbnailCopy(file)?.let { decodeSampled(it, sizePx) }
        } catch (_: HostException) {
            null
        }
    }
    val image = thumbnail
    if (image == null) {
        Glyph("photo", palette.info, 18)
    } else {
        Image(image, null, Modifier.size(THUMBNAIL_SIZE).clip(corner), contentScale = ContentScale.Crop)
    }
}

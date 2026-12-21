package com.djaunt.overseer.mobile.ui

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.text.format.Formatter
import android.webkit.MimeTypeMap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.screens.FileContent
import com.djaunt.overseer.mobile.screens.SessionFilesScreenModel
import com.djaunt.overseer.mobile.screens.downloadedCopy
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val MAX_IMAGE_SIDE_PX = 2048
private const val MAX_ZOOM = 8f
private const val DOUBLE_TAP_ZOOM = 2.5f
// Wider lines continue on the next row, so the text never outgrows what a layout can measure.
private const val MAX_LINE_CHARS = 1000
private const val TAB_WIDTH = 4
private const val SHARED_DIR = "shared"
private val UNSAFE_NAME_CHARACTERS = Regex("""[\\/:*?"<>|\u0000-\u001f]""")

@Composable
internal fun FileViewer(model: SessionFilesScreenModel, back: () -> Unit, pair: () -> Unit, update: () -> Unit) {
    val state by model.viewer.collectAsStateWithLifecycle()
    val file = state.file
    val content = state.content
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val downloaded = content.downloadedCopy
    val share: (() -> Unit)? = if (file != null && downloaded != null) {
        { scope.launch { shareFile(context, downloaded, file.name) } }
    } else null
    Column {
        Header(file?.name ?: "File", back, sub = {
            file?.let { Text(folderOf(it.path), style = type.label, color = palette.muted, maxLines = 1, overflow = TextOverflow.StartEllipsis) }
        }) {
            if (share != null) Tool("share", "Share", share)
        }
        Box(Modifier.weight(1f).fillMaxWidth().background(palette.bg)) {
            when (content) {
                FileContent.Loading -> Text("Loading file…", Modifier.padding(16.dp), color = palette.muted)
                is FileContent.Failed -> Column(Modifier.verticalScroll(rememberScrollState())) {
                    Problem(content.failure, model::retryFile, pair, update)
                }
                is FileContent.Image -> ZoomableImage(content.localFile, file?.name.orEmpty())
                is FileContent.Text -> if (content.isMarkdown) MarkdownFile(content) else TextFile(content, file?.name.orEmpty())
                is FileContent.Other -> OtherFile(file, content.sizeBytes, share)
            }
        }
    }
}

@Composable
private fun ZoomableImage(localFile: File, name: String) {
    val decoded by produceState<Result<ImageBitmap?>?>(null, localFile) { value = runCatching { decodeSampled(localFile, MAX_IMAGE_SIDE_PX) } }
    val image = decoded?.getOrNull()
    when {
        decoded == null -> Text("Loading file…", Modifier.padding(16.dp), color = palette.muted)
        image == null -> Blank("photo", "Can’t show this image", "Share it to open it in another app.")
        else -> {
            var scale by remember(localFile) { mutableFloatStateOf(1f) }
            var offset by remember(localFile) { mutableStateOf(Offset.Zero) }
            var area by remember { mutableStateOf(IntSize.Zero) }
            fun inBounds(wanted: Offset, atScale: Float): Offset {
                val maxX = area.width * (atScale - 1) / 2
                val maxY = area.height * (atScale - 1) / 2
                return Offset(wanted.x.coerceIn(-maxX, maxX), wanted.y.coerceIn(-maxY, maxY))
            }
            val transform = rememberTransformableState { zoom, pan, _ ->
                scale = (scale * zoom).coerceIn(1f, MAX_ZOOM)
                offset = inBounds(offset + pan, scale)
            }
            Image(
                image, name,
                Modifier.fillMaxSize().clipToBounds().onSizeChanged { area = it }.testTag("file-image")
                    .pointerInput(localFile) {
                        detectTapGestures(onDoubleTap = {
                            scale = if (scale > 1f) 1f else DOUBLE_TAP_ZOOM
                            offset = Offset.Zero
                        })
                    }
                    .transformable(transform)
                    .graphicsLayer {
                        scaleX = scale
                        scaleY = scale
                        translationX = offset.x
                        translationY = offset.y
                    },
                contentScale = ContentScale.Fit,
            )
        }
    }
}

@Composable
private fun CutNote(content: FileContent.Text) {
    if (!content.isCut) return
    val context = LocalContext.current
    val fullSize = Formatter.formatShortFileSize(context, content.sizeBytes)
    Text("Showing the first 1 MB of $fullSize. Share the file to see all of it.", color = palette.warn, style = type.label)
}

@Composable
private fun MarkdownFile(content: FileContent.Text) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
        CutNote(content)
        Markdown(content.text)
    }
}

@Composable
private fun TextFile(content: FileContent.Text, name: String) {
    val lines = remember(content.text) { displayLinesOf(content.text) }
    val codeStyle = type.code
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val linesWidth = remember(lines, codeStyle, density) {
        val longestLine = lines.maxOfOrNull { it.length } ?: 0
        val charWidthPx = measurer.measure("0", codeStyle).size.width
        with(density) { (longestLine * charWidthPx).toDp() } + 24.dp
    }
    Column(Modifier.fillMaxSize().padding(16.dp), Arrangement.spacedBy(12.dp)) {
        CutNote(content)
        Column(Modifier.fillMaxSize().clip(corner).background(palette.surface).border(1.dp, palette.line, corner)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(name.substringAfterLast('.', "Text"), Modifier.weight(1f), color = palette.muted, style = type.label)
                Text("${lines.size} lines", color = palette.muted, style = type.label)
            }
            HorizontalDivider(color = palette.line)
            Box(Modifier.fillMaxSize().background(palette.raised).horizontalScroll(rememberScrollState())) {
                LazyColumn(Modifier.width(linesWidth).fillMaxHeight().testTag("file-text"), contentPadding = PaddingValues(vertical = 8.dp)) {
                    items(lines) { line ->
                        Text(line, Modifier.padding(horizontal = 12.dp), style = codeStyle, color = palette.text, softWrap = false, maxLines = 1)
                    }
                }
            }
        }
    }
}

@Composable
private fun OtherFile(file: FileReference?, sizeBytes: Long, share: (() -> Unit)?) {
    val context = LocalContext.current
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(16.dp)) {
        Blank("blankFile", file?.name.orEmpty(), Formatter.formatShortFileSize(context, sizeBytes))
        if (share != null) Action("Share", Modifier.fillMaxWidth(), primary = true, icon = "share", onClick = share)
    }
}

internal fun displayLinesOf(text: String): List<String> =
    text.lines().flatMap { line -> withTabsExpanded(line).chunked(MAX_LINE_CHARS).ifEmpty { listOf("") } }

private fun withTabsExpanded(line: String): String {
    if ('\t' !in line) return line
    val expanded = StringBuilder()
    for (char in line) {
        if (char == '\t') repeat(TAB_WIDTH - expanded.length % TAB_WIDTH) { expanded.append(' ') } else expanded.append(char)
    }
    return expanded.toString()
}

internal fun folderOf(path: String): String = path.substring(0, maxOf(path.lastIndexOf('\\'), path.lastIndexOf('/'), 0))

/** Shares a copy under the file's own name, so the app that gets it sees that name. */
private suspend fun shareFile(context: Context, downloaded: File, name: String) {
    val safeName = name.replace(UNSAFE_NAME_CHARACTERS, "_").ifBlank { "file" }
    val shared = withContext(Dispatchers.IO) {
        val sharedRoot = File(context.cacheDir, SHARED_DIR)
        sharedRoot.listFiles()?.filter { it.name != downloaded.name }?.forEach { it.deleteRecursively() }
        File(sharedRoot, "${downloaded.name}/$safeName").also { downloaded.copyTo(it, overwrite = true) }
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", shared)
    val extension = name.substringAfterLast('.', "").lowercase()
    val mimeType = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
    val send = Intent(Intent.ACTION_SEND).setType(mimeType).putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    send.clipData = ClipData.newRawUri(name, uri)
    context.startActivity(Intent.createChooser(send, name))
}

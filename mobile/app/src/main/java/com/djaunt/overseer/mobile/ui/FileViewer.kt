package com.djaunt.overseer.mobile.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.text.format.Formatter
import android.webkit.MimeTypeMap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.foundation.Canvas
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
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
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
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.screens.FileContent
import com.djaunt.overseer.mobile.screens.MAX_MARKDOWN_CHARS
import com.djaunt.overseer.mobile.screens.SessionFilesScreenModel
import com.djaunt.overseer.mobile.screens.TextLook
import com.djaunt.overseer.mobile.screens.downloadedCopy
import java.io.File
import java.io.IOException
import kotlin.math.ceil
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val MAX_ZOOM = 8f
private const val DOUBLE_TAP_ZOOM = 2.5f
private const val NARROW_SAMPLE = "0"
// One of each kind of wide character: the widest sets the width, so a line of any of them fits whatever font draws it.
private val WIDE_SAMPLES = listOf("国", "あ", "한", "Ｗ", "😀")

@Composable
internal fun FileViewer(model: SessionFilesScreenModel, back: () -> Unit, pair: () -> Unit, update: () -> Unit) {
    val state by model.viewer.collectAsStateWithLifecycle()
    val file = state.file
    val content = state.content
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var actionFailure by remember(file) { mutableStateOf<String?>(null) }
    val downloaded = content.downloadedCopy
    fun fileAction(openAudio: Boolean): (() -> Unit)? = if (file != null && downloaded != null) {
        {
            scope.launch {
                actionFailure = null
                try {
                    sendFile(context, model.shareableCopy(downloaded, file.name), file.name, openAudio)
                } catch (error: HostException) {
                    actionFailure = error.failure.messageForUser()
                } catch (_: ActivityNotFoundException) {
                    actionFailure = "No app can open this file. Try Download."
                } catch (_: SecurityException) {
                    actionFailure = "This phone blocked access to the file."
                }
            }
        }
    } else null
    val share = fileAction(openAudio = false)
    Column {
        Header(file?.name ?: "File", back, sub = {
            file?.let { Text(folderOf(it.path), style = type.label, color = palette.muted, maxLines = 1, overflow = TextOverflow.StartEllipsis) }
        }) {
            if (share != null) Tool("share", "Share", share)
        }
        actionFailure?.let { Text(it, Modifier.padding(16.dp, 8.dp), color = palette.warn, style = type.label) }
        Box(Modifier.weight(1f).fillMaxWidth().background(palette.bg)) {
            when (content) {
                FileContent.Loading -> Text("Loading file…", Modifier.padding(16.dp), color = palette.muted)
                is FileContent.Failed -> Column(Modifier.verticalScroll(rememberScrollState())) {
                    Problem(content.failure, model::retryFile, pair, update)
                }
                is FileContent.Image -> ZoomableImage(content.localFile, file?.name.orEmpty())
                is FileContent.Text -> if (content.look == TextLook.Markdown) MarkdownFile(content) else TextFile(content, file?.name.orEmpty())
                is FileContent.Page -> if (file != null) HtmlFile(model, file, content, state.isPageTrusted) { TextFile(content.code, file.name) }
                is FileContent.Other -> if (file != null) OtherFile(file, content, share, fileAction(openAudio = true))
            }
        }
    }
}

@Composable
private fun ZoomableImage(localFile: File, name: String) {
    val decoded by produceState<Result<TiledImage?>?>(null, localFile) {
        // A decoder can fail in any way, even out of memory, but leaving the viewer must still stop the decode.
        value = try {
            Result.success(decodeTiles(localFile))
        } catch (stopped: CancellationException) {
            throw stopped
        } catch (error: Throwable) {
            Result.failure(error)
        }
    }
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
            Canvas(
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
                contentDescription = name,
            ) { drawFitted(image) }
        }
    }
}

/** Draws every tile where it sits in the picture, the whole picture fitted inside and centered. */
private fun DrawScope.drawFitted(image: TiledImage) {
    val fit = minOf(size.width / image.width, size.height / image.height)
    val origin = Offset((size.width - image.width * fit) / 2, (size.height - image.height * fit) / 2)
    for (tile in image.tiles) {
        val left = (origin.x + tile.area.left * fit).toInt()
        val top = (origin.y + tile.area.top * fit).toInt()
        val right = ceil(origin.x + tile.area.right * fit).toInt()
        val bottom = ceil(origin.y + tile.area.bottom * fit).toInt()
        drawImage(
            tile.bitmap,
            srcSize = IntSize(tile.bitmap.width, tile.bitmap.height),
            dstOffset = IntOffset(left, top),
            dstSize = IntSize(right - left, bottom - top),
            filterQuality = FilterQuality.High,
        )
    }
}

@Composable
private fun CutNote(content: FileContent.Text) {
    val context = LocalContext.current
    if (content.isCut) {
        val fullSize = Formatter.formatShortFileSize(context, content.sizeBytes)
        Text("Showing the first 1 MB of $fullSize. Share the file to see all of it.", color = palette.warn, style = type.label)
    }
    if (content.look == TextLook.LongMarkdown) {
        Text("Over ${MAX_MARKDOWN_CHARS / 1000}k characters, so it shows as plain text.", color = palette.muted, style = type.label)
    }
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
    val lines = content.lines
    val codeStyle = type.code
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val linesWidth = remember(content.lineWidths, codeStyle, density) {
        val narrowPx = measurer.measure(NARROW_SAMPLE, codeStyle).size.width
        val widePx = WIDE_SAMPLES.maxOf { measurer.measure(it, codeStyle).size.width }
        val widestPx = content.lineWidths.maxOfOrNull { it.narrowChars * narrowPx + it.wideChars * widePx } ?: 0
        with(density) { widestPx.toDp() } + 24.dp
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
private fun OtherFile(file: FileReference, content: FileContent.Other, share: (() -> Unit)?, openAudio: (() -> Unit)?) {
    val context = LocalContext.current
    val mimeType = mimeTypeOf(file.name)
    val scope = rememberCoroutineScope()
    var saving by remember(file) { mutableStateOf(false) }
    var result by remember(file) { mutableStateOf<String?>(null) }
    val download = rememberLauncherForActivityResult(remember(mimeType) { CreateDocument(mimeType) }) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            saving = true
            try {
                withContext(Dispatchers.IO) {
                    content.localFile.inputStream().use { source ->
                        val destination = context.contentResolver.openOutputStream(uri) ?: throw IOException()
                        destination.use { source.copyTo(it) }
                    }
                }
                result = "File saved."
            } catch (_: IOException) {
                result = "Couldn’t save the file. Check available space and try again."
            } catch (_: SecurityException) {
                result = "Choose a location you can write to."
            } finally {
                saving = false
            }
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(16.dp)) {
        Blank("blankFile", file.name, Formatter.formatShortFileSize(context, content.sizeBytes))
        Action(if (saving) "Saving…" else "Download", Modifier.fillMaxWidth(), primary = true, enabled = !saving, icon = "download") {
            result = null
            try {
                download.launch(file.name)
            } catch (_: ActivityNotFoundException) {
                result = "No file picker is available. Try Share."
            }
        }
        result?.let { Text(it, style = type.label, color = palette.text) }
        if (mimeType.startsWith("audio/") && openAudio != null) {
            Action("Open in player", Modifier.fillMaxWidth(), icon = "play", onClick = openAudio)
        }
        if (share != null) Action("Share", Modifier.fillMaxWidth(), icon = "share", onClick = share)
    }
}

private fun mimeTypeOf(name: String): String {
    val extension = name.substringAfterLast('.', "").lowercase()
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
}

internal fun folderOf(path: String): String = path.substring(0, maxOf(path.lastIndexOf('\\'), path.lastIndexOf('/'), 0))

private fun sendFile(context: Context, shared: File, name: String, openAudio: Boolean) {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", shared)
    val mimeType = mimeTypeOf(name)
    if (openAudio) {
        val play = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mimeType).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(play)
        return
    }
    val send = Intent(Intent.ACTION_SEND).setType(mimeType).putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    send.clipData = ClipData.newRawUri(name, uri)
    context.startActivity(Intent.createChooser(send, name))
}
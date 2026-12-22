package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.FileKind
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.FileVersion
import com.djaunt.overseer.mobile.api.FolderEntry
import com.djaunt.overseer.mobile.api.FolderListing
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.connection.FileCache
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

const val MAX_TEXT_BYTES = 1024 * 1024
// Longer Markdown takes seconds to lay out on a phone, so it shows as plain text.
const val MAX_MARKDOWN_CHARS = 50_000
const val MAX_THUMBNAIL_BYTES = 5L * 1024 * 1024
const val THUMBNAIL_DOWNLOADS_AT_ONCE = 2
// Wider lines continue on the next row, so the text never outgrows what a layout can measure.
private const val MAX_LINE_CHARS = 1000
private const val TAB_WIDTH = 4
private val MARKDOWN_EXTENSIONS = setOf("md", "markdown")
val HTML_EXTENSIONS = setOf("html", "htm")
/** The size of a file that only a link names. */
const val UNKNOWN_SIZE = -1L
// What a computer without the files routes answers for any request it doesn't know.
private const val UNKNOWN_REQUEST_MESSAGE = "There is no such request"

data class FolderState(
    val listing: FolderListing? = null,
    val isLoading: Boolean = false,
    val failure: HostFailure? = null,
    val filter: String = "",
) {
    val shownEntries: List<FolderEntry>
        get() {
            val query = filter.trim()
            return listing?.entries.orEmpty().filter { query.isEmpty() || it.name.contains(query, ignoreCase = true) }
        }
}

enum class TextLook {
    Plain,
    Markdown,

    /** Markdown over [MAX_MARKDOWN_CHARS], shown as plain text. */
    LongMarkdown,
}

sealed interface FileContent {
    data object Loading : FileContent

    data class Failed(val failure: HostFailure) : FileContent

    data class Image(val localFile: File) : FileContent

    /**
     * With [isCut], [text] holds only the first [MAX_TEXT_BYTES] of the [sizeBytes]. [lines] are ready to show, except for Markdown, and
     * [lineWidths] holds each different width among them, so the pane fits the widest without reading every line again.
     */
    data class Text(
        val localFile: File,
        val text: String,
        val lines: List<String>,
        val sizeBytes: Long,
        val look: TextLook,
        val lineWidths: Set<LineWidth> = lineWidthsOf(lines),
    ) : FileContent {
        val isCut: Boolean
            get() = sizeBytes > MAX_TEXT_BYTES
    }

    data class Page(val code: Text) : FileContent {
        val localFile: File
            get() = code.localFile
    }

    data class Other(val localFile: File, val sizeBytes: Long) : FileContent
}

val FileContent.downloadedCopy: File?
    get() = when (this) {
        is FileContent.Image -> localFile
        is FileContent.Text -> localFile
        is FileContent.Page -> localFile
        is FileContent.Other -> localFile
        FileContent.Loading, is FileContent.Failed -> null
    }

/** A line's width in characters: [wideChars] such as Chinese, Japanese, Korean and emoji take about two narrow ones. */
data class LineWidth(val narrowChars: Int, val wideChars: Int)

fun lineWidthsOf(lines: List<String>): Set<LineWidth> = lines.mapTo(HashSet()) { line ->
    var wideChars = 0
    var narrowChars = 0
    line.codePoints().forEach { if (isWide(it)) wideChars++ else narrowChars++ }
    LineWidth(narrowChars, wideChars)
}

// Unicode's East Asian Wide and Fullwidth blocks, and the emoji blocks.
private val WIDE_CODE_POINTS = listOf(
    0x1100..0x115F, 0x2E80..0x303E, 0x3041..0x33FF, 0x3400..0x4DBF, 0x4E00..0x9FFF, 0xA000..0xA4CF, 0xAC00..0xD7A3,
    0xF900..0xFAFF, 0xFE30..0xFE4F, 0xFF00..0xFF60, 0xFFE0..0xFFE6, 0x1F300..0x1F64F, 0x1F900..0x1F9FF, 0x20000..0x3FFFD,
)

private fun isWide(codePoint: Int) = codePoint >= WIDE_CODE_POINTS.first().first && WIDE_CODE_POINTS.any { codePoint in it }

/** With [isPageTrusted], the HTML page in [content] may run its scripts and use the web. Opening any file starts without it. */
data class FileViewerState(
    val file: FileReference? = null,
    val content: FileContent = FileContent.Loading,
    val isPageTrusted: Boolean = false,
)

/** The files of one session, read only: its folder, and the file the viewer shows. */
interface SessionFilesScreenModel {
    val folder: StateFlow<FolderState>
    val viewer: StateFlow<FileViewerState>

    /** A [dir] of null is the session's own folder. */
    fun showFolder(dir: String?)

    /** Reads the folder that was asked for last again, or the session's own folder the first time. */
    fun reloadFolder()

    /** Answers false when there is nothing above: the session's own folder, or nothing shown yet. */
    fun goUp(): Boolean

    fun filter(text: String)

    fun open(file: FileReference)

    fun retryFile()

    /** Lets the page that shows now run its scripts and use the web, until any file is opened. */
    fun trustPage()

    /** The file on this phone, downloaded when its copy is missing or old. Throws [HostException]. */
    suspend fun localCopy(file: FileReference): File

    /** What the computer has now at [path], whatever copy this phone holds. Throws [HostException]. */
    suspend fun newestCopy(path: String): File

    /** An image for a chip, or null when fetching it by itself would cost too much: over 5 MB, or not cached on a metered network. */
    suspend fun thumbnailCopy(file: FileReference): File?

    /** A copy to hand to another app. Throws [HostException]. */
    suspend fun shareableCopy(localFile: File, name: String): File
}

class SessionFilesViewModel(
    private val sessionId: String,
    private val api: HostApi,
    private val cache: FileCache,
    private val isUnmetered: () -> Boolean,
    private val thumbnailDownloads: Semaphore = Semaphore(THUMBNAIL_DOWNLOADS_AT_ONCE),
    private val diskDispatcher: CoroutineDispatcher = Dispatchers.IO,
) : ViewModel(), SessionFilesScreenModel {
    private val folderState = MutableStateFlow(FolderState())
    private val viewerState = MutableStateFlow(FileViewerState())
    private var wantedDir: String? = null
    private var folderJob: Job? = null
    private var fileJob: Job? = null

    override val folder: StateFlow<FolderState> = folderState
    override val viewer: StateFlow<FileViewerState> = viewerState

    override fun showFolder(dir: String?) {
        val isOtherDir = dir != wantedDir
        wantedDir = dir
        folderJob?.cancel()
        folderState.update { it.copy(isLoading = true, failure = null, filter = if (isOtherDir) "" else it.filter) }
        folderJob = viewModelScope.launch {
            try {
                val listing = api.listFiles(sessionId, dir)
                folderState.update { it.copy(listing = listing, isLoading = false) }
            } catch (error: HostException) {
                folderState.update { it.copy(isLoading = false, failure = folderFailureOf(error.failure)) }
            }
        }
    }

    override fun reloadFolder() = showFolder(wantedDir)

    override fun goUp(): Boolean {
        val shown = folderState.value.listing ?: return false
        val isShownAskedFor = wantedDir == shown.dir || (wantedDir == null && shown.dir == shown.folder)
        val target = if (isShownAskedFor) shown.parent ?: return false else shown.dir
        showFolder(target)
        return true
    }

    override fun filter(text: String) = folderState.update { it.copy(filter = text) }

    override fun open(file: FileReference) {
        fileJob?.cancel()
        viewerState.value = FileViewerState(file, FileContent.Loading)
        fileJob = viewModelScope.launch {
            val content = try {
                contentOf(file, localCopy(file))
            } catch (error: HostException) {
                FileContent.Failed(error.failure)
            } catch (_: IOException) {
                FileContent.Failed(HostFailure.PhoneStorageFull)
            }
            viewerState.value = FileViewerState(file, content)
        }
    }

    override fun retryFile() {
        viewerState.value.file?.let(::open)
    }

    override fun trustPage() = viewerState.update { it.copy(isPageTrusted = it.content is FileContent.Page) }

    override suspend fun localCopy(file: FileReference): File =
        copyOf(file.path, file.version.takeIf { file.sizeBytes != UNKNOWN_SIZE })

    override suspend fun newestCopy(path: String): File = copyOf(path, wanted = null)

    private suspend fun copyOf(path: String, wanted: FileVersion?): File = try {
        cache.copyOf(sessionId, path, wanted) { api.downloadFile(sessionId, path, it) }
    } catch (error: IOException) {
        throw HostException(HostFailure.PhoneStorageFull, error)
    }

    override suspend fun thumbnailCopy(file: FileReference): File? {
        if (file.kind != FileKind.Image || file.sizeBytes > MAX_THUMBNAIL_BYTES) return null
        return try {
            when {
                cache.hasCopy(sessionId, file.path, file.version) -> localCopy(file)
                // Asked again after the wait, so thumbnails in line stop once the phone leaves Wi-Fi.
                isUnmetered() -> thumbnailDownloads.withPermit { if (isUnmetered()) localCopy(file) else null }
                else -> null
            }
        } catch (_: HostException) {
            null
        } catch (_: IOException) {
            null
        }
    }

    override suspend fun shareableCopy(localFile: File, name: String): File = try {
        cache.shareableCopyOf(localFile, name)
    } catch (error: IOException) {
        throw HostException(HostFailure.PhoneStorageFull, error)
    }

    /** Only the first listing can tell a computer without these routes, which answers every unknown request the same way. */
    private fun folderFailureOf(failure: HostFailure): HostFailure {
        val isUnknownRequest = failure is HostFailure.Refused && failure.code == HostErrorCode.NotFound && failure.message == UNKNOWN_REQUEST_MESSAGE
        return if (isUnknownRequest && folderState.value.listing == null) HostFailure.HostTooOld else failure
    }

    private suspend fun contentOf(file: FileReference, localFile: File): FileContent = when (file.kind) {
        FileKind.Image -> FileContent.Image(localFile)
        FileKind.Text -> withContext(diskDispatcher) {
            textOf(file, localFile).let { if (extensionOf(file) in HTML_EXTENSIONS) FileContent.Page(it) else it }
        }
        FileKind.Other -> FileContent.Other(localFile, withContext(diskDispatcher) { localFile.length() })
    }
}

private fun extensionOf(file: FileReference) = file.name.substringAfterLast('.', "").lowercase()

private fun textOf(file: FileReference, localFile: File): FileContent.Text {
    val bytes = readStart(localFile, MAX_TEXT_BYTES)
    val text = String(bytes, Charsets.UTF_8).removePrefix("\uFEFF")
    val isMarkdown = extensionOf(file) in MARKDOWN_EXTENSIONS
    val look = when {
        !isMarkdown -> TextLook.Plain
        text.length <= MAX_MARKDOWN_CHARS -> TextLook.Markdown
        else -> TextLook.LongMarkdown
    }
    val lines = if (look == TextLook.Markdown) emptyList() else displayLinesOf(text)
    return FileContent.Text(localFile, text, lines, localFile.length(), look)
}

fun displayLinesOf(text: String): List<String> =
    text.lines().flatMap { line -> withTabsExpanded(line).chunked(MAX_LINE_CHARS).ifEmpty { listOf("") } }

private fun withTabsExpanded(line: String): String {
    if ('\t' !in line) return line
    val expanded = StringBuilder()
    for (char in line) {
        if (char == '\t') repeat(TAB_WIDTH - expanded.length % TAB_WIDTH) { expanded.append(' ') } else expanded.append(char)
    }
    return expanded.toString()
}

private fun readStart(file: File, maxBytes: Int): ByteArray = file.inputStream().use { input ->
    val buffer = ByteArray(minOf(file.length(), maxBytes.toLong()).toInt())
    var filledBytes = 0
    while (filledBytes < buffer.size) {
        val readBytes = input.read(buffer, filledBytes, buffer.size - filledBytes)
        if (readBytes < 0) break
        filledBytes += readBytes
    }
    buffer.copyOf(filledBytes)
}

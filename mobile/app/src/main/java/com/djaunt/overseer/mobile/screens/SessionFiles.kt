package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.FileKind
import com.djaunt.overseer.mobile.api.FileReference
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
import kotlinx.coroutines.withContext

const val MAX_TEXT_BYTES = 1024 * 1024
private val MARKDOWN_EXTENSIONS = setOf("md", "markdown")
private val PHONE_STORAGE_FAILURE = HostFailure.Refused(HostErrorCode.Unknown, "This phone couldn’t save the file. Free some space, then try again.")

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

sealed interface FileContent {
    data object Loading : FileContent

    data class Failed(val failure: HostFailure) : FileContent

    data class Image(val localFile: File) : FileContent

    /** With [isCut], [text] holds only the first [MAX_TEXT_BYTES] of the [sizeBytes]. */
    data class Text(val localFile: File, val text: String, val sizeBytes: Long, val isMarkdown: Boolean) : FileContent {
        val isCut: Boolean
            get() = sizeBytes > MAX_TEXT_BYTES
    }

    data class Other(val localFile: File, val sizeBytes: Long) : FileContent
}

val FileContent.downloadedCopy: File?
    get() = when (this) {
        is FileContent.Image -> localFile
        is FileContent.Text -> localFile
        is FileContent.Other -> localFile
        FileContent.Loading, is FileContent.Failed -> null
    }

data class FileViewerState(val file: FileReference? = null, val content: FileContent = FileContent.Loading)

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

    /** The file on this phone, downloaded when its copy is missing or old. Throws [HostException]. */
    suspend fun localCopy(file: FileReference): File
}

class SessionFilesViewModel(
    private val sessionId: String,
    private val api: HostApi,
    private val cache: FileCache,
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
                folderState.update { it.copy(isLoading = false, failure = error.failure) }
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
                FileContent.Failed(PHONE_STORAGE_FAILURE)
            }
            viewerState.value = FileViewerState(file, content)
        }
    }

    override fun retryFile() {
        viewerState.value.file?.let(::open)
    }

    override suspend fun localCopy(file: FileReference): File = try {
        cache.copyOf(sessionId, file.path, file.sizeBytes) { api.downloadFile(sessionId, file.path, it) }
    } catch (error: IOException) {
        throw HostException(PHONE_STORAGE_FAILURE, error)
    }

    private suspend fun contentOf(file: FileReference, localFile: File): FileContent = when (file.kind) {
        FileKind.Image -> FileContent.Image(localFile)
        FileKind.Text -> withContext(diskDispatcher) { textOf(file, localFile) }
        FileKind.Other -> FileContent.Other(localFile, withContext(diskDispatcher) { localFile.length() })
    }
}

private fun textOf(file: FileReference, localFile: File): FileContent.Text {
    val bytes = readStart(localFile, MAX_TEXT_BYTES)
    val text = String(bytes, Charsets.UTF_8).removePrefix("\uFEFF")
    val isMarkdown = file.name.substringAfterLast('.', "").lowercase() in MARKDOWN_EXTENSIONS
    return FileContent.Text(localFile, text, localFile.length(), isMarkdown)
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

package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.FileVersion
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

const val MAX_FILE_CACHE_BYTES = 100L * 1024 * 1024
private const val PART_SUFFIX = ".part"
private const val VERSIONS_SUFFIX = ".versions"
// The app a file was shared with can still be reading it long after the share sheet closes.
private const val SHARED_COPY_LIFETIME_MS = 24L * 60 * 60 * 1000
private const val UNKNOWN_TIME = "-"
private const val MAX_NAME_BYTES = 255
// Longer endings are more likely part of the name than a type, and would leave too little of the name.
private const val MAX_EXTENSION_CHARS = 16
private val COPY_NAME = Regex("[0-9a-f]{64}")
private val UNSAFE_NAME_CHARACTERS = Regex("""[\\/:*?"<>|\u0000-\u001f]""")

/**
 * Copies of the computer's files on this phone, the least recently used dropped first once they pass [maxBytes].
 * [sharedDir] holds the copies handed to other apps.
 */
class FileCache(
    private val dir: File,
    private val sharedDir: File,
    private val maxBytes: Long = MAX_FILE_CACHE_BYTES,
    private val now: () -> Long = System::currentTimeMillis,
    private val diskDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val locks = ConcurrentHashMap<String, Mutex>()
    private val changeLock = Mutex()

    @Volatile
    private var clearCount = 0

    /** Whether [copyOf] would answer without downloading. */
    suspend fun hasCopy(sessionId: String, path: String, wanted: FileVersion): Boolean = withContext(diskDispatcher) {
        val key = keyOf(sessionId, path)
        File(dir, key).isFile && knownVersionsOf(key).any { it.matches(wanted) }
    }

    /**
     * The copy, downloaded once when no version it is known to give matches [wanted], or always when that is null. [download] fills the file it gets and answers
     * when the computer's file last changed, if it says.
     */
    suspend fun copyOf(sessionId: String, path: String, wanted: FileVersion?, download: suspend (into: File) -> Long?): File {
        val key = keyOf(sessionId, path)
        val clearCountAtStart = clearCount
        return locks.getOrPut(key) { Mutex() }.withLock {
            withContext(diskDispatcher) {
                val copy = File(dir, key)
                val known = if (copy.isFile) knownVersionsOf(key) else emptyList()
                if (wanted == null || known.none { it.matches(wanted) }) {
                    try {
                        fetch(copy, known, wanted, clearCountAtStart, download)
                    } catch (error: Exception) {
                        throw if (clearCount != clearCountAtStart && isStorageFailure(error)) HostException(HostFailure.FileCleared, error) else error
                    }
                }
                copy.setLastModified(now())
                changeLock.withLock { trim(keep = copy) }
                copy
            }
        }
    }

    /** A copy under the file's own [name], so the app that gets it sees that name. */
    suspend fun shareableCopyOf(copy: File, name: String): File = withContext(diskDispatcher) {
        changeLock.withLock {
            if (!copy.isFile) throw HostException(HostFailure.FileCleared)
            dropOldSharedCopies()
            val folder = File(sharedDir, copy.name)
            File(folder, shareableNameOf(name)).also {
                copy.copyTo(it, overwrite = true)
                folder.setLastModified(now())
            }
        }
    }

    /** Removes what an earlier run left: unfinished downloads, and copies shared long enough ago that no app still reads them. */
    suspend fun sweep() = withContext(diskDispatcher) {
        dir.listFiles { file -> file.name.endsWith(PART_SUFFIX) }?.forEach { it.delete() }
        dropOldSharedCopies()
    }

    /** A download that still runs fails, so it can't bring its file back. */
    suspend fun clear() = withContext(diskDispatcher) {
        changeLock.withLock {
            clearCount += 1
            dir.deleteRecursively()
            sharedDir.deleteRecursively()
        }
    }

    private fun dropOldSharedCopies() {
        sharedDir.listFiles()?.filter { now() - it.lastModified() > SHARED_COPY_LIFETIME_MS }?.forEach { it.deleteRecursively() }
    }

    /** Saves the versions known to give the copy now, its real one first. An unchanged file keeps the copy and what it knew. */
    private suspend fun fetch(copy: File, known: List<FileVersion>, wanted: FileVersion?, clearCountAtStart: Int, download: suspend (into: File) -> Long?) {
        dir.mkdirs()
        val part = File.createTempFile(copy.name, PART_SUFFIX, dir)
        try {
            val modifiedAtMs = download(part)
            val fetched = FileVersion(part.length(), modifiedAtMs)
            changeLock.withLock {
                if (clearCount != clearCountAtStart) throw IOException("The cache was emptied during the download")
                val isUnchanged = fetched == known.firstOrNull() && (wanted != null || modifiedAtMs != null)
                if (!isUnchanged) {
                    copy.delete()
                    if (!part.renameTo(copy)) throw IOException("Couldn't keep the downloaded file")
                }
                writeVersions(copy.name, ((if (isUnchanged) known else listOf(fetched)) + listOfNotNull(wanted)).distinct())
            }
        } finally {
            part.delete()
        }
    }

    private fun knownVersionsOf(key: String): List<FileVersion> {
        val versions = File(dir, key + VERSIONS_SUFFIX)
        if (!versions.isFile) return emptyList()
        return versions.readLines().mapNotNull { line ->
            val (size, modified) = line.split(' ').takeIf { it.size == 2 } ?: return@mapNotNull null
            FileVersion(size.toLongOrNull() ?: return@mapNotNull null, modified.takeIf { it != UNKNOWN_TIME }?.toLongOrNull())
        }
    }

    private fun writeVersions(key: String, versions: List<FileVersion>) =
        File(dir, key + VERSIONS_SUFFIX).writeText(versions.joinToString("\n") { "${it.sizeBytes} ${it.modifiedAtMs ?: UNKNOWN_TIME}" })

    private fun trim(keep: File) {
        val copies = dir.listFiles { file -> file.isFile && COPY_NAME.matches(file.name) }.orEmpty().sortedBy { it.lastModified() }
        var totalBytes = copies.sumOf { it.length() }
        for (copy in copies) {
            if (totalBytes <= maxBytes) return
            if (copy != keep) {
                totalBytes -= copy.length()
                copy.delete()
                File(dir, copy.name + VERSIONS_SUFFIX).delete()
            }
        }
    }
}

private fun isStorageFailure(error: Exception) =
    error is IOException || (error as? HostException)?.failure == HostFailure.PhoneStorageFull

/** An unknown time matches any, because an older computer never says it: then only the size tells. */
private fun FileVersion.matches(wanted: FileVersion) =
    sizeBytes == wanted.sizeBytes && (modifiedAtMs == null || wanted.modifiedAtMs == null || modifiedAtMs == wanted.modifiedAtMs)

/** A name any phone folder takes: no separators, and at most [MAX_NAME_BYTES] UTF-8 bytes with the extension kept. */
internal fun shareableNameOf(name: String): String {
    val safeName = name.replace(UNSAFE_NAME_CHARACTERS, "_").ifBlank { "file" }
    if (safeName.toByteArray().size <= MAX_NAME_BYTES) return safeName
    val extension = safeName.substringAfterLast('.', "").takeIf { it.isNotEmpty() && it.length <= MAX_EXTENSION_CHARS }?.let { ".$it" }.orEmpty()
    val stem = safeName.removeSuffix(extension)
    val stemBytes = MAX_NAME_BYTES - extension.toByteArray().size
    val cutStem = StringBuilder()
    var usedBytes = 0
    var index = 0
    while (index < stem.length) {
        val codePointChars = Character.charCount(stem.codePointAt(index))
        val character = stem.substring(index, index + codePointChars)
        usedBytes += character.toByteArray().size
        if (usedBytes > stemBytes) break
        cutStem.append(character)
        index += codePointChars
    }
    return cutStem.toString() + extension
}

private fun keyOf(sessionId: String, path: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest("$sessionId\n$path".toByteArray())
    return digest.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
}

package com.djaunt.overseer.mobile.connection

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

/** Copies of the computer's files on this phone, the least recently used dropped first once they pass [maxBytes]. */
class FileCache(
    private val dir: File,
    private val maxBytes: Long = MAX_FILE_CACHE_BYTES,
    private val now: () -> Long = System::currentTimeMillis,
    private val diskDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val locks = ConcurrentHashMap<String, Mutex>()
    private val trimLock = Mutex()

    /** A copy with a [sizeBytes] other than the computer's is fetched again. [download] fills the file it gets. */
    suspend fun copyOf(sessionId: String, path: String, sizeBytes: Long?, download: suspend (into: File) -> Unit): File {
        val key = keyOf(sessionId, path)
        return locks.getOrPut(key) { Mutex() }.withLock {
            withContext(diskDispatcher) {
                val copy = File(dir, key)
                val isCurrent = copy.isFile && (sizeBytes == null || copy.length() == sizeBytes)
                if (!isCurrent) fetch(copy, download)
                copy.setLastModified(now())
                trimLock.withLock { trim(keep = copy) }
                copy
            }
        }
    }

    private suspend fun fetch(copy: File, download: suspend (into: File) -> Unit) {
        dir.mkdirs()
        val part = File(dir, copy.name + PART_SUFFIX)
        try {
            download(part)
            copy.delete()
            if (!part.renameTo(copy)) throw IOException("Couldn't keep the downloaded file")
        } finally {
            part.delete()
        }
    }

    private fun trim(keep: File) {
        val copies = dir.listFiles { file -> file.isFile && !file.name.endsWith(PART_SUFFIX) }.orEmpty().sortedBy { it.lastModified() }
        var totalBytes = copies.sumOf { it.length() }
        for (copy in copies) {
            if (totalBytes <= maxBytes) return
            if (copy != keep) {
                totalBytes -= copy.length()
                copy.delete()
            }
        }
    }
}

private fun keyOf(sessionId: String, path: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest("$sessionId\n$path".toByteArray())
    return digest.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
}

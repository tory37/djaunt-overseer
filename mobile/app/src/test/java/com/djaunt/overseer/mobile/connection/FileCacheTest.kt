package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import java.io.File
import java.io.RandomAccessFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val MB = 1024L * 1024

class FileCacheTest {
    @get:Rule
    val folder = TemporaryFolder()

    private var clockMs = 1_000_000L
    private val downloads = mutableListOf<String>()

    private fun cache(maxBytes: Long = MAX_FILE_CACHE_BYTES) =
        FileCache(folder.root.resolve("files"), maxBytes, now = { clockMs }, diskDispatcher = Dispatchers.Unconfined)

    private fun FileCache.get(path: String, sizeBytes: Long?, content: (File) -> Unit = { it.writeText(path) }) = runBlocking {
        clockMs += 1_000
        copyOf("session", path, sizeBytes) {
            downloads += path
            content(it)
        }
    }

    private fun sized(bytes: Long): (File) -> Unit = { RandomAccessFile(it, "rw").use { file -> file.setLength(bytes) } }

    @Test
    fun aCopyOfTheSameSizeIsReused() {
        val cache = cache()
        val first = cache.get("C:\\app\\a.txt", sizeBytes = 12)
        val again = cache.get("C:\\app\\a.txt", sizeBytes = 12)
        assertEquals(first, again)
        assertEquals("C:\\app\\a.txt", again.readText())
        assertEquals(listOf("C:\\app\\a.txt"), downloads)
    }

    @Test
    fun aNewSizeInTheChatDownloadsAgain() {
        val cache = cache()
        cache.get("C:\\app\\a.txt", sizeBytes = 12)
        val changed = cache.get("C:\\app\\a.txt", sizeBytes = 20) { it.writeText("twenty characters!!!") }
        assertEquals(2, downloads.size)
        assertEquals("twenty characters!!!", changed.readText())
        cache.get("C:\\app\\a.txt", sizeBytes = 20)
        assertEquals(2, downloads.size)
    }

    @Test
    fun theSameNameInAnotherSessionOrFolderIsAnotherCopy() = runBlocking<Unit> {
        val cache = cache()
        val one = cache.get("C:\\app\\a.txt", sizeBytes = 12)
        val other = cache.get("C:\\other\\a.txt", sizeBytes = 14)
        val otherSession = cache.copyOf("session 2", "C:\\app\\a.txt", 12) { it.writeText("second sessn") }
        assertEquals(3, setOf(one, other, otherSession).size)
    }

    @Test
    fun aFailedDownloadLeavesNothingBehind() {
        val cache = cache()
        val failure = runCatching { cache.get("C:\\app\\a.txt", 12) { it.writeText("half"); throw HostException(HostFailure.Unreachable) } }
        assertTrue(failure.exceptionOrNull() is HostException)
        assertEquals(emptyList<String>(), folder.root.resolve("files").list().orEmpty().toList())
    }

    @Test
    fun theOldestCopiesGoOnceTheCacheIsOver100Mb() {
        val cache = cache()
        val first = cache.get("C:\\app\\first.bin", 40 * MB, sized(40 * MB))
        val second = cache.get("C:\\app\\second.bin", 40 * MB, sized(40 * MB))
        cache.get("C:\\app\\first.bin", 40 * MB, sized(40 * MB))
        val third = cache.get("C:\\app\\third.bin", 40 * MB, sized(40 * MB))
        assertTrue(first.isFile && third.isFile)
        assertFalse(second.exists())
        assertEquals(3, downloads.size)
    }

    @Test
    fun aFileOverTheLimitStillOpensAlone() {
        val cache = cache(maxBytes = 10)
        val small = cache.get("C:\\app\\small.txt", 5) { it.writeText("small") }
        val large = cache.get("C:\\app\\large.txt", 20) { it.writeText("x".repeat(20)) }
        assertTrue(large.isFile)
        assertFalse(small.exists())
    }
}

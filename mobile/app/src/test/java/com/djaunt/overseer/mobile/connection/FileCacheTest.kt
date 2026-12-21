package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.FileVersion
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
        FileCache(folder.root.resolve("files"), folder.root.resolve("shared"), maxBytes, now = { clockMs }, diskDispatcher = Dispatchers.Unconfined)

    /** [modifiedAtMs] is what the message says; [changedAtMs] is what the computer answers with the file. */
    private fun FileCache.get(
        path: String,
        sizeBytes: Long,
        modifiedAtMs: Long? = null,
        changedAtMs: Long? = modifiedAtMs,
        content: (File) -> Unit = { it.writeText(path) },
    ) = runBlocking {
        clockMs += 1_000
        copyOf("session", path, FileVersion(sizeBytes, modifiedAtMs)) {
            downloads += path
            content(it)
            changedAtMs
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
        val otherSession = cache.copyOf("session 2", "C:\\app\\a.txt", FileVersion(12, null)) { it.writeText("second sessn"); null }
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
    fun aFileChangedAfterItsMessageDownloadsOnceNotOnEveryShow() {
        val cache = cache()
        repeat(3) { cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 1_000, changedAtMs = 2_000) }
        assertEquals(1, downloads.size)
    }

    @Test
    fun twoMessagesWithOtherVersionsDontEvictEachOther() {
        val cache = cache()
        cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 1_000, changedAtMs = 3_000)
        cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 2_000, changedAtMs = 3_000)
        repeat(2) {
            cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 1_000)
            cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 2_000)
        }
        assertEquals(2, downloads.size)
    }

    @Test
    fun anEditOfTheSameSizeDownloadsAgain() {
        val cache = cache()
        cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 1_000)
        val edited = cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 2_000) { it.writeText("edited a.txt") }
        assertEquals(2, downloads.size)
        assertEquals("edited a.txt", edited.readText())
        cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 1_000)
        assertEquals("The old version is gone from the computer, so asking for it fetches again", 3, downloads.size)
    }

    @Test
    fun aComputerThatDoesntSayWhenGoesBySizeAlone() {
        val cache = cache()
        cache.get("C:\\app\\a.txt", sizeBytes = 12)
        cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 5_000, changedAtMs = null)
        cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 6_000, changedAtMs = null)
        assertEquals(1, downloads.size)
    }

    @Test
    fun hasCopyKnowsWhatWouldNotDownload() = runBlocking {
        val cache = cache()
        assertFalse(cache.hasCopy("session", "C:\\app\\a.txt", FileVersion(12, 1_000)))
        cache.get("C:\\app\\a.txt", sizeBytes = 12, modifiedAtMs = 1_000)
        assertTrue(cache.hasCopy("session", "C:\\app\\a.txt", FileVersion(12, 1_000)))
        assertFalse(cache.hasCopy("session", "C:\\app\\a.txt", FileVersion(12, 2_000)))
    }

    @Test
    fun unfinishedDownloadsAndDaysOldSharedCopiesAreSweptAndClearEmptiesAll() = runBlocking {
        val cache = cache()
        val copy = cache.get("C:\\app\\a.txt", sizeBytes = 12)
        val other = cache.get("C:\\app\\b.txt", sizeBytes = 12)
        val left = folder.root.resolve("files/${copy.name}12345.part").apply { writeText("half") }
        val shared = cache.shareableCopyOf(copy, "a.txt")
        assertEquals("C:\\app\\a.txt", shared.readText())
        cache.sweep()
        clockMs += 60_000
        val sharedNext = cache.shareableCopyOf(other, "b.txt")
        assertFalse(left.exists())
        assertTrue("Another app may still read a copy shared today", shared.isFile)
        clockMs += 25L * 60 * 60 * 1000
        cache.sweep()
        assertFalse(shared.exists() || sharedNext.exists())
        assertTrue(copy.isFile)
        cache.clear()
        assertFalse(copy.exists())
    }

    @Test
    fun aDownloadThatRunsDuringAClearLeavesNothing() = runBlocking {
        val cache = cache()
        val result = runCatching {
            cache.copyOf("session", "C:\\app\\a.txt", FileVersion(5, 1_000)) { part ->
                cache.clear()
                part.parentFile!!.mkdirs()
                part.writeText("a.txt")
                1_000
            }
        }
        assertEquals(HostFailure.FileCleared, (result.exceptionOrNull() as HostException).failure)
        assertEquals(emptyList<String>(), folder.root.resolve("files").list().orEmpty().toList())
    }

    @Test
    fun aLongNameIsCutTo255BytesAndKeepsItsExtension() {
        val long = "é".repeat(200) + ".png"
        val cut = shareableNameOf(long)
        assertTrue(cut.toByteArray().size <= 255)
        assertTrue(cut.endsWith("é.png"))
        assertEquals("a_b.txt", shareableNameOf("a/b.txt"))
        assertEquals("x".repeat(255), shareableNameOf("x".repeat(300)))
        assertEquals("😀".repeat(63), shareableNameOf("😀".repeat(100)))
    }

    @Test
    fun theOldestCopiesGoOnceTheCacheIsOver100Mb() {
        val cache = cache()
        val first = cache.get("C:\\app\\first.bin", 40 * MB, content = sized(40 * MB))
        val second = cache.get("C:\\app\\second.bin", 40 * MB, content = sized(40 * MB))
        cache.get("C:\\app\\first.bin", 40 * MB, content = sized(40 * MB))
        val third = cache.get("C:\\app\\third.bin", 40 * MB, content = sized(40 * MB))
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

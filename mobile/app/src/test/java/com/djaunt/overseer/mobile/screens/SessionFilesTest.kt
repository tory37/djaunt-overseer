package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.FakeHostApi
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.FileKind
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.connection.FileCache
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.sample.SampleData
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Semaphore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SessionFilesTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private val api = FakeHostApi()
    private val root = SampleData.folderListing
    private val src = root.copy(dir = "${root.folder}\\src", parent = root.folder, entries = SampleData.folderListingNested.entries)

    private var isUnmetered = true

    private fun files(thumbnailDownloads: Semaphore = Semaphore(THUMBNAIL_DOWNLOADS_AT_ONCE)) = SessionFilesViewModel(
        "session", api, FileCache(folder.root.resolve("files"), folder.root.resolve("shared"), diskDispatcher = Dispatchers.Unconfined),
        isUnmetered = { isUnmetered }, thumbnailDownloads, diskDispatcher = Dispatchers.Unconfined,
    )

    @Test
    fun theBrowserStartsInTheSessionFolderEntersAndGoesUp() {
        api.addListing(null, Result.success(root))
        api.addListing(src.dir, Result.success(src))
        api.addListing(root.folder, Result.success(root))
        val files = files()
        files.reloadFolder()
        assertEquals(root, files.folder.value.listing)
        files.filter("READ")
        assertEquals(listOf("README.md"), files.folder.value.shownEntries.map { it.name })
        files.showFolder(src.dir)
        assertEquals(src, files.folder.value.listing)
        assertEquals("", files.folder.value.filter)
        assertTrue(files.goUp())
        assertEquals(root, files.folder.value.listing)
        assertFalse(files.goUp())
        assertEquals(listOf(null, src.dir, root.folder), api.listedDirs)
    }

    @Test
    fun aFolderThatFailsKeepsWhatWasShownAndUpReturnsToIt() {
        api.addListing(null, Result.success(root))
        api.addListing(src.dir, refused(HostErrorCode.NotFound))
        api.addListing(root.folder, Result.success(root))
        val files = files()
        files.reloadFolder()
        files.showFolder(src.dir)
        assertEquals(HostFailure.Refused(HostErrorCode.NotFound, "The host said no"), files.folder.value.failure)
        assertTrue(files.goUp())
        assertEquals(root, files.folder.value.listing)
        assertEquals(null, files.folder.value.failure)
    }

    @Test
    fun textOver1MbIsCutAndMarkdownIsKnownByItsName() {
        val long = FileReference("C:\\app\\big.log", "big.log", FileKind.Text, MAX_TEXT_BYTES + 10L)
        val notes = FileReference("C:\\app\\notes.MD", "notes.MD", FileKind.Text, 5)
        api.files[long.path] = Result.success(ByteArray(MAX_TEXT_BYTES + 10) { 'a'.code.toByte() })
        api.files[notes.path] = Result.success("# Hi\n".toByteArray())
        val files = files()
        files.open(long)
        val cut = files.viewer.value.content as FileContent.Text
        assertTrue(cut.isCut)
        assertEquals(MAX_TEXT_BYTES, cut.text.length)
        files.open(notes)
        val markdown = files.viewer.value.content as FileContent.Text
        assertTrue(markdown.look == TextLook.Markdown && !markdown.isCut)
        assertEquals("# Hi\n", markdown.text)
    }

    @Test
    fun anHtmlFileIsAPageWithItsCode() {
        val page = FileReference("C:\\app\\plan.HTML", "plan.HTML", FileKind.Text, 11)
        api.files[page.path] = Result.success("<h1>Hi</h1>".toByteArray())
        val files = files()
        files.open(page)
        val content = files.viewer.value.content as FileContent.Page
        assertEquals("<h1>Hi</h1>", content.code.text)
        assertEquals(content.localFile, content.downloadedCopy)
    }

    @Test
    fun trustInAPageEndsWhenAnyFileOpens() {
        val pages = listOf("a.html", "b.html").map { FileReference("C:\\app\\$it", it, FileKind.Text, 2) }
        pages.forEach { api.files[it.path] = Result.success("hi".toByteArray()) }
        val files = files()
        for (next in listOf(pages[1], pages[0])) {
            files.open(pages[0])
            assertFalse(files.viewer.value.isPageTrusted)
            files.trustPage()
            assertTrue(files.viewer.value.isPageTrusted)
            files.open(next)
            assertTrue(files.viewer.value.content is FileContent.Page)
            assertFalse(files.viewer.value.isPageTrusted)
        }
    }

    @Test
    fun aFileThatOnlyAPageNamesIsReadAgainEachTime() = runBlocking {
        val path = "C:\\app\\style.css"
        val linked = FileReference(path, "style.css", FileKind.Text, UNKNOWN_SIZE)
        val files = files()
        for (css in listOf("a{}", "b{}")) {
            api.files[path] = Result.success(css.toByteArray())
            assertEquals(css, files.newestCopy(path).readText())
        }
        for (css in listOf("c{}", "d{}")) {
            api.files[path] = Result.success(css.toByteArray())
            assertEquals(css, files.localCopy(linked).readText())
        }
    }

    @Test
    fun longMarkdownShowsAsPlainTextWithItsLinesReady() {
        val long = FileReference("C:\\app\\long.md", "long.md", FileKind.Text, MAX_MARKDOWN_CHARS + 2L)
        api.files[long.path] = Result.success(("#".repeat(MAX_MARKDOWN_CHARS) + "\nx").toByteArray())
        val files = files()
        files.open(long)
        val text = files.viewer.value.content as FileContent.Text
        assertEquals(TextLook.LongMarkdown, text.look)
        assertEquals(MAX_MARKDOWN_CHARS / 1000 + 1, text.lines.size)
    }

    @Test
    fun filesClearedWhileOneLoadsOrIsSharedAreNotCalledAFullPhone() = runBlocking {
        val file = SampleData.fileMarkdown
        val cache = FileCache(folder.root.resolve("files"), folder.root.resolve("shared"), diskDispatcher = Dispatchers.Unconfined)
        val storageFailures = listOf(HostException(HostFailure.PhoneStorageFull), IOException())
        for (failure in storageFailures) {
            val clearing = object : HostApi by api {
                override suspend fun downloadFile(sessionId: String, path: String, into: File): Long? {
                    cache.clear()
                    throw failure
                }
            }
            val files = SessionFilesViewModel("session", clearing, cache, { true }, Semaphore(1), diskDispatcher = Dispatchers.Unconfined)
            files.open(file)
            assertEquals(FileContent.Failed(HostFailure.FileCleared), files.viewer.value.content)
        }
        val shared = runCatching { files().shareableCopy(folder.root.resolve("files/gone"), "a.md") }
        assertEquals(HostFailure.FileCleared, (shared.exceptionOrNull() as HostException).failure)
    }

    @Test
    fun aThumbnailLoadsOnlyWhenCheap() = runBlocking {
        val small = SampleData.fileImage
        val large = small.copy(path = "C:\\app\\large.png", sizeBytes = MAX_THUMBNAIL_BYTES + 1)
        api.files[small.path] = Result.success(ByteArray(small.sizeBytes.toInt()))
        api.files[large.path] = Result.success(ByteArray(1))
        val files = files()
        isUnmetered = false
        assertNull(files.thumbnailCopy(small))
        assertNull(files.thumbnailCopy(large))
        assertEquals(emptyList<String>(), api.downloads)
        files.localCopy(small)
        assertNotNull("A cached copy shows on any network", files.thumbnailCopy(small))
        isUnmetered = true
        assertNull(files.thumbnailCopy(large))
        assertNull(files.thumbnailCopy(SampleData.fileMarkdown))
        assertEquals(listOf(small.path), api.downloads)
    }

    @Test
    fun aThumbnailWaitingInLineStopsWhenThePhoneLeavesWiFi() = runBlocking {
        val image = SampleData.fileImage
        api.files[image.path] = Result.success(ByteArray(image.sizeBytes.toInt()))
        val thumbnailDownloads = Semaphore(1).apply { acquire() }
        val files = files(thumbnailDownloads)
        val thumbnail = async(Dispatchers.Unconfined) { files.thumbnailCopy(image) }
        isUnmetered = false
        thumbnailDownloads.release()
        assertNull(thumbnail.await())
        assertEquals(emptyList<String>(), api.downloads)
    }

    @Test
    fun wideCharactersCountApartSoTheTextPaneFitsThem() {
        assertEquals(setOf(LineWidth(2, 0), LineWidth(1, 3)), lineWidthsOf(listOf("ab", "a国한😀", "cd")))
    }

    @Test
    fun aComputerWithoutFilesSaysItIsTooOldButAMissingFolderDoesNot() {
        api.addListing(null, Result.failure(HostException(HostFailure.Refused(HostErrorCode.NotFound, "There is no such request"))))
        val files = files()
        files.reloadFolder()
        assertEquals(HostFailure.HostTooOld, files.folder.value.failure)
        api.addListing(null, Result.failure(HostException(HostFailure.Refused(HostErrorCode.NotFound, "The session has no folder"))))
        files.reloadFolder()
        assertEquals(HostFailure.Refused(HostErrorCode.NotFound, "The session has no folder"), files.folder.value.failure)
    }

    @Test
    fun aPhoneThatCantSaveSaysSo() {
        val image = SampleData.fileImage
        api.files[image.path] = Result.failure(HostException(HostFailure.PhoneStorageFull))
        val files = files()
        files.open(image)
        assertEquals(FileContent.Failed(HostFailure.PhoneStorageFull), files.viewer.value.content)
        assertEquals(listOf(image.path), api.downloads)
    }

    @Test
    fun aFileThatCantBeFetchedCanBeTriedAgain() {
        val image = SampleData.fileImage
        val files = files()
        files.open(image)
        assertEquals(FileContent.Failed(HostFailure.Unreachable), files.viewer.value.content)
        api.files[image.path] = Result.success(ByteArray(image.sizeBytes.toInt()))
        files.retryFile()
        assertTrue(files.viewer.value.content is FileContent.Image)
        files.open(image)
        assertEquals(listOf(image.path, image.path), api.downloads)
    }
}

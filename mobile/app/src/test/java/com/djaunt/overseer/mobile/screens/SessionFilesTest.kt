package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.FakeHostApi
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.api.FileKind
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.connection.FileCache
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.sample.SampleData
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    private fun files() = SessionFilesViewModel(
        "session", api, FileCache(folder.root, diskDispatcher = Dispatchers.Unconfined), diskDispatcher = Dispatchers.Unconfined,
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
        assertTrue(markdown.isMarkdown && !markdown.isCut)
        assertEquals("# Hi\n", markdown.text)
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

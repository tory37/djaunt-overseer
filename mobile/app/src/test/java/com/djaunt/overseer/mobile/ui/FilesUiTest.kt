package com.djaunt.overseer.mobile.ui

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.media.ExifInterface
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.FolderListing
import com.djaunt.overseer.mobile.sample.SampleChat
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.sample.SampleSessionFiles
import com.djaunt.overseer.mobile.screens.FileContent
import com.djaunt.overseer.mobile.screens.FileViewerState
import com.djaunt.overseer.mobile.screens.FolderState
import com.djaunt.overseer.mobile.screens.TextLook
import com.djaunt.overseer.mobile.screens.displayLinesOf
import com.djaunt.overseer.mobile.theme.OverseerTheme
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FilesUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @get:Rule
    val folder = TemporaryFolder()

    private fun png(name: String, width: Int = 640, height: Int = 480): File = folder.newFile(name).apply {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(40, 120, 200)) }
        outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun showViewer(viewer: FileViewerState, back: () -> Unit = {}) {
        val files = SampleSessionFiles(initialViewer = viewer)
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) { FileViewer(files, back, {}, {}) }
        }
    }

    private fun showBrowser(files: SampleSessionFiles, opened: MutableList<FileReference> = mutableListOf(), back: () -> Unit = {}) {
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) { FileBrowser(files, back, { opened += it }, {}, {}) }
        }
    }

    @Test
    fun chipsNameTheirFilesAndOpenTheViewer() {
        val chat = SampleChat(SampleData.chatWithFiles)
        val image = SampleData.fileImage
        val opened = mutableListOf<FileReference>()
        val files = SampleSessionFiles(contents = mapOf(image.path to FileContent.Image(png("thumb.png"))))
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                CompositionLocalProvider(LocalFileChips provides FileChipActions({ opened += it }, files::thumbnailCopy)) {
                    Column { ChatHistory(chat.state.collectAsStateWithLifecycle().value, chat, {}, Modifier.fillMaxWidth()) }
                }
            }
        }
        listOf(image, SampleData.fileMarkdown, SampleData.fileOther, SampleData.fileLog).forEach {
            compose.onNodeWithTag("history").performScrollToNode(hasText(it.name))
            compose.onNode(hasText(it.name) and hasClickAction()).assertIsDisplayed()
        }
        compose.onNodeWithTag("history").performScrollToNode(hasText(image.name))
        compose.onNode(hasText(image.name) and hasClickAction()).performClick()
        assertEquals(listOf(image), opened)
    }

    @Test
    fun theViewerShowsAnImage() {
        showViewer(FileViewerState(SampleData.fileImage, FileContent.Image(png("flow.png"))))
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("file-image").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription(SampleData.fileImage.name).assertIsDisplayed()
        compose.onNodeWithContentDescription("Share").assertIsDisplayed()
    }

    @Test
    fun theViewerShowsMarkdownAsMarkdown() {
        showViewer(SampleData.viewerMarkdown)
        compose.onNodeWithText("Refund retry policy").assertIsDisplayed()
        compose.onNodeWithText("# Refund", substring = true).assertDoesNotExist()
    }

    @Test
    fun theViewerShowsTextAndSaysWhenItIsCut() {
        showViewer(SampleData.viewerLog)
        compose.onNodeWithText("Showing the first 1 MB", substring = true).assertIsDisplayed()
        compose.onNodeWithText("[refunds] attempt 1 ", substring = true).assertIsDisplayed()
        compose.onNodeWithText("80 lines").assertIsDisplayed()
    }

    @Test
    fun textUnder1MbHasNoNote() {
        val short = SampleData.viewerLog.copy(content = (SampleData.viewerLog.content as FileContent.Text).copy(sizeBytes = 2_000))
        showViewer(short)
        compose.onNodeWithText("Showing the first", substring = true).assertDoesNotExist()
    }

    @Test
    fun longMarkdownSaysWhyItIsPlainText() {
        val text = SampleData.viewerLog.content as FileContent.Text
        showViewer(SampleData.viewerMarkdown.copy(content = text.copy(sizeBytes = 2_000, look = TextLook.LongMarkdown)))
        compose.onNodeWithText("so it shows as plain text", substring = true).assertIsDisplayed()
        compose.onNodeWithTag("file-text").assertIsDisplayed()
    }

    @Test
    fun aShareThePhoneCantSaveSaysSoInsteadOfCrashing() {
        val viewer = FileViewerState(SampleData.fileImage, FileContent.Image(png("flow.png")))
        val files = SampleSessionFiles(initialViewer = viewer).apply { isStorageFull = true }
        compose.setContent {
            PhoneTheme(OverseerTheme.Comic) { FileViewer(files, {}, {}, {}) }
        }
        compose.onNodeWithContentDescription("Share").performClick()
        compose.onNodeWithText("This phone couldn’t save the file", substring = true).assertIsDisplayed()
    }

    @Test
    fun aTallScreenshotDecodesAtFullSizeInTiles() = runBlocking {
        val rows = List(6) { Rect(0, it * TILE_SIDE, 1080, minOf((it + 1) * TILE_SIDE, 12_000)) }
        assertEquals(ImagePlan(1, rows), imagePlanOf(1080, 12_000))
        val wide = imagePlanOf(30_000, 1080)
        assertEquals(2 to 8, wide.sampleSize to wide.tiles.size)
        val tall = decodeTiles(png("tall.png", 1080, 5000))!!
        assertEquals(listOf(1080 to 2048, 1080 to 2048, 1080 to 904), tall.tiles.map { it.bitmap.width to it.bitmap.height })
        val small = decodeTiles(png("small.png"))!!
        assertEquals(Color.rgb(40, 120, 200), small.tiles.single().bitmap.asAndroidBitmap().getPixel(320, 240))
    }

    @Test
    fun aPhotoTurnedByItsExifShowsUprightInTheChipAndTheViewer() = runBlocking {
        fun turnedJpeg(name: String, width: Int, height: Int) = folder.newFile(name).apply {
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(40, 120, 200)) }
            outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
            ExifInterface(path).apply { setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString()) }.saveAttributes()
        }
        val photo = turnedJpeg("photo.jpg", 640, 480)
        assertEquals(480 to 640, decodeSampled(photo, 1000)!!.let { it.width to it.height })
        val whole = decodeTiles(photo)!!
        assertEquals(480 to 640, whole.width to whole.height)
        assertEquals(480 to 640, whole.tiles.single().bitmap.let { it.width to it.height })
        val wide = decodeTiles(turnedJpeg("wide.jpg", 5000, 1080))!!
        assertEquals(1080 to 5000, wide.width to wide.height)
        assertEquals(Rect(0, 0, 1080, 2048), wide.tiles.first().area)
        assertEquals(listOf(1080 to 2048, 1080 to 2048, 1080 to 904), wide.tiles.map { it.bitmap.width to it.bitmap.height })
    }

    @Test
    fun aFailureOffersRetryAndOtherFilesOfferShare() {
        showViewer(SampleData.viewerUnreachable)
        compose.onNodeWithText("PC unreachable", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Retry").assertIsDisplayed()
        compose.onNodeWithContentDescription("Share").assertDoesNotExist()
    }

    @Test
    fun anotherKindOfFileShowsItsNameSizeDownloadAndShare() {
        showViewer(SampleData.viewerOther)
        compose.onAllNodesWithTag("file-text").fetchSemanticsNodes().let { assertEquals(0, it.size) }
        compose.onNodeWithText("8.9 MB", substring = true).assertIsDisplayed()
        compose.onNode(hasText("Share") and hasClickAction()).assertIsDisplayed()
        compose.onNode(hasText("Download") and hasClickAction()).assertIsDisplayed()
        compose.onNodeWithText("Open in player").assertDoesNotExist()
    }

    @Test
    fun audioOffersAPlayerAndDownloadsTheOriginalBytesWithTheOriginalName() {
        val source = folder.newFile("cached").apply { writeBytes(byteArrayOf(0, 1, -1, 42)) }
        val destination = folder.newFile("saved.mp3")
        val audio = SampleData.fileOther.copy(name = "Take 2.MP3", sizeBytes = source.length())
        showViewer(FileViewerState(audio, FileContent.Other(source, source.length())))
        compose.onNode(hasText("Open in player") and hasClickAction()).assertIsDisplayed()
        compose.onNodeWithText("Download").performClick()
        compose.runOnIdle {
            val activity = shadowOf(compose.activity)
            val request = activity.nextStartedActivityForResult.intent
            assertEquals(Intent.ACTION_CREATE_DOCUMENT, request.action)
            assertEquals(audio.name, request.getStringExtra(Intent.EXTRA_TITLE))
            assertEquals("audio/mpeg", request.type)
            activity.receiveResult(request, Activity.RESULT_OK, Intent().setData(Uri.fromFile(destination)))
        }
        compose.waitUntil(5_000) { destination.length() == source.length() }
        assertArrayEquals(source.readBytes(), destination.readBytes())
    }

    @Test
    fun theBrowserListsEntersGoesUpAndLeaves() {
        val files = SampleSessionFiles()

        var exits = 0
        showBrowser(files, back = { exits++ })
        compose.onNodeWithText("payments-api").assertIsDisplayed()
        compose.onNodeWithText("README.md").assertIsDisplayed()
        compose.onNodeWithText("src").performClick()
        compose.onNodeWithText("refundRetry.ts").assertIsDisplayed()
        compose.onNodeWithText("payments-api\\src").assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText("README.md").assertIsDisplayed()
        assertEquals(0, exits)
        compose.onNodeWithContentDescription("Back").performClick()
        assertEquals(1, exits)
    }

    @Test
    fun theBrowserFiltersAndOpensAFile() {
        val files = SampleSessionFiles()
        val opened = mutableListOf<FileReference>()
        showBrowser(files, opened)
        compose.onNode(hasSetTextAction()).performTextInput("png")
        compose.onNodeWithText("README.md").assertDoesNotExist()
        compose.onNodeWithText("refund-flow.png").performClick()
        assertEquals(listOf(SampleData.folderListing.entries.single { it.name == "refund-flow.png" }.asReference()), opened)
        compose.onNode(hasSetTextAction()).performTextInput("zzz")
        compose.onNodeWithText("No matches").assertIsDisplayed()
    }

    @Test
    fun aCutFolderSaysSo() {
        showBrowser(SampleSessionFiles(SampleData.filesFolderCut))
        compose.onNodeWithTag("files").performScrollToNode(hasText("over 2,000", substring = true))
        compose.onNodeWithText("over 2,000", substring = true).assertIsDisplayed()
    }

    @Test
    fun aFolderThatFailsOffersRetry() {
        showBrowser(SampleSessionFiles(SampleData.filesFolderUnreachable))
        compose.onNodeWithText("Retry").assertIsDisplayed()
    }

    @Test
    fun textLinesKeepTabStopsAndLongLinesContinue() {
        assertEquals(listOf("a   b", "abcd    e", ""), displayLinesOf("a\tb\r\nabcd\te\n"))
        assertEquals(listOf(1000, 1000, 5), displayLinesOf("x".repeat(2005)).map { it.length })
        assertEquals("C:\\app\\src", folderOf("C:\\app\\src\\a.ts"))
    }

    @Test
    fun theFolderShownIsNamedFromTheSessionFolderDown() {
        val listing = FolderListing("C:\\Code\\app", "C:\\Code\\app\\src\\lib", "C:\\Code\\app\\src", emptyList(), isCut = false)
        assertEquals("app\\src\\lib", shownPathOf(listing))
        assertEquals("app", shownPathOf(listing.copy(dir = listing.folder)))
        assertEquals("me/src", shownPathOf(listing.copy(folder = "/home/me", dir = "/home/me/src")))
    }

    @Test
    fun anEmptyFolderSaysSo() {
        showBrowser(SampleSessionFiles(FolderState(FolderListing("C:\\app", "C:\\app", null, emptyList(), isCut = false))))
        compose.onNodeWithText("Empty folder").assertIsDisplayed()
    }
}

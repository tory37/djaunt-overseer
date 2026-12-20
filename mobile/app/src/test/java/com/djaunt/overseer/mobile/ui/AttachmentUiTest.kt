package com.djaunt.overseer.mobile.ui

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityOptionsCompat
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.connection.AttachmentStatus
import com.djaunt.overseer.mobile.connection.PickedFile
import com.djaunt.overseer.mobile.lock.AppLockState
import com.djaunt.overseer.mobile.lock.LockGate
import com.djaunt.overseer.mobile.lock.OwnerCheck
import com.djaunt.overseer.mobile.sample.*
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp-port-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AttachmentUiTest {
    @get:Rule val compose = createComposeRule()
    private val nav = PhoneNavigation()
    private val lock = SampleAppLock()
    private val chat = SampleChat()
    private val picker = PickerRegistry()
    private var windowHeight by mutableStateOf(915.dp)
    private val batches = mutableListOf<List<PickedFile>>()
    private val model = object : ChatScreenModel by chat {
        override fun attach(files: List<PickedFile>) { batches.add(files) }
    }

    private fun show(sample: ChatState, fontScale: Float = 1f) {
        nav.chat("1")
        chat.state.value = sample.copy(
            session = sample.session!!.copy(state = SessionState.Ready), hasOlder = false, items = emptyList(),
        )
        val models = Models(
            SamplePcList(), SampleSessionList(), SampleGroups(), SamplePairing(), lock,
            SampleUpdates(SampleData.update.copy(isOffered = false, available = null)), SampleNotifications(),
            chat = { id -> model.takeIf { id == "1" } },
            terminal = { null }, create = { null }, usage = { null },
        )
        compose.setContent {
            CompositionLocalProvider(
                LocalActivityResultRegistryOwner provides picker,
                LocalDensity provides Density(LocalDensity.current.density, fontScale),
            ) {
                PhoneTheme(OverseerTheme.Comic) {
                    Box(Modifier.height(windowHeight)) {
                        Phone(models, nav, {}, OwnerCheck { true }, layer = { _, _ -> })
                    }
                }
            }
        }
    }

    @Test fun uploadingBlocksSendEvenWithText() {
        show(SampleData.chatWithUploads)
        compose.onNode(hasSetTextAction()).performTextInput("Draft")
        compose.onNodeWithText("Send").assertIsNotEnabled()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(session = SampleData.chat.session) }
        compose.onNodeWithContentDescription("Waiting for uploads…").assertIsDisplayed()
        compose.onNodeWithText("Stop").assertDoesNotExist()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        compose.onNodeWithText("Draft").assertIsDisplayed()
    }

    @Test fun progressIsBoundedAndOnlyFailuresAreAnnounced() {
        val sample = SampleData.chatWithUploads
        val upload = sample.attachments[1].copy(sizeBytes = 1)
        val unknown = sample.attachments.last()
        show(sample.copy(attachments = listOf(upload, unknown)))
        val live = SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        compose.onNodeWithContentDescription("${upload.name}, Uploading · 100%", substring = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("${unknown.name}, Uploading", substring = true)
            .assert(!hasContentDescription("%", substring = true))
        compose.onNode(live).assertDoesNotExist()
        compose.runOnIdle { chat.state.value = chat.state.value.copy(attachments = SampleData.chatWithFailedUploads.attachments) }
        compose.onNode(live).assert(hasContentDescription("3 uploads failed"))
    }

    @Test @Config(qualifiers = "w800dp-h200dp-land-mdpi")
    fun shortWindowKeepsActionsAndScrollableTrayAtDoubleText() {
        show(SampleData.chatWithManyFiles, fontScale = 2f)
        compose.onNodeWithTag("attachments").performScrollToIndex(8)
        compose.onNodeWithContentDescription("Remove IMG_0009.jpg").assertIsDisplayed().performClick()
        compose.onNodeWithContentDescription("Attach files").assertHeightIsAtLeast(48.dp).assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextInput("Draft")
        compose.onNodeWithText("Send").assertHeightIsAtLeast(48.dp).assertIsEnabled()
        compose.runOnIdle { assertEquals(8, chat.state.value.attachments.size) }
    }

    @Test fun promptKeepsFocusWhenTheKeyboardShrinksTheChat() = keepsFocus(fontScale = 1f)

    @Test fun promptKeepsFocusWhenTheKeyboardShrinksTheChatAtDoubleText() = keepsFocus(fontScale = 2f)

    private fun keepsFocus(fontScale: Float) {
        show(SampleData.chatWithFile, fontScale)
        compose.onNode(hasSetTextAction()).performClick().assertIsFocused()
        for (height in listOf(560.dp, 480.dp, 340.dp, 915.dp)) {
            compose.runOnIdle { windowHeight = height }
            compose.onNode(hasSetTextAction()).assertIsFocused().assertWidthIsAtLeast(350.dp)
            val fieldBottom = compose.onNode(hasSetTextAction()).getUnclippedBoundsInRoot().bottom
            val tool = compose.onNodeWithContentDescription("Attach files").assertIsDisplayed()
            assertTrue(tool.getUnclippedBoundsInRoot().top >= fieldBottom)
        }
    }

    @Test fun filesAloneCanBeSent() {
        show(SampleData.chatWithFile)
        compose.onNodeWithText("Send").assertIsEnabled().performClick()
        compose.onNodeWithTag("attachments").assertDoesNotExist()
        compose.onNodeWithText("Send").assertIsNotEnabled()
    }

    @Test fun retryAndRemoveUseTheFileIdAndOversizeHasNoRetry() {
        val sample = SampleData.chatWithFailedUploads
        val oversized = sample.attachments[1].copy(id = "first")
        val retryable = sample.attachments[2].copy(id = "second")
        show(sample.copy(attachments = listOf(oversized, retryable)))
        compose.onNodeWithText("Send").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Retry ${oversized.name}").assertDoesNotExist()
        compose.onNodeWithContentDescription("Retry ${retryable.name}").performClick()
        val uploading = retryable.copy(status = AttachmentStatus.Uploading())
        compose.runOnIdle { assertEquals(listOf(oversized, uploading), chat.state.value.attachments) }
        compose.onNodeWithContentDescription("Remove ${oversized.name}").performClick()
        compose.runOnIdle { assertEquals(listOf(uploading), chat.state.value.attachments) }
    }

    @Test fun filesAreHiddenForAnAskOrUnavailableComposer() {
        val files = SampleData.chatWithFile
        show(files)
        compose.onNodeWithContentDescription("Attach files").performClick()
        compose.onNodeWithText("Photos").assertIsDisplayed()
        for (state in listOf(SampleData.chatWithPermission, SampleData.chatReadOnly, SampleData.chatSuspended)) {
            compose.runOnIdle { chat.state.value = state.copy(attachments = files.attachments) }
            compose.onNodeWithText("Photos").assertDoesNotExist()
            compose.onNodeWithContentDescription("Attach files").assertDoesNotExist()
            compose.onNodeWithTag("attachments").assertDoesNotExist()
        }
    }

    @Test fun runningTurnStillAllowsAttachments() {
        show(SampleData.chatWithFile)
        compose.runOnIdle {
            val state = chat.state.value
            chat.state.value = state.copy(session = state.session!!.copy(state = SessionState.Working))
        }
        compose.onNodeWithText("Stop").assertDoesNotExist()
        compose.onNodeWithText("Send").assertIsEnabled().performClick()
        compose.onNodeWithTag("attachments").assertDoesNotExist()
        compose.onNodeWithText("Stop").assertIsDisplayed()
        compose.onNodeWithContentDescription("Attach files").performClick()
        compose.onNodeWithText("Photos").assertIsDisplayed()
        compose.onNodeWithText("Files").assertIsDisplayed()
    }

    @Test fun cancellationLeavesFilesAndDraftAndTheNextPickSurvivesLock() {
        show(SampleData.chatWithFile)
        compose.onNode(hasSetTextAction()).performTextInput("Draft")
        compose.onNodeWithContentDescription("Attach files").performClick()
        compose.onNodeWithText("Photos").performClick()
        compose.runOnIdle {
            assertTrue(picker.contract is ActivityResultContracts.PickMultipleVisualMedia)
            assertEquals(ActivityResultContracts.PickVisualMedia.ImageAndVideo, (picker.input as PickVisualMediaRequest).mediaType)
            picker.dispatchResult(picker.code, Activity.RESULT_CANCELED, null)
        }
        compose.onNodeWithText("Draft").assertIsDisplayed()
        compose.runOnIdle {
            assertTrue(batches.isEmpty())
            assertEquals(SampleData.chatWithFile.attachments, chat.state.value.attachments)
        }
        compose.onNodeWithContentDescription("Attach files").performClick()
        compose.onNodeWithText("Files").performClick()
        compose.runOnIdle {
            assertTrue(picker.contract is ActivityResultContracts.OpenMultipleDocuments)
            assertEquals(listOf("*/*"), (picker.input as Array<*>).toList())
            lock.state.value = AppLockState(true, LockGate.Locked, true)
        }
        compose.onNodeWithTag("history").assertDoesNotExist()
        compose.runOnIdle {
            picker.dispatchResult(picker.code, Activity.RESULT_OK, Intent().setData(Uri.parse("content://sample/1")))
        }
        compose.onNodeWithText("Draft").assertDoesNotExist()
        compose.onNodeWithText("Unlock").performClick()
        compose.onNodeWithText("Draft").assertIsDisplayed()
        compose.waitUntil(5_000) { batches.isNotEmpty() }
        compose.runOnIdle { assertEquals(1, batches.single().size) }
    }

    private class PickerRegistry : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry get() = this
        var code = 0
        lateinit var contract: ActivityResultContract<*, *>
        var input: Any? = null

        override fun <I, O> onLaunch(
            requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?,
        ) {
            code = requestCode
            this.contract = contract
            this.input = input
        }
    }
}

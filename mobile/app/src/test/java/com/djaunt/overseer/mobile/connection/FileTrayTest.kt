package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.ConnectionFixture
import com.djaunt.overseer.mobile.MainDispatcherRule
import com.djaunt.overseer.mobile.TestFile
import com.djaunt.overseer.mobile.api.ChatPage
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.phoneSession
import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.screens.ChatViewModel
import com.djaunt.overseer.mobile.unanswered
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val SESSION = "s1"
private const val PATH = "C:\\uploads\\1\\a.json"

class FileTrayTest {
    @get:Rule
    val folder = TemporaryFolder()

    @get:Rule
    val main = MainDispatcherRule()

    private fun withChat(test: suspend TestScope.(ConnectionFixture, ChatViewModel) -> Unit) = runTest(main.dispatcher) {
        val pc = ConnectionFixture(this, folder.root)
        runCurrent()
        pc.api.addPage(null, ChatPage(emptyList(), before = null, after = "start"))
        pc.api.connections.last().open(listOf(phoneSession(SESSION)))
        val chat = ChatViewModel(pc.pcId!!, SESSION, pc.api, pc.connection, pc.outbox, pc.askDesk, pc.fileTray)
        runCurrent()
        test(pc, chat)
    }

    private fun statusesOf(chat: ChatViewModel) = chat.state.value.attachments.map { it.status }

    @Test
    fun aPromptWaitsForItsFilesAndThenNamesThem() = withChat { pc, chat ->
        pc.api.uploadAnswers += null
        chat.attach(listOf(TestFile("a.json", ByteArray(7))))
        runCurrent()
        assertEquals(listOf(AttachmentStatus.Uploading(7)), statusesOf(chat))
        assertFalse(chat.state.value.canSend("read it"))
        chat.sendPrompt("read it")
        runCurrent()
        assertTrue(pc.api.prompts.isEmpty())

        chat.removeAttachment(chat.state.value.attachments.single().id)
        pc.api.uploadAnswers += Result.success(PATH)
        chat.attach(listOf(TestFile("a.json")))
        runCurrent()
        chat.sendPrompt("read it")
        runCurrent()
        assertEquals("read it\n\nFile from my phone, saved on this computer:\n`$PATH`", pc.api.prompts.single().text)
        assertTrue(chat.state.value.attachments.isEmpty())
    }

    @Test
    fun filesAloneAreEnoughForAPrompt() = withChat { pc, chat ->
        assertFalse(chat.state.value.canSend(" "))
        pc.api.uploadAnswers += listOf(Result.success(PATH), Result.success("C:\\b.png"))
        chat.attach(listOf(TestFile("a.json"), TestFile("b.png")))
        runCurrent()
        chat.sendPrompt("")
        runCurrent()
        assertEquals("Files from my phone, saved on this computer:\n`$PATH`\n`C:\\b.png`", pc.api.prompts.single().text)
    }

    @Test
    fun aFailedFileHoldsThePromptUntilItIsTriedAgainOrRemoved() = withChat { pc, chat ->
        pc.api.uploadAnswers += listOf(unanswered(), Result.success(PATH))
        chat.attach(listOf(TestFile("a.json")))
        runCurrent()
        assertEquals(listOf(AttachmentStatus.Failed(HostFailure.Unreachable)), statusesOf(chat))
        assertFalse(chat.state.value.canSend("read it"))
        chat.retryAttachment(chat.state.value.attachments.single().id)
        runCurrent()
        assertEquals(listOf(AttachmentStatus.Ready(PATH)), statusesOf(chat))
        chat.removeAttachment(chat.state.value.attachments.single().id)
        runCurrent()
        assertTrue(chat.state.value.attachments.isEmpty())
    }

    @Test
    fun aComputerThatDoesNotKnowUploadsNeedsAnUpdate() = withChat { pc, chat ->
        pc.api.uploadAnswers += refused<String>(HostErrorCode.NotFound)
        chat.attach(listOf(TestFile("a.json")))
        runCurrent()
        assertEquals(listOf(AttachmentStatus.Failed(HostFailure.HostTooOld)), statusesOf(chat))
    }

    @Test
    fun filesStayWithTheirSession() = withChat { pc, chat ->
        pc.api.uploadAnswers += Result.success(PATH)
        pc.fileTray.add(pc.pcId!!, "another", listOf(TestFile("a.json")))
        runCurrent()
        assertTrue(chat.state.value.attachments.isEmpty())
        chat.sendPrompt("hello")
        runCurrent()
        assertEquals("hello", pc.api.prompts.single().text)
        assertEquals(1, pc.fileTray.attachments.value.size)
    }
}

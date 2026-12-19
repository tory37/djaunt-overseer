package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import java.io.InputStream
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** A file on the phone. [open] can be called again for another try, and runs on a background thread. */
interface PickedFile {
    val name: String

    /** Null when the app that holds the file doesn't tell. */
    val sizeBytes: Long?

    fun open(): InputStream
}

sealed interface AttachmentStatus {
    data class Uploading(val sentBytes: Long = 0) : AttachmentStatus

    /** It is on the computer, at [path]. */
    data class Ready(val path: String) : AttachmentStatus

    data class Failed(val failure: HostFailure) : AttachmentStatus
}

data class Attachment(
    val id: String,
    val pcId: String,
    val sessionId: String,
    val name: String,
    val sizeBytes: Long?,
    val status: AttachmentStatus,
)

/** Files for the next prompt of each session. They upload at once. Like [PromptOutbox], it outlives the chat screen. */
class FileTray(private val scope: CoroutineScope, private val apiOf: (pcId: String) -> HostApi?) {
    private val fileById = mutableMapOf<String, PickedFile>()
    private val uploadById = mutableMapOf<String, Job>()
    private val _attachments = MutableStateFlow<List<Attachment>>(emptyList())
    val attachments: StateFlow<List<Attachment>> = _attachments

    fun add(pcId: String, sessionId: String, files: List<PickedFile>) {
        for (file in files) {
            val attachment = Attachment(UUID.randomUUID().toString(), pcId, sessionId, file.name, file.sizeBytes, AttachmentStatus.Uploading())
            fileById[attachment.id] = file
            _attachments.update { it + attachment }
            upload(attachment, file)
        }
    }

    fun retry(id: String) {
        val failed = _attachments.value.find { it.id == id && it.status is AttachmentStatus.Failed } ?: return
        setStatus(id, AttachmentStatus.Uploading())
        upload(failed, fileById.getValue(id))
    }

    /** Ends its upload. A file that has arrived stays on the computer until the host cleans up. */
    fun remove(id: String) {
        uploadById.remove(id)?.cancel()
        fileById.remove(id)
        _attachments.update { attachments -> attachments.filter { it.id != id } }
    }

    private fun upload(attachment: Attachment, file: PickedFile) {
        val id = attachment.id
        uploadById[id] = scope.launch {
            val api = apiOf(attachment.pcId)
            val status = try {
                if (api == null) {
                    AttachmentStatus.Failed(HostFailure.Revoked)
                } else {
                    AttachmentStatus.Ready(api.uploadFile(file.name, file::open) { setStatus(id, AttachmentStatus.Uploading(it)) })
                }
            } catch (error: HostException) {
                AttachmentStatus.Failed(uploadFailureOf(error.failure))
            }
            setStatus(id, status)
        }
    }

    private fun setStatus(id: String, status: AttachmentStatus) =
        _attachments.update { attachments -> attachments.map { if (it.id == id) it.copy(status = status) else it } }
}

/** The backticks keep Claude Code from turning the path to a picture into something the host doesn't expect in the prompt box. */
fun promptWithFiles(text: String, paths: List<String>): String {
    if (paths.isEmpty()) {
        return text
    }
    val heading = if (paths.size == 1) "File from my phone, saved on this computer:" else "Files from my phone, saved on this computer:"
    return listOf(text.trim(), (listOf(heading) + paths.map { "`$it`" }).joinToString("\n")).filter { it.isNotEmpty() }.joinToString("\n\n")
}

private fun uploadFailureOf(failure: HostFailure) =
    if (failure is HostFailure.Refused && failure.code == HostErrorCode.NotFound) HostFailure.HostTooOld else failure

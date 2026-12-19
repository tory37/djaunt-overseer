package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PromptRequest
import com.djaunt.overseer.mobile.api.RepeatableRequest
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private const val SENT_SHOWN_MS = 15_000L
private val WHITESPACE = Regex("\\s+")

sealed interface SendStatus {
    data object Sending : SendStatus

    /** The host typed it. It leaves the outbox when the chat shows it, or after a while, because some commands never appear there. */
    data object Sent : SendStatus

    data class Failed(val failure: HostFailure) : SendStatus {
        /** The session asks something, such as a permission, that only its terminal can answer. */
        val needsTerminal: Boolean
            get() = failure is HostFailure.Refused && failure.code == HostErrorCode.NotAtPrompt
    }
}

data class OutgoingPrompt(val id: String, val pcId: String, val sessionId: String, val text: String, val status: SendStatus)

/** Prompts on their way. It outlives the chat screen, so leaving the chat never drops one. */
class PromptOutbox(
    private val scope: CoroutineScope,
    private val apiOf: (pcId: String) -> HostApi?,
    private val newRequest: () -> RepeatableRequest = ::RepeatableRequest,
) {
    private val requestById = mutableMapOf<String, RepeatableRequest>()
    private val turnBySession = mutableMapOf<String, Mutex>()
    private val _prompts = MutableStateFlow<List<OutgoingPrompt>>(emptyList())
    val prompts: StateFlow<List<OutgoingPrompt>> = _prompts

    fun send(pcId: String, sessionId: String, text: String) {
        val prompt = OutgoingPrompt(UUID.randomUUID().toString(), pcId, sessionId, text, SendStatus.Sending)
        requestById[prompt.id] = newRequest()
        _prompts.update { it + prompt }
        deliver(prompt)
    }

    /** Sends a failed prompt again. If nobody knows whether it ran, the host still runs it only once. */
    fun retry(id: String) {
        val failed = _prompts.value.find { it.id == id && it.status is SendStatus.Failed } ?: return
        setStatus(id, SendStatus.Sending)
        deliver(failed)
    }

    fun discard(id: String) {
        requestById.remove(id)
        _prompts.update { prompts -> prompts.filter { it.id != id } }
    }

    /** The chat shows these texts now, so their prompts arrived, whatever the answer to the request was. */
    fun confirmShown(pcId: String, sessionIds: Set<String>, texts: List<String>) {
        for (text in texts) {
            val shown = _prompts.value.find { it.pcId == pcId && it.sessionId in sessionIds && isSameText(it.text, text) }
            shown?.let { discard(it.id) }
        }
    }

    private fun deliver(prompt: OutgoingPrompt) {
        val turn = turnBySession.getOrPut("${prompt.pcId} ${prompt.sessionId}") { Mutex() }
        scope.launch {
            val status = turn.withLock { statusAfterSending(prompt) }
            setStatus(prompt.id, status)
            if (status == SendStatus.Sent) {
                delay(SENT_SHOWN_MS)
                discard(prompt.id)
            }
        }
    }

    private suspend fun statusAfterSending(prompt: OutgoingPrompt): SendStatus {
        val api = apiOf(prompt.pcId) ?: return SendStatus.Failed(HostFailure.Revoked)
        val request = requestById[prompt.id] ?: return SendStatus.Sent
        return try {
            request.send { requestId -> api.prompt(prompt.sessionId, PromptRequest(requestId, prompt.text)) }
            SendStatus.Sent
        } catch (error: HostException) {
            SendStatus.Failed(error.failure)
        }
    }

    private fun setStatus(id: String, status: SendStatus) =
        _prompts.update { prompts -> prompts.map { if (it.id == id) it.copy(status = status) else it } }

    private fun isSameText(sent: String, shown: String) = sent.trim().replace(WHITESPACE, " ") == shown.trim().replace(WHITESPACE, " ")
}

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

/**
 * Prompts on their way. It outlives the chat screen, so leaving the chat never drops one. One that Android cut off by ending the
 * app comes back as failed, because nobody knows whether it ran: only the user sends it again.
 */
class PromptOutbox(
    private val scope: CoroutineScope,
    private val file: OutboxFile,
    private val apiOf: (pcId: String) -> HostApi?,
    private val newRequest: () -> RepeatableRequest = ::RepeatableRequest,
) {
    private val cutOff = file.read()
    private val requestById = cutOff.associateTo(mutableMapOf()) { it.id to RepeatableRequest(requestId = it.requestId) }
    private val startedIds = mutableSetOf<String>()
    private val turnBySession = mutableMapOf<String, Mutex>()
    private val _prompts = MutableStateFlow(
        cutOff.map { OutgoingPrompt(it.id, it.pcId, it.sessionId, it.text, SendStatus.Failed(HostFailure.Unreachable)) },
    )
    val prompts: StateFlow<List<OutgoingPrompt>> = _prompts

    fun send(pcId: String, sessionId: String, text: String) {
        val prompt = OutgoingPrompt(UUID.randomUUID().toString(), pcId, sessionId, text, SendStatus.Sending)
        requestById[prompt.id] = newRequest()
        change { it + prompt }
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
        startedIds.remove(id)
        change { prompts -> prompts.filter { it.id != id } }
    }

    /** Drops what was meant for a computer that was unpaired. */
    fun forget(pcId: String) = _prompts.value.filter { it.pcId == pcId }.forEach { discard(it.id) }

    /** The chat shows these texts now, so their prompts arrived, whatever the answer to the request was. */
    fun confirmShown(pcId: String, sessionIds: Set<String>, texts: List<String>) {
        for (text in texts) {
            val sameTexts = _prompts.value.filter { it.pcId == pcId && it.sessionId in sessionIds && isSameText(it.text, text) }
            sameTexts.filter { arrivalRank(it) != null }.minByOrNull { arrivalRank(it)!! }?.let { discard(it.id) }
        }
    }

    /** The likeliest to have arrived comes first. Null for one that can't have: the same text then came from somewhere else. */
    private fun arrivalRank(prompt: OutgoingPrompt): Int? = when (prompt.status) {
        SendStatus.Sent -> 0
        SendStatus.Sending -> 1.takeIf { prompt.id in startedIds }
        is SendStatus.Failed -> 2.takeIf { prompt.status.failure == HostFailure.Unreachable }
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
        startedIds += prompt.id
        return try {
            request.send { requestId -> api.prompt(prompt.sessionId, PromptRequest(requestId, prompt.text)) }
            SendStatus.Sent
        } catch (error: HostException) {
            SendStatus.Failed(error.failure)
        }
    }

    private fun setStatus(id: String, status: SendStatus) =
        change { prompts -> prompts.map { if (it.id == id) it.copy(status = status) else it } }

    private fun change(update: (List<OutgoingPrompt>) -> List<OutgoingPrompt>) {
        _prompts.update(update)
        val unsent = _prompts.value.filter { it.status != SendStatus.Sent }
        file.write(unsent.mapNotNull { prompt ->
            requestById[prompt.id]?.let { SavedPrompt(prompt.id, prompt.pcId, prompt.sessionId, prompt.text, it.requestId) }
        })
    }

    private fun isSameText(sent: String, shown: String) = sent.trim().replace(WHITESPACE, " ") == shown.trim().replace(WHITESPACE, " ")
}

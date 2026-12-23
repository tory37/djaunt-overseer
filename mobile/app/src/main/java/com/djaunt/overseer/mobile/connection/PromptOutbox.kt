package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.ChatMessage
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
private const val CLOCK_DIFFERENCE_MS = 10_000L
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

/** [isQueued]: it was sent in the middle of a turn, so the AI reads it later. It stays here until then. */
data class OutgoingPrompt(
    val id: String,
    val pcId: String,
    val sessionId: String,
    val text: String,
    val status: SendStatus,
    val isQueued: Boolean = false,
)

/** [mayHaveArrived]: the computer got it, or an answer was lost and nobody knows. */
private class Delivery(val request: RepeatableRequest, val createdAtMs: Long, var mayHaveArrived: Boolean)

/**
 * Prompts on their way. It outlives the chat screen, so leaving the chat never drops one. One that Android cut off by ending the
 * app comes back as failed, because nobody knows whether it ran: only the user sends it again.
 */
class PromptOutbox(
    private val scope: CoroutineScope,
    private val file: OutboxFile,
    private val apiOf: (pcId: String) -> HostApi?,
    private val isWorking: (pcId: String, sessionId: String) -> Boolean = { _, _ -> false },
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val cutOff = file.read()
    private val deliveryById = cutOff.associateTo(mutableMapOf()) {
        it.id to Delivery(RepeatableRequest(requestId = it.requestId), it.createdAtMs, mayHaveArrived = true)
    }
    private val turnBySession = mutableMapOf<String, Mutex>()
    private val _prompts = MutableStateFlow(
        cutOff.map { OutgoingPrompt(it.id, it.pcId, it.sessionId, it.text, SendStatus.Failed(HostFailure.Unreachable)) },
    )
    val prompts: StateFlow<List<OutgoingPrompt>> = _prompts

    fun send(pcId: String, sessionId: String, text: String) {
        val prompt = OutgoingPrompt(UUID.randomUUID().toString(), pcId, sessionId, text, SendStatus.Sending)
        deliveryById[prompt.id] = Delivery(RepeatableRequest(), nowMs(), mayHaveArrived = false)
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
        deliveryById.remove(id)
        change { prompts -> prompts.filter { it.id != id } }
    }

    /** Drops what was meant for a computer that was unpaired. */
    fun forget(pcId: String) = _prompts.value.filter { it.pcId == pcId }.forEach { discard(it.id) }

    /**
     * The chat shows these messages, so their prompts arrived, whatever the answer to the request was. A message that isn't new can
     * be older than a prompt with the same text, so then its time decides.
     */
    fun confirmShown(pcId: String, sessionIds: Set<String>, messages: List<ChatMessage.User>, areNew: Boolean) {
        for (message in messages) {
            val arrived = _prompts.value.filter { prompt ->
                val delivery = deliveryById[prompt.id]
                prompt.pcId == pcId && prompt.sessionId in sessionIds && isShownBy(message, prompt.text) &&
                    delivery?.mayHaveArrived == true && (areNew || isNoOlder(message, delivery))
            }
            (arrived.find { it.status == SendStatus.Sent } ?: arrived.firstOrNull())?.let { discard(it.id) }
        }
    }

    private fun isNoOlder(message: ChatMessage.User, delivery: Delivery) =
        message.atMs != null && message.atMs >= delivery.createdAtMs - CLOCK_DIFFERENCE_MS

    private fun deliver(prompt: OutgoingPrompt) {
        val turn = turnBySession.getOrPut("${prompt.pcId} ${prompt.sessionId}") { Mutex() }
        scope.launch {
            val status = turn.withLock {
                if (isWorking(prompt.pcId, prompt.sessionId)) markQueued(prompt.id)
                statusAfterSending(prompt)
            }
            setStatus(prompt.id, status)
            if (status == SendStatus.Sent) {
                do {
                    delay(SENT_SHOWN_MS)
                } while (staysQueued(prompt))
                discard(prompt.id)
            }
        }
    }

    /** The chat would show a prompt by now if the AI had read it. A command may never appear there, so it only waits if it was queued. */
    private fun staysQueued(prompt: OutgoingPrompt): Boolean {
        val current = _prompts.value.find { it.id == prompt.id } ?: return false
        val isWaiting = isWorking(prompt.pcId, prompt.sessionId) && (current.isQueued || !prompt.text.startsWith("/"))
        if (isWaiting) markQueued(prompt.id)
        return isWaiting
    }

    private fun markQueued(id: String) = change { prompts -> prompts.map { if (it.id == id) it.copy(isQueued = true) else it } }

    private suspend fun statusAfterSending(prompt: OutgoingPrompt): SendStatus {
        val api = apiOf(prompt.pcId) ?: return SendStatus.Failed(HostFailure.Revoked)
        val delivery = deliveryById[prompt.id] ?: return SendStatus.Sent
        return try {
            delivery.request.send { requestId -> sendOnce(api, delivery, prompt.sessionId, PromptRequest(requestId, prompt.text)) }
            SendStatus.Sent
        } catch (error: HostException) {
            SendStatus.Failed(error.failure)
        }
    }

    private suspend fun sendOnce(api: HostApi, delivery: Delivery, sessionId: String, request: PromptRequest) {
        val mayHaveArrivedBefore = delivery.mayHaveArrived
        delivery.mayHaveArrived = true
        try {
            api.prompt(sessionId, request)
        } catch (error: HostException) {
            // A refusal answers for every earlier try with the same id.
            if (error.failure != HostFailure.Unreachable) {
                delivery.mayHaveArrived = error.failure == HostFailure.TailscaleOff && mayHaveArrivedBefore
            }
            throw error
        }
    }

    private fun setStatus(id: String, status: SendStatus) =
        change { prompts -> prompts.map { if (it.id == id) it.copy(status = status) else it } }

    private fun change(update: (List<OutgoingPrompt>) -> List<OutgoingPrompt>) {
        _prompts.update(update)
        val unsent = _prompts.value.filter { it.status != SendStatus.Sent }
        file.write(unsent.mapNotNull { prompt ->
            deliveryById[prompt.id]?.let { SavedPrompt(prompt.id, prompt.pcId, prompt.sessionId, prompt.text, it.request.requestId, it.createdAtMs) }
        })
    }

    private fun isShownBy(message: ChatMessage.User, sent: String) =
        isSameText(sent, message.text) || isSameText(sent, message.textWithoutPasteTags)

    private fun isSameText(sent: String, shown: String) = sent.trim().replace(WHITESPACE, " ") == shown.trim().replace(WHITESPACE, " ")
}

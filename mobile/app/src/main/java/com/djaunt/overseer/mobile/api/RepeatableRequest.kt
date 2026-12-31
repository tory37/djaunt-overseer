package com.djaunt.overseer.mobile.api

import java.util.UUID
import kotlinx.coroutines.delay

const val READ_ATTEMPTS = 2
private const val SEND_ATTEMPTS = 4
private const val FIRST_REPEAT_DELAY_MS = 1_000L

suspend fun <T> repeatWhileUnanswered(attempts: Int, firstDelayMs: Long = FIRST_REPEAT_DELAY_MS, send: suspend () -> T): T {
    repeat(attempts - 1) { attempt ->
        try {
            return send()
        } catch (error: HostException) {
            if (error.failure != HostFailure.Unreachable) {
                throw error
            }
        }
        delay(firstDelayMs shl attempt)
    }
    return send()
}

/**
 * One prompt or one new session. Until the host answers, every try carries the same id, so the host runs it once however often
 * the answer gets lost. After a refusal the next try is a new request.
 */
class RepeatableRequest(private val firstDelayMs: Long = FIRST_REPEAT_DELAY_MS, requestId: String = newRequestId()) {
    var requestId = requestId
        private set

    suspend fun <T> send(request: suspend (requestId: String) -> T): T {
        try {
            return repeatWhileUnanswered(SEND_ATTEMPTS, firstDelayMs) { request(requestId) }
        } catch (error: HostException) {
            if (error.failure.isAnswerFromHost) {
                requestId = newRequestId()
            }
            throw error
        }
    }
}

internal fun newRequestId() = UUID.randomUUID().toString()

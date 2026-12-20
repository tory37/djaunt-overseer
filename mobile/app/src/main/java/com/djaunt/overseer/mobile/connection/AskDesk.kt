package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.AnswerRequest
import com.djaunt.overseer.mobile.api.AskDecision
import com.djaunt.overseer.mobile.api.AskOutcome
import com.djaunt.overseer.mobile.api.AskQuestion
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.api.QuestionAnswer
import com.djaunt.overseer.mobile.api.RepeatableRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val CLOSED_SHOWN_MS = 15_000L
private val GONE_CODES = setOf(HostErrorCode.AskGone, HostErrorCode.NotFound, HostErrorCode.NotRunning, HostErrorCode.NotHosted)

sealed interface AskStatus {
    data object Waiting : AskStatus

    data object Sending : AskStatus

    /** It may have arrived if [failure] is [HostFailure.Unreachable]. The same answer can be sent again: it counts once. */
    data class Failed(val failure: HostFailure) : AskStatus

    /** [AskOutcome.Unknown] means someone answered it, or it ended, while this phone wasn't told. */
    data class Closed(val outcome: AskOutcome, val isByThisPhone: Boolean = false) : AskStatus
}

data class AskCard(val ask: PhoneAsk, val status: AskStatus = AskStatus.Waiting) {
    private val isOpen: Boolean
        get() = status == AskStatus.Waiting || status is AskStatus.Failed
    val canAllow: Boolean
        get() = isOpen && ask is PhoneAsk.Permission && !ask.isCut
    val canDeny: Boolean
        get() = isOpen && ask !is PhoneAsk.Unknown
    val canAnswer: Boolean
        get() = isOpen && ask is PhoneAsk.Question

    /** This phone doesn't have all of it, so only the terminal can allow it. */
    val needsTerminal: Boolean
        get() = ask is PhoneAsk.Unknown || (ask is PhoneAsk.Permission && ask.isCut)
}

/** One option or a text for a single choice, and any mix of them for a multiple choice. */
fun AskQuestion.accepts(answer: QuestionAnswer): Boolean {
    val answerCount = answer.selected.size + if (answer.text.isNullOrBlank()) 0 else 1
    val areOffered = answer.selected.all { it in options.indices } && answer.selected.toSet().size == answer.selected.size
    return areOffered && answerCount > 0 && (isMultiSelect || answerCount == 1)
}

private data class Answer(val decision: AskDecision, val message: String? = null, val answers: List<QuestionAnswer>? = null)

/** The asks of the selected computer and this phone's answers to them. It outlives the chat screen, so leaving never drops an answer. */
class AskDesk(
    private val scope: CoroutineScope,
    private val connection: HostConnection,
    private val apiOf: (pcId: String) -> HostApi?,
    private val newRequest: () -> RepeatableRequest = ::RepeatableRequest,
) {
    private val requestByAnswer = mutableMapOf<Pair<String, Answer>, RepeatableRequest>()
    private val handled = MutableStateFlow<Map<String, AskCard>>(emptyMap())

    val cards: StateFlow<List<AskCard>> = combine(connection.asks, handled) { asks, handled ->
        (asks.associate { it.askId to AskCard(it) } + handled).values.sortedBy { it.ask.askedAtMs }
    }.stateIn(scope, SharingStarted.Eagerly, emptyList())

    init {
        scope.launch {
            connection.closedAsks.collect { (ask, outcome) -> close(ask, AskStatus.Closed(outcome)) }
        }
        scope.launch {
            connection.asks.collect { asks -> forgetFailedExcept(asks.map { it.askId }.toSet()) }
        }
    }

    fun allow(pcId: String, askId: String) = send(pcId, askId, Answer(AskDecision.Allow)) { it.canAllow }

    fun deny(pcId: String, askId: String, message: String) =
        send(pcId, askId, Answer(AskDecision.Deny, message = message.trim().ifEmpty { null })) { it.canDeny }

    /** One answer for each question, in order. Nothing is sent unless every question [accepts] its own. */
    fun answer(pcId: String, askId: String, answers: List<QuestionAnswer>) = send(pcId, askId, Answer(AskDecision.Answer, answers = answers)) { card ->
        val questions = (card.ask as? PhoneAsk.Question)?.questions.orEmpty()
        card.canAnswer && questions.size == answers.size && questions.zip(answers).all { (question, answer) -> question.accepts(answer) }
    }

    /** Takes a closed ask off the screen. */
    fun dismiss(askId: String) = handled.update { cards -> if (cards[askId]?.status is AskStatus.Closed) cards - askId else cards }

    private fun cardOf(askId: String) = handled.value[askId] ?: connection.asks.value.find { it.askId == askId }?.let { AskCard(it) }

    private fun send(pcId: String, askId: String, answer: Answer, isAllowed: (AskCard) -> Boolean) {
        val card = cardOf(askId)?.takeIf(isAllowed) ?: return
        handled.update { it + (askId to card.copy(status = AskStatus.Sending)) }
        // A changed answer is a new request, or the host would take it for a repeat of the first one.
        val request = requestByAnswer.getOrPut(askId to answer, newRequest)
        scope.launch {
            when (val status = statusAfterSending(pcId, card.ask, answer, request)) {
                is AskStatus.Closed -> close(card.ask, status)
                else -> handled.update { if (it[askId]?.status == AskStatus.Sending) it + (askId to card.copy(status = status)) else it }
            }
        }
    }

    private suspend fun statusAfterSending(pcId: String, ask: PhoneAsk, answer: Answer, request: RepeatableRequest): AskStatus {
        val api = apiOf(pcId) ?: return AskStatus.Failed(HostFailure.Revoked)
        return try {
            request.send { requestId -> api.answer(ask, AnswerRequest(requestId, answer.decision, answer.message, answer.answers)) }
            AskStatus.Closed(outcomeOf(answer.decision), isByThisPhone = true)
        } catch (error: HostException) {
            val failure = error.failure
            if (failure is HostFailure.Refused && failure.code in GONE_CODES) AskStatus.Closed(AskOutcome.Unknown) else AskStatus.Failed(failure)
        }
    }

    private fun outcomeOf(decision: AskDecision) = when (decision) {
        AskDecision.Allow -> AskOutcome.Allowed
        AskDecision.Deny -> AskOutcome.Denied
        AskDecision.Answer -> AskOutcome.Answered
    }

    private fun close(ask: PhoneAsk, status: AskStatus.Closed) {
        requestByAnswer.keys.removeAll { (askId) -> askId == ask.askId }
        val known = handled.value[ask.askId]?.status as? AskStatus.Closed
        if (known != null && status.outcome == AskOutcome.Unknown) {
            return
        }
        // The answer to this phone and the live message about it arrive in either order.
        val isByThisPhone = status.isByThisPhone || known?.isByThisPhone == true
        handled.update { it + (ask.askId to AskCard(ask, status.copy(isByThisPhone = isByThisPhone))) }
        scope.launch {
            delay(CLOSED_SHOWN_MS)
            dismiss(ask.askId)
        }
    }

    private fun forgetFailedExcept(pendingIds: Set<String>) =
        handled.update { cards -> cards.filterNot { (askId, card) -> card.status is AskStatus.Failed && askId !in pendingIds } }
}
package com.djaunt.overseer.mobile.api

import com.djaunt.overseer.mobile.refused
import com.djaunt.overseer.mobile.unanswered
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RepeatableRequestTest {
    private val ids = mutableListOf<String>()
    private val request = RepeatableRequest()

    private suspend fun send(answers: List<Result<String>>): Result<String> {
        val left = ArrayDeque(answers)
        return runCatching {
            request.send { id ->
                ids += id
                left.removeFirst().getOrThrow()
            }
        }
    }

    private fun check(test: suspend TestScope.() -> Unit) = runTest { test() }

    @Test
    fun aLostAnswerIsAskedForAgainWithTheSameId() = check {
        assertEquals("done", send(listOf(unanswered(), unanswered(), Result.success("done"))).getOrThrow())
        assertEquals(3, ids.size)
        assertEquals(1, ids.toSet().size)
    }

    @Test
    fun aTryAfterNoAnswerAtAllKeepsTheIdBecauseItMayHaveRun() = check {
        assertTrue(send(listOf(unanswered(), unanswered(), unanswered(), unanswered())).isFailure)
        assertEquals("done", send(listOf(Result.success("done"))).getOrThrow())
        assertEquals(5, ids.size)
        assertEquals(1, ids.toSet().size)
    }

    @Test
    fun aRefusalIsNotRepeatedAndTheNextTryIsANewRequest() = check {
        assertTrue(send(listOf(unanswered(), refused(HostErrorCode.NotAtPrompt))).isFailure)
        assertTrue(send(listOf(Result.success("done"))).isSuccess)
        assertEquals(3, ids.size)
        assertEquals(ids[0], ids[1])
        assertTrue(ids[2] != ids[0])
    }
}

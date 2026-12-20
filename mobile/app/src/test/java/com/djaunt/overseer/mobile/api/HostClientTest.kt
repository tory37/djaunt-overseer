package com.djaunt.overseer.mobile.api

import com.djaunt.overseer.mobile.localClient
import com.djaunt.overseer.mobile.testHost
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HostClientTest {
    private val server = MockWebServer()
    private val api by lazy { localClient().apiOf(testHost(server.port), AccessToken("phone.token")) }

    @After
    fun stop() = server.shutdown()

    private fun answer(status: Int, body: String) = server.enqueue(MockResponse().setResponseCode(status).setBody(body))

    private fun failureOf(request: suspend () -> Unit) = runBlocking { (runCatching { request() }.exceptionOrNull() as HostException).failure }

    @Test
    fun aRequestCarriesTheTokenTheVersionAndTheComputersOwnName() = runBlocking<Unit> {
        answer(200, "{}")
        api.prompt("a session", PromptRequest("id-1", "hi"))
        val request = server.takeRequest()
        assertEquals("POST /v1/sessions/a%20session/prompt HTTP/1.1", request.requestLine)
        assertEquals("""{"requestId":"id-1","text":"hi"}""", request.body.readUtf8())
        assertEquals("Bearer phone.token", request.getHeader("Authorization"))
        assertEquals("1", request.getHeader("X-Overseer-Protocol"))
        assertEquals("pc.example.ts.net:${server.port}", request.getHeader("Host"))
        assertTrue(request.getHeader("Content-Type")!!.startsWith("application/json"))
        assertNull(request.getHeader("Origin"))
    }

    @Test
    fun refusalsBecomeTheirOwnFailures() {
        answer(401, """{"error":"unauthorized","message":"no"}""")
        answer(426, """{"error":"updateNeeded","message":"no","update":"phone","protocol":2}""")
        answer(426, """{"error":"updateNeeded","message":"no","update":"computer","protocol":1}""")
        answer(409, """{"error":"notAtPrompt","message":"It asks something."}""")
        answer(502, "<html>")
        answer(302, "")
        val failures = List(6) { failureOf { api.stop("s") } }
        val expected = listOf(
            HostFailure.Revoked,
            HostFailure.AppTooOld,
            HostFailure.HostTooOld,
            HostFailure.Refused(HostErrorCode.NotAtPrompt, "It asks something."),
        )
        assertEquals(expected, failures.take(4))
        assertTrue(failures.drop(4).all { it is HostFailure.Refused && it.code == HostErrorCode.Unknown })
    }

    @Test
    fun readsAreRepeatedOnceAndActionsNever() = runBlocking<Unit> {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        answer(200, """{"messages":[],"before":null,"after":"start"}""")
        assertEquals("start", api.messages("s", before = "a-1").after)
        assertEquals("/v1/sessions/s/messages?before=a-1", server.takeRequest().path)
        assertEquals("/v1/sessions/s/messages?before=a-1", server.takeRequest().path)
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertEquals(HostFailure.Unreachable, failureOf { api.stop("s") })
        assertEquals(3, server.requestCount)
    }

    @Test
    fun theLiveConnectionLooksLikeAnAppAndReportsWhyItEnds() = runBlocking<Unit> {
        server.enqueue(
            MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send("""{"type":"sessions","sessions":[]}""")
                    webSocket.close(4002, "off")
                }
            }),
        )
        assertTrue(api.live().first() is LiveSignal.Opened)
        val headers = server.takeRequest().headers
        assertEquals("Bearer phone.token", headers["Authorization"])
        assertTrue(headers.names().none { it.equals("origin", ignoreCase = true) || it.startsWith("sec-fetch", ignoreCase = true) })

        answer(401, """{"error":"unauthorized","message":"no"}""")
        assertEquals(HostFailure.Revoked, failureOf { api.live().toList() })
        for ((code, failure) in listOf(4001 to HostFailure.Revoked, 4002 to HostFailure.Unreachable)) {
            server.enqueue(
                MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        webSocket.close(code, null)
                    }
                }),
            )
            assertEquals(failure, failureOf { api.live().toList() })
        }
    }
}

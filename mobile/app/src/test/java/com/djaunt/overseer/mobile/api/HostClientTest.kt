package com.djaunt.overseer.mobile.api

import com.djaunt.overseer.mobile.localClient
import com.djaunt.overseer.mobile.testHost
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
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
    fun aScreenIsReadAndItsInputGoesOutOnce() = runBlocking<Unit> {
        answer(200, """{"screenId":"a","text":"Trust it?"}""")
        answer(200, """{"screenId":"b","text":"Welcome"}""")
        answer(200, "{}")
        assertEquals(ShownScreen("a", "Trust it?"), api.screen("s 1"))
        assertEquals("GET /v1/sessions/s%201/screen HTTP/1.1", server.takeRequest().requestLine)
        assertEquals("b", api.sendScreenInput("s 1", ScreenInputRequest("r", "a", key = ScreenKey.Enter)).screenId)
        val input = server.takeRequest()
        assertEquals("POST /v1/sessions/s%201/screen/input HTTP/1.1", input.requestLine)
        assertEquals("""{"requestId":"r","screenId":"a","key":"enter"}""", input.body.readUtf8())
        api.reportTerminalStall(TerminalStallStage.Size)
        val stall = server.takeRequest()
        assertEquals("/v1/terminal-stall" to """{"stage":"size"}""", stall.path to stall.body.readUtf8())
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertEquals(HostFailure.Unreachable, failureOf { api.sendScreenInput("s 1", ScreenInputRequest("r", "a", text = "y")) })
        assertEquals(4, server.requestCount)
    }

    @Test
    fun aFolderIsListedByItsPathOnTheComputer() = runBlocking<Unit> {
        val listing = """{"folder":"C:\\app","dir":"C:\\app\\src","parent":"C:\\app","entries":[],"isCut":false}"""
        answer(200, listing)
        answer(200, listing)
        assertEquals("C:\\app\\src", api.listFiles("s 1", dir = "C:\\app\\src").dir)
        val listed = server.takeRequest().requestUrl!!
        assertEquals("/v1/sessions/s%201/files" to "C:\\app\\src", listed.encodedPath to listed.queryParameter("dir"))
        api.listFiles("s 1", dir = null)
        assertEquals("/v1/sessions/s%201/files", server.takeRequest().path)
    }

    @Test
    fun aFileIsDownloadedIntoTheGivenFile() = runBlocking<Unit> {
        val into = File.createTempFile("download", ".part").apply { deleteOnExit() }
        val bytes = ByteArray(200_000) { (it % 251).toByte() }
        server.enqueue(MockResponse().setHeader("Content-Type", "image/png").setHeader("X-File-Modified-Ms", "1700000000123").setBody(Buffer().write(bytes)))
        server.enqueue(MockResponse().setBody("older computer"))
        assertEquals(1_700_000_000_123L, api.downloadFile("s", "C:\\app\\shot one.png", into))
        val asked = server.takeRequest().requestUrl!!
        assertEquals("/v1/sessions/s/file" to "C:\\app\\shot one.png", asked.encodedPath to asked.queryParameter("path"))
        assertTrue(bytes.contentEquals(into.readBytes()))
        assertNull(api.downloadFile("s", "C:\\app\\notes.txt", into))
    }

    @Test
    fun aFileThePhoneCantSaveSaysSoWithoutDownloadingAgain() {
        val notAFile = File.createTempFile("download", "").apply { delete(); mkdir(); deleteOnExit() }
        answer(200, "text")
        answer(200, "text")
        assertEquals(HostFailure.PhoneStorageFull, failureOf { api.downloadFile("s", "C:\\a.txt", notAFile) })
        assertEquals(1, server.requestCount)
    }

    @Test
    fun slowFileDownloadsNeverHoldUpOtherRequests() = runBlocking<Unit> {
        val requestsPerHost = okhttp3.Dispatcher().maxRequestsPerHost
        val heldDownloads = requestsPerHost + 1
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) =
                if (request.path!!.startsWith("/v1/sessions/s/file")) MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                else MockResponse().setBody("""{"messages":[],"before":null,"after":"start"}""")
        }
        val into = File.createTempFile("download", ".part").apply { deleteOnExit() }
        val downloads = CoroutineScope(Dispatchers.IO).launch {
            repeat(heldDownloads) { launch { runCatching { api.downloadFile("s", "C:\\big$it.png", into) } } }
        }
        try {
            repeat(requestsPerHost) { assertNotNull(server.takeRequest(5, TimeUnit.SECONDS)) }
            assertEquals("start", withTimeout(5_000) { api.messages("s", before = null).after })
        } finally {
            downloads.cancel()
        }
    }

    @Test
    fun aMissingOrTooLargeFileSaysSo() {
        val into = File.createTempFile("download", ".part").apply { deleteOnExit() }
        answer(404, """{"error":"notFound","message":"That file isn't there."}""")
        answer(413, """{"error":"tooLarge","message":"That file is over 25 MB."}""")
        answer(404, """{"error":"notFound","message":"That folder isn't there."}""")
        assertEquals(HostFailure.Refused(HostErrorCode.NotFound, "That file isn't there."), failureOf { api.downloadFile("s", "C:\\a", into) })
        assertEquals(HostFailure.Refused(HostErrorCode.TooLarge, "That file is over 25 MB."), failureOf { api.downloadFile("s", "C:\\b", into) })
        assertEquals(HostFailure.Refused(HostErrorCode.NotFound, "That folder isn't there."), failureOf { api.listFiles("s", "C:\\c") })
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

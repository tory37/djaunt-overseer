package com.djaunt.overseer.mobile.api

import com.djaunt.overseer.mobile.FakeVpn
import com.djaunt.overseer.mobile.testHost
import java.io.File
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val WAIT_MS = 10_000L
private const val SETTLE_MS = 200L

class VpnConnectionTest {
    private val server = MockWebServer()
    private val vpn = MutableStateFlow<VpnNetwork?>(FakeVpn())
    private val scope = CoroutineScope(Dispatchers.IO)
    private val client = HostClient(HostRouter(vpn, scope, isAllowed = { true }))
    private val api by lazy { client.apiOf(testHost(server.port), AccessToken("phone.token")) }

    @After
    fun stop() {
        scope.cancel()
        server.shutdown()
    }

    private suspend fun failureOf(request: suspend () -> Unit) = (runCatching { request() }.exceptionOrNull() as HostException).failure

    private fun everyKindOfRequest() = listOf<suspend () -> Unit>(
        { client.pair(testHost(server.port), "secret", "phone") },
        { api.stop("s") },
        { api.uploadFile("a.txt", { "content".byteInputStream() }, {}) },
        { api.downloadApp(Buffer().outputStream()) {} },
        { api.downloadFile("s", "a.txt", File.createTempFile("download", null).apply { deleteOnExit() }) },
        { api.live().toList() },
    )

    private fun nothingConnectsWith(network: VpnNetwork?, expected: HostFailure) = runBlocking {
        repeat(20) { server.enqueue(MockResponse().setBody("{}")) }
        vpn.value = network
        for (request in everyKindOfRequest()) {
            assertEquals(expected, failureOf(request))
        }
        assertNull(server.takeRequest(100, TimeUnit.MILLISECONDS))
    }

    @Test
    fun withoutAVpnNothingIsSent() = nothingConnectsWith(null, HostFailure.TailscaleOff)

    @Test
    fun withoutARouteNothingIsSent() = nothingConnectsWith(FakeVpn(hasRoute = { false }), HostFailure.Unreachable)

    @Test
    fun aRouteThatIsGoneAtConnectSendsNothing() {
        var checks = 0
        nothingConnectsWith(FakeVpn(hasRoute = { checks++ % 2 == 0 }), HostFailure.Unreachable)
    }

    @Test
    fun aConnectionThatLeftThroughAnotherNetworkSendsNothing() =
        nothingConnectsWith(FakeVpn(ownAddress = "100.64.0.1"), HostFailure.Unreachable)

    @Test
    fun aVpnThatLeavesThisAppOutSendsNothing() {
        val excluding = object : VpnNetwork by FakeVpn() {
            override fun bind(socket: Socket) = throw SocketException("EPERM")
        }
        nothingConnectsWith(excluding, HostFailure.Unreachable)
    }

    @Test
    fun aVpnReplacedWhileConnectingSendsNothing() = runBlocking {
        server.enqueue(MockResponse().setBody("{}"))
        vpn.value = object : VpnNetwork by FakeVpn(id = 1) {
            override fun bind(socket: Socket) {
                vpn.value = FakeVpn(id = 2)
            }
        }
        assertEquals(HostFailure.Unreachable, failureOf { api.stop("s") })
        assertNull(server.takeRequest(100, TimeUnit.MILLISECONDS))
    }

    @Test
    fun aNewVpnGetsItsOwnConnections() = runBlocking<Unit> {
        repeat(2) { server.enqueue(MockResponse().setBody("{}")) }
        val first = FakeVpn(id = 1)
        val second = FakeVpn(id = 2)
        vpn.value = first
        api.stop("s")
        vpn.value = second
        api.stop("s")
        assertEquals(listOf(1, 1), listOf(first, second).map { it.boundSockets.size })
        repeat(2) { assertEquals(0, server.takeRequest().sequenceNumber) }
    }

    @Test
    fun aConnectionEndsWithItsVpnOrItsRouteButNotWithOtherChanges() = runBlocking<Unit> {
        for (next in listOf(FakeVpn(id = 2), FakeVpn(hasRoute = { false }), null)) {
            vpn.value = FakeVpn()
            server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {}))
            val isOpen = MutableStateFlow(false)
            val ending = async { failureOf { api.live().onEach { isOpen.value = true }.toList() } }
            withTimeout(WAIT_MS) { isOpen.first { it } }
            vpn.value = FakeVpn()
            delay(SETTLE_MS)
            assertTrue(ending.isActive)
            vpn.value = next
            assertEquals(HostFailure.Unreachable, withTimeout(WAIT_MS) { ending.await() })
            assertNotNull(server.takeRequest())
        }
    }
}

package com.djaunt.overseer.mobile.api

import com.djaunt.overseer.mobile.FakeVpn
import com.djaunt.overseer.mobile.PC_ADDRESS
import com.djaunt.overseer.mobile.PC_NAME
import java.net.UnknownHostException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HostRouterTest {
    private var dnsAnswer: List<String> = emptyList()
    private var unroutedAddress: String? = null
    private val askedNames = mutableListOf<String>()
    private val vpn = MutableStateFlow<VpnNetwork?>(
        FakeVpn(hasRoute = { it.hostAddress != unroutedAddress }) { name ->
            askedNames += name
            dnsAnswer
        },
    )
    private val router = HostRouter(vpn, CoroutineScope(Dispatchers.Unconfined))

    private fun dialedAddress(route: HostRoute) = router.dns.lookup(route.baseUrl.toHttpUrl().host).single().hostAddress

    private suspend fun failureOf(host: HostAddress) = runCatching { router.routeTo(host) }.exceptionOrNull().let { (it as HostException).failure }

    @Test
    fun onlyTailscalesOwnNamesAndAddressesAreTaken() {
        assertTrue(listOf("pc.tail1234.ts.net", "a.ts.net").all(::isTailnetName))
        assertFalse(listOf("ts.net", "pc.ts.net.evil.com", "evilts.net", ".ts.net", "pc..ts.net", "a b.ts.net", "user@pc.ts.net").any(::isTailnetName))
        assertTrue(listOf("100.64.0.0", "100.127.255.255", "fd7a:115c:a1e0::1").all { tailscaleAddressOf(it) != null })
        val others = listOf("100.63.255.255", "100.128.0.1", "192.168.1.5", "8.8.8.8", "127.0.0.1", "fe80::1", "::1", "fd7a:115c:a1e1::1", "100.64.1", "999.1.1.1", "pc")
        assertTrue(others.all { tailscaleAddressOf(it) == null })
        assertNull(hostAddressOf("192.168.1.5", null, 47653))
        assertNull(hostAddressOf(PC_NAME, "8.8.8.8", 47653))
        assertNull(hostAddressOf(PC_NAME, PC_ADDRESS, 0))
        assertEquals(HostAddress(PC_NAME, null, 1), hostAddressOf("PC.example.ts.net.", null, 1))
    }

    @Test
    fun aNameIsDialedAtItsTailscaleAddressAndSentAsItself() = runTest {
        dnsAnswer = listOf("fd7a:115c:a1e0::7", "100.64.0.7")
        val route = router.routeTo(HostAddress(PC_NAME, PC_ADDRESS, 47653))
        assertEquals("$PC_NAME:47653", route.hostHeader)
        assertEquals("100.64.0.7", dialedAddress(route))
        assertTrue(route.baseUrl.toHttpUrl().host.endsWith(".ts.net"))
    }

    @Test
    fun aNameThatPublicDnsKnowsOrNobodyKnowsFallsBackToTheAddress() = runTest {
        for (answer in listOf(listOf("203.0.113.9"), emptyList())) {
            dnsAnswer = answer
            val route = router.routeTo(HostAddress(PC_NAME, PC_ADDRESS, 47653))
            assertEquals("$PC_ADDRESS:47653", route.hostHeader)
            assertEquals(PC_ADDRESS, dialedAddress(route))
            assertEquals(HostFailure.Unreachable, failureOf(HostAddress(PC_NAME, null, 47653)))
        }
    }

    @Test
    fun anAddressTheVpnHasNoRouteToIsNeverDialed() = runTest {
        dnsAnswer = listOf("100.64.0.7", "fd7a:115c:a1e0::7")
        unroutedAddress = "100.64.0.7"
        assertEquals("fd7a:115c:a1e0:0:0:0:0:7", dialedAddress(router.routeTo(HostAddress(PC_NAME, PC_ADDRESS, 47653))))
        dnsAnswer = listOf("100.64.0.7")
        assertEquals(PC_ADDRESS, dialedAddress(router.routeTo(HostAddress(PC_NAME, PC_ADDRESS, 47653))))
        unroutedAddress = PC_ADDRESS
        assertEquals(HostFailure.Unreachable, failureOf(HostAddress(null, PC_ADDRESS, 47653)))
    }

    @Test
    fun aBareAddressNeedsNoDnsAndIpv6GetsBrackets() = runTest {
        assertEquals("$PC_ADDRESS:47653", router.routeTo(HostAddress(null, PC_ADDRESS, 47653)).hostHeader)
        assertEquals("[fd7a:115c:a1e0::7]:47653", router.routeTo(HostAddress(null, "fd7a:115c:a1e0::7", 47653)).hostHeader)
        assertTrue(askedNames.isEmpty())
    }

    @Test
    fun nothingIsLookedUpOrDialedWithTailscaleOff() = runTest {
        vpn.value = null
        assertEquals(HostFailure.TailscaleOff, failureOf(HostAddress(PC_NAME, PC_ADDRESS, 47653)))
        assertTrue(askedNames.isEmpty())
        for (name in listOf("example.com", "address-08080808.ts.net", "address-zz.ts.net", PC_NAME)) {
            assertThrows(UnknownHostException::class.java) { router.dns.lookup(name) }
        }
    }
}

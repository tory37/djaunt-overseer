package com.djaunt.overseer.mobile.api

import android.app.Application
import android.net.ConnectivityManager
import android.net.IpPrefix
import android.net.LinkAddress
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkCapabilities.TRANSPORT_VPN
import android.net.NetworkCapabilities.TRANSPORT_WIFI
import android.net.RouteInfo
import androidx.test.core.app.ApplicationProvider
import java.net.InetAddress
import java.net.Socket
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowConnectivityManager
import org.robolectric.shadows.ShadowNetwork
import org.robolectric.shadows.ShadowNetworkCapabilities
import org.robolectric.util.ReflectionHelpers

private const val PEER = "100.101.102.103"
private const val PEER_V6 = "fd7a:115c:a1e0::7"

private fun routeOf(prefix: String, networkInterface: String?, type: Int = RouteInfo.RTN_UNICAST): RouteInfo {
    val (address, length) = prefix.split('/')
    return RouteInfo::class.java
        .getConstructor(IpPrefix::class.java, InetAddress::class.java, String::class.java, Int::class.javaPrimitiveType)
        .newInstance(IpPrefix(InetAddress.getByName(address), length.toInt()), null, networkInterface, type)
}

private fun linkOf(vararg routes: RouteInfo, address: String = "100.64.0.1") = LinkProperties().apply {
    interfaceName = "tun0"
    val constructor = LinkAddress::class.java.getConstructor(InetAddress::class.java, Int::class.javaPrimitiveType)
    setLinkAddresses(listOf(constructor.newInstance(InetAddress.getByName(address), 32)))
    ReflectionHelpers.getField<MutableList<RouteInfo>>(this, "mRoutes").addAll(routes)
}

/** Robolectric's own shadow keeps the callbacks for the default network and for any network in one set. */
@Implements(ConnectivityManager::class)
class DefaultCallbacksShadow : ShadowConnectivityManager() {
    val defaultCallbacks = mutableSetOf<ConnectivityManager.NetworkCallback>()

    @Implementation
    override fun registerDefaultNetworkCallback(networkCallback: ConnectivityManager.NetworkCallback) {
        defaultCallbacks += networkCallback
        super.registerDefaultNetworkCallback(networkCallback)
    }
}

@RunWith(RobolectricTestRunner::class)@Config(application = Application::class, shadows = [DefaultCallbacksShadow::class])
class TailscaleWatchTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val shadow = Shadow.extract<DefaultCallbacksShadow>(connectivity)
    private val wifi: Network by lazy { requireNotNull(connectivity.activeNetwork) }

    @Before
    fun onlyWifi() {
        shadow.setNetworkCapabilities(wifi, capabilitiesOf(TRANSPORT_WIFI))
    }

    private fun capabilitiesOf(transport: Int): NetworkCapabilities =
        ShadowNetworkCapabilities.newInstance().also { shadowOf(it).addTransportType(transport) }

    private fun hasRoute(address: String, vararg routes: RouteInfo) =
        AndroidVpnNetwork(ShadowNetwork.newInstance(7), linkOf(*routes)).hasRouteTo(InetAddress.getByName(address))

    private fun TailscaleWatch.isOnNow() = runBlocking { isOn.first() }

    private fun becomeDefault(network: Network, transport: Int, link: LinkProperties) = shadow.defaultCallbacks.forEach {
        it.onAvailable(network)
        it.onCapabilitiesChanged(network, capabilitiesOf(transport))
        it.onLinkPropertiesChanged(network, link)
    }

    @Test
    fun aRouteIntoTheTunnelReachesThePeer() {
        for (prefix in listOf("$PEER/32", "100.64.0.0/10", "0.0.0.0/0")) {
            assertTrue(prefix, hasRoute(PEER, routeOf(prefix, "tun0")))
        }
        for (prefix in listOf("$PEER_V6/128", "fd7a:115c:a1e0::/48", "::/0")) {
            assertTrue(prefix, hasRoute(PEER_V6, routeOf(prefix, "tun0")))
        }
    }

    @Test
    fun noRouteOrOneOfAnotherInterfaceDoesNot() {
        assertFalse(hasRoute(PEER))
        assertFalse(hasRoute(PEER, routeOf("100.64.0.9/32", "tun0"), routeOf("::/0", "tun0")))
        assertFalse(hasRoute(PEER_V6, routeOf("0.0.0.0/0", "tun0")))
        assertFalse(hasRoute(PEER, routeOf("100.64.0.0/10", "wlan0")))
        assertFalse(hasRoute(PEER, routeOf("100.64.0.0/10", null)))
    }

    @Test
    fun theMostExactRouteDecides() {
        val everything = routeOf("0.0.0.0/0", "tun0")
        for (type in listOf(RouteInfo.RTN_THROW, RouteInfo.RTN_UNREACHABLE)) {
            assertFalse(hasRoute(PEER, everything, routeOf("100.64.0.0/10", "tun0", type)))
            assertTrue(hasRoute(PEER, routeOf("0.0.0.0/0", "tun0", type), routeOf("$PEER/32", "tun0")))
        }
        assertFalse(hasRoute(PEER, everything, routeOf("$PEER/32", "wlan0")))
    }

    @Suppress("DEPRECATION")
    @Test
    fun aVpnThatLeavesThisAppOutDoesNotCount() {
        val excluding = ShadowNetwork.newInstance(50)
        shadow.addNetwork(excluding, null)
        shadow.setNetworkCapabilities(excluding, capabilitiesOf(TRANSPORT_VPN))
        shadow.setLinkProperties(excluding, linkOf(routeOf("100.64.0.0/10", "tun0")))
        assertTrue(excluding in connectivity.allNetworks)
        val watch = TailscaleWatch(context)
        assertNull(watch.vpn.value)
        assertFalse(watch.isOnNow())
    }

    @Test
    fun theVpnThatCarriesTheAppCountsAtOnce() {
        shadow.setNetworkCapabilities(wifi, capabilitiesOf(TRANSPORT_VPN))
        shadow.setLinkProperties(wifi, linkOf())
        assertEquals(wifi.networkHandle, TailscaleWatch(context).vpn.value?.id)
        shadow.setLinkProperties(wifi, linkOf(address = "10.0.0.2"))
        assertNull(TailscaleWatch(context).vpn.value)
    }

    @Test
    fun itListensToTheAppsDefaultNetworkOnly() {
        TailscaleWatch(context)
        assertEquals(1, shadow.defaultCallbacks.size)
        assertEquals(shadow.defaultCallbacks, shadow.networkCallbacks)
    }

    @Test
    fun itFollowsTheVpnAsItComesChangesAndGoes() {
        val watch = TailscaleWatch(context)
        val peer = InetAddress.getByName(PEER)
        val first = ShadowNetwork.newInstance(50)
        val second = ShadowNetwork.newInstance(51)
        becomeDefault(first, TRANSPORT_VPN, linkOf())
        assertEquals(first.networkHandle, watch.vpn.value?.id)
        assertFalse(watch.vpn.value!!.hasRouteTo(peer))
        shadow.networkCallbacks.forEach { it.onLinkPropertiesChanged(first, linkOf(routeOf("$PEER/32", "tun0"))) }
        assertTrue(watch.vpn.value!!.hasRouteTo(peer))
        assertTrue(watch.isOnNow())

        becomeDefault(second, TRANSPORT_VPN, linkOf())
        assertEquals(second.networkHandle, watch.vpn.value?.id)
        val socket = Socket()
        watch.vpn.value!!.bind(socket)
        assertTrue(shadowOf(second).isSocketBound(socket))

        becomeDefault(wifi, TRANSPORT_WIFI, linkOf())
        assertNull(watch.vpn.value)
        becomeDefault(second, TRANSPORT_VPN, linkOf())
        shadow.networkCallbacks.forEach { it.onLost(second) }
        assertFalse(watch.isOnNow())
    }
}

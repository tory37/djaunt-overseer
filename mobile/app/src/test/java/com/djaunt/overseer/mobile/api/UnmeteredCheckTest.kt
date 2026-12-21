package com.djaunt.overseer.mobile.api

import android.app.Application
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.NetworkCapabilities.NET_CAPABILITY_IMS
import android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET
import android.net.NetworkCapabilities.NET_CAPABILITY_NOT_METERED
import android.net.NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED
import android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED
import android.net.NetworkCapabilities.TRANSPORT_CELLULAR
import android.net.NetworkCapabilities.TRANSPORT_VPN
import android.net.NetworkCapabilities.TRANSPORT_WIFI
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNetwork
import org.robolectric.shadows.ShadowNetworkCapabilities

private val INTERNET = intArrayOf(NET_CAPABILITY_INTERNET, NET_CAPABILITY_NOT_RESTRICTED, NET_CAPABILITY_VALIDATED)

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class UnmeteredCheckTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val connectivity = shadowOf(context.getSystemService(ConnectivityManager::class.java))
    private var nextNetworkId = 100

    @Before
    fun noNetworks() = connectivity.clearAllNetworks()

    private fun network(transport: Int, vararg capabilities: Int) {
        val network = ShadowNetwork.newInstance(nextNetworkId++)
        val networkCapabilities = ShadowNetworkCapabilities.newInstance().also { shadowOf(it).clearCapabilities() }
        shadowOf(networkCapabilities).addTransportType(transport)
        capabilities.forEach { shadowOf(networkCapabilities).addCapability(it) }
        connectivity.addNetwork(network, null)
        connectivity.setNetworkCapabilities(network, networkCapabilities)
    }

    private fun isUnmetered() = UnmeteredCheck(context).isUnmetered()

    @Test
    fun noNetworkIsNotUnmetered() = assertFalse(isUnmetered())

    @Test
    fun mobileDataWithTheCarriersImsNetworkIsMetered() {
        network(TRANSPORT_CELLULAR, *INTERNET)
        network(TRANSPORT_CELLULAR, NET_CAPABILITY_IMS, NET_CAPABILITY_VALIDATED, NET_CAPABILITY_NOT_METERED)
        assertFalse(isUnmetered())
    }

    @Test
    fun wiFiUnderTheVpnIsUnmetered() {
        network(TRANSPORT_VPN, *INTERNET, NET_CAPABILITY_NOT_METERED)
        network(TRANSPORT_WIFI, *INTERNET, NET_CAPABILITY_NOT_METERED)
        assertTrue(isUnmetered())
    }

    @Test
    fun mobileDataUnderAnUnmeteredVpnIsMetered() {
        network(TRANSPORT_VPN, *INTERNET, NET_CAPABILITY_NOT_METERED)
        network(TRANSPORT_CELLULAR, *INTERNET)
        assertFalse(isUnmetered())
    }

    @Test
    fun meteredWiFiIsMetered() {
        network(TRANSPORT_WIFI, *INTERNET)
        assertFalse(isUnmetered())
    }

    @Test
    fun wiFiBesideMobileDataIsUnmetered() {
        network(TRANSPORT_CELLULAR, *INTERNET)
        network(TRANSPORT_WIFI, *INTERNET, NET_CAPABILITY_NOT_METERED)
        assertTrue(isUnmetered())
    }
}

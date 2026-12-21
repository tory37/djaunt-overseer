package com.djaunt.overseer.mobile.api

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities

/**
 * Whether the phone's own network is free to use, such as Wi-Fi. It looks under the VPN, because Tailscale's VPN network can say it
 * is unmetered while the phone runs on mobile data. Android routes through an unmetered network when it has one.
 */
class UnmeteredCheck(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)

    @Suppress("DEPRECATION")
    fun isUnmetered(): Boolean = connectivity.allNetworks.any { network ->
        val capabilities = connectivity.getNetworkCapabilities(network) ?: return@any false
        !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }
}

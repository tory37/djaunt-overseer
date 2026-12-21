package com.djaunt.overseer.mobile.api

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities

/**
 * Whether the phone's own network is free to use, such as Wi-Fi. It looks under the VPN, because Tailscale's VPN network can say it
 * is unmetered while the phone runs on mobile data. An app can't see which network carries the VPN, so any unmetered network to the
 * internet counts: Android sends traffic over validated Wi-Fi when it has it, even while mobile data stays up.
 */
class UnmeteredCheck(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)

    @Suppress("DEPRECATION")
    fun isUnmetered(): Boolean = connectivity.allNetworks.any { network ->
        connectivity.getNetworkCapabilities(network)?.let(::isFreeInternet) == true
    }
}

// A carrier's IMS network can be unmetered and validated but carries no app traffic: INTERNET and NOT_RESTRICTED rule it out.
private fun isFreeInternet(capabilities: NetworkCapabilities) =
    !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED) &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)

package com.djaunt.overseer.mobile.api

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Whether a VPN runs on the phone. Android doesn't say which app runs it, so true doesn't prove that it is Tailscale, but false
 * proves that Tailscale is off.
 */
class TailscaleWatch(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val vpnNetworks = mutableSetOf<Network>()
    private val _isOn = MutableStateFlow(hasVpnNow())
    val isOn: StateFlow<Boolean> = _isOn

    init {
        val anyVpn = NetworkRequest.Builder().clearCapabilities().addTransportType(NetworkCapabilities.TRANSPORT_VPN).build()
        connectivity.registerNetworkCallback(anyVpn, object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = change { add(network) }

            override fun onLost(network: Network) = change { remove(network) }
        })
    }

    private fun change(update: MutableSet<Network>.() -> Unit) = synchronized(vpnNetworks) {
        vpnNetworks.update()
        _isOn.value = vpnNetworks.isNotEmpty()
    }

    @Suppress("DEPRECATION")
    private fun hasVpnNow() = connectivity.allNetworks.any {
        connectivity.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
    }
}

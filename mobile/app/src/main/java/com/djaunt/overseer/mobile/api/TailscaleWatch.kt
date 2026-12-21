package com.djaunt.overseer.mobile.api

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

/**
 * The VPN with one of Tailscale's addresses that carries this app's traffic. Android doesn't say which app runs it, so it isn't
 * proven to be Tailscale, but none proves that Tailscale is off. Only the app's own default network is asked: it is the VPN
 * exactly when the VPN applies to this app, while Android's list of all networks also has VPNs that leave this app out.
 */
class TailscaleWatch(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val _vpn = MutableStateFlow(vpnNow())
    val vpn: StateFlow<VpnNetwork?> = _vpn
    val isOn: Flow<Boolean> = vpn.map { it != null }.distinctUntilChanged()

    init {
        connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            private var isVpn = false

            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                isVpn = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                if (!isVpn) {
                    _vpn.value = null
                }
            }

            override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
                _vpn.value = if (isVpn) tailscaleOn(network, properties) else null
            }

            override fun onLost(network: Network) {
                _vpn.value = null
            }
        })
    }

    private fun vpnNow(): VpnNetwork? {
        val network = connectivity.activeNetwork ?: return null
        val isVpn = connectivity.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
        return if (isVpn) connectivity.getLinkProperties(network)?.let { tailscaleOn(network, it) } else null
    }
}

private fun tailscaleOn(network: Network, properties: LinkProperties): VpnNetwork? =
    AndroidVpnNetwork(network, properties).takeIf { properties.linkAddresses.any { isTailscaleAddress(it.address) } }

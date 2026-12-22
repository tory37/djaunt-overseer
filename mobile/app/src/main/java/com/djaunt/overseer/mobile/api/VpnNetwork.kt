package com.djaunt.overseer.mobile.api

import android.net.LinkProperties
import android.net.Network
import android.net.RouteInfo
import android.os.Build
import java.net.InetAddress
import java.net.Socket

/** A VPN as Android last described it. Another [id] is another VPN network, even from the same app. */
interface VpnNetwork {
    val id: Long

    fun lookUp(name: String): List<InetAddress>

    /** Without a route, Android sends even a bound socket over Wi-Fi or mobile data. */
    fun hasRouteTo(address: InetAddress): Boolean

    fun isOwnAddress(address: InetAddress): Boolean

    /** Fails when the VPN doesn't apply to this app. */
    fun bind(socket: Socket)
}

data class AndroidVpnNetwork(private val network: Network, private val properties: LinkProperties) : VpnNetwork {
    override val id = network.networkHandle

    override fun lookUp(name: String) = network.getAllByName(name).toList()

    override fun hasRouteTo(address: InetAddress): Boolean {
        val matching = properties.routes.filter { it.matches(address) }
        val longestPrefix = matching.maxOfOrNull { it.destination.prefixLength } ?: return false
        return matching.filter { it.destination.prefixLength == longestPrefix }.all(::leadsIntoTunnel)
    }

    override fun isOwnAddress(address: InetAddress) = properties.linkAddresses.any { it.address == address }

    override fun bind(socket: Socket) = network.bindSocket(socket)

    // Before Android 13 a VPN can't leave out a route, and an address family it blocks fails to connect by itself.
    private fun leadsIntoTunnel(route: RouteInfo) = route.`interface` != null && route.`interface` == properties.interfaceName &&
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || route.type == RouteInfo.RTN_UNICAST)
}

package com.djaunt.overseer.mobile.api

import java.io.IOException
import java.net.InetAddress
import java.net.UnknownHostException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.Dns

private const val ROUTE_NAME_PREFIX = "address-"
private const val ROUTE_NAME_SUFFIX = ".ts.net"

/** [baseUrl] names the dialed address in a way Android's cleartext rule allows. [hostHeader] is what the host checks. */
data class HostRoute(val baseUrl: String, val hostHeader: String)

/**
 * Finds the address to dial, and allows only Tailscale's own ranges, where the traffic is encrypted. Android's rule for plain
 * HTTP takes names only, never an address range, so every address is dialed under a made-up ts.net name that [dns] turns back
 * into it. Outside the VPN, a ts.net name or a 100.64.0.0/10 address could belong to someone else, so names are looked up and
 * connections opened through [vpn] only.
 */
class HostRouter(
    private val vpn: StateFlow<VpnNetwork?>,
    private val isAllowed: (InetAddress) -> Boolean = ::isTailscaleAddress,
) {
    val socketFactory = VpnSocketFactory(vpn)

    val dns = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            val hex = hostname.removePrefix(ROUTE_NAME_PREFIX).removeSuffix(ROUTE_NAME_SUFFIX)
            val address = runCatching { InetAddress.getByAddress(hex.chunked(2) { it.toString().toInt(16).toByte() }.toByteArray()) }
            return listOf(address.getOrNull()?.takeIf(isAllowed) ?: throw UnknownHostException("not a Tailscale address"))
        }
    }

    suspend fun routeTo(host: HostAddress): HostRoute {
        val network = vpn.value ?: throw HostException(HostFailure.TailscaleOff)
        val namedAddress = host.name?.let { addressOfName(it, network) }
        if (host.name != null && namedAddress != null) {
            return route(namedAddress, host.name, host.port)
        }
        val address = host.address?.let(::tailscaleAddressOf)?.takeIf(network::hasRouteTo) ?: throw HostException(HostFailure.Unreachable)
        return route(address, if (':' in host.address) "[${host.address}]" else host.address, host.port)
    }

    private suspend fun addressOfName(name: String, network: VpnNetwork): InetAddress? = withContext(Dispatchers.IO) {
        try {
            network.lookUp(name).filter { isAllowed(it) && network.hasRouteTo(it) }.minByOrNull { it.address.size }
        } catch (_: IOException) {
            null
        }
    }

    private fun route(address: InetAddress, hostName: String, port: Int): HostRoute {
        val hex = address.address.joinToString("") { "%02x".format(it) }
        return HostRoute("http://$ROUTE_NAME_PREFIX$hex$ROUTE_NAME_SUFFIX:$port", "$hostName:$port")
    }
}

package com.djaunt.overseer.mobile.api

import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketAddress
import java.util.concurrent.ConcurrentHashMap
import javax.net.SocketFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/** Its sockets connect through the VPN of that moment, or not at all. They end when the VPN no longer carries them. */
class VpnSocketFactory(private val vpn: StateFlow<VpnNetwork?>, scope: CoroutineScope) : SocketFactory() {
    private val openSockets = ConcurrentHashMap.newKeySet<VpnSocket>()

    init {
        scope.launch { vpn.collect { closeStranded() } }
    }

    override fun createSocket(): Socket = VpnSocket()

    override fun createSocket(host: String, port: Int) = throw UnsupportedOperationException()

    override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int) = throw UnsupportedOperationException()

    override fun createSocket(host: InetAddress, port: Int) = throw UnsupportedOperationException()

    override fun createSocket(host: InetAddress, port: Int, localHost: InetAddress, localPort: Int) = throw UnsupportedOperationException()

    private fun closeStranded() = openSockets.filterNot { it.isCarried() }.forEach { runCatching { it.close() } }

    private inner class VpnSocket : Socket() {
        @Volatile
        private var usedVpn: VpnNetwork? = null

        @Volatile
        private var destination: InetAddress? = null

        override fun connect(endpoint: SocketAddress, timeout: Int) {
            val address = (endpoint as InetSocketAddress).address
            val current = vpn.value?.takeIf { it.hasRouteTo(address) } ?: throw ConnectException("no VPN route")
            current.bind(this)
            usedVpn = current
            destination = address
            openSockets += this
            super.connect(endpoint, timeout)
            // The route can go away while connecting. The phone's end then has the address of another network.
            if (!isCarried() || vpn.value?.isOwnAddress(localAddress) != true) {
                close()
                throw ConnectException("connected outside the VPN")
            }
        }

        fun isCarried(): Boolean {
            val current = vpn.value ?: return false
            return current.id == usedVpn?.id && destination?.let(current::hasRouteTo) == true
        }

        override fun close() {
            openSockets -= this
            super.close()
        }
    }
}

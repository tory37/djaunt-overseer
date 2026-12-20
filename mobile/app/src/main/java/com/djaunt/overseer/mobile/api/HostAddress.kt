package com.djaunt.overseer.mobile.api

import java.net.Inet4Address
import java.net.InetAddress

private val NAME_LABEL = Regex("[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?")
private const val TAILNET_SUFFIX = ".ts.net"
private val IPV4_PATTERN = Regex("""\d{1,3}(\.\d{1,3}){3}""")
private val IPV6_PATTERN = Regex("[0-9a-fA-F:]+:[0-9a-fA-F:]*")
private val TAILSCALE_IPV6_PREFIX = byteArrayOf(0xfd.toByte(), 0x7a, 0x11, 0x5c, 0xa1.toByte(), 0xe0.toByte())

/** Where a paired computer is on the tailnet. At least one of [name] and [address] is set. */
data class HostAddress(val name: String?, val address: String?, val port: Int)

fun isTailnetName(name: String): Boolean =
    name.endsWith(TAILNET_SUFFIX) && name.length <= 253 && name.split('.').all { NAME_LABEL.matches(it) }

/** 100.64.0.0/10 or fd7a:115c:a1e0::/48, the ranges Tailscale gives its devices. */
fun isTailscaleAddress(address: InetAddress): Boolean {
    val bytes = address.address
    return if (address is Inet4Address) {
        bytes[0].toInt() == 100 && (bytes[1].toInt() and 0xc0) == 64
    } else {
        bytes.copyOf(TAILSCALE_IPV6_PREFIX.size).contentEquals(TAILSCALE_IPV6_PREFIX)
    }
}

/** Reads an address without ever asking DNS. Null when it is not one of Tailscale's. */
fun tailscaleAddressOf(text: String): InetAddress? {
    if (!IPV4_PATTERN.matches(text) && !IPV6_PATTERN.matches(text)) {
        return null
    }
    return runCatching { InetAddress.getByName(text) }.getOrNull()?.takeIf(::isTailscaleAddress)
}

fun hostAddressOf(host: String, address: String?, port: Int): HostAddress? {
    val name = host.lowercase().trimEnd('.')
    val fallbackAddress = address?.takeIf { tailscaleAddressOf(it) != null }
    return when {
        port !in 1..65535 -> null
        address != null && fallbackAddress == null -> null
        isTailnetName(name) -> HostAddress(name, fallbackAddress, port)
        tailscaleAddressOf(host) != null -> HostAddress(null, host, port)
        else -> null
    }
}

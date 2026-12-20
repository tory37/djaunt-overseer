package com.djaunt.overseer.mobile.pairing

import com.djaunt.overseer.mobile.api.DEFAULT_PORT
import com.djaunt.overseer.mobile.api.HostAddress
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PROTOCOL_VERSION
import com.djaunt.overseer.mobile.api.hostAddressOf
import java.net.URLDecoder

private const val LINK_PREFIX = "overseer://pair?"
private val SECRET_PATTERN = Regex("[A-Za-z0-9_-]{1,200}")

/** Where to pair and the one-time secret. Whether it is too old is the host's call, because the phone's clock can be wrong. */
data class PairingOffer(val host: HostAddress, val secret: String) {
    override fun toString() = "PairingOffer"
}

sealed interface PairingInput {
    data class Valid(val offer: PairingOffer) : PairingInput

    data class Invalid(val problem: PairingProblem) : PairingInput
}

sealed interface PairingProblem {
    data object NotAPairingCode : PairingProblem

    /** The address is neither a ts.net name nor an address from Tailscale's ranges. */
    data object NotOnTailscale : PairingProblem

    /** Used, replaced, withdrawn or older than 5 minutes. */
    data object CodeExpired : PairingProblem

    data class Failed(val failure: HostFailure) : PairingProblem
}

fun parsePairingLink(text: String): PairingInput {
    val link = text.trim()
    val fields = if (link.startsWith(LINK_PREFIX, ignoreCase = true)) fieldsOf(link.drop(LINK_PREFIX.length)) else null
    val version = fields?.get("v")?.toIntOrNull()
    val host = fields?.get("host")
    val port = fields?.get("port")?.toIntOrNull()
    val secret = fields?.get("secret")
    return when {
        version != null && version > PROTOCOL_VERSION -> PairingInput.Invalid(PairingProblem.Failed(HostFailure.AppTooOld))
        version != null && version < PROTOCOL_VERSION -> PairingInput.Invalid(PairingProblem.Failed(HostFailure.HostTooOld))
        version == null || host == null || port == null || secret == null || !SECRET_PATTERN.matches(secret) ->
            PairingInput.Invalid(PairingProblem.NotAPairingCode)
        else -> offerOf(hostAddressOf(host, fields["address"], port), secret)
    }
}

/** [address] is `name`, `name:port` or an IP address. Either field also takes the whole pairing link. */
fun parseManualPairing(address: String, code: String): PairingInput {
    val pastedLink = listOf(address, code).find { it.trim().startsWith(LINK_PREFIX, ignoreCase = true) }
    if (pastedLink != null) {
        return parsePairingLink(pastedLink)
    }
    if (!SECRET_PATTERN.matches(code.trim())) {
        return PairingInput.Invalid(PairingProblem.NotAPairingCode)
    }
    return offerOf(hostAddressOfText(address.trim()), code.trim())
}

private fun offerOf(host: HostAddress?, secret: String): PairingInput =
    if (host == null) PairingInput.Invalid(PairingProblem.NotOnTailscale) else PairingInput.Valid(PairingOffer(host, secret))

private fun hostAddressOfText(text: String): HostAddress? {
    val bracketed = Regex("""\[([^\]]+)](?::(\d+))?""").matchEntire(text)
    val (host, port) = when {
        bracketed != null -> bracketed.destructured.let { (address, port) -> address to port }
        text.count { it == ':' } == 1 -> text.substringBefore(':') to text.substringAfter(':')
        else -> text to ""
    }
    val portNumber = if (port.isEmpty()) DEFAULT_PORT else port.toIntOrNull() ?: return null
    return hostAddressOf(host, address = null, portNumber)
}

private fun fieldsOf(query: String): Map<String, String>? = runCatching {
    query.split('&').associate { URLDecoder.decode(it.substringBefore('='), "UTF-8") to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8") }
}.getOrNull()

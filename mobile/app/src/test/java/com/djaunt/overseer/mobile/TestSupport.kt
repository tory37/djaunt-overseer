package com.djaunt.overseer.mobile

import com.djaunt.overseer.mobile.api.HostAddress
import com.djaunt.overseer.mobile.api.HostClient
import com.djaunt.overseer.mobile.api.HostRouter
import com.djaunt.overseer.mobile.api.VpnNetwork
import com.djaunt.overseer.mobile.pairing.TokenCipher
import java.net.InetAddress
import java.net.Socket
import java.net.UnknownHostException
import java.util.concurrent.Executors
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.rules.TestWatcher
import org.junit.runner.Description

const val PC_NAME = "pc.example.ts.net"
const val PC_ADDRESS = "100.101.102.103"

fun testHost(port: Int = 47653) = HostAddress(PC_NAME, PC_ADDRESS, port)

/** Sends everything to this computer, as the fake Tailscale does. */
fun localClient() = HostClient(HostRouter(MutableStateFlow(FakeVpn()), CoroutineScope(Dispatchers.Unconfined), isAllowed = { true }))

/** By default every name is this computer, and everything goes. */
class FakeVpn(
    override val id: Long = 1,
    private val ownAddress: String = "127.0.0.1",
    private val hasRoute: (InetAddress) -> Boolean = { true },
    private val answer: (String) -> List<String> = { listOf("127.0.0.1") },
) : VpnNetwork {
    val boundSockets = mutableListOf<Socket>()

    override fun lookUp(name: String) = answer(name).map { InetAddress.getByName(it) }.ifEmpty { throw UnknownHostException(name) }

    override fun hasRouteTo(address: InetAddress) = hasRoute(address)

    override fun isOwnAddress(address: InetAddress) = address.hostAddress == ownAddress

    override fun bind(socket: Socket) {
        boundSockets += socket
    }
}

fun testCipher(keyByte: Byte = 1) = TokenCipher { SecretKeySpec(ByteArray(32) { keyByte }, "AES") }

class MainDispatcherRule(val dispatcher: CoroutineDispatcher = UnconfinedTestDispatcher()) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(dispatcher)

    override fun finished(description: Description) = Dispatchers.resetMain()
}

fun singleThreadDispatcher(): CoroutineDispatcher =
    Executors.newSingleThreadExecutor { Thread(it).apply { isDaemon = true } }.asCoroutineDispatcher()

fun <T> Flow<T>.awaitState(what: String, isWanted: (T) -> Boolean): T = runBlocking {
    try {
        withTimeout(30_000) { first(isWanted) }
    } catch (error: kotlinx.coroutines.TimeoutCancellationException) {
        throw AssertionError("Timed out waiting for $what. The state was ${withTimeout(1_000) { first() }}", error)
    }
}

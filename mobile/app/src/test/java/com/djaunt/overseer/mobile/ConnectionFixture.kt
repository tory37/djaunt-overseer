package com.djaunt.overseer.mobile

import com.djaunt.overseer.mobile.api.PairAnswer
import com.djaunt.overseer.mobile.connection.AskDesk
import com.djaunt.overseer.mobile.connection.FileCache
import com.djaunt.overseer.mobile.connection.FileTray
import com.djaunt.overseer.mobile.connection.HostConnection
import com.djaunt.overseer.mobile.connection.OutboxFile
import com.djaunt.overseer.mobile.connection.PromptOutbox
import com.djaunt.overseer.mobile.connection.ReconnectDelays
import com.djaunt.overseer.mobile.pairing.PairedPcStore
import java.io.File
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher

/** The shared connection to a fake computer, in virtual time. */
class ConnectionFixture(private val test: TestScope, private val dir: File, isPaired: Boolean = true) {
    val api = FakeHostApi()
    val store = PairedPcStore(dir.resolve("pcs.json"), testCipher())
    val isActive = MutableStateFlow(true)
    val isTailscaleOn = MutableStateFlow(true)
    val pcId: String? = if (isPaired) store.add(testHost(), PairAnswer("phone-1", "token", "PC", 1)).id else null
    var phoneNowMs = 42L
    val fileCache = FileCache(dir.resolve("files"), dir.resolve("shared"), diskDispatcher = UnconfinedTestDispatcher(test.testScheduler))
    var onRevoked: suspend () -> Unit = fileCache::clear
    val connection = HostConnection(
        store,
        apiOf = { pc -> api.takeIf { store.tokenOf(pc.id) != null } },
        isActive = isActive,
        isTailscaleOn = isTailscaleOn,
        onRevoked = { onRevoked() },
        scope = test.backgroundScope,
        delays = ReconnectDelays(firstMs = 1_000, longestMs = 30_000),
        nowMs = { phoneNowMs },
    )
    val outbox = openOutbox()
    val askDesk = AskDesk(test.backgroundScope, connection, apiOf = { api })
    val fileTray = FileTray(test.backgroundScope, apiOf = { api })

    /** A second one finds what the first left, as after Android ended the app. */
    var isWorking = false

    fun openOutbox() =
        PromptOutbox(test.backgroundScope, OutboxFile(dir.resolve("outbox.json")), apiOf = { api }, isWorking = { _, _ -> isWorking }, nowMs = { phoneNowMs })
}

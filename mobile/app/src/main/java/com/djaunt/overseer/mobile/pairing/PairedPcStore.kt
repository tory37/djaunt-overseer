package com.djaunt.overseer.mobile.pairing

import com.djaunt.overseer.mobile.api.AccessToken
import com.djaunt.overseer.mobile.api.HostAddress
import com.djaunt.overseer.mobile.api.HostJson
import com.djaunt.overseer.mobile.api.PairAnswer
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.GeneralSecurityException
import java.security.ProviderException
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

/** [phoneId] is the computer's name for this phone since the last pairing. [needsPairing]: the computer revoked this phone, or the phone lost its key. */
data class PairedPc(
    val id: String,
    val name: String,
    val computerName: String,
    val host: HostAddress,
    val phoneId: String,
    val needsPairing: Boolean,
)

data class PairedPcs(val pcs: List<PairedPc> = emptyList(), val selectedId: String? = null) {
    val selected: PairedPc?
        get() = pcs.find { it.id == selectedId }
}

@Serializable
private data class SavedPc(
    val id: String,
    val customName: String? = null,
    val computerName: String,
    val hostName: String? = null,
    val address: String? = null,
    val port: Int,
    val phoneId: String,
    val encryptedToken: String? = null,
)

@Serializable
private data class SavedPcs(val pcs: List<SavedPc> = emptyList(), val selectedId: String? = null)

class PairedPcStore(private val file: File, private val cipher: TokenCipher) {
    private var saved = read()
    private val _state = MutableStateFlow(saved.described())
    val state: StateFlow<PairedPcs> = _state

    /** Adds and selects the computer. Pairing one again keeps its place and the name the user gave it. */
    fun add(host: HostAddress, answer: PairAnswer): PairedPc {
        val earlier = saved.pcs.find { it.port == host.port && isSameHost(it, host) }
        val id = earlier?.id ?: UUID.randomUUID().toString()
        val encryptedToken = cipher.encrypt(AccessToken(answer.token), id)
        val pc = SavedPc(id, earlier?.customName, answer.computerName, host.name, host.address, host.port, answer.phoneId, encryptedToken)
        val pcs = if (earlier == null) saved.pcs + pc else saved.pcs.map { if (it.id == id) pc else it }
        save(SavedPcs(pcs, selectedId = id))
        return pc.described()
    }

    fun select(id: String) {
        if (saved.pcs.any { it.id == id }) {
            save(saved.copy(selectedId = id))
        }
    }

    /** A blank name brings back the computer's own. */
    fun rename(id: String, name: String) = change(id) { it.copy(customName = name.trim().ifEmpty { null }) }

    /** False when the token is only out of reach for now, because Android's keystore failed. */
    fun forgetLostToken(id: String): Boolean {
        val isLost = try {
            decryptedTokenOf(id) == null
        } catch (_: GeneralSecurityException) {
            false
        } catch (_: ProviderException) {
            false
        }
        if (isLost) {
            forgetToken(id)
        }
        return isLost
    }

    fun forgetToken(id: String) = change(id) { it.copy(encryptedToken = null) }

    fun unpair(id: String) {
        val pcs = saved.pcs.filter { it.id != id }
        save(SavedPcs(pcs, if (saved.selectedId == id) pcs.firstOrNull()?.id else saved.selectedId))
    }

    fun tokenOf(id: String): AccessToken? = try {
        decryptedTokenOf(id)
    } catch (_: GeneralSecurityException) {
        null
    } catch (_: ProviderException) {
        null
    }

    private fun decryptedTokenOf(id: String): AccessToken? =
        saved.pcs.find { it.id == id }?.encryptedToken?.let { cipher.decrypt(it, id) }

    private fun change(id: String, update: (SavedPc) -> SavedPc) =
        save(saved.copy(pcs = saved.pcs.map { if (it.id == id) update(it) else it }))

    // The name is what gets dialed. A code with another name and this computer's address must not take its place.
    private fun isSameHost(pc: SavedPc, host: HostAddress) =
        if (host.name != null && pc.hostName != null) pc.hostName == host.name else host.address != null && pc.address == host.address

    @Synchronized
    private fun save(changed: SavedPcs) {
        val unfinished = File("${file.path}.tmp")
        unfinished.writeText(HostJson.encodeToString(changed))
        Files.move(unfinished.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        saved = changed
        _state.value = changed.described()
    }

    private fun read(): SavedPcs = try {
        HostJson.decodeFromString(file.readText())
    } catch (_: IOException) {
        SavedPcs()
    } catch (_: SerializationException) {
        SavedPcs()
    }

    private fun SavedPcs.described() = PairedPcs(pcs.map { it.described() }, selectedId)

    private fun SavedPc.described() =
        PairedPc(id, customName ?: computerName, computerName, HostAddress(hostName, address, port), phoneId, encryptedToken == null)
}

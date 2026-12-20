package com.djaunt.overseer.mobile.pairing

import com.djaunt.overseer.mobile.api.AccessToken
import com.djaunt.overseer.mobile.api.HostAddress
import com.djaunt.overseer.mobile.api.PairAnswer
import com.djaunt.overseer.mobile.testCipher
import com.djaunt.overseer.mobile.testHost
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PairedPcStoreTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val file by lazy { folder.root.resolve("pcs.json") }
    private val laptop = HostAddress("laptop.example.ts.net", "100.64.0.9", 47653)

    private fun openStore(cipher: TokenCipher = testCipher()) = PairedPcStore(file, cipher)

    private fun answer(token: String, computerName: String = "PC", phoneId: String = "phone-1") = PairAnswer(phoneId, token, computerName, 1)

    @Test
    fun aPairingSurvivesARestartAndItsTokenIsNeverReadableOnDisk() {
        val pc = openStore().add(testHost(), answer("phone.secret-token"))
        assertFalse(file.readText().contains("secret-token"))
        val reopened = openStore()
        assertEquals(PairedPcs(listOf(pc), pc.id), reopened.state.value)
        assertEquals("phone.secret-token", reopened.tokenOf(pc.id)?.value)
    }

    @Test
    fun aTokenWithoutItsKeyOrFromAnotherRecordIsUnreadable() {
        val pc = openStore().add(testHost(), answer("token"))
        assertNull(openStore(testCipher(keyByte = 2)).tokenOf(pc.id))
        val brokenStore = openStore(TokenCipher { throw java.security.ProviderException("busy") })
        assertNull(brokenStore.tokenOf(pc.id))
        assertEquals(false, brokenStore.forgetLostToken(pc.id))
        assertEquals("token", openStore().tokenOf(pc.id)?.value)
        val cipher = testCipher()
        val encrypted = cipher.encrypt(AccessToken("token"), "pc-1")
        assertEquals("token", cipher.decrypt(encrypted, "pc-1")?.value)
        assertNull(cipher.decrypt(encrypted, "pc-2"))
        assertNull(cipher.decrypt("not base64!", "pc-1"))
        assertNull(cipher.decrypt("AAAA", "pc-1"))
        assertNotEquals(encrypted, cipher.encrypt(AccessToken("token"), "pc-1"))
    }

    @Test
    fun severalComputersAreKeptSelectedRenamedAndUnpaired() {
        val store = openStore()
        val studio = store.add(testHost(), answer("one"))
        val second = store.add(laptop, answer("two", "LAPTOP"))
        assertEquals(second.id, store.state.value.selectedId)
        store.select(studio.id)
        store.select("no such computer")
        store.rename(studio.id, "  Studio ")
        assertEquals("Studio", store.state.value.selected?.name)
        assertEquals("PC", store.state.value.selected?.computerName)
        store.unpair(studio.id)
        assertEquals(second, openStore().state.value.selected)
        assertNull(store.tokenOf(studio.id))
        store.unpair(second.id)
        assertEquals(PairedPcs(), openStore().state.value)
    }

    @Test
    fun pairingAgainReplacesTheRecordAndKeepsItsName() {
        val store = openStore()
        val first = store.add(testHost(), answer("old"))
        store.rename(first.id, "Studio")
        store.forgetToken(first.id)
        assertTrue(store.state.value.selected!!.needsPairing)
        assertNull(store.tokenOf(first.id))
        val movedHost = testHost().copy(address = "100.64.0.77")
        val again = store.add(movedHost, answer("new", phoneId = "phone-2"))
        assertEquals(listOf(again), store.state.value.pcs)
        assertEquals(first.copy(name = "Studio", host = movedHost, phoneId = "phone-2"), again)
        assertEquals("new", store.tokenOf(first.id)?.value)
    }

    @Test
    fun aCodeWithAnotherNameNeverTakesAComputersPlace() {
        val store = openStore()
        val first = store.add(testHost(), answer("one"))
        val other = store.add(HostAddress("other.example.ts.net", testHost().address, testHost().port), answer("two"))
        assertEquals(listOf(first, other), store.state.value.pcs)
        assertEquals("one", store.tokenOf(first.id)?.value)
        val unnamed = store.add(HostAddress(null, "100.64.0.50", testHost().port), answer("three"))
        store.add(HostAddress("third.example.ts.net", "100.64.0.50", testHost().port), answer("four"))
        assertEquals("three", store.tokenOf(unnamed.id)?.value)
    }

    @Test
    fun aDamagedFileMeansNothingIsPaired() {
        file.writeText("{")
        assertEquals(PairedPcs(), openStore().state.value)
    }
}

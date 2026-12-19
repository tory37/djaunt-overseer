package com.djaunt.overseer.mobile.pairing

import com.djaunt.overseer.mobile.api.HostAddress
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.HostJson
import com.djaunt.overseer.mobile.repoDir
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class PairingLinkTest {
    private val sample = HostJson.parseToJsonElement(repoDir.resolve("host/test/fixtures/phone/api.json").readText())
        .jsonObject.getValue("pairingLink").jsonPrimitive.content
    private val sampleOffer = PairingOffer(HostAddress("pc.example.ts.net", "100.101.102.103", 47653), "one-time-secret")

    private fun problemOf(input: PairingInput) = (input as PairingInput.Invalid).problem

    @Test
    fun theHostsOwnSampleIsRead() {
        assertEquals(PairingInput.Valid(sampleOffer), parsePairingLink(sample))
        assertEquals(PairingInput.Valid(sampleOffer), parsePairingLink("  $sample\n"))
        assertFalse(sampleOffer.toString().contains("secret"))
        val bareAddress = parsePairingLink(sample.replace("host=pc.example.ts.net", "host=100.101.102.103")) as PairingInput.Valid
        assertEquals(HostAddress(null, "100.101.102.103", 47653), bareAddress.offer.host)
    }

    @Test
    fun otherCodesAndDamagedLinksAreRefused() {
        val damaged = listOf("", "https://example.com", "overseer://pair?", sample.replace("secret=", "s="), sample.replace("47653", "x"), "overseer://pair?v=1&host=%zz")
        assertEquals(damaged.map { PairingProblem.NotAPairingCode }, damaged.map { problemOf(parsePairingLink(it)) })
        val elsewhere = listOf("evil.example.com", "192.168.1.2", "pc.ts.net.evil.com").map { sample.replace("pc.example.ts.net", it) }
        assertEquals(elsewhere.map { PairingProblem.NotOnTailscale }, elsewhere.map { problemOf(parsePairingLink(it)) })
        assertEquals(PairingProblem.NotOnTailscale, problemOf(parsePairingLink(sample.replace("100.101.102.103", "8.8.8.8"))))
    }

    @Test
    fun aLinkFromAnotherVersionSaysWhichSideIsTooOld() {
        assertEquals(PairingProblem.Failed(HostFailure.AppTooOld), problemOf(parsePairingLink(sample.replace("v=1", "v=2"))))
        assertEquals(PairingProblem.Failed(HostFailure.HostTooOld), problemOf(parsePairingLink(sample.replace("v=1", "v=0"))))
    }

    @Test
    fun manualEntryTakesANameAnAddressOrTheWholeLink() {
        fun hostOf(address: String) = (parseManualPairing(address, " code ") as PairingInput.Valid).offer.host
        assertEquals(HostAddress("pc.example.ts.net", null, 47653), hostOf(" PC.example.ts.net "))
        assertEquals(HostAddress("pc.example.ts.net", null, 5000), hostOf("pc.example.ts.net:5000"))
        assertEquals(HostAddress(null, "100.101.102.103", 5000), hostOf("100.101.102.103:5000"))
        assertEquals(HostAddress(null, "fd7a:115c:a1e0::7", 47653), hostOf("fd7a:115c:a1e0::7"))
        assertEquals(HostAddress(null, "fd7a:115c:a1e0::7", 5000), hostOf("[fd7a:115c:a1e0::7]:5000"))
        assertEquals(PairingInput.Valid(sampleOffer), parseManualPairing("", sample))
        assertEquals(PairingProblem.NotOnTailscale, problemOf(parseManualPairing("studio-pc.local", "code")))
        assertEquals(PairingProblem.NotOnTailscale, problemOf(parseManualPairing("pc.example.ts.net:port", "code")))
        assertEquals(PairingProblem.NotAPairingCode, problemOf(parseManualPairing("pc.example.ts.net", "")))
    }

    @Test
    fun theSampleIsReadFromACameraPictureWithPaddedRows() {
        val size = 300
        val rowStride = 320
        val code = QRCodeWriter().encode(sample, BarcodeFormat.QR_CODE, size, size)
        val luminance = ByteArray(rowStride * size) { index ->
            val (x, y) = index % rowStride to index / rowStride
            if (x < size && code[x, y]) 20 else 220.toByte()
        }
        assertEquals(sample, readQrCode(luminance, rowStride, size, size))
        assertNull(readQrCode(ByteArray(rowStride * size), rowStride, size, size))
    }
}

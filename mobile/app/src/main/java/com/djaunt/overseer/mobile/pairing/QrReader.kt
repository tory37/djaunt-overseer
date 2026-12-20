package com.djaunt.overseer.mobile.pairing

import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

private val HINTS = mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE), DecodeHintType.TRY_HARDER to true)

/** Finds a QR code in one camera picture's brightness values. [rowStride] can be wider than the picture. */
fun readQrCode(luminance: ByteArray, rowStride: Int, width: Int, height: Int): String? = try {
    val source = PlanarYUVLuminanceSource(luminance, rowStride, height, 0, 0, width, height, false)
    QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), HINTS).text
} catch (_: ReaderException) {
    null
}

class QrFrameAnalyzer(private val onCode: (String) -> Unit) : ImageAnalysis.Analyzer {
    override fun analyze(image: ImageProxy) = image.use {
        val plane = it.planes[0]
        val luminance = ByteArray(plane.rowStride * it.height)
        plane.buffer.get(luminance, 0, minOf(plane.buffer.remaining(), luminance.size))
        readQrCode(luminance, plane.rowStride, it.width, it.height)?.let(onCode)
        Unit
    }
}

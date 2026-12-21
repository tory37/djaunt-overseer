package com.djaunt.overseer.mobile.ui

import android.graphics.BitmapFactory
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Decodes at most [maxSidePx] on the longer side, never the whole picture when it is bigger. Null when it isn't an image. */
internal suspend fun decodeSampled(file: File, maxSidePx: Int): ImageBitmap? = withContext(Dispatchers.IO) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    val longerSide = maxOf(bounds.outWidth, bounds.outHeight)
    if (longerSide <= 0) return@withContext null
    var sampleSize = 1
    while (longerSide / sampleSize > maxSidePx) {
        sampleSize *= 2
    }
    BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sampleSize })?.asImageBitmap()
}

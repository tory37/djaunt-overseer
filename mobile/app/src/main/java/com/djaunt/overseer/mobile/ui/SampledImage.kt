package com.djaunt.overseer.mobile.ui

import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Rect
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// 16 million pixels take 64 MB, so a 1080 x 12000 screenshot still decodes at full size, in 52 MB.
const val MAX_IMAGE_PIXELS = 16_000_000L
// Each tile once decoded is at most this wide and tall: far under the largest bitmap any phone can draw in one piece, and 16 MB.
const val TILE_SIDE = 2048

/** A picture as tiles, because one bitmap can't be taller or wider than the largest texture. */
internal class TiledImage(val width: Int, val height: Int, val tiles: List<Tile>)

/** The part [area] of the picture, which [bitmap] holds at a lower resolution when the picture is too big. */
internal class Tile(val area: Rect, val bitmap: ImageBitmap)

/** Decode every [sampleSize]th pixel, one tile per area of the picture. */
internal data class ImagePlan(val sampleSize: Int, val tiles: List<Rect>)

internal fun imagePlanOf(width: Int, height: Int): ImagePlan {
    var sampleSize = 1
    while ((width / sampleSize).toLong() * (height / sampleSize) > MAX_IMAGE_PIXELS) {
        sampleSize *= 2
    }
    val tileSide = TILE_SIDE * sampleSize
    val tiles = (0 until height step tileSide).flatMap { top ->
        (0 until width step tileSide).map { left -> Rect(left, top, minOf(left + tileSide, width), minOf(top + tileSide, height)) }
    }
    return ImagePlan(sampleSize, tiles)
}

/** Null when it isn't a picture this phone can read. */
internal suspend fun decodeTiles(file: File): TiledImage? = withContext(Dispatchers.IO) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    val width = bounds.outWidth
    val height = bounds.outHeight
    if (width <= 0 || height <= 0) return@withContext null
    val plan = imagePlanOf(width, height)
    val options = BitmapFactory.Options().apply { inSampleSize = plan.sampleSize }
    if (plan.tiles.size == 1) {
        val whole = BitmapFactory.decodeFile(file.path, options) ?: return@withContext null
        return@withContext TiledImage(width, height, listOf(Tile(plan.tiles.single(), whole.asImageBitmap())))
    }
    val decoder = try {
        // The form without the flag needs Android 12, and the flag is ignored anyway.
        @Suppress("DEPRECATION")
        BitmapRegionDecoder.newInstance(file.path, false)
    } catch (_: IOException) {
        null
    }
    if (decoder == null) {
        // GIF and BMP have no region decoder: one tile, small enough for any phone.
        val whole = decodeSampled(file, TILE_SIDE) ?: return@withContext null
        return@withContext TiledImage(width, height, listOf(Tile(Rect(0, 0, width, height), whole)))
    }
    try {
        val tiles = plan.tiles.map { area ->
            val bitmap = decoder.decodeRegion(area, options) ?: return@withContext null
            Tile(area, bitmap.asImageBitmap())
        }
        TiledImage(width, height, tiles)
    } finally {
        decoder.recycle()
    }
}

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

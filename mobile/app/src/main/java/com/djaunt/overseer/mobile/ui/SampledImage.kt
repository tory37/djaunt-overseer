// The AndroidX ExifInterface would be a new dependency; the framework's reads orientation correctly on Android 11 and later.
@file:Suppress("ExifInterface")

package com.djaunt.overseer.mobile.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.media.ExifInterface
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

// 16 million pixels take 64 MB, so a 1080 x 12000 screenshot still decodes at full size, in 52 MB.
const val MAX_IMAGE_PIXELS = 16_000_000L
// Each tile once decoded is at most this wide and tall: far under the largest bitmap any phone can draw in one piece, and 16 MB.
const val TILE_SIDE = 2048

/** A picture as tiles, because one bitmap can't be taller or wider than the largest texture. Sizes are as it is shown, upright. */
internal class TiledImage(val width: Int, val height: Int, val tiles: List<Tile>)

/** The part [area] of the upright picture, which [bitmap] holds at a lower resolution when the picture is too big. */
internal class Tile(val area: Rect, val bitmap: ImageBitmap)

/** Decode every [sampleSize]th pixel, one tile per area of the picture as stored. */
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
    val upright = Upright(orientationOf(file), width, height)
    val plan = imagePlanOf(width, height)
    val options = BitmapFactory.Options().apply { inSampleSize = plan.sampleSize }
    if (plan.tiles.size == 1) {
        val whole = BitmapFactory.decodeFile(file.path, options) ?: return@withContext null
        return@withContext upright.imageOf(listOf(plan.tiles.single() to whole))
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
        val whole = decodeStored(file, TILE_SIDE) ?: return@withContext null
        return@withContext upright.imageOf(listOf(Rect(0, 0, width, height) to whole))
    }
    try {
        val tiles = plan.tiles.map { area ->
            ensureActive()
            area to (decoder.decodeRegion(area, options) ?: return@withContext null)
        }
        upright.imageOf(tiles)
    } finally {
        decoder.recycle()
    }
}

/** Decodes at most [maxSidePx] on the longer side, upright, never the whole picture when it is bigger. Null when it isn't an image. */
internal suspend fun decodeSampled(file: File, maxSidePx: Int): ImageBitmap? = withContext(Dispatchers.IO) {
    val stored = decodeStored(file, maxSidePx) ?: return@withContext null
    Upright(orientationOf(file), stored.width, stored.height).bitmapOf(stored).asImageBitmap()
}

private fun decodeStored(file: File, maxSidePx: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    val longerSide = maxOf(bounds.outWidth, bounds.outHeight)
    if (longerSide <= 0) return null
    var sampleSize = 1
    while (longerSide / sampleSize > maxSidePx) {
        sampleSize *= 2
    }
    return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sampleSize })
}

private fun orientationOf(file: File): Int = try {
    ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
} catch (_: IOException) {
    ExifInterface.ORIENTATION_NORMAL
}

/** Turns a [width] x [height] picture as stored, and parts of it, the way its EXIF [orientation] says it is shown. */
private class Upright(orientation: Int, private val width: Int, private val height: Int) {
    private val isTurned = orientation in TURNED_ORIENTATIONS
    // Where each stored pixel lands in the upright picture: x' = a·x + b·y + c, y' = d·x + e·y + f.
    private val placement = Matrix().apply {
        val (a, b, c, d, e, f) = when (orientation) {
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> Affine(-1f, 0f, width.toFloat(), 0f, 1f, 0f)
            ExifInterface.ORIENTATION_ROTATE_180 -> Affine(-1f, 0f, width.toFloat(), 0f, -1f, height.toFloat())
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> Affine(1f, 0f, 0f, 0f, -1f, height.toFloat())
            ExifInterface.ORIENTATION_TRANSPOSE -> Affine(0f, 1f, 0f, 1f, 0f, 0f)
            ExifInterface.ORIENTATION_ROTATE_90 -> Affine(0f, -1f, height.toFloat(), 1f, 0f, 0f)
            ExifInterface.ORIENTATION_TRANSVERSE -> Affine(0f, -1f, height.toFloat(), -1f, 0f, width.toFloat())
            ExifInterface.ORIENTATION_ROTATE_270 -> Affine(0f, 1f, 0f, -1f, 0f, width.toFloat())
            else -> Affine(1f, 0f, 0f, 0f, 1f, 0f)
        }
        setValues(floatArrayOf(a, b, c, d, e, f, 0f, 0f, 1f))
    }
    private val turn = Matrix(placement).apply {
        val values = FloatArray(9).also(::getValues)
        values[Matrix.MTRANS_X] = 0f
        values[Matrix.MTRANS_Y] = 0f
        setValues(values)
    }

    fun imageOf(parts: List<Pair<Rect, Bitmap>>): TiledImage {
        val tiles = parts.map { (area, bitmap) ->
            val shown = RectF(area).also(placement::mapRect)
            Tile(Rect(shown.left.toInt(), shown.top.toInt(), shown.right.toInt(), shown.bottom.toInt()), bitmapOf(bitmap).asImageBitmap())
        }
        return if (isTurned) TiledImage(height, width, tiles) else TiledImage(width, height, tiles)
    }

    fun bitmapOf(stored: Bitmap): Bitmap {
        if (turn.isIdentity) return stored
        return Bitmap.createBitmap(stored, 0, 0, stored.width, stored.height, turn, true).also { if (it != stored) stored.recycle() }
    }
}

private val TURNED_ORIENTATIONS = setOf(
    ExifInterface.ORIENTATION_TRANSPOSE,
    ExifInterface.ORIENTATION_ROTATE_90,
    ExifInterface.ORIENTATION_TRANSVERSE,
    ExifInterface.ORIENTATION_ROTATE_270,
)

private data class Affine(val a: Float, val b: Float, val c: Float, val d: Float, val e: Float, val f: Float)

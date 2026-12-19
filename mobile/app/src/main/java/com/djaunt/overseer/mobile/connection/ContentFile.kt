package com.djaunt.overseer.mobile.connection

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import java.io.FileNotFoundException
import java.io.InputStream

private const val UNKNOWN_NAME = "file"

/** A file from Android's file or photo picker. The right to read [uri] lasts as long as the screen that asked for it. */
class ContentFile private constructor(
    private val resolver: ContentResolver,
    private val uri: Uri,
    override val name: String,
    override val sizeBytes: Long?,
) : PickedFile {
    override fun open(): InputStream = resolver.openInputStream(uri) ?: throw FileNotFoundException()

    companion object {
        fun of(resolver: ContentResolver, uri: Uri): ContentFile {
            val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
            // The app that holds the file answers, and can fail in any way.
            val (name, sizeBytes) = runCatching {
                resolver.query(uri, columns, null, null, null)?.use { row ->
                    if (!row.moveToFirst()) return@use null
                    val nameColumn = row.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeColumn = row.getColumnIndex(OpenableColumns.SIZE)
                    val name = if (nameColumn < 0) null else row.getString(nameColumn)
                    name to (if (sizeColumn < 0 || row.isNull(sizeColumn)) null else row.getLong(sizeColumn))
                }
            }.getOrNull() ?: (null to null)
            return ContentFile(resolver, uri, name?.ifBlank { null } ?: UNKNOWN_NAME, sizeBytes)
        }
    }
}

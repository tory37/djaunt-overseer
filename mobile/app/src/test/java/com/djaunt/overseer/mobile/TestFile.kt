package com.djaunt.overseer.mobile

import com.djaunt.overseer.mobile.connection.PickedFile
import java.io.InputStream

class TestFile(override val name: String, private val content: ByteArray = byteArrayOf(1)) : PickedFile {
    override val sizeBytes = content.size.toLong()

    override fun open(): InputStream = content.inputStream()
}

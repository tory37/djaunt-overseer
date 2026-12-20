package com.djaunt.overseer.mobile.connection

import com.djaunt.overseer.mobile.api.HostJson
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

@Serializable
data class SavedPrompt(val id: String, val pcId: String, val sessionId: String, val text: String, val requestId: String, val createdAtMs: Long)

/** The prompts that haven't arrived yet, so they are still there after Android ended the app. */
class OutboxFile(private val file: File) {
    fun read(): List<SavedPrompt> = try {
        HostJson.decodeFromString(file.readText())
    } catch (_: IOException) {
        emptyList()
    } catch (_: SerializationException) {
        emptyList()
    }

    /** A full disk must not stop a prompt from being sent. */
    fun write(prompts: List<SavedPrompt>) {
        try {
            val unfinished = File("${file.path}.tmp")
            unfinished.writeText(HostJson.encodeToString(prompts))
            Files.move(unfinished.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: IOException) {
            // The prompt is still in memory.
        }
    }
}

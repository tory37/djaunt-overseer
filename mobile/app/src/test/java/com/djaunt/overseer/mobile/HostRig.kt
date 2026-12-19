package com.djaunt.overseer.mobile

import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

private const val END_WAIT_SECONDS = 30L

val repoDir = File(System.getProperty("overseer.repo")!!)

/** The real host code in its own test rig: a fake Tailscale, a stand-in CLI, and folders of its own. */
class HostRig : AutoCloseable {
    private val process = ProcessBuilder("node", repoDir.resolve("host/test/androidRig.mjs").path)
        .directory(repoDir.resolve("host"))
        .redirectError(ProcessBuilder.Redirect.INHERIT)
        .start()
    private val answers = process.inputStream.bufferedReader()
    private val commands = process.outputStream.bufferedWriter()

    init {
        readAnswer()
    }

    fun run(command: String, vararg fields: Pair<String, JsonElement>): JsonElement {
        commands.write(JsonObject(mapOf("command" to JsonPrimitive(command), *fields)).toString())
        commands.newLine()
        commands.flush()
        return readAnswer()
    }

    override fun close() {
        commands.close()
        if (!process.waitFor(END_WAIT_SECONDS, TimeUnit.SECONDS)) {
            process.destroyForcibly()
        }
    }

    private fun readAnswer(): JsonElement {
        val line = answers.readLine() ?: error("The host rig ended. Run `npm ci` in the repo and in host/ first.")
        val answer = Json.parseToJsonElement(line).jsonObject
        return answer["result"] ?: error("The host rig failed: ${answer["error"]}")
    }
}

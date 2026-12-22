package com.djaunt.overseer.mobile.ui

import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest

private const val ORIGIN_HASH_BYTES = 16
private val SCRIPT_TYPES = mapOf("js" to "text/javascript", "mjs" to "text/javascript")
private val LOOK_TYPES = mapOf(
    "css" to "text/css",
    "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "gif" to "image/gif", "webp" to "image/webp",
    "svg" to "image/svg+xml", "avif" to "image/avif", "ico" to "image/x-icon", "bmp" to "image/bmp",
    "woff" to "font/woff", "woff2" to "font/woff2", "ttf" to "font/ttf", "otf" to "font/otf",
    "mp3" to "audio/mpeg", "wav" to "audio/wav", "ogg" to "audio/ogg", "mp4" to "video/mp4", "webm" to "video/webm",
)
private val DRIVE_START = Regex("^[A-Za-z]:[/\\\\]")
private val STEP_SEGMENTS = setOf("", ".", "..")

internal data class PageAsset(val path: String, val mimeType: String)

/**
 * Gives an HTML file on the computer a web address, so its relative links lead to its neighbors. Each file has an origin of its own, so
 * pages can't read each other's stored data.
 */
internal class PageAddresses(filePath: String) {
    private val isWindowsPath = DRIVE_START.find(filePath) != null
    private val pagePath = if (isWindowsPath) filePath.replace('/', '\\') else filePath
    private val origin = "https://${hashOf(pagePath)}.invalid"
    val page = origin + pagePath.replace('\\', '/').let { if (it.startsWith('/')) it else "/$it" }
        .split('/').joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20").replace("%3A", ":") }

    /** By the path, because a browser can write the same address with other escapes. */
    fun isPage(url: String): Boolean = pathOf(url) == pagePath

    fun isLocal(url: String): Boolean = url.startsWith("$origin/")

    /** The computer's path of a local [url], or null when it can't be one. */
    fun pathOf(url: String): String? {
        if (!isLocal(url)) return null
        val encoded = url.removePrefix(origin).substringBefore('#').substringBefore('?')
        val path = try {
            URLDecoder.decode(encoded.replace("+", "%2B"), "UTF-8")
        } catch (_: IllegalArgumentException) {
            return null
        }
        val isPlain = '\\' !in path && path.none(Char::isISOControl) && path.drop(1).split('/').none { it in STEP_SEGMENTS }
        return when {
            !isPlain -> null
            !isWindowsPath -> path
            DRIVE_START.find(path.drop(1)) != null -> path.drop(1).replace('/', '\\')
            else -> null
        }
    }

    /** What the page may load by itself: its looks from anywhere the host allows, but code only from its own folder and those inside it. */
    fun assetOf(url: String): PageAsset? {
        val path = pathOf(url) ?: return null
        val extension = path.substringAfterLast('.', "").lowercase()
        val ownFolder = folderOf(pagePath) + if (isWindowsPath) '\\' else '/'
        val scriptType = SCRIPT_TYPES[extension]?.takeIf { path.startsWith(ownFolder, ignoreCase = isWindowsPath) }
        return (scriptType ?: LOOK_TYPES[extension])?.let { PageAsset(path, it) }
    }
}

private fun hashOf(path: String): String =
    MessageDigest.getInstance("SHA-256").digest(path.toByteArray()).take(ORIGIN_HASH_BYTES).joinToString("") { "%02x".format(it) }

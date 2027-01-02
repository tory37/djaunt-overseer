package com.djaunt.overseer.mobile.ui

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import com.djaunt.overseer.mobile.api.FileKind
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.screens.FileContent
import com.djaunt.overseer.mobile.screens.HTML_EXTENSIONS
import com.djaunt.overseer.mobile.screens.SessionFilesScreenModel
import com.djaunt.overseer.mobile.screens.UNKNOWN_SIZE
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private val LINKED_IMAGE_EXTENSIONS = setOf("png", "jpg", "jpeg", "gif", "webp")
private val LINKED_TEXT_EXTENSIONS = HTML_EXTENSIONS + setOf("md", "markdown", "txt", "log", "csv", "json", "css", "js", "svg")
private val WEB_FONT_HOSTS = setOf("fonts.googleapis.com", "fonts.gstatic.com")
private const val TRUSTED_SOURCES = "default-src 'self' https: wss: data: blob: 'unsafe-inline' 'unsafe-eval'"
// The web is allowed here so that shouldInterceptRequest sees, and refuses, what the page wants from it.
private const val STATIC_SOURCES = "default-src 'none'; img-src 'self' https: data:; media-src 'self' https: data:; font-src 'self' https: data:; " +
    "style-src 'self' https: 'unsafe-inline'"
private const val UNPACED_DOWNLOADS = 30
private const val DOWNLOAD_PAUSE_MS = 100L
private const val FORBIDDEN = 403
private const val NOT_FOUND = 404

/** The page as it looks, or its code. Its scripts and the web stay off until the user trusts it, for as long as this file stays open. */
@Composable
internal fun HtmlFile(
    model: SessionFilesScreenModel, file: FileReference, content: FileContent.Page, isTrusted: Boolean, code: @Composable () -> Unit,
) {
    var isCodeShown by rememberSaveable(file.path) { mutableStateOf(false) }
    var isWebWanted by remember(content) { mutableStateOf(false) }
    var isAskingToTrust by remember(content) { mutableStateOf(false) }
    val mayHaveScripts = remember(content) { content.code.isCut || content.code.text.contains("<script", ignoreCase = true) }
    var linkToOpen by remember(content) { mutableStateOf<String?>(null) }
    var hasStopped by remember(content) { mutableStateOf(false) }
    var attempt by remember(content) { mutableIntStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        FlowRow(
            Modifier.fillMaxWidth().background(palette.surface).padding(horizontal = 16.dp),
            Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Row(Modifier.selectableGroup()) {
                ViewTab("Page", !isCodeShown) { isCodeShown = false }
                ViewTab("Code", isCodeShown) { isCodeShown = true }
            }
            if ((mayHaveScripts || isWebWanted) && !isTrusted && !isCodeShown) {
                Action("Load everything", Modifier.padding(vertical = 4.dp)) { isAskingToTrust = true }
            }
        }
        RuleLine()
        when {
            isCodeShown -> code()
            hasStopped -> Column(Modifier.padding(16.dp), Arrangement.spacedBy(16.dp)) {
                Blank("blankFile", "The page stopped", "It may need more memory than this phone has.")
                Action("Load again", icon = "retry") {
                    hasStopped = false
                    attempt += 1
                }
            }
            else -> key(content, isTrusted, attempt) {
                val client = remember {
                    HtmlPageClient(model, file.path, content.localFile, isTrusted, { isWebWanted = true }, { linkToOpen = it }) { hasStopped = true }
                }
                AndroidView(
                    factory = client::open,
                    modifier = Modifier.fillMaxSize().clipToBounds().testTag("html-page"),
                    onReset = null,
                    onRelease = {
                        client.close()
                        it.destroy()
                    },
                )
            }
        }
    }
    if (isAskingToTrust) {
        Sheet("Load everything?", { isAskingToTrust = false }) {
            Text(
                "This turns on the page’s scripts and the internet. A bad page could then send out what it shows, this session’s " +
                    "images, styles and media, and scripts beside the page. Only do this for a page you trust.",
                Modifier.padding(vertical = 12.dp), color = palette.muted, style = type.body,
            )
            Action("Load", Modifier.fillMaxWidth(), primary = true) {
                isAskingToTrust = false
                model.trustPage()
            }
        }
    }
    linkToOpen?.let { LinkSheet(it) { linkToOpen = null } }
}

@Composable
private fun ViewTab(label: String, isSelected: Boolean, select: () -> Unit) {
    val underline = palette.accent
    Box(
        Modifier.heightIn(min = 48.dp).widthIn(min = 64.dp).selectable(isSelected, role = Role.Tab, onClick = select).drawBehind {
            val height = 3.dp.toPx()
            if (isSelected) drawRect(underline, Offset(0f, size.height - height), Size(size.width, height))
        }.padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (isSelected) palette.text else palette.muted, style = type.control, fontWeight = FontWeight.Bold)
    }
}

/** Shows the whole address first: a page can hide what it knows in a link. */
@Composable
private fun LinkSheet(url: String, close: () -> Unit) {
    val context = LocalContext.current
    var hasNoBrowser by remember(url) { mutableStateOf(false) }
    Sheet("Open in your browser?", close) {
        Box(Modifier.padding(vertical = 12.dp)) { Text(url, style = type.code, color = palette.text) }
        if (hasNoBrowser) Text("No browser on this phone opened it.", Modifier.padding(bottom = 12.dp), color = palette.warn, style = type.label)
        Action("Open", Modifier.fillMaxWidth(), primary = true) {
            if (openInBrowser(context, url)) close() else hasNoBrowser = true
        }
    }
}

private fun openInBrowser(context: Context, url: String): Boolean = try {
    context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()).addCategory(Intent.CATEGORY_BROWSABLE))
    true
} catch (_: ActivityNotFoundException) {
    false
} catch (_: SecurityException) {
    false
}

internal class HtmlPageClient(
    private val model: SessionFilesScreenModel,
    private val pagePath: String,
    private val localFile: File,
    private val isTrusted: Boolean,
    private val onWebWanted: () -> Unit,
    private val onLink: (url: String) -> Unit,
    private val onStopped: () -> Unit,
) : WebViewClient() {
    private val addresses = PageAddresses(pagePath)
    private val downloads = SupervisorJob()
    private val copies = ConcurrentHashMap<String, File>()
    private val pace = Mutex()
    private var downloadCount = 0

    @SuppressLint("SetJavaScriptEnabled")
    fun open(context: Context) = WebView(context).apply {
        // With wrapped content, the default, a web view can tell its page that the screen has no height.
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        // What a browser shows behind a page that sets no color.
        setBackgroundColor(Color.WHITE)
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        settings.apply {
            allowFileAccess = false
            allowContentAccess = false
            blockNetworkLoads = !isTrusted
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_NO_CACHE
            // Blocking the web isn't enough for a script: WebRTC gets around it.
            javaScriptEnabled = isTrusted
            domStorageEnabled = isTrusted
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = true
            displayZoomControls = false
        }
        webViewClient = this@HtmlPageClient
        loadUrl(addresses.page)
    }

    /** Nothing opens unless the user touched the page. A trusted page's script can use any tap, so a web address is shown first. */
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url.toString()
        if (request.isForMainFrame && addresses.isPage(url)) return false
        if (!request.isForMainFrame || !request.hasGesture()) return true
        val path = addresses.pathOf(url)
        when {
            path != null -> model.open(linkedFile(path))
            !addresses.isLocal(url) && request.url.scheme in setOf("https", "http") -> onLink(url)
        }
        return true
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val url = request.url.toString()
        val asset = addresses.assetOf(url)
        return when {
            request.method != "GET" && !(isTrusted && isSecureWeb(request)) -> refusal(FORBIDDEN)
            request.isForMainFrame -> if (addresses.isPage(url)) answer("text/html", ::pageCopy) else refusal(FORBIDDEN)
            asset != null -> answer(asset.mimeType) { runBlocking(downloads) { copyOf(asset.path) } }
            isSecureWeb(request) -> {
                if (isTrusted) return null
                // Without its web fonts a page still reads well, so they aren't worth asking for trust.
                if (request.url.host !in WEB_FONT_HOSTS) view.context.mainExecutor.execute(onWebWanted)
                refusal(FORBIDDEN)
            }
            else -> refusal(if (addresses.isLocal(url)) NOT_FOUND else FORBIDDEN)
        }
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        onStopped()
        return true
    }

    fun close() = downloads.cancel()

    /** The cache can have dropped the page to make room for what the page loaded. */
    private fun pageCopy(): File = localFile.takeIf(File::isFile) ?: runBlocking(downloads) { model.newestCopy(pagePath) }

    /** The host takes a limited number of requests from a phone, and Stop and Deny need theirs. */
    private suspend fun copyOf(path: String): File = copies[path]?.takeIf(File::isFile) ?: run {
        pace.withLock {
            if (downloadCount >= UNPACED_DOWNLOADS) delay(DOWNLOAD_PAUSE_MS)
            downloadCount += 1
        }
        model.newestCopy(path).also { copies[path] = it }
    }

    private fun isSecureWeb(request: WebResourceRequest) = request.url.scheme == "https" && !addresses.isLocal(request.url.toString())

    private fun answer(mimeType: String, copy: () -> File): WebResourceResponse {
        val body: InputStream = try {
            copy().inputStream()
        } catch (_: HostException) {
            return refusal(NOT_FOUND)
        } catch (_: IOException) {
            return refusal(NOT_FOUND)
        } catch (_: CancellationException) {
            return refusal(NOT_FOUND)
        }
        val encoding = if (mimeType.startsWith("text/")) "utf-8" else null
        return WebResourceResponse(mimeType, encoding, 200, "OK", headers(), body)
    }

    private fun refusal(status: Int) = WebResourceResponse("text/plain", "utf-8", status, "Refused", headers(), null)

    private fun headers(): Map<String, String> = mapOf(
        "Content-Security-Policy" to (if (isTrusted) TRUSTED_SOURCES else STATIC_SOURCES) +
            "; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'self'",
        "Cache-Control" to "no-store",
        "Referrer-Policy" to "no-referrer",
        "X-Content-Type-Options" to "nosniff",
        "X-DNS-Prefetch-Control" to "off",
    )
}

private fun linkedFile(path: String): FileReference {
    val name = path.substring(folderOf(path).length + 1)
    val kind = when (name.substringAfterLast('.', "").lowercase()) {
        in LINKED_IMAGE_EXTENSIONS -> FileKind.Image
        in LINKED_TEXT_EXTENSIONS -> FileKind.Text
        else -> FileKind.Other
    }
    return FileReference(path, name, kind, UNKNOWN_SIZE)
}

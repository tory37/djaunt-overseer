package com.djaunt.overseer.mobile.ui

import android.annotation.SuppressLint
import android.content.Context
import androidx.core.net.toUri
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import com.djaunt.overseer.mobile.api.TerminalStallStage
import com.djaunt.overseer.mobile.screens.TerminalOutput
import com.djaunt.overseer.mobile.screens.TerminalScreenModel
import com.djaunt.overseer.mobile.theme.ThemeColors
import java.security.SecureRandom
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONObject

private const val ORIGIN = "https://terminal.invalid"
private const val PAGE = "$ORIGIN/index.html"

private val resources = setOf(
    "xterm.css", "terminal.css", "xterm.js", "addon-fit.js", "addon-unicode11.js", "terminal.js",
)

internal fun terminalAsset(url: String, mainFrame: Boolean): String? {
    if (mainFrame) return if (url == PAGE) "index.html" else null
    return resources.firstOrNull { url == "$ORIGIN/$it" }
}

// RIS is a hard reset in the write queue. A synchronous reset would race queued writes.
internal fun TerminalOutput.terminalData() = when (this) {
    is TerminalOutput.Replace -> "\u001bc$text"
    is TerminalOutput.Append -> text
}

internal class TerminalPage(
    private val model: TerminalScreenModel,
    private val scope: CoroutineScope,
    private val colors: ThemeColors,
    private val fontSize: Float,
    private val onInput: (String) -> Unit,
    private val onClosed: () -> Unit,
) : WebViewClient() {
    private var port: WebMessagePort? = null
    private var output: Job? = null
    private var closed = false
    private var webView: WebView? = null

    /** The web engine has work that it answers in a moment, unless it stalled: starting the page, or drawing the first screen. */
    var isWaitingForEngine by mutableStateOf(true)
        private set
    var hasDrawn by mutableStateOf(false)
        private set
    private val styleNonce = Base64.getEncoder().encodeToString(ByteArray(18).also { SecureRandom().nextBytes(it) })

    @SuppressLint("SetJavaScriptEnabled")
    fun open(context: Context) = WebView(context).apply {
        this@TerminalPage.webView = this
        // With wrapped content, the default, a web view can give its page no height, and then the terminal never reports a size.
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        setBackgroundColor(colors.bg.toArgb())
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        settings.apply {
            allowFileAccess = false
            allowContentAccess = false
            blockNetworkLoads = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_NO_CACHE
            textZoom = 100
            javaScriptEnabled = true
        }
        webViewClient = this@TerminalPage
        loadUrl(PAGE)
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        val asset = terminalAsset(request.url.toString(), request.isForMainFrame)
        if (asset == null || request.method != "GET") {
            return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), null)
        }
        val mime = when (asset.substringAfterLast('.')) {
            "html" -> "text/html"
            "css" -> "text/css"
            else -> "text/javascript"
        }
        val headers = mapOf(
            "Content-Security-Policy" to "default-src 'none'; script-src 'self'; style-src 'self' 'nonce-$styleNonce'; " +
                "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'none'",
            "Cache-Control" to "no-store",
            "X-Content-Type-Options" to "nosniff",
        )
        return WebResourceResponse(mime, "utf-8", 200, "OK", headers, view.context.assets.open("terminal/$asset"))
    }

    override fun onPageFinished(view: WebView, url: String) {
        if (closed || url != PAGE || port != null) return
        val (native, page) = view.createWebMessageChannel()
        port = native
        native.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (closed) return
                val data = JSONObject(message.data ?: return)
                when {
                    data.has("input") -> onInput(data.getString("input"))
                    data.has("drawn") -> waitUntilVisible(view)
                    else -> fit(data.getInt("cols"), data.getInt("rows"), port)
                }
            }
        })
        val options = JSONObject().apply {
            put("fontSize", fontSize.toDouble())
            val accessibility = view.context.getSystemService(AccessibilityManager::class.java)
            put("screenReader", accessibility?.isTouchExplorationEnabled == true)
            put("styleNonce", styleNonce)
            put("theme", JSONObject().apply {
                put("background", colors.bg.css())
                put("foreground", colors.text.css())
                put("cursor", colors.accent.css())
                put("green", colors.good.css())
                put("red", colors.bad.css())
                put("yellow", colors.warn.css())
                put("blue", colors.info.css())
            })
        }
        view.postWebMessage(WebMessage(options.toString(), arrayOf(page)), ORIGIN.toUri())
    }

    private fun fit(cols: Int, rows: Int, channel: WebMessagePort) {
        if (output != null) {
            model.resize(cols, rows)
            return
        }
        isWaitingForEngine = false
        model.attach(cols, rows)
        output = scope.launch {
            var hasOutput = false
            model.output.collect {
                if (!hasOutput) isWaitingForEngine = true
                hasOutput = true
                channel.postMessage(WebMessage(it.terminalData()))
            }
        }
    }

    private fun waitUntilVisible(view: WebView) = view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
        override fun onComplete(requestId: Long) {
            // A late answer must not end the wait of a page that is being replaced: that wait opens the next page.
            if (closed) return
            isWaitingForEngine = false
            hasDrawn = true
        }
    })

    /** Every web view of the app shares one engine, so a new view would stall too. Android starts a new engine for it. */
    fun giveUp() {
        if (closed) return
        model.reportStall(stageNeverReached())
        close()
        webView?.webViewRenderProcess?.terminate()
    }

    private fun stageNeverReached() = when {
        port == null -> TerminalStallStage.Page
        output == null -> TerminalStallStage.Size
        else -> TerminalStallStage.Draw
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        if (closed) return true
        close()
        onClosed()
        return true
    }

    fun close() {
        if (closed) return
        closed = true
        output?.cancel()
        port?.close()
        model.detach()
    }
}

private fun Color.css() = "#" + (toArgb() and 0xffffff).toString(16).padStart(6, '0')

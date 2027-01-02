package com.djaunt.overseer.mobile.ui

import android.app.Application
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebView
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.core.view.children
import androidx.test.core.app.ApplicationProvider
import com.djaunt.overseer.mobile.api.FileKind
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.sample.SampleSessionFiles
import com.djaunt.overseer.mobile.screens.FileContent
import com.djaunt.overseer.mobile.theme.OverseerTheme
import java.io.File
import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper

private const val OUTPUT = "C:\\Code\\my app #1\\.agents\\output"
private const val PAGE = "$OUTPUT\\features\\refunds\\plan.html"

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp")
class HtmlPageTest {
    @get:Rule
    val compose = createComposeRule()

    @get:Rule
    val folder = TemporaryFolder()

    private val addresses = PageAddresses(PAGE)
    private val html: File by lazy { folder.newFile("copy").apply { writeText("<h1>Plan</h1>") } }
    private val css: File by lazy { folder.newFile("css").apply { writeText("h1{}") } }
    private val files by lazy { SampleSessionFiles(contents = mapOf("$OUTPUT\\assets\\style.css" to FileContent.Other(css, 4))) }
    private val webView by lazy { WebView(ApplicationProvider.getApplicationContext()) }
    private val links = mutableListOf<String>()
    private var webWantedCount = 0

    private fun client(isTrusted: Boolean = false) = HtmlPageClient(files, PAGE, html, isTrusted, { webWantedCount++ }, { links += it }, {})

    private fun relative(link: String): String = URI(addresses.page).resolve(link).toString()

    private fun request(url: String, isMainFrame: Boolean = false, hasTap: Boolean = false, method: String = "GET") = object : WebResourceRequest {
        override fun getUrl(): Uri = Uri.parse(url)
        override fun isForMainFrame() = isMainFrame
        override fun isRedirect() = false
        override fun hasGesture() = hasTap
        override fun getMethod() = method
        override fun getRequestHeaders() = emptyMap<String, String>()
    }

    @Test
    fun relativeLinksLeadToTheNeighborsOnThePc() {
        assertTrue(addresses.isPage("${addresses.page}#phase-2"))
        val tilde = PageAddresses("C:/app/a~b.html")
        assertTrue(tilde.isPage(tilde.page) && tilde.isPage(tilde.page.replace("%7E", "~")))
        assertEquals(PAGE, addresses.pathOf(addresses.page))
        assertEquals(PageAsset("$OUTPUT\\assets\\style.css", "text/css"), addresses.assetOf(relative("../../assets/style.css?v=2")))
        assertEquals("$OUTPUT\\features\\refunds\\a+b c.png", addresses.assetOf(relative("a+b%20c.png"))?.path)
        val linux = PageAddresses("/home/me/app/plan.html")
        assertEquals("/home/me/app/plan.html", linux.pathOf(linux.page))
        assertNotEquals(addresses.page.substringBefore("/C:"), PageAddresses("$OUTPUT\\other.html").page.substringBefore("/C:"))
    }

    @Test
    fun aPageGetsItsLooksFromAnywhereButCodeOnlyFromItsOwnFolder() {
        assertEquals("text/javascript", addresses.assetOf(relative("chart.js"))?.mimeType)
        assertEquals("text/javascript", addresses.assetOf(relative("lib/chart.js"))?.mimeType)
        for (link in listOf("../chart.js", "../../../../src/server.js", "data.json", "notes.md", "other.html", "/etc/style.css", "a%5C..%5Cb.css", "%2e%2e%2fb.css", "%zz.css")) {
            assertNull(link, addresses.assetOf(addresses.page.substringBeforeLast('/').let { if ('%' in link) "$it/$link" else relative(link) }))
        }
        assertNull(addresses.assetOf("https://example.com/C:/Code/style.css"))
    }

    @Test
    fun aPageLoadsFromThePcAndNothingFromTheWeb() {
        val client = client()
        val page = client.shouldInterceptRequest(webView, request(addresses.page, isMainFrame = true))!!
        assertEquals("text/html" to "<h1>Plan</h1>", page.mimeType to page.data.reader().readText())
        val policy = page.responseHeaders.getValue("Content-Security-Policy")
        for (part in listOf("default-src 'none'", "frame-src 'none'", "form-action 'none'", "object-src 'none'")) assertTrue(part, part in policy)
        assertFalse("script-src" in policy || "connect-src" in policy || "worker-src" in policy)
        val style = client.shouldInterceptRequest(webView, request(relative("../../assets/style.css")))!!
        assertEquals("text/css" to "h1{}", style.mimeType to style.data.reader().readText())
        assertEquals(404, client.shouldInterceptRequest(webView, request(relative("gone.png")))!!.statusCode)
        assertEquals("a failed file doesn't stop the next one", 200, client.shouldInterceptRequest(webView, request(relative("../../assets/style.css")))!!.statusCode)
        assertEquals(404, client.shouldInterceptRequest(webView, request(relative("data.json")))!!.statusCode)
        assertEquals(0, webWantedCount)
        assertEquals(403, client.shouldInterceptRequest(webView, request("https://fonts.googleapis.com/css2"))!!.statusCode)
        assertEquals(403, client.shouldInterceptRequest(webView, request("https://unpkg.com/react.js"))!!.statusCode)
        assertEquals(403, client.shouldInterceptRequest(webView, request("https://evil.example/", isMainFrame = true))!!.statusCode)
        ShadowLooper.idleMainLooper()
        assertEquals(1, webWantedCount)
        val settings = client.open(ApplicationProvider.getApplicationContext()).settings
        assertTrue(settings.blockNetworkLoads && !settings.javaScriptEnabled && !settings.domStorageEnabled)
    }

    @Test
    fun aTrustedPageLoadsTheWebButNoPlainHttpAndNoOtherPage() {
        val client = client(isTrusted = true)
        assertNull(client.shouldInterceptRequest(webView, request("https://unpkg.com/react.js")))
        assertEquals(403, client.shouldInterceptRequest(webView, request("http://100.64.0.1/v1/sessions"))!!.statusCode)
        assertEquals(403, client.shouldInterceptRequest(webView, request("https://evil.example/", isMainFrame = true))!!.statusCode)
        assertEquals(404, client.shouldInterceptRequest(webView, request(relative("../../../.env")))!!.statusCode)
        val settings = client.open(ApplicationProvider.getApplicationContext()).settings
        assertTrue(!settings.blockNetworkLoads && settings.javaScriptEnabled)
    }

    @Test
    fun thePageGetsAHeightToFill() {
        val viewer = SampleSessionFiles(initialViewer = SampleData.viewerHtml)
        lateinit var root: View
        compose.setContent {
            root = LocalView.current
            PhoneTheme(OverseerTheme.Comic) { FileViewer(viewer, {}, {}, {}) }
        }
        assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, compose.runOnIdle { webViewIn(root)!!.layoutParams.height })
    }

    @Test
    fun aFileIsFetchedOnceForAPageAndManyFilesArePaced() {
        val client = client()
        val style = relative("../../assets/style.css")
        repeat(100) { client.shouldInterceptRequest(webView, request("$style?$it")) }
        assertEquals(1, files.newestCopyCount)
        val startMs = System.currentTimeMillis()
        repeat(34) { client.shouldInterceptRequest(webView, request(relative("gone-$it.png"))) }
        assertTrue(System.currentTimeMillis() - startMs >= 500)
    }

    @Test
    fun aPageThatTheCacheDroppedIsFetchedAgain() {
        val again = SampleSessionFiles(contents = mapOf(PAGE to FileContent.Other(html, 13)))
        val client = HtmlPageClient(again, PAGE, File(folder.root, "dropped"), false, {}, {}, {})
        val page = client.shouldInterceptRequest(webView, request(addresses.page, isMainFrame = true))!!
        assertEquals("<h1>Plan</h1>", page.data.reader().readText())
    }

    @Test
    fun aClosedPageFetchesNothingMore() {
        val client = client()
        client.close()
        assertEquals(404, client.shouldInterceptRequest(webView, request(relative("../../assets/style.css")))!!.statusCode)
        assertEquals(0, files.newestCopyCount)
    }

    @Test
    fun onlyATapFollowsALink() {
        val client = client()
        fun follow(url: String, hasTap: Boolean, isMainFrame: Boolean = true) =
            client.shouldOverrideUrlLoading(webView, request(url, isMainFrame, hasTap))
        assertTrue(follow("https://evil.example/?data=1", hasTap = false))
        assertTrue(follow("https://evil.example/", hasTap = true, isMainFrame = false))
        assertTrue(follow("intent://scan/#Intent;end", hasTap = true))
        assertTrue(follow(relative("other.html"), hasTap = false))
        assertEquals(emptyList<String>(), links)
        assertNull(files.viewer.value.file)
        assertTrue(follow("https://example.com/docs", hasTap = true))
        assertEquals(listOf("https://example.com/docs"), links)
        assertTrue(follow(relative("other.html"), hasTap = true))
        assertEquals("other.html" to FileKind.Text, files.viewer.value.file!!.let { it.name to it.kind })
        assertFalse(follow("${addresses.page}#phase-2", hasTap = true))
    }

    @Test
    fun theViewerSwitchesBetweenThePageAndItsCode() {
        val viewer = SampleSessionFiles(initialViewer = SampleData.viewerHtml)
        compose.setContent { PhoneTheme(OverseerTheme.Comic) { FileViewer(viewer, {}, {}, {}) } }
        compose.onNodeWithTag("html-page").assertIsDisplayed()
        compose.onNodeWithText("Page").assertIsSelected()
        compose.onNodeWithText("Load everything").assertDoesNotExist()
        compose.onNodeWithText("Code").performClick()
        compose.onNodeWithTag("html-page").assertDoesNotExist()
        compose.onNodeWithText("<h1>Refund plan</h1>").assertIsDisplayed()
    }

    @Test
    fun trustingAPageAsksFirstAndLoadsItAgain() {
        val viewer = SampleSessionFiles(initialViewer = SampleData.viewerHtml)
        lateinit var root: View
        compose.setContent {
            root = LocalView.current
            PhoneTheme(OverseerTheme.Comic) { FileViewer(viewer, {}, {}, {}) }
        }
        fun shownPage(): WebView = compose.runOnIdle { webViewIn(root)!! }
        val offline = shownPage()
        compose.runOnIdle { shadowOf(offline).webViewClient.shouldInterceptRequest(offline, request("https://unpkg.com/react.js")) }
        compose.onNodeWithText("Load everything").performClick()
        compose.onNodeWithText("Only do this for a page you trust.", substring = true).assertIsDisplayed()
        assertTrue(shownPage().settings.blockNetworkLoads)
        compose.onNodeWithText("Load").performClick()
        assertTrue(shownPage().settings.run { !blockNetworkLoads && javaScriptEnabled })
        compose.onNodeWithText("Load everything").assertDoesNotExist()
        compose.runOnIdle { viewer.viewer.value = SampleData.viewerHtml }
        assertTrue(shownPage().settings.run { blockNetworkLoads && !javaScriptEnabled })
    }

    private fun webViewIn(view: View): WebView? =
        view as? WebView ?: (view as? ViewGroup)?.children?.firstNotNullOfOrNull(::webViewIn)
}

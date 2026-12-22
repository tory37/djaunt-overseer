package com.djaunt.overseer.mobile.ui

import android.app.Application
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.node.Link
import org.commonmark.node.Paragraph
import org.commonmark.node.Text
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

private fun quotes(levels: Int) = ">".repeat(levels) + "x"

private fun emphasis(levels: Int) = "*a ".repeat(levels) + "x" + "*".repeat(levels)

private fun lists(levels: Int) = (0 until levels).joinToString("\n") { "  ".repeat(it) + "- item$it" }

private fun table(columns: Int, rows: Int = 1) = (listOf("h", "-") + List(rows) { "c" }).joinToString("\n") { cell -> "|" + "$cell|".repeat(columns) }

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MarkdownLimitsTest {
    @get:Rule
    val compose = createComposeRule()

    private fun textsOf(source: String, density: Density = Density(1f)): List<String> {
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides density) {
                PhoneTheme(OverseerTheme.Comic) {
                    Column(Modifier.verticalScroll(rememberScrollState())) { Markdown(source) }
                }
            }
        }
        compose.waitForIdle()
        return compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text), useUnmergedTree = true).fetchSemanticsNodes()
            .flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }.map { it.text }
    }

    private fun assertPlain(source: String) = assertEquals(listOf(source), textsOf(source))

    @Test
    fun hostileQuotesArePlain() = assertPlain(quotes(200))

    @Test
    fun hostileEmphasisIsPlain() = assertPlain(emphasis(4_000))

    @Test
    fun aHostileTableIsPlain() = assertPlain(table(3_000))

    @Test
    fun aTableJustOverTheLimitIsPlain() = assertPlain(table(MAX_TABLE_COLUMNS + 1))

    @Test
    fun quotesJustOverTheLimitArePlain() = assertPlain(quotes(MAX_NESTING_LEVELS + 1))

    @Test
    fun quotesAtTheLimitAreDrawn() = assertEquals(listOf("x"), textsOf(quotes(MAX_NESTING_LEVELS)))

    @Test
    fun listsAtTheLimitAreDrawn() = assertEquals(MAX_NESTING_LEVELS * 2, textsOf(lists(MAX_NESTING_LEVELS)).size)

    @Test
    fun emphasisAtTheLimitIsDrawn() =
        assertEquals(listOf("a ".repeat(MAX_NESTING_LEVELS) + "x"), textsOf(emphasis(MAX_NESTING_LEVELS)))

    @Test
    fun aTableAtTheLimitFitsTheDensestPhoneWithTheLargestText() =
        assertEquals(MAX_TABLE_COLUMNS * 2, textsOf(table(MAX_TABLE_COLUMNS), Density(3.5f, 2f)).size)

    @Test
    fun aVeryLongCodeLineIsDrawn() = assertTrue(textsOf("```\n" + "x".repeat(50_000) + "\n```", Density(3.5f, 2f)).size > 1)

    @Test
    fun levelsAddUpOverQuotesListsAndStyles() {
        val mixed = { quotes: Int, styles: Int -> "> ".repeat(quotes) + "- " + "*a ".repeat(styles) + "x" + "*".repeat(styles) }
        assertTrue(!isPlain(mixed(8, 7)))
        assertTrue(isPlain(mixed(8, 8)))
    }

    @Test
    fun depthIsCountedPerBranchAndTablesDeepInsideAreFound() {
        val documents = MarkdownDocuments()
        val manyShallow = (1..500).joinToString("\n\n") { "> - *a* **b**" } + "\n\n" + table(MAX_TABLE_COLUMNS)
        assertTrue(documents.get(manyShallow)!!.lastChild is TableBlock)
        val quotedWideTable = table(MAX_TABLE_COLUMNS + 1).lines().joinToString("\n") { "> $it" }
        assertTrue(documents.get(quotedWideTable)!!.firstChild is Paragraph)
    }

    private fun isPlain(source: String) = MarkdownDocuments().get(source)!!.let { it.firstChild is Paragraph && it.firstChild === it.lastChild }

    @Test
    fun aWideAndTallTableStopsBeforeItsCellsFillTheMemory() =
        assertTrue(isPlain("a|".repeat(8_000) + "\n" + "-|".repeat(8_000) + "\n" + "a|\n".repeat(10_000)))

    @Test
    fun aTableOfShortRowsCountsTheCellsThatFillIt() = assertTrue(isPlain(table(MAX_TABLE_COLUMNS) + "\n" + "a|\n".repeat(20_000)))

    @Test
    fun tooManyBlocksArePlain() {
        for (block in listOf("***\n", "- a\n", "# a\n", "a\n\n", "> \n\n", "```\n```\n")) {
            assertTrue(block, isPlain(block.repeat(MAX_DRAWN_PIECES + 1)))
        }
        assertTrue(isPlain(("<http://a.b> ".repeat(MAX_LINKS_IN_TEXT) + "\n\n").repeat(MAX_DRAWN_PIECES / MAX_LINKS_IN_TEXT)))
    }

    @Test
    fun tooManyLinksInOneTextArePlain() {
        val links = { count: Int -> "<http://a.b> ".repeat(count) }
        assertTrue(MarkdownDocuments().get(links(MAX_LINKS_IN_TEXT + 1))!!.firstChild.firstChild is Text)
        assertTrue(MarkdownDocuments().get(links(MAX_LINKS_IN_TEXT) + "\n\n" + links(MAX_LINKS_IN_TEXT))!!.firstChild.firstChild is Link)
    }

    @Test
    fun aLongTableAndALongDocumentAreDrawn() {
        assertTrue(MarkdownDocuments().get(table(6, rows = 300))!!.firstChild is TableBlock)
        assertEquals(6 * 301, textsOf(table(6, rows = 300)).size)
        val section = "## Part\n\nSome **words** with a [link](https://example.org).\n\n- one\n- two\n  - three\n\n```\ncode\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n"
        assertTrue(!isPlain(section.repeat(200)))
    }

    @Test
    fun aDeepListWithManyBlankLinesStopsAtItsFirstLine() {
        val source = "- ".repeat(5_000) + "x\n" + "\n".repeat(40_000)
        val startNs = System.nanoTime()
        assertTrue(isPlain(source))
        assertTrue((System.nanoTime() - startNs) / 1_000_000 < 1_000)
    }

    @Test
    fun parsingAnyNestingNeedsLittleStack() {
        val hostile = listOf(
            quotes(20_000), emphasis(20_000), emphasis(490), "[".repeat(20_000) + "x" + "]".repeat(20_000), "![".repeat(5_000) + "x" + "](a)".repeat(5_000),
            "- ".repeat(5_000) + "x", "**a ".repeat(10_000) + "x" + "**".repeat(10_000), "(".repeat(20_000), "`".repeat(20_000) + "x",
        )
        var failure: Throwable? = null
        val thread = Thread(null, { hostile.forEach { source -> runCatching { MarkdownDocuments().get(source) }.onFailure { failure = it } } }, "small stack", 256 * 1024)
        thread.start()
        thread.join()
        failure?.let { throw it }
    }
}

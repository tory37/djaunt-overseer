package com.djaunt.overseer.mobile.ui

import android.content.ClipData
import androidx.core.net.toUri
import android.util.LruCache
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.djaunt.overseer.mobile.theme.ThemeColors
import kotlinx.coroutines.launch
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableHead
import org.commonmark.ext.gfm.tables.TableRow
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.internal.InlineParserImpl
import org.commonmark.node.Block
import org.commonmark.node.BlockQuote
import org.commonmark.node.BulletList
import org.commonmark.node.Code
import org.commonmark.node.Document
import org.commonmark.node.Emphasis
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.HardLineBreak
import org.commonmark.node.Heading
import org.commonmark.node.HtmlBlock
import org.commonmark.node.HtmlInline
import org.commonmark.node.Image
import org.commonmark.node.IndentedCodeBlock
import org.commonmark.node.Link
import org.commonmark.node.ListBlock
import org.commonmark.node.Node
import org.commonmark.node.OrderedList
import org.commonmark.node.Paragraph
import org.commonmark.node.SoftLineBreak
import org.commonmark.node.StrongEmphasis
import org.commonmark.node.ThematicBreak
import org.commonmark.node.Text as MarkdownText
import org.commonmark.parser.InlineParser
import org.commonmark.parser.InlineParserContext
import org.commonmark.parser.InlineParserFactory
import org.commonmark.parser.Parser
import org.commonmark.parser.SourceLine
import org.commonmark.parser.block.AbstractBlockParserFactory
import org.commonmark.parser.block.BlockStart
import org.commonmark.parser.block.MatchedBlockParser
import org.commonmark.parser.block.ParserState

// Far above what people and AIs write, and far below what crashes or freezes a phone.
internal const val MAX_NESTING_LEVELS = 16
internal const val MAX_TABLE_COLUMNS = 50
internal const val MAX_DRAWN_PIECES = 5_000

// Compose's time for one text grows with the square of its links.
internal const val MAX_LINKS_IN_TEXT = 200

// The parser calls itself once per level of styles and links, so one paragraph can't have more marks than this many levels need.
private const val MAX_INLINE_MARKS = 1_000
private const val INLINE_MARKS = "*_[<"

private class UndrawableException : Exception()

/** Ends the parse of one document early when it can't be drawn, because the parser's own work and memory have no limit. */
private class ParseGuard : AbstractBlockParserFactory(), InlineParserFactory {
    private var line: SourceLine? = null
    private var blockStartsInLine = 0
    private var parsedPieces = 0

    /** The parser asks once for each block that a line opens inside the one before. */
    override fun tryStart(state: ParserState, matchedBlockParser: MatchedBlockParser): BlockStart? {
        if (state.line !== line) {
            line = state.line
            blockStartsInLine = 0
        }
        blockStartsInLine += 1
        if (blockStartsInLine > MAX_NESTING_LEVELS + 1) throw UndrawableException()
        return BlockStart.none()
    }

    /** A table fills every row up to the width of its header, so its cells are counted while the parser makes them. */
    override fun create(context: InlineParserContext): InlineParser {
        val inlineParser = InlineParserImpl(context)
        return InlineParser { lines, block ->
            parsedPieces += 1
            if (parsedPieces > MAX_DRAWN_PIECES) throw UndrawableException()
            if (lines.content.count { it in INLINE_MARKS } > MAX_INLINE_MARKS) {
                block.appendChild(MarkdownText(lines.content))
            } else {
                inlineParser.parse(lines, block)
            }
        }
    }
}

private fun drawableDocument(source: String): Node? {
    val guard = ParseGuard()
    val parser = Parser.builder().extensions(listOf(TablesExtension.create())).customBlockParserFactory(guard).inlineParserFactory(guard).build()
    return try {
        parser.parse(source).takeIf(::isDrawable)
    } catch (_: UndrawableException) {
        null
    }
}

// Keep recent parse trees across lazy item recycling, bounded by the length of their source.
internal class MarkdownDocuments : LruCache<String, Node>(256 * 1024) {
    override fun create(key: String): Node = drawableDocument(key) ?: plainDocument(key)
    override fun sizeOf(key: String, value: Node) = key.length.coerceAtLeast(1)
}

/** This walk makes no calls per level, so any depth is safe. */
private fun isDrawable(document: Node): Boolean {
    var node = document
    var level = 0
    var pieces = 0
    var linksInText = 0
    while (true) {
        if (node.addsLevel()) level += 1
        if (node.isDrawnApart()) pieces += 1
        if (node is Link) linksInText += 1 else if (node is Block || node is TableCell) linksInText = 0
        if (level > MAX_NESTING_LEVELS || pieces > MAX_DRAWN_PIECES || linksInText > MAX_LINKS_IN_TEXT) return false
        if (node is TableRow && node.children().count() > MAX_TABLE_COLUMNS) return false
        var next = node.firstChild
        while (next == null) {
            if (node === document) return true
            if (node.addsLevel()) level -= 1
            next = node.next
            if (next == null) node = node.parent
        }
        node = next
    }
}

private fun Node.addsLevel() = this is BlockQuote || this is ListBlock || this is Emphasis || this is StrongEmphasis || this is Link || this is Image

private fun Node.isDrawnApart() = this is Block || this is TableRow || this is TableCell || this is Link

private fun plainDocument(source: String) = Document().apply { appendChild(Paragraph().apply { appendChild(MarkdownText(source)) }) }

private fun Node.children() = generateSequence(firstChild) { it.next }

private val LocalLinksEnabled = staticCompositionLocalOf { true }

@Composable
internal fun Markdown(source: String, documents: MarkdownDocuments = remember { MarkdownDocuments() }, linksEnabled: Boolean = true) {
    val document = remember(source, documents) { requireNotNull(documents.get(source)) }
    CompositionLocalProvider(LocalLinksEnabled provides linksEnabled) { Blocks(document) }
}

@Composable
private fun Blocks(parent: Node) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        parent.children().forEach { node ->
            when (node) {
                is Heading -> {
                    val size = when (node.level) {
                        1 -> 24
                        2 -> 20
                        else -> 18
                    }
                    Text(
                        inlineText(node), Modifier.semantics { heading() }, color = palette.text,
                        style = type.body.copy(fontSize = size.sp, lineHeight = (size + 7).sp, fontWeight = FontWeight.Bold),
                    )
                }
                is FencedCodeBlock -> CodeBlock(node.info.substringBefore(' '), node.literal)
                is IndentedCodeBlock -> CodeBlock("", node.literal)
                is TableBlock -> MarkdownTable(node)
                is OrderedList, is BulletList -> MarkdownList(node)
                is ThematicBreak -> HorizontalDivider(color = palette.line)
                is BlockQuote -> Row(Modifier.background(palette.surface).padding(12.dp)) { Blocks(node) }
                is HtmlBlock -> Text(node.literal, style = type.body, color = palette.text)
                else -> Text(inlineText(node), style = type.body, color = palette.text)
            }
        }
    }
}

@Composable
private fun MarkdownList(list: Node) {
    val start = (list as? OrderedList)?.markerStartNumber
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        list.children().forEachIndexed { index, item ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(if (start == null) "•" else "${start + index}.", color = palette.text, style = type.body)
                Blocks(item)
            }
        }
    }
}

@Composable
private fun MarkdownTable(table: TableBlock) {
    val columns = table.firstChild.firstChild.children().count().coerceAtLeast(1)
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val cellWidth = maxOf(maxWidth / columns, 108.dp * LocalDensity.current.fontScale)
        Column(Modifier.horizontalScroll(rememberScrollState())) {
            table.children().forEach { group ->
                val header = group is TableHead
                group.children().forEach { row ->
                    Row(if (header) Modifier.background(palette.surface) else Modifier) {
                        row.children().forEach { cell ->
                            Text(
                                inlineText(cell), Modifier.width(cellWidth).padding(8.dp),
                                color = if (header) palette.muted else palette.text,
                                style = if (header) type.label else type.body,
                            )
                        }
                    }
                    HorizontalDivider(Modifier.width(cellWidth * columns), color = palette.line)
                }
            }
        }
    }
}

@Composable
private fun inlineText(parent: Node): AnnotatedString {
    val colors = palette
    val links = LocalLinksEnabled.current
    return remember(parent, colors, links) { buildAnnotatedString { appendChildren(parent, colors, links) } }
}

private fun AnnotatedString.Builder.appendChildren(parent: Node, colors: ThemeColors, links: Boolean) {
    parent.children().forEach { node ->
        when (node) {
            is MarkdownText -> append(node.literal)
            is SoftLineBreak -> append(' ')
            is HardLineBreak -> append('\n')
            is HtmlInline -> append(node.literal)
            is Code -> withStyle(
                SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp, background = colors.raised, color = colors.info),
            ) { append(node.literal) }
            is StrongEmphasis -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { appendChildren(node, colors, links) }
            is Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { appendChildren(node, colors, links) }
            is Link -> {
                val uri = node.destination.toUri()
                val style = TextLinkStyles(SpanStyle(color = colors.info, textDecoration = TextDecoration.Underline))
                if (links && uri.scheme in listOf("https", "http") && !uri.host.isNullOrBlank()) {
                    val words = buildAnnotatedString { appendChildren(node, colors, links) }
                    withLink(LinkAnnotation.Url(node.destination, style)) { append(words) }
                    // The words of a link can name another site than the one it opens.
                    if (uri.userInfo != null || words.text != node.destination) append(" (${uri.host})")
                } else {
                    appendChildren(node, colors, links)
                }
            }
            else -> appendChildren(node, colors, links)
        }
    }
}

@Composable
internal fun CodeBlock(language: String, code: String) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth().clip(corner).background(palette.surface).border(1.dp, palette.line, corner)) {
        Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(language.ifBlank { "Code" }, Modifier.weight(1f), color = palette.muted, style = type.label)
            Tool("copy", "Copy code") {
                scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Code", code))) }
            }
        }
        HorizontalDivider(color = palette.line)
        val colors = palette
        val content = remember(code, colors, language) {
            val text = code.removeSuffix("\n")
            buildAnnotatedString {
                append(text)
                if (language == "diff" || language == "patch") {
                    var start = 0
                    for (line in text.lineSequence()) {
                        val color = when (line.firstOrNull()) {
                            '+' -> colors.good
                            '-' -> colors.bad
                            else -> colors.text
                        }
                        addStyle(SpanStyle(color), start, start + line.length)
                        start += line.length + 1
                    }
                }
            }
        }
        Text(
            content, Modifier.fillMaxWidth().background(palette.raised).horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 8.dp),
            style = type.code, softWrap = false, color = palette.text,
        )
    }
}

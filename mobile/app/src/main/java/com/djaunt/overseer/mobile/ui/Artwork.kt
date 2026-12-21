package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*
import com.djaunt.overseer.mobile.R

private class Anchor {
    var owner: Any? = null
    var origin by mutableStateOf(Offset.Zero)
    var bounds by mutableStateOf<Rect?>(null)
    var visible by mutableStateOf<Rect?>(null)
}
private val LocalAnchor = staticCompositionLocalOf { Anchor() }

@Composable
fun Scene(
    pose: HelmetPose,
    layer: @Composable (Rect?, HelmetPose) -> Unit,
    content: @Composable () -> Unit,
) {
    val target = remember { Anchor() }
    CompositionLocalProvider(LocalAnchor provides target) {
        Box(Modifier.fillMaxSize().background(palette.bg).onGloballyPositioned { target.origin = it.positionInRoot() }) {
            content()
            Box(Modifier.matchParentSize().drawWithContent {
                val clip = target.visible?.translate(-target.origin)
                if (clip == null) drawContent()
                else clipRect(clip.left, clip.top, clip.right, clip.bottom) { this@drawWithContent.drawContent() }
            }) {
                layer(target.bounds?.translate(-target.origin), pose)
            }
        }
    }
}

@Composable
private fun Slot(modifier: Modifier) {
    val target = LocalAnchor.current
    val owner = remember { Any() }
    DisposableEffect(target) {
        onDispose { if (target.owner === owner) target.bounds = null }
    }
    Spacer(modifier.onGloballyPositioned {
        target.owner = owner
        val full = Rect(it.positionInRoot(), it.size.toSize())
        val visible = it.boundsInRoot()
        target.bounds = full.takeUnless { visible.isEmpty }
        target.visible = visible.takeIf { it.height + 1f < full.height }
    })
}

@Composable
fun Illustration() {
    Box(Modifier.fillMaxWidth().height(220.dp).background(palette.surface), contentAlignment = Alignment.Center) {
        if (comic) Image(painterResource(R.drawable.skyline), null, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
        Slot(Modifier.size(228.dp, 200.dp))
    }
}

@Composable
fun Masthead(pc: String, online: Boolean, empty: Boolean, switch: () -> Unit) {
    Box(Modifier.fillMaxWidth().background(palette.surface)) {
        if (!empty) {
            Box(Modifier.matchParentSize().clipToBounds(), contentAlignment = Alignment.CenterEnd) {
                if (comic) Image(painterResource(R.drawable.skyline_home), null,
                    Modifier.fillMaxWidth(if (largeText) 0.48f else 0.56f).wrapContentWidth(Alignment.End).widthIn(max = 240.dp).fillMaxSize(),
                    alignment = Alignment.CenterStart, contentScale = ContentScale.Crop)
                Box(Modifier.widthIn(max = if (largeText) 168.dp else 210.dp).fillMaxWidth(), contentAlignment = Alignment.Center) { Slot(Modifier.size(136.dp, 100.dp)) }
            }
        }
        Column(Modifier.fillMaxWidth(if (empty) 1f else 0.57f).padding(start = 16.dp, top = 12.dp, bottom = 4.dp)) {
            Title("Overseer", if (largeText) type.titleCompact else type.brand, brand = true)
            Row(Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = switch),
                Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                Glyph("monitor", size = 18)
                Spacer(Modifier.size(8.dp).background(if (online) palette.good else palette.muted, RoundedCornerShape(50)))
                Text(pc, Modifier.weight(1f, false), style = type.control, fontWeight = FontWeight.Bold,
                    maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                Glyph("down", size = 16)
            }
        }
    }
    HeaderEdge()
}

@Composable
private fun HeaderEdge() {
    Spacer(Modifier.fillMaxWidth().height(if (comic) 4.dp else 1.dp).background(if (comic) palette.ink else palette.line))
}

@Composable
fun Header(
    label: String,
    back: () -> Unit,
    sub: (@Composable () -> Unit)? = null,
    menu: (() -> Unit)? = null,
    showHead: Boolean = true,
    tools: @Composable RowScope.() -> Unit = {},
) {
    val colors = palette
    val dotted = comic
    val compact = LocalWindowShort.current
    val background = Modifier.fillMaxWidth().background(colors.surface).drawWithCache {
        val path = Path().apply {
            moveTo(size.width * 0.54f, size.height)
            lineTo(size.width * 0.54f + size.height * 0.36f, 0f)
            lineTo(size.width, 0f)
            lineTo(size.width, size.height)
            close()
        }
        onDrawBehind {
            if (dotted) clipPath(path) {
                drawRect(colors.raised)
                val step = 5.dp.toPx()
                for (x in 0..(size.width / step).toInt()) for (y in 0..(size.height / step).toInt()) {
                    drawCircle(colors.surface, 1.dp.toPx(), Offset(x * step, y * step))
                }
            }
        }
    }.heightIn(min = if (compact) 48.dp else 72.dp).padding(horizontal = 8.dp)
    if (largeText && !compact && menu != null && sub != null) {
        Column(background.padding(vertical = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Tool("back", "Back", back)
                Text(if (comic) label.uppercase() else label,
                    Modifier.weight(1f).heightIn(max = 104.dp).verticalScroll(rememberScrollState()).semantics { heading() },
                    style = type.row)
                tools()
                Tool("more", "Session actions", menu)
            }
            Row(Modifier.padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { sub() }
                if (showHead) Slot(Modifier.size(80.dp, 64.dp))
            }
        }
    } else Row(background,
        Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        Tool("back", "Back", back)
        Column(Modifier.weight(1f).padding(vertical = if (compact) 0.dp else 8.dp), Arrangement.spacedBy(4.dp)) {
            Title(label, if (compact || largeText) type.row else type.titleCompact)
            if (!compact) sub?.invoke()
        }
        if (showHead) Slot(Modifier.size(80.dp, if (compact) 48.dp else 64.dp))
        tools()
        if (menu != null) Tool("more", "Session actions", menu)
    }
    HeaderEdge()
}

val LocalWindowShort = compositionLocalOf { false }

package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.*

@Composable
fun Blank(icon: String, title: String, message: String = "") {
    Column(Modifier.fillMaxWidth().padding(16.dp, 32.dp), Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally) {
        Glyph(icon, size = 44)
        Text(title, style = type.row, textAlign = TextAlign.Center)
        if (message.isNotEmpty()) Text(message, color = palette.muted, textAlign = TextAlign.Center)
    }
}

@Composable
fun EmptyHint() {
    Box(Modifier.fillMaxWidth().padding(16.dp, 32.dp), contentAlignment = Alignment.Center) {
        HintBubble("No sessions yet. Start one below.")
    }
}

@Composable
internal fun HintBubble(message: String, modifier: Modifier = Modifier) {
    val paper = if (comic) palette.text else palette.raised
    val shape = if (comic) RoundedCornerShape(20.dp) else corner
    val tail = if (comic) Modifier.drawBehind {
        drawPath(Path().apply {
            moveTo(24.dp.toPx(), size.height - 1.dp.toPx())
            lineTo(24.dp.toPx(), size.height + 12.dp.toPx())
            lineTo(36.dp.toPx(), size.height - 1.dp.toPx())
            close()
        }, paper)
    } else Modifier
    Text(message, modifier.then(tail).background(paper, shape).padding(16.dp, 12.dp),
        color = if (comic) palette.ink else palette.text, style = type.bubble)
}

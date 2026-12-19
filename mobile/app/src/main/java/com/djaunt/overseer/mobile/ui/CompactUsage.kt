package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.UsageWindowKind
import com.djaunt.overseer.mobile.screens.UsageCard
import com.djaunt.overseer.mobile.screens.UsageRow

private data class ShortLimit(val ai: Ai, val row: UsageRow) {
    val used = requireNotNull(row.usedPercent)
    val percent = used.percentText()
    val weight = when (ai) {
        Ai.Gpt -> 0.85f
        Ai.Antigravity -> 1.35f
        else -> 1f
    }

    fun summary() = listOfNotNull(ai.displayName, row.group, row.windowName(), "$percent percent used", row.ageLabel())
        .joinToString(", ")
}

@Composable
internal fun CompactUsage(cards: List<UsageCard>, open: () -> Unit) {
    val limits = cards.mapNotNull { card ->
        card.rows.filter { it.kind == UsageWindowKind.Short && it.usedPercent != null }
            .maxByOrNull { requireNotNull(it.usedPercent) }?.let { ShortLimit(card.ai, it) }
    }
    if (limits.isEmpty()) return
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).background(palette.surface)
        .clickable(role = Role.Button, onClick = open)
        .clearAndSetSemantics { contentDescription = limits.joinToString(". ", prefix = "Usage, ") { it.summary() } }
        .padding(16.dp, 12.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
        if (largeText) {
            Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) {
                for (limit in limits) ShortMeter(limit, Modifier.fillMaxWidth())
            }
        } else {
            for (limit in limits) ShortMeter(limit, Modifier.weight(limit.weight).align(Alignment.Bottom))
        }
        Glyph("right", size = 16)
    }
    RuleLine()
}

@Composable
private fun ShortMeter(limit: ShortLimit, modifier: Modifier) {
    Column(modifier, Arrangement.spacedBy(6.dp)) {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(limit.ai.displayName, Modifier.padding(end = 4.dp), style = type.label)
            val old = limit.row.isOld
            Text(if (old) "Old ${limit.percent}%" else "${limit.percent}%", style = type.label,
                color = if (old) palette.warn else palette.text, fontWeight = FontWeight.Bold)
        }
        UsageBar(limit.ai, limit.used, compact = true)
    }
}

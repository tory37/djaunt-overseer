package com.djaunt.overseer.mobile.ui

import android.content.Context
import android.text.format.DateFormat
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.api.*
import com.djaunt.overseer.mobile.screens.*
import java.math.BigDecimal
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date

private const val MINUTE_MS = 60_000L
private const val HOUR_MS = 60 * MINUTE_MS
private const val DAY_MINUTES = 24 * 60

internal fun UsageRow.windowName(): String {
    if (kind == UsageWindowKind.Weekly) return "Weekly"
    val days = windowMinutes / DAY_MINUTES
    val hours = windowMinutes % DAY_MINUTES / 60
    val minutes = windowMinutes % 60
    return buildList {
        if (days > 0) add(if (days == 1) "1 day" else "$days days")
        if (hours > 0) add(if (hours == 1) "1 hour" else "$hours hours")
        if (minutes > 0) add(if (minutes == 1) "1 minute" else "$minutes minutes")
    }.joinToString(" ")
}

internal fun Double.percentText(): String = BigDecimal.valueOf(this).stripTrailingZeros().toPlainString()

internal val UsageRow.isOld get() = ageMs >= HOUR_MS

internal fun UsageRow.ageLabel(): String {
    val minutes = ageMs / MINUTE_MS
    val hours = ageMs / HOUR_MS
    return when {
        hours >= 24 -> "Old · ${hours / 24}d ago"
        isOld -> "Old · ${hours}h ago"
        minutes > 0 -> "Updated ${minutes}m ago"
        else -> "Updated just now"
    }
}

internal fun UsageRow.resetTime(context: Context): String? {
    val reset = resetsAtMs ?: return null
    val time = DateFormat.getTimeFormat(context).format(Date(reset))
    val zone = ZoneId.systemDefault()
    val today = Instant.ofEpochMilli(measuredAtMs + ageMs).atZone(zone).toLocalDate()
    val day = Instant.ofEpochMilli(reset).atZone(zone).toLocalDate()
    if (day == today) return time
    val pattern = if (day.isBefore(today.plusDays(7))) "EEE" else "EEE MMM d"
    return "${day.format(DateTimeFormatter.ofPattern(pattern))} $time"
}

private fun UsageCard.gapMessage(): String = when (gap) {
    UsageGap.NoData -> if (ai == Ai.Claude) {
        "Claude usage comes only from Claude sessions run through Overseer Mobile."
    } else {
        "No usage data from this PC yet."
    }
    UsageGap.NotInstalled -> "${ai.displayName} isn’t installed on this PC."
    UsageGap.TooOld -> "Update the ${ai.displayName} CLI on this PC."
    UsageGap.Failed -> "The PC couldn’t read ${ai.displayName} usage."
    UsageGap.Unknown, null -> "Usage is unavailable for ${ai.displayName}."
}

@Composable
internal fun UsageBar(ai: Ai, used: Double, compact: Boolean = false) {
    val color = when (ai) {
        Ai.Claude -> palette.accent
        Ai.Gpt -> palette.info
        Ai.Antigravity -> palette.good
        Ai.Unknown -> palette.muted
    }
    Box(Modifier.fillMaxWidth().height(if (compact) 4.dp else 8.dp).background(palette.line)) {
        Spacer(Modifier.fillMaxHeight().fillMaxWidth((used / 100).toFloat()).background(color))
    }
}

@Composable
private fun LimitWindow(ai: Ai, row: UsageRow, showAge: Boolean) {
    val name = row.windowName()
    val used = row.usedPercent
    val percent = used?.percentText()
    val reset = if (used != null) row.resetTime(LocalContext.current) else null
    val spoken = listOfNotNull(
        ai.displayName, row.group, name, percent?.let { "$it percent used" } ?: "window reset",
        reset?.let { "resets at $it" }, row.ageLabel(),
    ).joinToString(", ")
    Column(Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = spoken }, Arrangement.spacedBy(8.dp)) {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(name, Modifier.padding(end = 8.dp))
            Text(percent?.let { "$it% used" } ?: "Window reset", fontWeight = FontWeight.Bold)
        }
        if (used != null) UsageBar(ai, used)
        if (reset != null || showAge) {
            FlowRow(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                if (reset != null) Text("Resets $reset", Modifier.padding(end = 8.dp), palette.muted, style = type.label)
                if (showAge) Age(row)
            }
        }
    }
}

@Composable
private fun Age(row: UsageRow) {
    Text(row.ageLabel(), color = if (row.isOld) palette.warn else palette.muted, style = type.label)
}

@Composable
private fun UsageSection(card: UsageCard) {
    val common = card.rows.firstOrNull()?.takeIf { first -> card.rows.all { it.ageMs == first.ageMs } }
    Column(Modifier.fillMaxWidth().padding(bottom = 12.dp), Arrangement.spacedBy(8.dp)) {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically) {
            Text(card.ai.displayName, Modifier.padding(end = 8.dp).semantics { heading() }, style = type.row)
            if (card.rows.isEmpty()) Text("Unavailable", color = palette.muted, style = type.label)
            else if (common != null) Age(common)
        }
        if (card.rows.isEmpty()) Text(card.gapMessage(), color = palette.muted)
        for ((group, windows) in card.rows.groupBy { it.group }) {
            if (group != null) Text(group, Modifier.semantics { heading() }, style = type.control, fontWeight = FontWeight.Bold)
            for (window in windows) LimitWindow(card.ai, window, showAge = common == null)
        }
    }
    RuleLine()
}

@Composable
fun Usage(model: UsageScreenModel, back: () -> Unit, offline: HostFailure? = null) {
    val usage by model.state.collectAsStateWithLifecycle()
    val scroll = rememberScrollState()
    val failure = usage.refreshFailure ?: offline
    LaunchedEffect(failure) { if (failure != null) scroll.scrollTo(0) }
    Column(Modifier.fillMaxSize()) {
        Header("Usage", back)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(16.dp, 16.dp, 16.dp, 8.dp),
            Arrangement.spacedBy(16.dp)) {
            when (val status = usage.status) {
                UsageStatus.Loading -> Text("Loading usage…", color = palette.muted)
                is UsageStatus.Unavailable -> Text(status.failure.messageForUser(), color = palette.warn, style = type.row)
                UsageStatus.Showing -> {
                    if (failure != null) {
                        val message = if (offline != null) "Offline. Showing last usage." else "Refresh failed."
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("$message ${failure.messageForUser()}",
                                Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }, palette.warn, style = type.control)
                            if (offline == null) Tool("x", "Dismiss refresh failure", model::dismissRefreshFailure)
                        }
                    }
                    for (card in usage.cards) Column { UsageSection(card) }
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("Reset times use your phone’s time zone.", color = palette.muted, style = type.label)
                        Text("Claude and GPT update only when a session runs on the PC.", color = palette.muted, style = type.label)
                    }
                }
            }
        }
        Dock {
            val label = when {
                usage.isRefreshing -> "Refreshing…"
                usage.status is UsageStatus.Unavailable -> "Retry"
                else -> "Refresh usage"
            }
            Action(label, Modifier.fillMaxWidth(), enabled = !usage.isRefreshing && usage.status != UsageStatus.Loading,
                icon = "retry", onClick = model::refresh)
        }
    }
}

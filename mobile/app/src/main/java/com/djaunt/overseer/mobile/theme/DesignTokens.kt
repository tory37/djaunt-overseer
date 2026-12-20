package com.djaunt.overseer.mobile.theme

import androidx.compose.ui.graphics.Color

// The approved values of mobile-design/tokens.json. A test keeps the two equal.

data class ThemeColors(
    val bg: Color,
    val surface: Color,
    val raised: Color,
    val line: Color,
    val text: Color,
    val muted: Color,
    val accent: Color,
    val onAccent: Color,
    val good: Color,
    val bad: Color,
    val info: Color,
    val warn: Color,
    val ink: Color,
)

data class TextToken(val family: String, val weight: Int, val sizeSp: Int, val lineHeightSp: Int)

data class ThemeTypography(
    val title: TextToken,
    val titleCompact: TextToken,
    val row: TextToken,
    val control: TextToken,
    val label: TextToken,
    val bubble: TextToken,
    val body: TextToken,
    val code: TextToken,
    val brand: TextToken,
)

/** [radiusDp] and [shadowOffsetDp] shape cards and buttons. */
enum class OverseerTheme(val colors: ThemeColors, val typography: ThemeTypography, val radiusDp: Int, val shadowOffsetDp: Int) {
    Comic(COMIC_COLORS, COMIC_TYPOGRAPHY, radiusDp = 2, shadowOffsetDp = 3),
    Obsidian(OBSIDIAN_COLORS, QUIET_TYPOGRAPHY, radiusDp = 8, shadowOffsetDp = 0),
    Hoard(HOARD_COLORS, QUIET_TYPOGRAPHY, radiusDp = 8, shadowOffsetDp = 0),
    Ember(EMBER_COLORS, QUIET_TYPOGRAPHY, radiusDp = 8, shadowOffsetDp = 0),
    Frost(FROST_COLORS, QUIET_TYPOGRAPHY, radiusDp = 8, shadowOffsetDp = 0),
    Parchment(PARCHMENT_COLORS, QUIET_TYPOGRAPHY, radiusDp = 8, shadowOffsetDp = 0),
}

object Spacing {
    const val unitDp = 4
    const val inlineDp = 8
    const val compactDp = 12
    const val gutterDp = 16
    const val sectionDp = 24
    const val blockDp = 32
    const val minTargetDp = 48
    const val dockGapDp = 12
    const val bubbleRadiusDp = 20
    const val gestureRadiusDp = 4
}

object Motion {
    const val panelMs = 160
    const val pressMs = 120
    const val reducedMs = 0
}

private val COMIC_COLORS = ThemeColors(
    bg = Color(0xFF0C1220),
    surface = Color(0xFF101A2B),
    raised = Color(0xFF1B2B43),
    line = Color(0xFF354967),
    text = Color(0xFFF6F3E9),
    muted = Color(0xFFBBCBE1),
    accent = Color(0xFFFFCA36),
    onAccent = Color(0xFF090F1C),
    good = Color(0xFF69E1BA),
    bad = Color(0xFFFF8985),
    info = Color(0xFF90C8FF),
    warn = Color(0xFFFFCE51),
    ink = Color(0xFF04070E),
)

private val OBSIDIAN_COLORS = ThemeColors(
    bg = Color(0xFF131519),
    surface = Color(0xFF0E0F13),
    raised = Color(0xFF1B1E24),
    line = Color(0xFF262A32),
    text = Color(0xFFE6E8EC),
    muted = Color(0xFF9096A2),
    accent = Color(0xFFE0B04A),
    onAccent = Color(0xFF131519),
    good = Color(0xFF6FCF97),
    bad = Color(0xFFF0727A),
    info = Color(0xFF7CCFE0),
    warn = Color(0xFFE9C46A),
    ink = Color(0xFF131519),
)

private val HOARD_COLORS = ThemeColors(
    bg = Color(0xFF0F0C05),
    surface = Color(0xFF13110E),
    raised = Color(0xFF1C1913),
    line = Color(0xFF2A251C),
    text = Color(0xFFEDE6D6),
    muted = Color(0xFF8E887A),
    accent = Color(0xFFD4A017),
    onAccent = Color(0xFF0D0C0A),
    good = Color(0xFF56C174),
    bad = Color(0xFFEA5A3F),
    info = Color(0xFF75D9F4),
    warn = Color(0xFFF4C13D),
    ink = Color(0xFF0D0C0A),
)

private val EMBER_COLORS = ThemeColors(
    bg = Color(0xFF130905),
    surface = Color(0xFF170E0A),
    raised = Color(0xFF241610),
    line = Color(0xFF352115),
    text = Color(0xFFEDE6D6),
    muted = Color(0xFF948677),
    accent = Color(0xFFFF6B2C),
    onAccent = Color(0xFF100A07),
    good = Color(0xFF47D9A4),
    bad = Color(0xFFFA444E),
    info = Color(0xFF75D9F4),
    warn = Color(0xFFF6C040),
    ink = Color(0xFF100A07),
)

private val FROST_COLORS = ThemeColors(
    bg = Color(0xFF070B13),
    surface = Color(0xFF0A121E),
    raised = Color(0xFF111E2E),
    line = Color(0xFF1B2C44),
    text = Color(0xFFE3E8F0),
    muted = Color(0xFF8590A3),
    accent = Color(0xFF6BA4FF),
    onAccent = Color(0xFF060B14),
    good = Color(0xFF60D8B3),
    bad = Color(0xFFFB6161),
    info = Color(0xFFB988F5),
    warn = Color(0xFFF1D26E),
    ink = Color(0xFF060B14),
)

private val PARCHMENT_COLORS = ThemeColors(
    bg = Color(0xFFF7EDD5),
    surface = Color(0xFFEBE4D3),
    raised = Color(0xFFF8F3E7),
    line = Color(0xFFD3C8AF),
    text = Color(0xFF26211A),
    muted = Color(0xFF655D4F),
    accent = Color(0xFF835E0F),
    onAccent = Color(0xFFF8F3E7),
    good = Color(0xFF1D733A),
    bad = Color(0xFFBD2B20),
    info = Color(0xFF2365B2),
    warn = Color(0xFF785700),
    ink = Color(0xFF26211A),
)

private val COMIC_TYPOGRAPHY = ThemeTypography(
    title = TextToken("Anton", 400, 28, 36),
    titleCompact = TextToken("Anton", 400, 24, 32),
    row = TextToken("Barlow Condensed", 700, 18, 22),
    control = TextToken("Barlow Condensed", 600, 16, 20),
    label = TextToken("Barlow Condensed", 600, 14, 18),
    bubble = TextToken("Comic Neue", 700, 16, 20),
    body = TextToken("sans-serif", 400, 16, 24),
    code = TextToken("monospace", 400, 13, 20),
    brand = TextToken("Anton", 400, 32, 40),
)

private val QUIET_TYPOGRAPHY = ThemeTypography(
    title = TextToken("sans-serif", 700, 28, 36),
    titleCompact = TextToken("sans-serif", 700, 24, 32),
    row = TextToken("sans-serif", 700, 16, 20),
    control = TextToken("sans-serif", 600, 15, 20),
    label = TextToken("sans-serif", 600, 14, 18),
    bubble = TextToken("sans-serif", 400, 16, 24),
    body = TextToken("sans-serif", 400, 16, 24),
    code = TextToken("monospace", 400, 13, 20),
    brand = TextToken("sans-serif", 700, 32, 40),
)

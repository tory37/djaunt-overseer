package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.djaunt.overseer.mobile.R
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.theme.*

private val anton = FontFamily(Font(R.font.anton_400))
private val barlow = FontFamily(
    Font(R.font.barlow_condensed_600, FontWeight.SemiBold),
    Font(R.font.barlow_condensed_700, FontWeight.Bold),
)
private val neue = FontFamily(Font(R.font.comic_neue_700, FontWeight.Bold))

private fun TextToken.style() = TextStyle(
    fontFamily = when (family) {
        "Anton" -> anton
        "Barlow Condensed" -> barlow
        "Comic Neue" -> neue
        "monospace" -> FontFamily.Monospace
        else -> FontFamily.SansSerif
    },
    fontWeight = FontWeight(weight),
    fontSize = sizeSp.sp,
    lineHeight = lineHeightSp.sp,
)

class Styles(tokens: ThemeTypography) {
    val title = tokens.title.style()
    val titleCompact = tokens.titleCompact.style()
    val row = tokens.row.style()
    val control = tokens.control.style()
    val label = tokens.label.style()
    val bubble = tokens.bubble.style()
    val body = tokens.body.style()
    val code = tokens.code.style()
    val brand = tokens.brand.style()
}

val LocalDesign = staticCompositionLocalOf { OverseerTheme.Comic }
private val LocalTypography = staticCompositionLocalOf { Styles(OverseerTheme.Comic.typography) }
val type @Composable get() = LocalTypography.current
val palette @Composable get() = LocalDesign.current.colors
val comic @Composable get() = LocalDesign.current == OverseerTheme.Comic
val corner @Composable get() = RoundedCornerShape(LocalDesign.current.radiusDp.dp)
val largeText @Composable get() = LocalDensity.current.fontScale > 1.35f

@Composable
fun PhoneTheme(theme: OverseerTheme, content: @Composable () -> Unit) {
    val styles = remember(theme) { Styles(theme.typography) }
    CompositionLocalProvider(LocalDesign provides theme, LocalTypography provides styles, LocalContentColor provides theme.colors.text) {
        ProvideTextStyle(styles.body, content)
    }
}

@Composable
fun Title(label: String, style: TextStyle = type.titleCompact, brand: Boolean = false) {
    val shadow = with(LocalDensity.current) { 2.dp.toPx() }
    val heading = if (comic) style.copy(
        shadow = Shadow(palette.ink, Offset(shadow, shadow), 0f),
        letterSpacing = if (brand) 0.05.em else 0.03.em,
    ) else style
    Box(Modifier.semantics { heading() }) {
        if (comic && brand) {
            Text(label.uppercase(), Modifier.offset(3.dp, 3.dp).clearAndSetSemantics {}, palette.accent, style = heading.copy(shadow = null))
        }
        Text(if (comic) label.uppercase() else label, style = heading, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun Glyph(name: String, color: Color = palette.text, size: Int = 20) {
    val path = remember(name) { PathParser().parsePathString(paths.getValue(name)).toPath() }
    Canvas(Modifier.size(size.dp)) {
        scale(this.size.width / 24f, pivot = Offset.Zero) {
            drawPath(path, color, style = Stroke(1.55f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

@Composable
fun Tool(icon: String, label: String, onClick: () -> Unit) {
    Box(Modifier.size(48.dp).semantics { contentDescription = label }.clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center) { Glyph(icon) }
}

@Composable
fun Action(
    label: String,
    modifier: Modifier = Modifier,
    primary: Boolean = false,
    enabled: Boolean = true,
    icon: String? = null,
    isDestructive: Boolean = false,
    onClick: () -> Unit,
) {
    val filled = (primary || isDestructive) && enabled
    val foreground = when {
        !enabled -> palette.muted
        isDestructive -> palette.surface
        primary -> palette.onAccent
        else -> palette.text
    }
    val fill = if (isDestructive) palette.bad else palette.accent
    val shade = palette.ink
    val shape = corner
    val depth = if (filled) LocalDesign.current.shadowOffsetDp.dp else 0.dp
    Row(
        modifier.heightIn(min = 48.dp).drawBehind {
            if (depth > 0.dp) drawRect(shade, Offset(depth.toPx(), depth.toPx()), size)
        }.clip(shape).background(if (filled) fill else palette.surface)
            .border(1.dp, if (filled) shade else palette.line, shape)
            .clickable(enabled, role = Role.Button, onClick = onClick).padding(8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) Glyph(icon, foreground)
        Text(label, color = foreground, style = type.control, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
    }
}

@Composable
fun Field(
    value: String, edit: (String) -> Unit, hint: String, modifier: Modifier = Modifier,
    lines: Int = 1, enabled: Boolean = true, singleLine: Boolean = lines == 1, secret: Boolean = false,
    isExact: Boolean = false,
    onDone: (() -> Unit)? = null,
) {
    val colors = palette
    BasicTextField(value, edit, modifier.fillMaxWidth().heightIn(min = 50.dp).background(colors.bg, corner)
        .border(1.dp, colors.line, corner).semantics { contentDescription = hint }.padding(12.dp),
        textStyle = type.body.copy(color = colors.text), cursorBrush = SolidColor(colors.accent),
        singleLine = singleLine, maxLines = lines, enabled = enabled,
        keyboardOptions = when {
            // Only a password keyboard neither suggests nor learns.
            secret || isExact -> KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false)
            onDone != null -> KeyboardOptions(imeAction = ImeAction.Done)
            else -> KeyboardOptions.Default
        },
        keyboardActions = if (onDone == null) KeyboardActions.Default else KeyboardActions(onDone = { onDone() }),
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
    ) { input ->
        Box(contentAlignment = if (lines > 1) Alignment.TopStart else Alignment.CenterStart) {
            if (value.isEmpty()) Text(hint, color = colors.muted, maxLines = lines, overflow = TextOverflow.Ellipsis)
            input()
        }
    }
}

@Composable
fun RuleLine() = Spacer(Modifier.fillMaxWidth().height(1.dp).background(palette.line))

@Composable
fun Dock(content: @Composable RowScope.() -> Unit) {
    Column(Modifier.background(palette.surface)) {
        RuleLine()
        Row(Modifier.fillMaxWidth().padding(16.dp, 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically, content)
    }
}

@Composable
fun Sheet(title: String, close: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val density = LocalDensity.current
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        CompositionLocalProvider(LocalDensity provides density) {
            SheetBody(title, close, content)
        }
    }
}

@Composable
private fun SheetBody(title: String, close: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        Spacer(Modifier.matchParentSize().clickable(interactionSource = null, indication = null, onClick = close).clearAndSetSemantics {})
        Column(Modifier.fillMaxWidth().statusBarsPadding().background(palette.surface)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom))
            .verticalScroll(rememberScrollState()).padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f).semantics { heading() }, style = type.row, fontSize = 21.sp, lineHeight = 26.sp)
                Tool("x", "Close", close)
            }
            content()
        }
    }
}

fun HostFailure.messageForUser() = when (this) {
    HostFailure.Unreachable -> "PC unreachable. Wake your PC or check Tailscale."
    HostFailure.TailscaleOff -> "No VPN connection. Turn on Tailscale. If it’s on, include this app in its split tunneling."
    HostFailure.Revoked -> "This phone was removed on the PC. Pair it again."
    HostFailure.AppTooOld -> "Update this app to reconnect."
    HostFailure.HostTooOld -> "Update Overseer on the PC, then try again."
    HostFailure.FileUnreadable -> "This phone can’t read that file. Pick it again."
    HostFailure.FileTooLarge -> "That file is over 50 MB."
    HostFailure.PhoneStorageFull -> "This phone couldn’t save the file. Free some space, then try again."
    HostFailure.FileCleared -> "This phone cleared its saved files. Open the file again."
    is HostFailure.Refused -> message
}

@Composable
fun Problem(failure: HostFailure, retry: () -> Unit, pair: () -> Unit, update: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(12.dp)) {
        Text(failure.messageForUser(), color = palette.warn, style = type.row)
        when (failure) {
            HostFailure.Revoked -> Action("Pair again", primary = true, onClick = pair)
            HostFailure.AppTooOld -> Action("Check for updates", primary = true, onClick = update)
            else -> Action("Retry", icon = "retry", onClick = retry)
        }
    }
}

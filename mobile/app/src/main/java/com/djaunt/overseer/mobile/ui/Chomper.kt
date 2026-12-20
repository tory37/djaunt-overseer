package com.djaunt.overseer.mobile.ui

import android.animation.ValueAnimator
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.withInfiniteAnimationFrameMillis
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.VectorGroup
import androidx.compose.ui.graphics.vector.VectorPath
import androidx.compose.ui.graphics.vector.toPath
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.djaunt.overseer.mobile.R
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.screens.SessionRow
import com.djaunt.overseer.mobile.theme.Motion
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

private const val CROSSING_MS = 3600L
private const val BITE_MS = 360L
private const val HALF_TURN_MS = 96L
private const val STILL_MS = 900L

internal data class ChomperPose(val position: Float, val facing: Float, val jawDegrees: Float)

internal fun chomperPose(elapsedMs: Long): ChomperPose {
    val phase = elapsedMs % (2 * CROSSING_MS)
    val progress = phase % CROSSING_MS
    val distance = (1 - cos(PI * phase / CROSSING_MS)) / 2
    val turn = minOf(progress, CROSSING_MS - progress).coerceAtMost(HALF_TURN_MS)
    val direction = if (phase < CROSSING_MS) 1f else -1f
    val facing = direction * sin(PI / 2 * turn / HALF_TURN_MS).toFloat()
    val bite = cos(2 * PI * (elapsedMs % BITE_MS) / BITE_MS)
    return ChomperPose(distance.toFloat(), facing, (14 - 19 * bite).toFloat())
}

private enum class LineActivity { None, Working, Compacting }

/** Offline, nobody knows if the session still works. */
@Composable
internal fun Chomper(session: SessionRow, isOnline: Boolean) {
    val activity = when {
        !isOnline -> LineActivity.None
        session.isCompacting -> LineActivity.Compacting
        session.state == SessionState.Working -> LineActivity.Working
        else -> LineActivity.None
    }
    val compacting = activity == LineActivity.Compacting
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val scale = rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor
    val reduced = scale == 0f || !ValueAnimator.areAnimatorsEnabled()
    val duration = if (reduced) Motion.reducedMs else Motion.panelMs
    val spoken = if (compacting) "compacting the chat" else "working"
    val status = if (activity == LineActivity.None) Modifier else Modifier.clearAndSetSemantics {
        contentDescription = "${session.ai.displayName} is $spoken"
        liveRegion = LiveRegionMode.Polite
    }
    // The input section draws after this, and would cut off the jaw.
    Column(status.zIndex(1f)) {
        Box {
            RuleLine()
            // The drawing straddles the rule without contributing to the composer's height.
            Box(Modifier.matchParentSize().requiredHeight(28.dp)) {
                Crossfade(activity, animationSpec = tween(duration), label = "line activity") { shown ->
                    if (shown != LineActivity.None) {
                        HelmetTrack(shown == LineActivity.Compacting, shown == activity && lifecycle == Lifecycle.State.RESUMED, reduced)
                    }
                }
            }
        }
        AnimatedVisibility(
            visible = compacting,
            enter = expandVertically(tween(duration), expandFrom = Alignment.Top) + fadeIn(tween(duration)),
            exit = shrinkVertically(tween(duration), shrinkTowards = Alignment.Top) + fadeOut(tween(duration)),
            modifier = Modifier.clearAndSetSemantics {},
        ) {
            Text(
                "Compacting the chat…",
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp),
                color = palette.warn, style = type.control, textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun HelmetTrack(compacting: Boolean, running: Boolean, reduced: Boolean) {
    val vector = ImageVector.vectorResource(R.drawable.helmet_flat)
    val helmet = remember(vector) { FlatHelmet(vector) }
    val colors = palette
    val tint = if (compacting) colors.warn else colors.accent
    var elapsed by remember { mutableLongStateOf(STILL_MS) }
    LaunchedEffect(running, reduced) {
        if (!running || reduced) return@LaunchedEffect
        val start = withInfiniteAnimationFrameMillis { it } - elapsed
        while (true) elapsed = withInfiniteAnimationFrameMillis { it } - start
    }
    Spacer(Modifier.fillMaxWidth().requiredHeight(28.dp).drawWithCache {
        val reach = 80.dp.toPx()
        val trail = Brush.horizontalGradient(listOf(tint.copy(alpha = 0f), tint), -reach, 0f)
        val edge = 16.dp.toPx()
        val width = size.width - 2 * edge
        onDrawBehind {
            val pose = chomperPose(if (reduced) STILL_MS else elapsed)
            fun head(x: Float, facing: Float) {
                if (facing == 0f) return
                withTransform({
                    translate(x, center.y)
                    scale(facing, 1f, Offset.Zero)
                }) {
                    drawRect(trail, Offset(-reach, -1.dp.toPx()), Size(reach - 8.dp.toPx(), 2.dp.toPx()))
                    helmet.draw(this, pose.jawDegrees, tint, colors.text, colors.surface)
                }
            }
            if (compacting) {
                val offset = 28.dp.toPx() + (width / 2 - 28.dp.toPx()) * (1f - pose.position)
                head(center.x - offset, 1f)
                head(center.x + offset, -1f)
                val spacing = (offset - edge) / 3
                for (tick in -2..2) {
                    val x = center.x + tick * spacing
                    drawLine(tint, Offset(x, center.y - 3.dp.toPx()), Offset(x, center.y + 3.dp.toPx()), 2.dp.toPx())
                }
            } else {
                head(edge + width * pose.position, pose.facing)
            }
        }
    })
}

private class FlatHelmet(vector: ImageVector) {
    private val paths = (vector.root[0] as VectorGroup).filterIsInstance<VectorPath>()
        .filter { it.name.isNotEmpty() }.associate { it.name to it.pathData.toPath() }
    private val wings = listOf("crest", "feather", "wingTop", "wingMiddle", "wingTip").map(paths::getValue)
    private val dome = paths.getValue("dome")
    private val visor = paths.getValue("visor")
    private val jaw = paths.getValue("jaw")

    fun draw(scope: DrawScope, opening: Float, tint: Color, metal: Color, inset: Color) = with(scope) {
        // The mouth meets the rule at y=237 in the original, untranslated vector coordinates.
        val scale = 28.dp.toPx() / 406f
        withTransform({
            scale(scale, scale, Offset.Zero)
            translate(-257f, -237f)
        }) {
            for (wing in wings) drawPath(wing, tint)
            drawPath(dome, metal)
            drawPath(visor, inset)
            rotate(opening, Offset(280f, 247f)) { drawPath(jaw, metal) }
        }
    }
}

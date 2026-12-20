package com.djaunt.overseer.mobile.ui

import android.app.ActivityManager
import android.animation.ValueAnimator
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.djaunt.overseer.mobile.R
import kotlin.math.roundToInt

private const val FRAME_NANOS = 1_000_000_000L / 30

private class FrameClock {
    private var last = 0L

    suspend fun next(): Float {
        var now = withFrameNanos { it }
        while (last != 0L && now - last < FRAME_NANOS - 100_000L) now = withFrameNanos { it }
        val dt = if (last == 0L) 0f else ((now - last) / 1e9f).coerceAtMost(.1f)
        last = now
        return dt
    }
}

@Composable
fun HelmetLayer(bounds: Rect?, pose: HelmetPose) {
    val context = LocalContext.current
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val active = lifecycle == Lifecycle.State.RESUMED && bounds != null && !bounds.isEmpty
    val scale = rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor
    val reduced = scale == 0f || !ValueAnimator.areAnimatorsEnabled()
    var flat by remember(context) {
        val device = context.getSystemService(ActivityManager::class.java)?.deviceConfigurationInfo
        mutableStateOf((device?.reqGlEsVersion ?: 0) < 0x30000)
    }
    var slot by remember { mutableStateOf<Rect?>(null) }
    var frame by remember { mutableStateOf<HelmetFrame?>(null) }
    val motion = remember { HelmetMotion() }
    val clock = remember(active) { FrameClock() }
    val opacity = when {
        !active -> 0f
        pose == HelmetPose.Offline -> .48f
        else -> 1f
    }

    // Vertical scroll changes the slot's top without starting a new glide.
    val destination by rememberUpdatedState(bounds)
    LaunchedEffect(active, bounds?.size, bounds?.left, pose, reduced, flat) {
        if (!active) {
            frame = null
            return@LaunchedEffect
        }
        val start = slot ?: bounds
        val glide = !reduced && start != bounds
        var elapsed = if (glide) 0f else SETTLE_SECONDS
        var first = true
        do {
            val dt = clock.next().let { if (first) 0f else it }
            first = false
            elapsed += dt
            val target = destination ?: return@LaunchedEffect
            val current = if (elapsed < SETTLE_SECONDS) lerp(start, target, ease(elapsed)) else target
            slot = current
            if (!flat) frame = HelmetFrame(motion.advance(pose, dt, reduced), current.width / current.height)
        } while (elapsed < SETTLE_SECONDS || (!flat && !reduced && (pose.roams() || motion.settling)))
        snapshotFlow { destination }.collect { if (it != null) slot = it }
    }

    val layer = Modifier.fillMaxSize().clipToBounds().clearAndSetSemantics {}
    if (flat) {
        Image(
            painterResource(R.drawable.helmet_flat),
            contentDescription = null,
            modifier = layer.layout { measurable, constraints ->
                val rect = slot ?: Rect.Zero
                val height = rect.height * when {
                    rect.height >= 180 * density -> .64f
                    rect.height >= 90 * density -> .68f
                    else -> 1f
                }
                val child = measurable.measure(Constraints.fixed(rect.width.roundToInt(), height.roundToInt()))
                layout(constraints.maxWidth, constraints.maxHeight) {
                    child.placeWithLayer(rect.left.roundToInt(), (rect.center.y - height / 2).roundToInt()) {
                        alpha = opacity
                    }
                }
            },
        )
    } else {
        AndroidView(
            factory = { HelmetSurface(it) { flat = true } },
            update = { it.show(frame) },
            modifier = layer.layout { measurable, constraints ->
                val child = measurable.measure(Constraints.fixed(BUFFER_WIDTH, BUFFER_HEIGHT))
                layout(constraints.maxWidth, constraints.maxHeight) { child.place(0, 0) }
            }.graphicsLayer {
                val rect = slot ?: Rect.Zero
                transformOrigin = TransformOrigin(0f, 0f)
                translationX = rect.left
                translationY = rect.top
                scaleX = rect.width / BUFFER_WIDTH
                scaleY = rect.height / BUFFER_HEIGHT
                alpha = opacity
            },
        )
    }
}

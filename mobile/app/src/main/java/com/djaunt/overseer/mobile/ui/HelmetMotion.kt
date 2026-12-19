package com.djaunt.overseer.mobile.ui

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

enum class HelmetPose { Idle, Talking, Waiting, Offline }

internal data class Head(
    val x: Float = -.18f,
    val y: Float = .04f,
    val pitch: Float = .1f,
    val yaw: Float = -.7f,
    val jaw: Float = .04f,
) {
    fun toward(end: Head, t: Float) = Head(
        x + (end.x - x) * t,
        y + (end.y - y) * t,
        pitch + (end.pitch - pitch) * t,
        yaw + (end.yaw - yaw) * t,
        jaw + (end.jaw - jaw) * t,
    )
}

internal const val SETTLE_SECONDS = .18f

internal fun ease(elapsed: Float): Float {
    val t = (elapsed / SETTLE_SECONDS).coerceIn(0f, 1f)
    return t * t * (3f - 2f * t)
}

internal class HelmetMotion(private val random: Random = Random.Default) {
    private val rest = Head()
    private var seconds = 0.0
    private var speech = 0f
    private var dart = Dart()
    private var nextDart = interval()
    private var previous: HelmetPose? = null
    private var from = rest
    private var head = rest
    private var elapsed = SETTLE_SECONDS

    val settling get() = elapsed < SETTLE_SECONDS

    fun advance(state: HelmetPose, dt: Float, reduced: Boolean): Head {
        if (state != previous) {
            if (previous != null && (!previous.roams() || !state.roams())) {
                elapsed = 0f
                from = head
                speech = 0f
            }
            previous = state
        }
        elapsed = if (reduced) SETTLE_SECONDS else elapsed + dt
        val target = when {
            !reduced && state.roams() -> roam(state, dt)
            state == HelmetPose.Offline -> Head(y = -.21f, pitch = .25f, yaw = -.5f, jaw = 0f)
            state == HelmetPose.Waiting -> Head(x = 0f, y = 0f, yaw = if (reduced) -.35f else 0f, jaw = 0f)
            state == HelmetPose.Talking -> Head(pitch = .04f, jaw = .45f)
            else -> rest
        }
        head = if (settling) from.toward(target, ease(elapsed)) else target
        return head
    }

    private data class Dart(
        val start: Double = 0.0,
        val x: Float = 0f,
        val y: Float = 0f,
        val dx: Float = 0f,
        val dy: Float = 0f,
        val glance: Boolean = false,
    )

    private fun interval() = random.nextDouble(2.2, 4.0)

    private fun roam(state: HelmetPose, dt: Float): Head {
        seconds += dt
        if (seconds >= nextDart) {
            val x = random.nextFloat() * .36f - .18f
            val y = random.nextFloat() * .12f - .06f
            dart = Dart(seconds, x, y, x - dart.x, y - dart.y, state == HelmetPose.Idle && random.nextFloat() < .4f)
            nextDart = seconds + interval()
        }
        val age = (seconds - dart.start).toFloat()
        val stiffness = 26f
        val decay = 8f / 2f
        val speed = sqrt(stiffness - decay * decay)
        val envelope = exp(-decay * age)
        val remaining = envelope * (cos(speed * age) + decay / speed * sin(speed * age))
        val heading = dart.dx * envelope * stiffness / speed * sin(speed * age)
        val glance = if (dart.glance && age < 1.6f) sin(PI.toFloat() * age / 1.6f) else 0f
        val talking = if (state == HelmetPose.Talking) 1f else 0f
        speech += (talking - speech) * (1f - exp(-dt / .6f))
        val flap = .9 * sin(seconds * 11).coerceAtLeast(0.0) * (.55 + .45 * sin(seconds * 3.7))
        return Head(
            x = rest.x + dart.x - dart.dx * remaining + .18f * glance * glance,
            y = rest.y + dart.y - dart.dy * remaining + .05f * sin(seconds * 2.6).toFloat(),
            pitch = rest.pitch + .06f * sin(seconds * .8).toFloat(),
            yaw = rest.yaw + .16f * sin(seconds * .5).toFloat() + .1f * heading + 1.1f * glance * glance,
            jaw = rest.jaw + (flap.toFloat() - rest.jaw) * speech,
        )
    }
}

internal fun HelmetPose?.roams() = this == HelmetPose.Idle || this == HelmetPose.Talking

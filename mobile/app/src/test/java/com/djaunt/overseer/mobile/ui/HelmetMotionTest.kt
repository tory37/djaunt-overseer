package com.djaunt.overseer.mobile.ui

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HelmetMotionTest {
    private val motion = HelmetMotion(Random(1))

    @Test
    fun answersAndDisconnectionsSettleAndHold() {
        val roaming = motion.advance(HelmetPose.Idle, .5f, false)
        assertEquals(roaming, motion.advance(HelmetPose.Waiting, 0f, false))
        assertTrue(motion.settling)
        val forward = motion.advance(HelmetPose.Waiting, .18f, false)
        assertFalse(motion.settling)
        assertEquals(0f, forward.yaw)
        assertEquals(0f, forward.jaw)
        assertEquals(forward, motion.advance(HelmetPose.Waiting, 2f, false))
        val offline = motion.advance(HelmetPose.Offline, .18f, false)
        assertEquals(Head().y - .25f, offline.y, .0001f)
        assertEquals(0f, offline.jaw)
        assertEquals(offline, motion.advance(HelmetPose.Offline, 2f, false))
    }

    @Test
    fun reducedMotionAlwaysUsesTheStillPoses() {
        for (pose in HelmetPose.entries) {
            val still = motion.advance(pose, 0f, true)
            assertFalse(motion.settling)
            if (pose == HelmetPose.Waiting) assertEquals(0f, still.yaw) else assertTrue(still.yaw < 0)
            assertEquals(still, motion.advance(pose, 12f, true))
        }
    }

    @Test
    fun talkingEasesInAndReturnsToRest() {
        val rest = motion.advance(HelmetPose.Idle, 0f, false)
        assertEquals(rest, motion.advance(HelmetPose.Talking, 0f, false))
        val speech = List(300) { motion.advance(HelmetPose.Talking, 1f / 30, false) }
        assertTrue(speech.maxOf { it.jaw } > .7f)
        assertTrue(speech.all { it.jaw in 0f..0.9f })
        repeat(180) { motion.advance(HelmetPose.Idle, 1f / 30, false) }
        assertEquals(rest.jaw, motion.advance(HelmetPose.Idle, 0f, false).jaw, .0001f)
    }
}

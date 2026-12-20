package com.djaunt.overseer.mobile.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ChomperMotionTest {
    @Test fun crossesInBothDirectionsAndFlipsAtEachEdge() {
        val right = chomperPose(1800)
        val left = chomperPose(5400)
        assertEquals(.5f, right.position, .001f)
        assertEquals(.5f, left.position, .001f)
        assertEquals(1f, right.facing)
        assertEquals(-1f, left.facing)
        assertEquals(1f, chomperPose(3600).position)
        assertEquals(0f, chomperPose(7200).position)
        assertEquals(chomperPose(0), chomperPose(7200))
        for (edge in listOf(3600L, 7200L)) {
            val before = chomperPose(edge - 48)
            val after = chomperPose(edge + 48)
            assertEquals(before.position, after.position, .001f)
            assertTrue(before.facing * after.facing in -.99f..-.01f)
            assertEquals(0f, chomperPose(edge).facing, .001f)
        }
    }

    @Test fun jawOpensAndClosesTenTimesPerCrossing() {
        for (bite in 0L until 3600L step 360) {
            val shut = chomperPose(bite).jawDegrees
            val open = chomperPose(bite + 180).jawDegrees
            assertTrue(open - shut > 30f)
            assertEquals(shut, chomperPose(bite + 360).jawDegrees)
        }
    }
}

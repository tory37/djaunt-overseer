package com.djaunt.overseer.mobile

import android.Manifest
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import com.djaunt.overseer.mobile.sample.SampleAppLock
import com.djaunt.overseer.mobile.sample.SamplePairing
import com.djaunt.overseer.mobile.sample.SampleSessionList
import com.djaunt.overseer.mobile.sample.SampleUpdates
import com.djaunt.overseer.mobile.theme.Motion
import com.djaunt.overseer.mobile.theme.OverseerTheme
import com.djaunt.overseer.mobile.theme.Spacing
import com.djaunt.overseer.mobile.theme.TextToken
import com.djaunt.overseer.mobile.theme.ThemeColors
import com.djaunt.overseer.mobile.theme.ThemeTypography
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = android.app.Application::class)
class AndroidSetupTest {
    @get:Rule
    val compose = createComposeRule()

    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val tokens = Json.parseToJsonElement(repoDir.resolve("mobile-design/tokens.json").readText()).jsonObject

    /** Asks Android's own reader of the network security config. */
    private fun allowsPlainHttpTo(host: String): Boolean {
        val source = Class.forName("android.security.net.config.ManifestConfigSource").getDeclaredConstructor(Context::class.java)
            .apply { isAccessible = true }.newInstance(context)
        val config = Class.forName("android.security.net.config.ApplicationConfig")
        val reader = config.getDeclaredConstructor(Class.forName("android.security.net.config.ConfigSource")).apply { isAccessible = true }.newInstance(source)
        return config.getMethod("isCleartextTrafficPermitted", String::class.java).invoke(reader, host) as Boolean
    }

    @Test
    fun plainHttpWorksOnlyForTailscaleNames() {
        assertTrue(listOf("pc.example.ts.net", "address-64656667.ts.net").all(::allowsPlainHttpTo))
        assertFalse(listOf("100.101.102.103", "[fd7a:115c:a1e0::7]", "example.com", "ts.net.example.com", "localhost").any(::allowsPlainHttpTo))
    }

    @Test
    fun theAppAsksForFewPermissionsAndIsLeftOutOfBackups() {
        val info = context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
        val asked = info.requestedPermissions!!.filter { it.startsWith("android.") }.toSet()
        val expected = setOf(
            Manifest.permission.INTERNET,
            Manifest.permission.ACCESS_NETWORK_STATE,
            Manifest.permission.CAMERA,
            Manifest.permission.USE_BIOMETRIC,
            Manifest.permission.REQUEST_INSTALL_PACKAGES,
            "android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION",
        )
        assertEquals(expected, asked)
        assertEquals(0, info.applicationInfo!!.flags and ApplicationInfo.FLAG_ALLOW_BACKUP)
    }

    @Test
    fun theThemeValuesAreTheApprovedOnes() {
        val themes = tokens.getValue("themes").jsonObject
        assertEquals(themes.keys.toList(), OverseerTheme.entries.map { it.name })
        for (theme in OverseerTheme.entries) {
            val approved = themes.getValue(theme.name).jsonObject.mapValues { (_, hex) -> Color.parseColor(hex.jsonPrimitive.content) }
            assertEquals(approved, colorsOf(theme.colors))
            assertEquals(shapeValue("typography", theme), typographyOf(theme.typography))
            assertEquals(shapeValue("radiusDp", theme).jsonPrimitive.int, theme.radiusDp)
            assertEquals(shapeValue("shadowOffsetDp", theme).jsonPrimitive.int, theme.shadowOffsetDp)
        }
        val spacing = Spacing.run { listOf(unitDp, inlineDp, compactDp, gutterDp, sectionDp, blockDp, minTargetDp, dockGapDp) }
        assertEquals(tokens.getValue("spacingDp").jsonObject.values.map { it.jsonPrimitive.int }, spacing)
        assertEquals(tokens.getValue("motionMs").jsonObject.values.map { it.jsonPrimitive.int }, Motion.run { listOf(panelMs, pressMs, reducedMs) })
    }

    @Test
    fun thePlaceholderShowsSampleDataWithoutAComputer() {
        compose.setContent { WiringCheckContent(SamplePairing(), SampleSessionList(), SampleUpdates(), SampleAppLock()) }
        compose.onNodeWithText("Pair").assertIsDisplayed()
        compose.onNodeWithText("Studio PC: Showing").assertIsDisplayed()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/wiring-check.png")
    }

    private fun shapeValue(token: String, theme: OverseerTheme) = tokens.getValue(token).jsonObject.let { it[theme.name] ?: it.getValue("quiet") }

    private fun colorsOf(colors: ThemeColors) = colors.run {
        mapOf(
            "bg" to bg, "surface" to surface, "raised" to raised, "line" to line, "text" to text, "muted" to muted, "accent" to accent,
            "onAccent" to onAccent, "good" to good, "bad" to bad, "info" to info, "warn" to warn, "ink" to ink,
        )
    }.mapValues { (_, color) -> color.toArgb() }

    private fun typographyOf(typography: ThemeTypography) = typography.run {
        val tokens = mapOf(
            "title" to title, "titleCompact" to titleCompact, "row" to row, "control" to control, "label" to label,
            "bubble" to bubble, "body" to body, "code" to code, "brand" to brand,
        )
        JsonObject(tokens.mapValues { (_, token) -> jsonOf(token) })
    }

    private fun jsonOf(token: TextToken) = JsonObject(
        mapOf(
            "family" to JsonPrimitive(token.family),
            "weight" to JsonPrimitive(token.weight),
            "sizeSp" to JsonPrimitive(token.sizeSp),
            "lineHeightSp" to JsonPrimitive(token.lineHeightSp),
        ),
    )
}

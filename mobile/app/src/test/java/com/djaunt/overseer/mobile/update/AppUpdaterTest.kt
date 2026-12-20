package com.djaunt.overseer.mobile.update

import android.content.Context
import android.content.SharedPreferences
import androidx.test.core.app.ApplicationProvider
import com.djaunt.overseer.mobile.FakeHostApi
import com.djaunt.overseer.mobile.api.AppRelease
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.ReleaseNote
import com.djaunt.overseer.mobile.unanswered
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private const val MINUTE_MS = 60_000L
private const val PACKAGE = "com.djaunt.overseer.mobile"
private val APK = "the new app".toByteArray()

private class FakeInstaller : AppInstaller {
    override val installed = ApkIdentity(PACKAGE, 5, setOf("owner"))
    override val installedVersionName = "1.0.5"
    var isAllowed = true
    var downloaded: ApkIdentity? = ApkIdentity(PACKAGE, 7, setOf("owner"))
    val installs = mutableListOf<String>()

    override fun canInstall() = isAllowed

    override fun identityOf(apk: File) = downloaded

    override fun install(apk: File) {
        installs += apk.readText()
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class)
class AppUpdaterTest {
    @get:Rule
    val folder = TemporaryFolder()

    private lateinit var preferences: SharedPreferences
    private val api = FakeHostApi()
    private val installer = FakeInstaller()
    private var isPaired = true
    private var nowMs = 1_767_323_041_000

    @Before
    fun start() {
        preferences = ApplicationProvider.getApplicationContext<Context>().getSharedPreferences("updates", Context.MODE_PRIVATE)
        api.release = Result.success(release(7))
        api.apk = Result.success(APK)
    }

    private fun release(versionCode: Long) = AppRelease(
        versionCode,
        "1.0.$versionCode",
        APK.size.toLong(),
        hexOf(MessageDigest.getInstance("SHA-256").digest(APK)),
        listOf(7L, 6L, 5L).map { ReleaseNote(it, "1.0.$it", "note $it") },
    )

    private fun withUpdater(test: suspend TestScope.(AppUpdater) -> Unit) = runTest(UnconfinedTestDispatcher()) { test(openApp()) }

    private fun TestScope.openApp() = AppUpdater(
        preferences,
        folder.root.resolve("updates"),
        installer,
        selectedApi = { api.takeIf { isPaired } },
        scope = backgroundScope,
        nowMs = { nowMs },
        diskDispatcher = UnconfinedTestDispatcher(testScheduler),
    )

    @Test
    fun openingTheAppChecksAtMostEveryHalfHour() = withUpdater { updater ->
        updater.onAppOpened()
        nowMs += 29 * MINUTE_MS
        updater.onAppOpened()
        openApp().onAppOpened()
        assertEquals(1, api.releaseChecks)
        nowMs += MINUTE_MS
        updater.onAppOpened()
        assertEquals(2, api.releaseChecks)
        assertTrue(updater.state.value.isOffered)
        assertEquals(listOf(7L, 6L), updater.state.value.available!!.notes.map { it.versionCode })
    }

    @Test
    fun aCheckThatFailedIsTriedOnTheNextOpenAndStaysQuiet() = withUpdater { updater ->
        api.release = unanswered()
        updater.onAppOpened()
        updater.onAppOpened()
        assertEquals(2, api.releaseChecks)
        assertNull(updater.state.value.checkResult)
    }

    @Test
    fun notNowHidesThatVersionForADay() = withUpdater { updater ->
        updater.onAppOpened()
        updater.notNow()
        assertFalse(updater.state.value.isOffered)
        nowMs += 23 * 60 * MINUTE_MS
        updater.onAppOpened()
        assertFalse(updater.state.value.isOffered)
        assertNotNull(updater.state.value.available)
        updater.checkNow()
        assertTrue(updater.state.value.isOffered)
        updater.notNow()
        api.release = Result.success(release(8))
        nowMs += 30 * MINUTE_MS
        updater.onAppOpened()
        assertTrue(updater.state.value.isOffered)
        updater.notNow()
        nowMs += 24 * 60 * MINUTE_MS
        updater.onAppOpened()
        assertTrue(updater.state.value.isOffered)
    }

    @Test
    fun aManualCheckAlwaysSaysHowItEnded() = withUpdater { updater ->
        fun resultOfCheck(): CheckResult? {
            updater.checkNow()
            assertFalse(updater.state.value.isChecking)
            return updater.state.value.checkResult
        }
        api.release = Result.success(release(5))
        assertEquals(CheckResult.UpToDate, resultOfCheck())
        api.release = Result.success(null)
        assertEquals(CheckResult.NothingPublished, resultOfCheck())
        api.release = unanswered()
        assertEquals(CheckResult.Failed(HostFailure.Unreachable), resultOfCheck())
        isPaired = false
        assertEquals(CheckResult.NoPc, resultOfCheck())
    }

    @Test
    fun aGoodDownloadGoesToAndroidAndIsDeleted() = withUpdater { updater ->
        updater.checkNow()
        updater.install()
        assertEquals(listOf("the new app"), installer.installs)
        assertEquals(InstallStep.Installing, updater.state.value.install)
        updater.install()
        assertEquals(2, installer.installs.size)
        assertTrue(folder.root.resolve("updates").list()!!.isEmpty())
        updater.onInstallEnded(InstallProblem.RefusedByAndroid("no"))
        assertEquals(InstallStep.Failed(InstallProblem.RefusedByAndroid("no")), updater.state.value.install)
        updater.install()
        updater.notNow()
        assertFalse(updater.state.value.isOffered)
        updater.onInstallEnded(InstallProblem.RefusedByAndroid("late"))
        assertEquals(InstallStep.NotStarted, updater.state.value.install)
    }

    @Test
    fun anythingElseIsRefusedAndDeletedBeforeAndroidSeesIt() = withUpdater { updater ->
        updater.checkNow()
        val good = ApkIdentity(PACKAGE, 7, setOf("owner"))
        val refusals = listOf(
            good.copy(packageName = "com.example.other") to ApkRefusal.OtherApp,
            good.copy(versionCode = 5) to ApkRefusal.NotNewer,
            good.copy(versionCode = 4) to ApkRefusal.NotNewer,
            good.copy(signers = setOf("someone else")) to ApkRefusal.OtherSigner,
            good.copy(signers = setOf("owner", "someone else")) to ApkRefusal.OtherSigner,
            good.copy(signers = emptySet()) to ApkRefusal.OtherSigner,
            null to ApkRefusal.Unreadable,
        )
        for ((download, refusal) in refusals) {
            installer.downloaded = download
            updater.install()
            assertEquals(InstallStep.Failed(InstallProblem.Refused(refusal)), updater.state.value.install)
        }
        installer.downloaded = good
        api.apk = Result.success("something else".toByteArray())
        updater.install()
        assertEquals(InstallStep.Failed(InstallProblem.Refused(ApkRefusal.WrongChecksum)), updater.state.value.install)
        assertTrue(installer.installs.isEmpty())
        assertTrue(folder.root.resolve("updates").list()!!.isEmpty())
    }

    @Test
    fun aLostDownloadCanBeTriedAgain() = withUpdater { updater ->
        updater.checkNow()
        api.apk = unanswered()
        updater.install()
        assertEquals(InstallStep.Failed(InstallProblem.DownloadFailed(HostFailure.Unreachable)), updater.state.value.install)
        api.apk = Result.success(APK)
        updater.install()
        assertEquals(1, installer.installs.size)
    }

    @Test
    fun withoutPermissionItWaitsAndGoesOnWhenTheUserComesBack() = withUpdater { updater ->
        installer.isAllowed = false
        updater.checkNow()
        updater.install()
        assertEquals(InstallStep.NeedsPermission, updater.state.value.install)
        updater.onAppOpened()
        assertTrue(installer.installs.isEmpty())
        installer.isAllowed = true
        updater.onAppOpened()
        assertEquals(1, installer.installs.size)
    }
}

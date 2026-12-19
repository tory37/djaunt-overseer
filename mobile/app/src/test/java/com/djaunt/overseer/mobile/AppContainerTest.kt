package com.djaunt.overseer.mobile

import android.content.pm.PackageInfo
import android.content.pm.Signature
import android.content.pm.SigningInfo
import androidx.test.core.app.ApplicationProvider
import com.djaunt.overseer.mobile.lock.LockGate
import com.djaunt.overseer.mobile.notices.Notice
import com.djaunt.overseer.mobile.notices.NoticeKind
import com.djaunt.overseer.mobile.screens.PairingState
import com.djaunt.overseer.mobile.screens.SessionListStatus
import com.djaunt.overseer.mobile.update.AndroidAppInstaller
import com.djaunt.overseer.mobile.update.ApkIdentity
import com.djaunt.overseer.mobile.update.CheckResult
import com.djaunt.overseer.mobile.update.hexOf
import java.io.File
import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowSigningInfo

@RunWith(RobolectricTestRunner::class)
class AppContainerTest {
    private val app = ApplicationProvider.getApplicationContext<OverseerMobileApp>()

    @Test
    fun aFreshAppStartsUnpairedUnlockedAndQuiet() {
        val container = app.container
        assertEquals(PairingState.Waiting, container.pairing().state.value)
        assertEquals(SessionListStatus.NoPc, container.sessionList().state.value.status)
        assertEquals(LockGate.Open, container.appLock.state.value.gate)
        assertNull(container.chat("s1"))
        assertNull(container.usage())
        assertEquals(false, container.notifications.state.value.isAvailable)
        container.openNotice(Notice(NoticeKind.Finished, "a computer unpaired long ago", "s1"))
        assertNull(container.tappedSession.value)
        container.updater.checkNow()
        assertEquals(CheckResult.NoPc, container.updater.state.value.checkResult)
    }

    @Test
    fun androidsReadingOfAnApkBecomesItsIdentity() {
        val certificate = byteArrayOf(1, 2, 3)
        val signing = Shadow.newInstanceOf(SigningInfo::class.java)
        Shadow.extract<ShadowSigningInfo>(signing).setSignatures(arrayOf(Signature(certificate)))
        val info = PackageInfo().apply {
            packageName = "com.example.other"
            longVersionCode = 9
            signingInfo = signing
        }
        val apk = File(app.cacheDir, "some.apk").apply { writeText("apk") }
        shadowOf(app.packageManager).setPackageArchiveInfo(apk.path, info)
        val signer = hexOf(MessageDigest.getInstance("SHA-256").digest(certificate))
        val installer = AndroidAppInstaller(app)
        assertEquals(ApkIdentity("com.example.other", 9, setOf(signer)), installer.identityOf(apk))
        assertEquals(app.packageName, installer.installed.packageName)
        assertNull(installer.identityOf(File(app.cacheDir, "missing.apk")))
    }
}

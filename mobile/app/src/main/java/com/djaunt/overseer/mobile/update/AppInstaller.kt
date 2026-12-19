package com.djaunt.overseer.mobile.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.net.toUri
import java.io.File
import java.security.MessageDigest

private const val APK_ENTRY_NAME = "overseer-mobile.apk"

interface AppInstaller {
    val installed: ApkIdentity
    val installedVersionName: String

    /** Whether Android's "Install unknown apps" switch is on for this app. */
    fun canInstall(): Boolean

    fun identityOf(apk: File): ApkIdentity?

    /** Hands the APK to Android. The result comes back through [InstallResultReceiver]. */
    fun install(apk: File)
}

/** Opens Android's "Install unknown apps" switch for this app. */
fun installPermissionSettings(context: Context): Intent =
    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${context.packageName}".toUri())

class AndroidAppInstaller(private val context: Context) : AppInstaller {
    private val packages = context.packageManager
    private val installedPackage = packages.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)

    override val installed = identityOf(installedPackage)
    override val installedVersionName = installedPackage.versionName.orEmpty()

    override fun canInstall() = packages.canRequestPackageInstalls()

    override fun identityOf(apk: File): ApkIdentity? =
        packages.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNING_CERTIFICATES)?.let(::identityOf)

    override fun install(apk: File) {
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apk.length())
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val sessionId = packages.packageInstaller.createSession(params)
        packages.packageInstaller.openSession(sessionId).use { session ->
            session.openWrite(APK_ENTRY_NAME, 0, apk.length()).use { output ->
                apk.inputStream().use { it.copyTo(output) }
                session.fsync(output)
            }
            // Android fills in the result, so the intent has to stay changeable.
            val mutability = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val result = Intent(context, InstallResultReceiver::class.java)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or mutability
            session.commit(PendingIntent.getBroadcast(context, sessionId, result, flags).intentSender)
        }
    }

    private fun identityOf(info: PackageInfo) = ApkIdentity(
        packageName = info.packageName,
        versionCode = PackageInfoCompat.getLongVersionCode(info),
        signers = info.signingInfo?.apkContentsSigners.orEmpty().mapTo(mutableSetOf()) { hexSha256Of(it.toByteArray()) },
    )
}

fun hexOf(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }

private fun hexSha256Of(bytes: ByteArray) = hexOf(MessageDigest.getInstance("SHA-256").digest(bytes))

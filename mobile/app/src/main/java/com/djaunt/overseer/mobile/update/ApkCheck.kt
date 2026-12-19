package com.djaunt.overseer.mobile.update

/** Who an APK claims to be. [signers] are the SHA-256 digests of its signing certificates. */
data class ApkIdentity(val packageName: String, val versionCode: Long, val signers: Set<String>)

enum class ApkRefusal { WrongChecksum, Unreadable, OtherApp, NotNewer, OtherSigner }

/** Null when the download may be installed over [installed]. */
fun refusalOf(download: ApkIdentity?, installed: ApkIdentity): ApkRefusal? = when {
    download == null -> ApkRefusal.Unreadable
    download.packageName != installed.packageName -> ApkRefusal.OtherApp
    download.signers.isEmpty() || download.signers != installed.signers -> ApkRefusal.OtherSigner
    download.versionCode <= installed.versionCode -> ApkRefusal.NotNewer
    else -> null
}

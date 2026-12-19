package com.djaunt.overseer.mobile.update

import android.content.SharedPreferences
import androidx.core.content.edit
import com.djaunt.overseer.mobile.api.AppRelease
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.ReleaseNote
import java.io.File
import java.io.IOException
import java.security.DigestOutputStream
import java.security.MessageDigest
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val CHECK_EVERY_MS = 30 * 60 * 1000L
private const val HIDE_FOR_MS = 24 * 60 * 60 * 1000L
private const val KEY_CHECKED_AT = "checked_at"
private const val KEY_HIDDEN_VERSION = "hidden_version"
private const val KEY_HIDDEN_AT = "hidden_at"
private const val APK_NAME = "update.apk"

/** [notes] cover every version since the installed one, newest first. */
data class AvailableUpdate(val versionCode: Long, val versionName: String, val sizeBytes: Long, val notes: List<ReleaseNote>)

/** How a check the user asked for ended when there is nothing to install. */
sealed interface CheckResult {
    data object UpToDate : CheckResult

    /** The selected computer has no app to offer. */
    data object NothingPublished : CheckResult

    data object NoPc : CheckResult

    data class Failed(val failure: HostFailure) : CheckResult
}

sealed interface InstallProblem {
    data class DownloadFailed(val failure: HostFailure) : InstallProblem

    /** The download isn't a newer Overseer signed with the same key, so it was deleted. */
    data class Refused(val refusal: ApkRefusal) : InstallProblem

    data object NoSpace : InstallProblem

    data class RefusedByAndroid(val detail: String?) : InstallProblem
}

sealed interface InstallStep {
    data object NotStarted : InstallStep

    /** Open [installPermissionSettings]. Coming back to the app with the switch on goes on by itself. */
    data object NeedsPermission : InstallStep

    data class Downloading(val receivedBytes: Long, val totalBytes: Long) : InstallStep

    /** Android has it, and may ask the user. It can stay silent, as when it may not show its question, so this step can be left too. */
    data object Installing : InstallStep

    data class Failed(val problem: InstallProblem) : InstallStep
}

/** [isOffered]: show "New version! Install it now?". [available] stays after "Not now", for the settings screen. */
data class UpdateState(
    val installedVersionName: String,
    val available: AvailableUpdate? = null,
    val isOffered: Boolean = false,
    val isChecking: Boolean = false,
    val checkResult: CheckResult? = null,
    val install: InstallStep = InstallStep.NotStarted,
)

interface UpdateScreenModel {
    val state: StateFlow<UpdateState>

    /** The manual check. It always ends in an offer or a [UpdateState.checkResult]. */
    fun checkNow()

    fun dismissCheckResult()

    /** Hides this version for a day. A newer one still shows. */
    fun notNow()

    /** Also the way to try again. */
    fun install()

    fun cancelDownload()
}

/** Offers the app that the selected computer's host holds. */
class AppUpdater(
    private val preferences: SharedPreferences,
    private val downloadDir: File,
    private val installer: AppInstaller,
    private val selectedApi: () -> HostApi?,
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val diskDispatcher: CoroutineDispatcher = Dispatchers.IO,
) : UpdateScreenModel {
    private val _state = MutableStateFlow(UpdateState(installer.installedVersionName))
    private var found: Pair<HostApi, AppRelease>? = null
    private var download: Job? = null
    override val state: StateFlow<UpdateState> = _state

    /** Call it when the app comes to the front. A check nobody asked for fails quietly. */
    fun onAppOpened() {
        if (_state.value.install == InstallStep.NeedsPermission && installer.canInstall()) {
            install()
        } else if (!_state.value.isChecking && isLongerAgo(KEY_CHECKED_AT, CHECK_EVERY_MS)) {
            scope.launch { check(isAskedFor = false) }
        }
    }

    override fun checkNow() {
        if (!_state.value.isChecking) {
            _state.update { it.copy(isChecking = true, checkResult = null) }
            scope.launch { check(isAskedFor = true) }
        }
    }

    override fun dismissCheckResult() = _state.update { it.copy(checkResult = null) }

    override fun notNow() {
        _state.value.available?.let { update ->
            preferences.edit { putLong(KEY_HIDDEN_VERSION, update.versionCode).putLong(KEY_HIDDEN_AT, nowMs()) }
        }
        _state.update { it.copy(isOffered = false, install = InstallStep.NotStarted) }
    }

    override fun install() {
        val (api, release) = found ?: return
        if (download?.isActive == true) {
            return
        }
        if (!installer.canInstall()) {
            _state.update { it.copy(install = InstallStep.NeedsPermission) }
            return
        }
        _state.update { it.copy(install = InstallStep.Downloading(0, release.sizeBytes)) }
        download = scope.launch {
            downloadAndInstall(api, release)?.let { problem -> _state.update { it.copy(install = InstallStep.Failed(problem)) } }
        }
    }

    override fun cancelDownload() {
        if (_state.value.install is InstallStep.Downloading) {
            download?.cancel()
            download = null
            _state.update { it.copy(install = InstallStep.NotStarted) }
        }
    }

    /** Null when the user said no. An earlier install can still end while a new try downloads. */
    internal fun onInstallEnded(problem: InstallProblem?) = _state.update {
        if (it.install == InstallStep.Installing) it.copy(install = problem?.let(InstallStep::Failed) ?: InstallStep.NotStarted) else it
    }

    private suspend fun check(isAskedFor: Boolean) {
        val api = selectedApi()
        val result = try {
            val release = api?.appRelease()
            if (api != null) {
                preferences.edit { putLong(KEY_CHECKED_AT, nowMs()) }
            }
            when {
                api == null -> CheckResult.NoPc
                release == null -> CheckResult.NothingPublished
                release.versionCode <= installer.installed.versionCode -> CheckResult.UpToDate
                else -> {
                    offer(api, release, isAskedFor)
                    null
                }
            }
        } catch (error: HostException) {
            CheckResult.Failed(error.failure)
        }
        _state.update { if (isAskedFor) it.copy(isChecking = false, checkResult = result) else it }
    }

    private fun offer(api: HostApi, release: AppRelease, isAskedFor: Boolean) {
        if (download?.isActive == true) {
            return
        }
        found = api to release
        val isHidden = preferences.getLong(KEY_HIDDEN_VERSION, 0) == release.versionCode && !isLongerAgo(KEY_HIDDEN_AT, HIDE_FOR_MS)
        val notes = release.notes.filter { it.versionCode > installer.installed.versionCode }
        val update = AvailableUpdate(release.versionCode, release.versionName, release.sizeBytes, notes)
        _state.update { it.copy(available = update, isOffered = isAskedFor || !isHidden) }
    }

    private suspend fun downloadAndInstall(api: HostApi, release: AppRelease): InstallProblem? = withContext(diskDispatcher) {
        downloadDir.deleteRecursively()
        downloadDir.mkdirs()
        val apk = File(downloadDir, APK_NAME)
        if (downloadDir.usableSpace < release.sizeBytes) {
            return@withContext InstallProblem.NoSpace
        }
        try {
            val refusal = if (downloadedSha256(api, release, apk) == release.sha256) {
                refusalOf(installer.identityOf(apk), installer.installed)
            } else {
                ApkRefusal.WrongChecksum
            }
            if (refusal == null) {
                _state.update { it.copy(install = InstallStep.Installing) }
                installer.install(apk)
            }
            refusal?.let(InstallProblem::Refused)
        } catch (_: OversizedDownload) {
            InstallProblem.Refused(ApkRefusal.WrongChecksum)
        } catch (error: HostException) {
            InstallProblem.DownloadFailed(error.failure)
        } catch (error: IOException) {
            InstallProblem.RefusedByAndroid(error.message)
        } finally {
            apk.delete()
        }
    }

    private suspend fun downloadedSha256(api: HostApi, release: AppRelease, apk: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        DigestOutputStream(apk.outputStream(), digest).use { output ->
            api.downloadApp(output) { receivedBytes ->
                if (receivedBytes > release.sizeBytes) {
                    throw OversizedDownload()
                }
                _state.update { if (it.install is InstallStep.Downloading) it.copy(install = InstallStep.Downloading(receivedBytes, release.sizeBytes)) else it }
            }
        }
        return hexOf(digest.digest())
    }

    /** The computer sends more than it announced, which could go on until the phone is full. */
    private class OversizedDownload : RuntimeException()

    // A clock set back would otherwise stop the checks until it catches up.
    private fun isLongerAgo(key: String, intervalMs: Long) = nowMs() - preferences.getLong(key, 0) !in 0 until intervalMs
}

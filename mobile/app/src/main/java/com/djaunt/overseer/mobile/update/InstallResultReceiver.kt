package com.djaunt.overseer.mobile.update

import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import androidx.core.content.IntentCompat
import com.djaunt.overseer.mobile.OverseerMobileApp

/** Hears from Android's installer how an update went. After a success, Android starts the new version. */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val updater = (context.applicationContext as OverseerMobileApp).container.updater
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_SUCCESS -> Unit
            PackageInstaller.STATUS_PENDING_USER_ACTION -> if (!showConfirmation(context, intent)) updater.onInstallEnded(null)
            PackageInstaller.STATUS_FAILURE_ABORTED -> updater.onInstallEnded(null)
            else -> updater.onInstallEnded(InstallProblem.RefusedByAndroid(intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)))
        }
    }

    private fun showConfirmation(context: Context, result: Intent): Boolean {
        val confirmation = IntentCompat.getParcelableExtra(result, Intent.EXTRA_INTENT, Intent::class.java) ?: return false
        return try {
            context.startActivity(confirmation.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }
}

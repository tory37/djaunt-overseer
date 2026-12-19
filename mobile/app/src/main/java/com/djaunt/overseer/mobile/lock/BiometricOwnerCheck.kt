package com.djaunt.overseer.mobile.lock

import android.app.Activity
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

private const val ALLOWED_PROOFS = BIOMETRIC_STRONG or DEVICE_CREDENTIAL

fun canAskPhoneOwner(context: Context): Boolean =
    context.getSystemService(BiometricManager::class.java).canAuthenticate(ALLOWED_PROOFS) == BiometricManager.BIOMETRIC_SUCCESS

/** Android's own fingerprint or PIN question. A wrong finger keeps it open, so it answers once: proven, or given up. */
class BiometricOwnerCheck(private val activity: Activity, private val title: String) : OwnerCheck {
    override suspend fun confirm(): Boolean = suspendCancellableCoroutine { continuation ->
        val cancellation = CancellationSignal()
        continuation.invokeOnCancellation { cancellation.cancel() }
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                if (continuation.isActive) continuation.resume(true)
            }

            override fun onAuthenticationError(errorCode: Int, message: CharSequence) {
                if (continuation.isActive) continuation.resume(false)
            }
        }
        BiometricPrompt.Builder(activity).setTitle(title).setAllowedAuthenticators(ALLOWED_PROOFS).build()
            .authenticate(cancellation, activity.mainExecutor, callback)
    }
}

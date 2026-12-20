package com.djaunt.overseer.mobile.notices

import android.content.Context
import com.djaunt.overseer.mobile.OverseerMobileApp
import com.google.android.gms.tasks.Task
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

/** This phone's address at Google. Both calls throw an [IOException] when Google doesn't answer. */
interface PushAddress {
    /** False in a build without the Firebase settings. */
    val isAvailable: Boolean

    suspend fun get(): String

    /** Nothing sent to the old address arrives any more. */
    suspend fun forget()
}

// The host sends to this kind of address, which Firebase still supports beside its newer installation ids.
@Suppress("DEPRECATION")
class FirebasePushAddress(context: Context) : PushAddress {
    override val isAvailable = FirebaseApp.getApps(context).isNotEmpty()

    override suspend fun get(): String {
        // Until this is on, the app never contacts Google.
        FirebaseMessaging.getInstance().isAutoInitEnabled = true
        return FirebaseMessaging.getInstance().token.result()
    }

    override suspend fun forget() {
        FirebaseMessaging.getInstance().isAutoInitEnabled = false
        FirebaseMessaging.getInstance().deleteToken().result()
    }
}

private suspend fun <T> Task<T>.result(): T = suspendCancellableCoroutine { continuation ->
    addOnCompleteListener { task ->
        if (task.isSuccessful) {
            continuation.resume(task.result)
        } else {
            continuation.resumeWithException(IOException("Firebase did not answer", task.exception))
        }
    }
}

/** Android starts it for a message, also while the app is closed. */
class PushService : FirebaseMessagingService() {
    private val container
        get() = (application as OverseerMobileApp).container

    override fun onMessageReceived(message: RemoteMessage) {
        noticeOf(message.data)?.let(container::showNotice)
    }

    @Suppress("OVERRIDE_DEPRECATION")
    override fun onNewToken(token: String) = container.notifications.onAddressChanged()
}

package com.djaunt.overseer.mobile.notices

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.djaunt.overseer.mobile.MainActivity
import com.djaunt.overseer.mobile.R

private const val NOTIFICATION_ID = 1
private const val KIND_FIELD = "kind"
private const val PHONE_FIELD = "phoneId"
private const val SESSION_FIELD = "sessionId"

private val NoticeKind.title: String
    get() = when (this) {
        NoticeKind.NeedsAnswer -> "A session needs you"
        NoticeKind.Finished -> "A session finished"
        NoticeKind.Test -> "Notifications work"
    }

/** Android's own list of notifications. The texts are general, because they also show on a locked phone. */
class NoticeShade(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)

    val isAllowed: Boolean
        get() = manager.areNotificationsEnabled()

    @SuppressLint("MissingPermission")
    fun show(notice: Notice) {
        if (!isAllowed) {
            return
        }
        // A test uses the channel that matters most, so it also shows how an important one sounds.
        val channel = if (notice.kind == NoticeKind.Finished) {
            NotificationChannelCompat.Builder("finished", NotificationManagerCompat.IMPORTANCE_DEFAULT).setName("Finished").build()
        } else {
            NotificationChannelCompat.Builder("needs-answer", NotificationManagerCompat.IMPORTANCE_HIGH).setName("Needs an answer").build()
        }
        manager.createNotificationChannel(channel)
        val notification = NotificationCompat.Builder(context, channel.id)
            .setSmallIcon(R.drawable.helmet_mono)
            .setContentTitle(notice.kind.title)
            .setContentIntent(openIntent(notice))
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build()
        manager.notify(tagOf(notice.phoneId, notice.sessionId), NOTIFICATION_ID, notification)
    }

    fun clear(phoneId: String, sessionId: String) = manager.cancel(tagOf(phoneId, sessionId), NOTIFICATION_ID)

    private fun openIntent(notice: Notice): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            // Android tells two of these apart by their address, never by their extras.
            .setData(Uri.fromParts("notice", tagOf(notice.phoneId, notice.sessionId), null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(KIND_FIELD, notice.kind.wireName)
            .putExtra(PHONE_FIELD, notice.phoneId)
            .putExtra(SESSION_FIELD, notice.sessionId)
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun tagOf(phoneId: String, sessionId: String?) = "$phoneId/${sessionId.orEmpty()}"
}

/** The notification that started the app, if one did. */
fun tappedNoticeOf(intent: Intent): Notice? {
    // Opening the app again from the recent apps repeats its first intent.
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) {
        return null
    }
    return noticeOf(listOf(KIND_FIELD, PHONE_FIELD, SESSION_FIELD).mapNotNull { field -> intent.getStringExtra(field)?.let { field to it } }.toMap())
}

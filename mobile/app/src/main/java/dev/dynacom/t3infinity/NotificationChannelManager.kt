package dev.dynacom.t3infinity

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationChannelGroup
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

class NotificationChannelManager(private val context: Context) {
    private val manager: NotificationManager =
        context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    fun ensureDefaultChannels() {
        manager.createNotificationChannelGroup(
            NotificationChannelGroup(
                NotificationRouting.CHANNEL_GROUP_GROUPS,
                context.getString(R.string.channel_group_groups),
            ),
        )
        manager.createNotificationChannelGroup(
            NotificationChannelGroup(
                NotificationRouting.CHANNEL_GROUP_THREADS,
                context.getString(R.string.channel_group_threads),
            ),
        )

        val alerts = NotificationChannel(
            NotificationRouting.CHANNEL_ALERTS,
            context.getString(R.string.channel_alerts_name),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = context.getString(R.string.channel_alerts_desc)
            enableVibration(true)
        }

        val activity = NotificationChannel(
            NotificationRouting.CHANNEL_ACTIVITY,
            context.getString(R.string.channel_activity_name),
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = context.getString(R.string.channel_activity_desc)
        }

        val sync = NotificationChannel(
            NotificationRouting.CHANNEL_SYNC_SERVICE,
            context.getString(R.string.channel_sync_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = context.getString(R.string.channel_sync_desc)
            setShowBadge(false)
        }

        manager.createNotificationChannels(listOf(alerts, activity, sync))
    }

    fun ensureGroupChannel(groupId: String, groupName: String): String {
        val channelId = NotificationRouting.groupChannelId(groupId)
        val channel = NotificationChannel(
            channelId,
            groupName.take(60),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            group = NotificationRouting.CHANNEL_GROUP_GROUPS
            description = "Notifications for group $groupName"
        }
        manager.createNotificationChannel(channel)
        return channelId
    }

    fun ensureThreadChannel(threadKey: String, threadTitle: String): String {
        val channelId = NotificationRouting.threadChannelId(threadKey)
        val channel = NotificationChannel(
            channelId,
            threadTitle.take(60),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            group = NotificationRouting.CHANNEL_GROUP_THREADS
            description = "Notifications for thread $threadTitle"
        }
        manager.createNotificationChannel(channel)
        return channelId
    }

    fun hasChannel(channelId: String): Boolean = manager.getNotificationChannel(channelId) != null

    fun postThreadNotification(
        prefs: T3Preferences,
        threadKey: String,
        threadId: String,
        environmentId: String?,
        title: String,
        body: String,
        kind: NotificationKind,
        groupId: String?,
        groupName: String?,
    ): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }

        if (!groupId.isNullOrBlank() && !groupName.isNullOrBlank()) {
            prefs.upsertKnownGroup(groupId, groupName)
        }
        if (threadKey.isNotBlank() && title.isNotBlank()) {
            prefs.upsertKnownThread(threadKey, title)
        }

        val threadChannelId = NotificationRouting.threadChannelId(threadKey)
        val groupChannelId = groupId?.takeIf { it.isNotBlank() }?.let { NotificationRouting.groupChannelId(it) }
        val decision = NotificationRouting.resolveDecision(
            kind = kind,
            threadKey = threadKey,
            groupId = groupId,
            threadMode = prefs.getThreadMode(threadKey),
            groupMode = groupId?.let { prefs.getGroupMode(it) } ?: NotificationMode.INHERIT,
            hasDedicatedThreadChannel = hasChannel(threadChannelId),
            hasDedicatedGroupChannel = groupChannelId != null && hasChannel(groupChannelId),
        )
        if (!decision.shouldNotify) return false

        val deepLink = NotificationRouting.buildDeepLinkUri(environmentId, threadId)
        val openIntent = Intent(Intent.ACTION_VIEW, Uri.parse(deepLink), context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val notificationId = NotificationRouting.stableNotificationId(threadKey)
        val pendingIntent = PendingIntent.getActivity(
            context,
            notificationId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val builder = NotificationCompat.Builder(context, decision.channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title.ifBlank { context.getString(R.string.app_name) })
            .setContentText(body.ifBlank { "Update ready" })
            .setStyle(NotificationCompat.BigTextStyle().bigText(body.ifBlank { "Update ready" }))
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setCategory(
                if (kind == NotificationKind.NEEDS_INPUT) {
                    NotificationCompat.CATEGORY_MESSAGE
                } else {
                    NotificationCompat.CATEGORY_STATUS
                },
            )
            .setPriority(
                if (kind == NotificationKind.NEEDS_INPUT) {
                    NotificationCompat.PRIORITY_HIGH
                } else {
                    NotificationCompat.PRIORITY_DEFAULT
                },
            )
        if (!groupName.isNullOrBlank()) {
            builder.setSubText(groupName)
        }

        NotificationManagerCompat.from(context).notify(notificationId, builder.build())
        return true
    }

    fun clearThreadNotification(threadKey: String) {
        if (threadKey.isBlank()) return
        NotificationManagerCompat.from(context).cancel(NotificationRouting.stableNotificationId(threadKey))
    }
}

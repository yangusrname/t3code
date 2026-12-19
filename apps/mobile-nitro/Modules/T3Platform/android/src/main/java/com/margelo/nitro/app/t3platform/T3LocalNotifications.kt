package com.margelo.nitro.app.t3platform

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject

/** Shared high-importance local and FCM agent update notification poster. */
object T3LocalNotifications {
  const val CHANNEL_ID = "t3_agent_updates"

  fun ensureChannel(context: Context) {
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      "Agent updates",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "Notifications when coding agents need input, approval, or finish a task."
    }
    manager.createNotificationChannel(channel)
  }

  fun show(
    context: Context,
    title: String,
    text: String,
    bodyJson: String?,
    tag: String? = null,
    silent: Boolean = false,
  ) {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return

    val deepLink = bodyJson?.takeIf { it.isNotBlank() }?.let { raw ->
      runCatching { JSONObject(raw).optString("deepLink").takeIf { it.isNotEmpty() } }.getOrNull()
    }
    if (HybridT3Platform.isDeepLinkForegroundSuppressed(deepLink)) return

    ensureChannel(context)

    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      if (!bodyJson.isNullOrEmpty()) {
        putExtra(HybridT3Platform.EXTRA_NOTIFICATION_BODY, bodyJson)
      }
    }
    val stableKey = tag?.takeIf { it.isNotEmpty() } ?: bodyJson
    val requestCode = stableKey?.hashCode() ?: System.currentTimeMillis().toInt()
    val pendingIntent = launchIntent?.let {
      PendingIntent.getActivity(
        context,
        requestCode,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }

    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(context.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setSilent(silent)
      .setPriority(if (silent) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
    if (pendingIntent != null) builder.setContentIntent(pendingIntent)

    runCatching {
      val notification = builder.build()
      if (!tag.isNullOrEmpty()) {
        manager.notify(tag, 0, notification)
      } else {
        manager.notify(requestCode, notification)
      }
    }
  }
}

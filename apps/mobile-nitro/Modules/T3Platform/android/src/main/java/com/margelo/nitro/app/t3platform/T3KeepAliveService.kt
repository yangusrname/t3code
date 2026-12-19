package com.margelo.nitro.app.t3platform

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/** Keeps the process alive in the background for live WebSocket notifications. */
class T3KeepAliveService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "T3 Code"
    val text = intent?.getStringExtra(EXTRA_TEXT).orEmpty()
    val notification = buildNotification(this, title, text)

    val started = runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING,
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      true
    }.getOrDefault(false)

    if (!started) {
      stopSelf()
      return START_NOT_STICKY
    }
    return START_STICKY
  }

  private fun buildNotification(context: Context, title: String, text: String): Notification {
    ensureChannel(context)
    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pendingIntent = launchIntent?.let {
      PendingIntent.getActivity(
        context,
        NOTIFICATION_ID,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
    return NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(context.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(text)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .apply {
        if (pendingIntent != null) setContentIntent(pendingIntent)
      }
      .build()
  }

  companion object {
    const val CHANNEL_ID = "t3_keep_alive"
    private const val NOTIFICATION_ID = 73002
    private const val ACTION_START_OR_UPDATE = "com.margelo.nitro.app.t3platform.KEEP_ALIVE_START"
    private const val ACTION_STOP = "com.margelo.nitro.app.t3platform.KEEP_ALIVE_STOP"
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_TEXT = "text"

    private fun ensureChannel(context: Context) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      if (manager.getNotificationChannel(CHANNEL_ID) != null) return
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Background connection",
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        description = "Keeps T3 Code connected to receive agent notifications."
        setShowBadge(false)
      }
      manager.createNotificationChannel(channel)
    }

    fun startOrUpdate(context: Context, title: String, text: String) {
      val intent = Intent(context, T3KeepAliveService::class.java).apply {
        action = ACTION_START_OR_UPDATE
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_TEXT, text)
      }
      runCatching {
        ContextCompat.startForegroundService(context, intent)
      }
    }

    fun stop(context: Context) {
      runCatching {
        context.stopService(Intent(context, T3KeepAliveService::class.java))
      }
    }
  }
}

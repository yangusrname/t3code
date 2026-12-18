package com.margelo.nitro.app.t3platform

import android.content.Context
import android.util.Log
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Receives `t3_kind=device_wake` FCM data pushes from a self-hosted T3 Server and notifies
 * registered listeners so queued phone device tool requests execute promptly.
 */
object T3DeviceWakeReceiver {
  private const val TAG = "T3DeviceWakeReceiver"
  private val listeners = CopyOnWriteArrayList<(Map<String, String>) -> Unit>()

  fun addListener(listener: (Map<String, String>) -> Unit): () -> Unit {
    listeners.add(listener)
    return { listeners.remove(listener) }
  }

  fun notifyWake(context: Context, data: Map<String, String>) {
    val requestId = data["request_id"] ?: ""
    val environmentId = data["environmentId"] ?: ""
    Log.d(TAG, "Received device wake push requestId=$requestId environmentId=$environmentId")
    for (listener in listeners) {
      runCatching { listener(data) }.onFailure { err ->
        Log.w(TAG, "Device wake listener failed", err)
      }
    }
  }
}

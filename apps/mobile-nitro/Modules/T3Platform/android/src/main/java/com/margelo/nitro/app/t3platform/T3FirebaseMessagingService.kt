package com.margelo.nitro.app.t3platform

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

class T3FirebaseMessagingService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    super.onNewToken(token)
    HybridT3Platform.handlePushToken(token)
  }

  override fun onMessageReceived(message: RemoteMessage) {
    super.onMessageReceived(message)
    if (message.data["t3_kind"] == "agent_activity") {
      T3AgentNotifications.receive(this, message.data)
      return
    }
    if (message.data["t3_kind"] == "device_wake") {
      T3DeviceWakeReceiver.notifyWake(this, message.data)
      return
    }
    val bodyJson = extractBodyJson(message.data)
    val deepLink = bodyJson?.optString("deepLink")?.takeIf { it.isNotEmpty() }
      ?: message.data["deepLink"]?.takeIf { it.isNotEmpty() }

    if (HybridT3Platform.isDeepLinkForegroundSuppressed(deepLink)) {
      return
    }

    val title = message.notification?.title
      ?: message.data["title"]
      ?: "T3 Code"
    val text = message.notification?.body
      ?: message.data["message"]
      ?: message.data["subtitle"]
      ?: ""

    T3LocalNotifications.show(this, title, text, bodyJson?.toString())
  }

  private fun extractBodyJson(data: Map<String, String>): JSONObject? {
    data["body"]?.takeIf { it.isNotBlank() }?.let { raw ->
      runCatching { return JSONObject(raw) }
    }
    val environmentId = data["environmentId"]
    val threadId = data["threadId"]
    val deepLink = data["deepLink"]
    if (environmentId == null && threadId == null && deepLink == null) return null
    return JSONObject().apply {
      if (!environmentId.isNullOrEmpty()) put("environmentId", environmentId)
      if (!threadId.isNullOrEmpty()) put("threadId", threadId)
      if (!deepLink.isNullOrEmpty()) put("deepLink", deepLink)
    }
  }

  companion object {
    const val CHANNEL_ID = T3LocalNotifications.CHANNEL_ID
  }
}

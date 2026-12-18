package com.margelo.nitro.app.t3platform

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Handler
import android.os.Looper
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.ContactsContract
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Native Android device capability executor for T3 Server's `phone_*` MCP tools:
 * Calendar (read/write), Contacts (search), Location (last known/current),
 * Alarms/Timers, and Clipboard (read/write).
 */
object T3DeviceCapabilities {
  private const val MAX_CALENDAR_RANGE_MS = 31L * 24L * 60L * 60L * 1000L

  private fun hasPermission(context: Context, permission: String): Boolean =
    ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

  fun readStatusJson(context: Context): String {
    val capabilities = JSONArray()
    val canReadCalendar = hasPermission(context, Manifest.permission.READ_CALENDAR)
    val canWriteCalendar = hasPermission(context, Manifest.permission.WRITE_CALENDAR)
    val canReadContacts = hasPermission(context, Manifest.permission.READ_CONTACTS)
    val canReadLocation =
      hasPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ||
        hasPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)

    if (canReadCalendar) capabilities.put("calendar.read")
    if (canReadCalendar && canWriteCalendar) capabilities.put("calendar.write")
    if (canReadContacts) capabilities.put("contacts.read")
    if (canReadLocation) capabilities.put("location.read")
    capabilities.put("alarms.manage")
    capabilities.put("clipboard.read")
    capabilities.put("clipboard.write")

    val calendars = if (canReadCalendar) listCalendarsArray(context) else JSONArray()
    return JSONObject().apply {
      put("capabilities", capabilities)
      put("calendars", calendars)
    }.toString()
  }

  fun execute(context: Context, action: String, argsJson: String): String {
    val args = runCatching { JSONObject(argsJson) }.getOrElse { JSONObject() }
    return when (action) {
      "calendar.list" -> {
        requirePermission(context, Manifest.permission.READ_CALENDAR, "calendar.read")
        JSONObject().put("calendars", listCalendarsArray(context)).toString()
      }
      "calendar.events" -> {
        requirePermission(context, Manifest.permission.READ_CALENDAR, "calendar.read")
        queryCalendarEvents(context, args).toString()
      }
      "calendar.create" -> {
        requirePermission(context, Manifest.permission.READ_CALENDAR, "calendar.write")
        requirePermission(context, Manifest.permission.WRITE_CALENDAR, "calendar.write")
        createCalendarEvent(context, args).toString()
      }
      "contacts.search" -> {
        requirePermission(context, Manifest.permission.READ_CONTACTS, "contacts.read")
        searchContacts(context, args).toString()
      }
      "location.current" -> {
        val granted =
          hasPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ||
            hasPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (!granted) throw SecurityException("Permission 'location.read' is not granted.")
        readLocation(context).toString()
      }
      "alarm.create" -> createAlarm(context, args).toString()
      "timer.start" -> startTimer(context, args).toString()
      "clipboard.read" -> readClipboard(context).toString()
      "clipboard.write" -> writeClipboard(context, args).toString()
      else -> throw IllegalArgumentException("Unsupported phone device action: $action")
    }
  }

  private fun requirePermission(context: Context, permission: String, capability: String) {
    if (!hasPermission(context, permission)) {
      throw SecurityException("Permission '$capability' is not granted on this Android device.")
    }
  }

  private fun listCalendarsArray(context: Context): JSONArray {
    val result = JSONArray()
    val projection = arrayOf(
      CalendarContract.Calendars._ID,
      CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
      CalendarContract.Calendars.ACCOUNT_NAME,
      CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
    )
    context.contentResolver.query(
      CalendarContract.Calendars.CONTENT_URI,
      projection,
      "${CalendarContract.Calendars.VISIBLE} = 1",
      null,
      "${CalendarContract.Calendars._ID} ASC",
    )?.use { cursor ->
      val idIdx = cursor.getColumnIndex(CalendarContract.Calendars._ID)
      val nameIdx = cursor.getColumnIndex(CalendarContract.Calendars.CALENDAR_DISPLAY_NAME)
      val accountIdx = cursor.getColumnIndex(CalendarContract.Calendars.ACCOUNT_NAME)
      val accessIdx = cursor.getColumnIndex(CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL)
      while (cursor.moveToNext()) {
        val access = if (accessIdx >= 0) cursor.getInt(accessIdx) else 0
        result.put(
          JSONObject().apply {
            put("id", cursor.getLong(idIdx).toString())
            put("name", cursor.getString(nameIdx) ?: "Calendar")
            if (accountIdx >= 0) {
              cursor.getString(accountIdx)?.takeIf { it.isNotBlank() }?.let {
                put("accountName", it)
              }
            }
            put("readOnly", access < CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR)
          },
        )
      }
    }
    return result
  }

  private fun queryCalendarEvents(context: Context, args: JSONObject): JSONObject {
    val startMs = parseIsoMillis(args.optString("startIso"))
    val rawEndMs = parseIsoMillis(args.optString("endIso"))
    val endMs = minOf(rawEndMs, startMs + MAX_CALENDAR_RANGE_MS)
    val calendarFilter = args.optString("calendarId").takeIf { it.isNotBlank() }
    val limit = args.optInt("limit", 50).coerceIn(1, 50)

    val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
    ContentUris.appendId(builder, startMs)
    ContentUris.appendId(builder, endMs)

    val projection = arrayOf(
      CalendarContract.Instances.EVENT_ID,
      CalendarContract.Instances.CALENDAR_ID,
      CalendarContract.Instances.TITLE,
      CalendarContract.Instances.BEGIN,
      CalendarContract.Instances.END,
      CalendarContract.Instances.ALL_DAY,
      CalendarContract.Instances.EVENT_LOCATION,
      CalendarContract.Instances.DESCRIPTION,
    )
    val selection = calendarFilter?.let { "${CalendarContract.Instances.CALENDAR_ID} = ?" }
    val selectionArgs = calendarFilter?.let { arrayOf(it) }

    val events = JSONArray()
    context.contentResolver.query(
      builder.build(),
      projection,
      selection,
      selectionArgs,
      "${CalendarContract.Instances.BEGIN} ASC",
    )?.use { cursor ->
      while (cursor.moveToNext() && events.length() < limit) {
        events.put(
          JSONObject().apply {
            put("eventId", cursor.getLong(0).toString())
            put("calendarId", cursor.getLong(1).toString())
            put("title", cursor.getString(2) ?: "")
            put("startIso", Instant.ofEpochMilli(cursor.getLong(3)).toString())
            put("endIso", Instant.ofEpochMilli(cursor.getLong(4)).toString())
            put("allDay", cursor.getInt(5) != 0)
            cursor.getString(6)?.takeIf { it.isNotBlank() }?.let { put("location", it) }
            cursor.getString(7)?.takeIf { it.isNotBlank() }?.let { put("description", it) }
          },
        )
      }
    }
    return JSONObject().put("events", events)
  }

  private fun createCalendarEvent(context: Context, args: JSONObject): JSONObject {
    val title = args.optString("title").trim()
    if (title.isEmpty()) throw IllegalArgumentException("Event title is required.")
    val startMs = parseIsoMillis(args.optString("startIso"))
    val endMs = parseIsoMillis(args.optString("endIso"))
    val allDay = args.optBoolean("allDay", false)
    val requestedCalId = args.optString("calendarId").toLongOrNull()
    val calendarId = requestedCalId ?: findWritableCalendarId(context)
      ?: throw IllegalStateException("No writable Android calendar account found.")

    val values = ContentValues().apply {
      put(CalendarContract.Events.CALENDAR_ID, calendarId)
      put(CalendarContract.Events.TITLE, title)
      put(CalendarContract.Events.DTSTART, startMs)
      put(CalendarContract.Events.DTEND, endMs)
      put(CalendarContract.Events.ALL_DAY, if (allDay) 1 else 0)
      put(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
      args.optString("location").takeIf { it.isNotBlank() }?.let {
        put(CalendarContract.Events.EVENT_LOCATION, it)
      }
      args.optString("description").takeIf { it.isNotBlank() }?.let {
        put(CalendarContract.Events.DESCRIPTION, it)
      }
    }
    val uri = context.contentResolver.insert(CalendarContract.Events.CONTENT_URI, values)
      ?: throw IllegalStateException("CalendarProvider refused to insert the event.")
    val eventId = uri.lastPathSegment ?: ""

    if (args.has("reminderMinutes") && !args.isNull("reminderMinutes")) {
      val minutes = args.optInt("reminderMinutes", -1)
      if (minutes >= 0 && eventId.toLongOrNull() != null) {
        val reminder = ContentValues().apply {
          put(CalendarContract.Reminders.EVENT_ID, eventId.toLong())
          put(CalendarContract.Reminders.MINUTES, minutes)
          put(CalendarContract.Reminders.METHOD, CalendarContract.Reminders.METHOD_ALERT)
        }
        runCatching { context.contentResolver.insert(CalendarContract.Reminders.CONTENT_URI, reminder) }
      }
    }

    return JSONObject().apply {
      put("eventId", eventId)
      put("calendarId", calendarId.toString())
      put("title", title)
      put("startIso", Instant.ofEpochMilli(startMs).toString())
      put("endIso", Instant.ofEpochMilli(endMs).toString())
    }
  }

  private fun findWritableCalendarId(context: Context): Long? {
    val projection = arrayOf(
      CalendarContract.Calendars._ID,
      CalendarContract.Calendars.IS_PRIMARY,
      CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
    )
    var fallback: Long? = null
    context.contentResolver.query(
      CalendarContract.Calendars.CONTENT_URI,
      projection,
      "${CalendarContract.Calendars.VISIBLE} = 1",
      null,
      null,
    )?.use { cursor ->
      while (cursor.moveToNext()) {
        val id = cursor.getLong(0)
        val isPrimary = cursor.getInt(1) != 0
        val access = cursor.getInt(2)
        if (access < CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR) continue
        if (isPrimary) return id
        if (fallback == null) fallback = id
      }
    }
    return fallback
  }

  private fun searchContacts(context: Context, args: JSONObject): JSONObject {
    val query = args.optString("query").trim()
    val limit = args.optInt("limit", 10).coerceIn(1, 10)
    val contacts = JSONArray()
    val seen = HashSet<String>()

    val projection = arrayOf(
      ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
      ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
      ContactsContract.CommonDataKinds.Phone.NUMBER,
    )
    val selection =
      if (query.isNotEmpty()) "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?" else null
    val selectionArgs = if (query.isNotEmpty()) arrayOf("%$query%") else null

    context.contentResolver.query(
      ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
      projection,
      selection,
      selectionArgs,
      "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC",
    )?.use { cursor ->
      while (cursor.moveToNext() && contacts.length() < limit) {
        val id = cursor.getString(0) ?: continue
        val name = cursor.getString(1) ?: ""
        val number = cursor.getString(2) ?: ""
        val key = "$id:$number"
        if (!seen.add(key)) continue
        contacts.put(
          JSONObject().apply {
            put("contactId", id)
            put("name", name)
            put("phone", number)
          },
        )
      }
    }
    return JSONObject().put("contacts", contacts)
  }

  @SuppressLint("MissingPermission")
  private fun readLocation(context: Context): JSONObject {
    val manager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
      ?: throw IllegalStateException("LocationManager unavailable.")
    val providers = manager.getProviders(true)
    var best: Location? = null
    for (provider in providers) {
      val candidate = runCatching { manager.getLastKnownLocation(provider) }.getOrNull() ?: continue
      if (best == null || candidate.time > best.time) {
        best = candidate
      }
    }
    val location = best
      ?: throw IllegalStateException("No recent cached location available on this device.")
    return JSONObject().apply {
      put("latitude", location.latitude)
      put("longitude", location.longitude)
      put("accuracyMeters", location.accuracy.toDouble())
      put("timestampIso", Instant.ofEpochMilli(location.time).toString())
      put("provider", location.provider ?: "unknown")
    }
  }

  private fun createAlarm(context: Context, args: JSONObject): JSONObject {
    val hour = args.optInt("hour", -1)
    val minute = args.optInt("minute", -1)
    if (hour !in 0..23 || minute !in 0..59) {
      throw IllegalArgumentException("Valid hour (0-23) and minute (0-59) are required.")
    }
    val message = args.optString("message").trim()
    val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK
      putExtra(AlarmClock.EXTRA_HOUR, hour)
      putExtra(AlarmClock.EXTRA_MINUTES, minute)
      putExtra(AlarmClock.EXTRA_SKIP_UI, true)
      if (message.isNotEmpty()) putExtra(AlarmClock.EXTRA_MESSAGE, message)
      val daysArr = args.optJSONArray("daysOfWeek")
      if (daysArr != null && daysArr.length() > 0) {
        val days = ArrayList<Int>()
        for (i in 0 until daysArr.length()) {
          days.add(daysArr.optInt(i))
        }
        putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, days)
      }
    }
    context.startActivity(intent)
    return JSONObject().apply {
      put("scheduled", true)
      put("hour", hour)
      put("minute", minute)
      if (message.isNotEmpty()) put("message", message)
    }
  }

  private fun startTimer(context: Context, args: JSONObject): JSONObject {
    val seconds = args.optInt("seconds", 0)
    if (seconds <= 0) throw IllegalArgumentException("Timer duration seconds must be positive.")
    val message = args.optString("message").trim()
    val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK
      putExtra(AlarmClock.EXTRA_LENGTH, seconds)
      putExtra(AlarmClock.EXTRA_SKIP_UI, true)
      if (message.isNotEmpty()) putExtra(AlarmClock.EXTRA_MESSAGE, message)
    }
    context.startActivity(intent)
    return JSONObject().apply {
      put("started", true)
      put("seconds", seconds)
      if (message.isNotEmpty()) put("message", message)
    }
  }

  private fun clipboardManager(context: Context): ClipboardManager =
    context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      ?: throw IllegalStateException("ClipboardManager unavailable.")

  private fun readClipboard(context: Context): JSONObject {
    val text = runOnMainThread {
      val clipboard = clipboardManager(context)
      runCatching {
        val clip = clipboard.primaryClip
        if (clip != null && clip.itemCount > 0) {
          val item: ClipData.Item? = clip.getItemAt(0)
          val coerced: CharSequence? = item?.coerceToText(context)
          coerced?.toString() ?: ""
        } else {
          ""
        }
      }.getOrDefault("")
    }
    return JSONObject().apply {
      put("text", text)
      put("hasText", text.isNotEmpty())
    }
  }

  private fun writeClipboard(context: Context, args: JSONObject): JSONObject {
    if (!args.has("text") || args.isNull("text")) {
      throw IllegalArgumentException("Missing text")
    }
    val text = args.optString("text", "")
    val label = if (args.isNull("label")) "T3 Code" else args.optString("label", "T3 Code")
    runOnMainThread {
      clipboardManager(context).setPrimaryClip(ClipData.newPlainText(label, text))
    }
    return JSONObject().apply {
      put("written", true)
      put("length", text.length)
    }
  }

  private fun <T> runOnMainThread(block: () -> T): T {
    val mainLooper = Looper.getMainLooper()
    if (Looper.myLooper() == mainLooper) {
      return block()
    }
    val resultRef = AtomicReference<Result<T>?>(null)
    val latch = CountDownLatch(1)
    Handler(mainLooper).post {
      try {
        resultRef.set(Result.success(block()))
      } catch (t: Throwable) {
        resultRef.set(Result.failure(t))
      } finally {
        latch.countDown()
      }
    }
    if (!latch.await(2, TimeUnit.SECONDS)) {
      throw IllegalStateException("Timed out waiting for main looper for clipboard operation.")
    }
    val result = resultRef.get()
      ?: throw IllegalStateException("Clipboard operation completed without a result.")
    return result.getOrThrow()
  }

  private fun parseIsoMillis(raw: String): Long =
    runCatching { Instant.parse(raw).toEpochMilli() }.getOrElse {
      throw IllegalArgumentException("Invalid ISO-8601 timestamp: $raw")
    }
}

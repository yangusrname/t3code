import {
  OrchestratorMcpFailure,
  PhoneDeviceInvokeOutcome,
  PhoneDeviceSummary,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as PhoneDeviceBridge from "../../../phoneDevice/PhoneDeviceBridgeService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PhoneDeviceBridge.PhoneDeviceBridgeService,
  ],
};

const PhoneDevicesTool = Tool.make("phone_devices", {
  ...shared,
  description:
    "List paired personal mobile devices connected to this T3 Server, their online status, granted permissions (calendar, contacts, location, alarms), and shared calendars.",
  parameters: Schema.Struct({
    includeOffline: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ devices: Schema.Array(PhoneDeviceSummary) }),
})
  .annotate(Tool.Title, "List paired phones")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const PhoneCalendarEventsTool = Tool.make("phone_calendar_events", {
  ...shared,
  description:
    "Read events from the user's paired phone calendar over a date range (ISO-8601 timestamps, up to 31 days and 50 events).",
  parameters: Schema.Struct({
    startIso: Schema.String.annotate({ description: "Range start ISO-8601 timestamp." }),
    endIso: Schema.String.annotate({ description: "Range end ISO-8601 timestamp." }),
    calendarId: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Number),
    deviceId: Schema.optionalKey(Schema.String),
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Read phone calendar")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PhoneCalendarCreateTool = Tool.make("phone_calendar_create", {
  ...shared,
  description: "Create a calendar event on the user's paired phone.",
  parameters: Schema.Struct({
    title: Schema.String,
    startIso: Schema.String.annotate({ description: "Event start ISO-8601 timestamp." }),
    endIso: Schema.String.annotate({ description: "Event end ISO-8601 timestamp." }),
    calendarId: Schema.optionalKey(Schema.String),
    location: Schema.optionalKey(Schema.String),
    description: Schema.optionalKey(Schema.String),
    allDay: Schema.optionalKey(Schema.Boolean),
    reminderMinutes: Schema.optionalKey(Schema.Number),
    deviceId: Schema.optionalKey(Schema.String),
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Create phone calendar event")
  .annotate(Tool.Destructive, false);

const PhoneContactsSearchTool = Tool.make("phone_contacts_search", {
  ...shared,
  description: "Search contacts on the user's paired phone by name or query (up to 10 results).",
  parameters: Schema.Struct({
    query: Schema.String,
    limit: Schema.optionalKey(Schema.Number),
    deviceId: Schema.optionalKey(Schema.String),
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Search phone contacts")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PhoneLocationTool = Tool.make("phone_location", {
  ...shared,
  description: "Read the user's current phone location (latitude, longitude, accuracy, timestamp).",
  parameters: Schema.Struct({
    deviceId: Schema.optionalKey(Schema.String),
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Read phone location")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PhoneAlarmCreateTool = Tool.make("phone_alarm_create", {
  ...shared,
  description: "Set an alarm on the user's paired phone.",
  parameters: Schema.Struct({
    hour: Schema.Number.annotate({ description: "Hour in 24-hour format (0-23)." }),
    minute: Schema.Number.annotate({ description: "Minute (0-59)." }),
    message: Schema.optionalKey(Schema.String),
    daysOfWeek: Schema.optionalKey(Schema.Array(Schema.Number)),
    deviceId: Schema.optionalKey(Schema.String),
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Create phone alarm")
  .annotate(Tool.Destructive, false);

const PhoneTimerStartTool = Tool.make("phone_timer_start", {
  ...shared,
  description: "Start a countdown timer on the user's paired phone.",
  parameters: Schema.Struct({
    seconds: Schema.Number.annotate({ description: "Duration in seconds." }),
    message: Schema.optionalKey(Schema.String),
    deviceId: Schema.optionalKey(Schema.String),
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Start phone timer")
  .annotate(Tool.Destructive, false);

const PhoneClipboardReadTool = Tool.make("phone_clipboard_read", {
  ...shared,
  description: "Read the current text contents of the user's paired phone clipboard.",
  parameters: Schema.Struct({
    deviceId: Schema.optionalKey(Schema.String),
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Read phone clipboard")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PhoneClipboardWriteTool = Tool.make("phone_clipboard_write", {
  ...shared,
  description: "Write text to the user's paired phone clipboard.",
  parameters: Schema.Struct({
    text: Schema.String.annotate({ description: "Text to copy onto the phone clipboard." }),
    deviceId: Schema.optionalKey(Schema.String),
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Write phone clipboard")
  .annotate(Tool.Destructive, false);

const PhoneRequestResultTool = Tool.make("phone_request_result", {
  ...shared,
  description: "Check the status and result of an earlier pending phone device request.",
  parameters: Schema.Struct({
    requestId: Schema.String,
  }),
  success: PhoneDeviceInvokeOutcome,
})
  .annotate(Tool.Title, "Read phone request result")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const PhoneDeviceToolkit = Toolkit.make(
  PhoneDevicesTool,
  PhoneCalendarEventsTool,
  PhoneCalendarCreateTool,
  PhoneContactsSearchTool,
  PhoneLocationTool,
  PhoneAlarmCreateTool,
  PhoneTimerStartTool,
  PhoneClipboardReadTool,
  PhoneClipboardWriteTool,
  PhoneRequestResultTool,
);

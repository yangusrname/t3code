import { OrchestratorMcpFailure, type PhoneDeviceError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as PhoneDeviceBridge from "../../../phoneDevice/PhoneDeviceBridgeService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PhoneDeviceToolkit } from "./tools.ts";

const toFailure = (error: PhoneDeviceError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const linkedCallers = { refused: "access this environment's paired personal phone" } as const;

export const layer = McpToolAccess.toLayer(PhoneDeviceToolkit, {
  phone_devices: McpToolAccess.reads(({ includeOffline }) =>
    PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
      Effect.flatMap((bridge) => bridge.listDevices()),
      Effect.map((devices) => ({
        devices: includeOffline === false ? devices.filter((device) => device.online) : devices,
      })),
    ),
  ),
  phone_calendar_events: McpToolAccess.reads(({ startIso, endIso, calendarId, limit, deviceId }) =>
    PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
      Effect.flatMap((bridge) =>
        bridge.invoke({
          deviceId,
          action: "calendar.events",
          args: { startIso, endIso, calendarId, limit: Math.min(limit ?? 50, 50) },
        }),
      ),
      Effect.mapError(toFailure),
    ),
  ),
  phone_calendar_create: McpToolAccess.writes(
    ({
      title,
      startIso,
      endIso,
      calendarId,
      location,
      description,
      allDay,
      reminderMinutes,
      deviceId,
    }) =>
      PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
        Effect.flatMap((bridge) =>
          bridge.invoke({
            deviceId,
            action: "calendar.create",
            args: {
              title,
              startIso,
              endIso,
              calendarId,
              location,
              description,
              allDay,
              reminderMinutes,
            },
          }),
        ),
        Effect.mapError(toFailure),
      ),
    { linkedCallers },
  ),
  phone_contacts_search: McpToolAccess.reads(({ query, limit, deviceId }) =>
    PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
      Effect.flatMap((bridge) =>
        bridge.invoke({
          deviceId,
          action: "contacts.search",
          args: { query, limit: Math.min(limit ?? 10, 10) },
        }),
      ),
      Effect.mapError(toFailure),
    ),
  ),
  phone_location: McpToolAccess.reads(({ deviceId }) =>
    PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
      Effect.flatMap((bridge) =>
        bridge.invoke({
          deviceId,
          action: "location.current",
          args: {},
        }),
      ),
      Effect.mapError(toFailure),
    ),
  ),
  phone_alarm_create: McpToolAccess.writes(
    ({ hour, minute, message, daysOfWeek, deviceId }) =>
      PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
        Effect.flatMap((bridge) =>
          bridge.invoke({
            deviceId,
            action: "alarm.create",
            args: { hour, minute, message, daysOfWeek },
          }),
        ),
        Effect.mapError(toFailure),
      ),
    { linkedCallers },
  ),
  phone_timer_start: McpToolAccess.writes(
    ({ seconds, message, deviceId }) =>
      PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
        Effect.flatMap((bridge) =>
          bridge.invoke({
            deviceId,
            action: "timer.start",
            args: { seconds, message },
          }),
        ),
        Effect.mapError(toFailure),
      ),
    { linkedCallers },
  ),
  phone_clipboard_read: McpToolAccess.reads(({ deviceId }) =>
    PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
      Effect.flatMap((bridge) =>
        bridge.invoke({
          deviceId,
          action: "clipboard.read",
          args: {},
        }),
      ),
      Effect.mapError(toFailure),
    ),
  ),
  phone_clipboard_write: McpToolAccess.writes(
    ({ text, deviceId }) =>
      PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
        Effect.flatMap((bridge) =>
          bridge.invoke({
            deviceId,
            action: "clipboard.write",
            args: { text },
          }),
        ),
        Effect.mapError(toFailure),
      ),
    { linkedCallers },
  ),
  phone_request_result: McpToolAccess.reads(({ requestId }) =>
    PhoneDeviceBridge.PhoneDeviceBridgeService.pipe(
      Effect.flatMap((bridge) => bridge.getRequestResult(requestId)),
      Effect.mapError(toFailure),
    ),
  ),
});

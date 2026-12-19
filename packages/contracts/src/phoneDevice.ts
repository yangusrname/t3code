import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

export const PhoneDeviceCapability = Schema.Literals([
  "calendar.read",
  "calendar.write",
  "contacts.read",
  "location.read",
  "alarms.manage",
  "clipboard.read",
  "clipboard.write",
]);
export type PhoneDeviceCapability = typeof PhoneDeviceCapability.Type;

export const PhoneDeviceCalendar = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedString,
  accountName: Schema.optionalKey(TrimmedString),
  readOnly: Schema.optionalKey(Schema.Boolean),
});
export type PhoneDeviceCalendar = typeof PhoneDeviceCalendar.Type;

export const PhoneDeviceRegisterInput = Schema.Struct({
  deviceId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  label: TrimmedString.check(Schema.isMaxLength(120)),
  platform: Schema.Literals(["android", "ios"]),
  capabilities: Schema.Array(PhoneDeviceCapability),
  calendars: Schema.optionalKey(Schema.Array(PhoneDeviceCalendar)),
});
export type PhoneDeviceRegisterInput = typeof PhoneDeviceRegisterInput.Type;

export const PhoneDeviceAction = Schema.Literals([
  "calendar.list",
  "calendar.events",
  "calendar.create",
  "contacts.search",
  "location.current",
  "alarm.create",
  "timer.start",
  "clipboard.read",
  "clipboard.write",
]);
export type PhoneDeviceAction = typeof PhoneDeviceAction.Type;

export const PhoneDeviceSubscribeInput = Schema.Struct({
  deviceId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type PhoneDeviceSubscribeInput = typeof PhoneDeviceSubscribeInput.Type;

export const PhoneDeviceRequestEnvelope = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  deviceId: TrimmedNonEmptyString,
  action: PhoneDeviceAction,
  argsJson: Schema.String,
  createdAt: Schema.String,
  expiresAt: Schema.String,
});
export type PhoneDeviceRequestEnvelope = typeof PhoneDeviceRequestEnvelope.Type;

export const PhoneDeviceSubmitResultInput = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  deviceId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  ok: Schema.Boolean,
  resultJson: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});
export type PhoneDeviceSubmitResultInput = typeof PhoneDeviceSubmitResultInput.Type;

export const PhoneDeviceSummary = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  label: TrimmedString,
  platform: Schema.Literals(["android", "ios"]),
  online: Schema.Boolean,
  capabilities: Schema.Array(PhoneDeviceCapability),
  disabledCapabilities: Schema.Array(PhoneDeviceCapability).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  calendars: Schema.Array(PhoneDeviceCalendar),
  lastSeenAt: Schema.String,
});
export type PhoneDeviceSummary = typeof PhoneDeviceSummary.Type;

export const PhoneDeviceListResult = Schema.Struct({
  devices: Schema.Array(PhoneDeviceSummary),
});
export type PhoneDeviceListResult = typeof PhoneDeviceListResult.Type;

export const PhoneDeviceUpdateGrantsInput = Schema.Struct({
  deviceId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  disabledCapabilities: Schema.Array(PhoneDeviceCapability),
});
export type PhoneDeviceUpdateGrantsInput = typeof PhoneDeviceUpdateGrantsInput.Type;

export const PhoneDeviceAuditStatus = Schema.Literals([
  "completed",
  "pending",
  "failed",
  "expired",
  "denied",
]);
export type PhoneDeviceAuditStatus = typeof PhoneDeviceAuditStatus.Type;

export const PhoneDeviceAuditEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  deviceId: TrimmedNonEmptyString,
  action: PhoneDeviceAction,
  status: PhoneDeviceAuditStatus,
  createdAt: Schema.String,
  durationMs: NonNegativeInt,
  error: Schema.NullOr(Schema.String),
});
export type PhoneDeviceAuditEntry = typeof PhoneDeviceAuditEntry.Type;

export const PhoneDeviceAuditLogsResult = Schema.Struct({
  entries: Schema.Array(PhoneDeviceAuditEntry),
});
export type PhoneDeviceAuditLogsResult = typeof PhoneDeviceAuditLogsResult.Type;

export const PhoneDeviceInvokeOutcome = Schema.Struct({
  status: Schema.Literals(["completed", "pending", "failed", "expired"]),
  requestId: TrimmedNonEmptyString,
  deviceId: TrimmedNonEmptyString,
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.String),
});
export type PhoneDeviceInvokeOutcome = typeof PhoneDeviceInvokeOutcome.Type;

export class PhoneDeviceError extends Schema.TaggedError<PhoneDeviceError>()("PhoneDeviceError", {
  code: Schema.Literals([
    "no_device",
    "ambiguous_device",
    "capability_denied",
    "invalid_request",
    "storage",
  ]),
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

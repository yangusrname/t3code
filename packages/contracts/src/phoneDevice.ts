import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

export const PhoneDeviceCapability = Schema.Literals([
  "calendar.read",
  "calendar.write",
  "contacts.read",
  "location.read",
  "alarms.manage",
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
  calendars: Schema.Array(PhoneDeviceCalendar),
  lastSeenAt: Schema.String,
});
export type PhoneDeviceSummary = typeof PhoneDeviceSummary.Type;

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

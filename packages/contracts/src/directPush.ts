import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

export const DirectPushPlatform = Schema.Literals(["android", "ios"]);
export type DirectPushPlatform = typeof DirectPushPlatform.Type;

export const DirectPushDeviceRegistrationInput = Schema.Struct({
  deviceId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  platform: DirectPushPlatform,
  pushToken: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  packageName: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  appVersion: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  label: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  ongoingEnabled: Schema.optionalKey(Schema.Boolean),
});
export type DirectPushDeviceRegistrationInput = typeof DirectPushDeviceRegistrationInput.Type;

export const DirectPushDeviceUnregisterInput = Schema.Struct({
  deviceId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type DirectPushDeviceUnregisterInput = typeof DirectPushDeviceUnregisterInput.Type;

export const DirectPushSetServiceAccountInput = Schema.Struct({
  serviceAccountJson: Schema.NullOr(Schema.String),
});
export type DirectPushSetServiceAccountInput = typeof DirectPushSetServiceAccountInput.Type;

export const DirectPushDeviceSummary = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  platform: DirectPushPlatform,
  label: Schema.NullOr(Schema.String),
  appVersion: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type DirectPushDeviceSummary = typeof DirectPushDeviceSummary.Type;

export const DirectPushStatus = Schema.Struct({
  configured: Schema.Boolean,
  projectId: Schema.NullOr(Schema.String),
  deviceCount: Schema.Number,
  quietWhileActive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  desktopActiveRecently: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  devices: Schema.Array(DirectPushDeviceSummary).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type DirectPushStatus = typeof DirectPushStatus.Type;

export const DirectPushSendTestResult = Schema.Struct({
  sent: Schema.Number,
  pruned: Schema.Number,
});
export type DirectPushSendTestResult = typeof DirectPushSendTestResult.Type;

export class DirectPushError extends Schema.TaggedError<DirectPushError>()("DirectPushError", {
  operation: Schema.Literals(["config", "storage", "send"]),
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

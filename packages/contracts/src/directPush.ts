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

export const DirectPushFeishuReceiveIdType = Schema.Literals(["open_id", "chat_id", "user_id"]);
export type DirectPushFeishuReceiveIdType = typeof DirectPushFeishuReceiveIdType.Type;

export const DirectPushFeishuDeliveryMode = Schema.Literals(["offline_only", "always"]);
export type DirectPushFeishuDeliveryMode = typeof DirectPushFeishuDeliveryMode.Type;

export const DirectPushFeishuStatus = Schema.Struct({
  configured: Schema.Boolean,
  appId: Schema.NullOr(Schema.String),
  hasAppSecret: Schema.Boolean,
  receiveIdType: DirectPushFeishuReceiveIdType,
  receiveId: Schema.NullOr(Schema.String),
  baseUrl: Schema.String,
  externalBaseUrl: Schema.NullOr(Schema.String),
  deliveryMode: DirectPushFeishuDeliveryMode,
});
export type DirectPushFeishuStatus = typeof DirectPushFeishuStatus.Type;

export const DEFAULT_DIRECT_PUSH_FEISHU_STATUS: DirectPushFeishuStatus = {
  configured: false,
  appId: null,
  hasAppSecret: false,
  receiveIdType: "open_id",
  receiveId: null,
  baseUrl: "https://open.feishu.cn",
  externalBaseUrl: null,
  deliveryMode: "offline_only",
};

export const DirectPushSetFeishuConfigInput = Schema.Struct({
  enabled: Schema.Boolean,
  appId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  appSecret: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  receiveIdType: Schema.optionalKey(DirectPushFeishuReceiveIdType),
  receiveId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  baseUrl: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  externalBaseUrl: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  deliveryMode: Schema.optionalKey(DirectPushFeishuDeliveryMode),
});
export type DirectPushSetFeishuConfigInput = typeof DirectPushSetFeishuConfigInput.Type;

export const DirectPushStatus = Schema.Struct({
  configured: Schema.Boolean,
  projectId: Schema.NullOr(Schema.String),
  deviceCount: Schema.Number,
  onlineMobileCount: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  quietWhileActive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  desktopActiveRecently: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  devices: Schema.Array(DirectPushDeviceSummary).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  feishu: DirectPushFeishuStatus.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_DIRECT_PUSH_FEISHU_STATUS)),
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

import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const HermesGatewayConnectionStatus = Schema.Literals(["connected", "offline", "draining"]);
export type HermesGatewayConnectionStatus = typeof HermesGatewayConnectionStatus.Type;

export const HermesGatewayErrorCode = Schema.Literals([
  "offline",
  "socket_security",
  "timeout",
  "protocol",
  "response_too_large",
  "auth",
  "rpc",
  "http",
]);
export type HermesGatewayErrorCode = typeof HermesGatewayErrorCode.Type;

export const HermesGatewayControlVerb = Schema.Literals([
  "identify",
  "session-ticket",
  "rescan-profiles",
]);
export type HermesGatewayControlVerb = typeof HermesGatewayControlVerb.Type;

export const HermesGatewayTicketPurpose = Schema.Literals([
  "interactive",
  "native-http",
  "native-profile-create",
  "native-profile-registry",
]);
export type HermesGatewayTicketPurpose = typeof HermesGatewayTicketPurpose.Type;

export const HermesGatewayHttpMethod = Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export type HermesGatewayHttpMethod = typeof HermesGatewayHttpMethod.Type;

export const HermesGatewayIdentifyResponse = Schema.Struct({
  instance_id: TrimmedNonEmptyString,
  api_origin: TrimmedNonEmptyString,
  state: Schema.String,
  served_profiles: Schema.Array(Schema.String),
});
export type HermesGatewayIdentifyResponse = typeof HermesGatewayIdentifyResponse.Type;

export const HermesGatewaySessionTicketResponse = Schema.Struct({
  ticket: TrimmedNonEmptyString,
  expires_at: Schema.optionalKey(Schema.String),
});
export type HermesGatewaySessionTicketResponse = typeof HermesGatewaySessionTicketResponse.Type;

export const HermesGatewayEvent = Schema.Struct({
  method: Schema.String,
  params: Schema.Unknown,
  receivedAt: Schema.String,
});
export type HermesGatewayEvent = typeof HermesGatewayEvent.Type;

export const HermesGatewayHttpRequestInput = Schema.Struct({
  method: HermesGatewayHttpMethod,
  path: TrimmedNonEmptyString,
  body: Schema.optionalKey(Schema.Unknown),
  purpose: Schema.optionalKey(
    Schema.Literals(["native-http", "native-profile-create", "native-profile-registry"]),
  ),
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type HermesGatewayHttpRequestInput = typeof HermesGatewayHttpRequestInput.Type;

export class HermesGatewayError extends Schema.TaggedError<HermesGatewayError>()(
  "HermesGatewayError",
  {
    code: HermesGatewayErrorCode,
    detail: Schema.String,
    status: Schema.optional(Schema.Number),
    rpcCode: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

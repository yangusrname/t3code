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
  "serve-profile",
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

export const HermesGatewayServedProfileEntry = Schema.Union([
  TrimmedNonEmptyString,
  Schema.Struct({
    profile_id: TrimmedNonEmptyString,
    home: Schema.optionalKey(Schema.String),
  }),
]);
export type HermesGatewayServedProfileEntry = typeof HermesGatewayServedProfileEntry.Type;

export const HermesGatewayIdentifyResponse = Schema.Struct({
  instance_id: TrimmedNonEmptyString,
  api_origin: TrimmedNonEmptyString,
  state: Schema.String,
  served_profiles: Schema.Array(HermesGatewayServedProfileEntry),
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

export const HermesProfileSummary = Schema.Struct({
  name: TrimmedNonEmptyString,
  path: Schema.String,
  isDefault: Schema.Boolean,
  displayName: Schema.String,
  description: Schema.String,
  model: Schema.String,
  provider: Schema.String,
  skillCount: Schema.Number,
  hasAvatar: Schema.Boolean,
});
export type HermesProfileSummary = typeof HermesProfileSummary.Type;

export const HermesListProfilesInput = Schema.Struct({
  includeSessions: Schema.optionalKey(Schema.Boolean),
});
export type HermesListProfilesInput = typeof HermesListProfilesInput.Type;

export const HermesListProfilesResult = Schema.Struct({
  profiles: Schema.Array(HermesProfileSummary),
  source: Schema.Literals(["gateway", "filesystem"]),
});
export type HermesListProfilesResult = typeof HermesListProfilesResult.Type;

export const HermesCreateProfileInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  soul: Schema.optionalKey(Schema.String),
  provider: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  cloneFrom: Schema.optionalKey(Schema.String),
  cloneAll: Schema.optionalKey(Schema.Boolean),
  noSkills: Schema.optionalKey(Schema.Boolean),
  mirrorCredentials: Schema.optionalKey(Schema.Boolean),
  shareAuth: Schema.optionalKey(Schema.Boolean),
});
export type HermesCreateProfileInput = typeof HermesCreateProfileInput.Type;

export const HermesCreateProfileResult = Schema.Struct({
  ok: Schema.Boolean,
  name: TrimmedNonEmptyString,
  path: Schema.String,
  modelSet: Schema.optionalKey(Schema.Boolean),
  modelError: Schema.optionalKey(Schema.NullOr(Schema.String)),
  soulSet: Schema.optionalKey(Schema.Boolean),
  warnings: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type HermesCreateProfileResult = typeof HermesCreateProfileResult.Type;

export const HermesProfileRouteEntry = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
});
export type HermesProfileRouteEntry = typeof HermesProfileRouteEntry.Type;

export const HermesGetDelegationRoutingInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type HermesGetDelegationRoutingInput = typeof HermesGetDelegationRoutingInput.Type;

export const HermesDelegationRouting = Schema.Struct({
  configured: Schema.String,
  blockedReason: Schema.NullOr(Schema.String),
  backends: Schema.Array(Schema.Unknown),
  modelMap: Schema.Struct({
    options: Schema.Array(Schema.Unknown),
    default: Schema.NullOr(Schema.String),
  }),
  profileRoutes: Schema.Struct({
    profiles: Schema.Array(HermesProfileRouteEntry),
    default: Schema.NullOr(Schema.String),
  }),
  profiles: Schema.Array(Schema.String),
});
export type HermesDelegationRouting = typeof HermesDelegationRouting.Type;

export const HermesUpdateDelegationRoutingInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  backend: Schema.optionalKey(TrimmedNonEmptyString),
  modelMap: Schema.optionalKey(
    Schema.Struct({
      options: Schema.Array(Schema.Unknown),
      default: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
  profileRoutes: Schema.optionalKey(
    Schema.Struct({
      profiles: Schema.Array(HermesProfileRouteEntry),
      default: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
export type HermesUpdateDelegationRoutingInput = typeof HermesUpdateDelegationRoutingInput.Type;

export const HermesRoomRouting = Schema.Literals(["everyone", "lead"]);
export type HermesRoomRouting = typeof HermesRoomRouting.Type;

export const HermesRoomMember = Schema.Struct({
  memberId: TrimmedNonEmptyString,
  profile: TrimmedNonEmptyString,
  handle: TrimmedNonEmptyString,
  displayName: Schema.optionalKey(Schema.String),
});
export type HermesRoomMember = typeof HermesRoomMember.Type;

export const HermesRoomSummary = Schema.Struct({
  roomId: TrimmedNonEmptyString,
  name: Schema.String,
  profile: Schema.optionalKey(Schema.String),
  members: Schema.Array(HermesRoomMember),
  routing: Schema.optionalKey(HermesRoomRouting),
  leadMemberId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optionalKey(Schema.Number),
  disbandedAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});
export type HermesRoomSummary = typeof HermesRoomSummary.Type;

export const HermesListRoomsInput = Schema.Struct({
  limit: Schema.optionalKey(Schema.Number),
  offset: Schema.optionalKey(Schema.Number),
  includeDisbanded: Schema.optionalKey(Schema.Boolean),
});
export type HermesListRoomsInput = typeof HermesListRoomsInput.Type;

export const HermesListRoomsResult = Schema.Struct({
  rooms: Schema.Array(HermesRoomSummary),
  nextOffset: Schema.NullOr(Schema.Number),
  unreadProfiles: Schema.Array(Schema.String),
});
export type HermesListRoomsResult = typeof HermesListRoomsResult.Type;

export const HermesCreateRoomInput = Schema.Struct({
  roomId: Schema.optionalKey(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  members: Schema.Array(TrimmedNonEmptyString),
  routing: Schema.optionalKey(HermesRoomRouting),
  leadMemberId: Schema.optionalKey(TrimmedNonEmptyString),
  purpose: Schema.optionalKey(Schema.String),
  notes: Schema.optionalKey(Schema.String),
});
export type HermesCreateRoomInput = typeof HermesCreateRoomInput.Type;

export const HermesCreateRoomResult = Schema.Struct({
  room: HermesRoomSummary,
  routingApplied: Schema.Boolean,
});
export type HermesCreateRoomResult = typeof HermesCreateRoomResult.Type;

export const HermesGetRoomLogInput = Schema.Struct({
  roomId: TrimmedNonEmptyString,
  sinceSeq: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number),
  includeDisbanded: Schema.optionalKey(Schema.Boolean),
});
export type HermesGetRoomLogInput = typeof HermesGetRoomLogInput.Type;

export const HermesRoomLogResult = Schema.Struct({
  roomId: TrimmedNonEmptyString,
  events: Schema.Array(Schema.Unknown),
  nextSeq: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  latestSeq: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  hasMore: Schema.optionalKey(Schema.Boolean),
});
export type HermesRoomLogResult = typeof HermesRoomLogResult.Type;

export const HermesSendRoomMessageInput = Schema.Struct({
  roomId: TrimmedNonEmptyString,
  text: TrimmedNonEmptyString,
  eventId: Schema.optionalKey(TrimmedNonEmptyString),
  threadId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type HermesSendRoomMessageInput = typeof HermesSendRoomMessageInput.Type;

export const HermesSendRoomMessageResult = Schema.Struct({
  accepted: Schema.Boolean,
  driverStarted: Schema.Boolean,
  clientEventId: Schema.String,
  event: Schema.Unknown,
});
export type HermesSendRoomMessageResult = typeof HermesSendRoomMessageResult.Type;

export const HermesStopRoomInput = Schema.Struct({
  roomId: TrimmedNonEmptyString,
  cancelId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type HermesStopRoomInput = typeof HermesStopRoomInput.Type;

export const HermesStopRoomResult = Schema.Struct({
  cancelled: Schema.Unknown,
});
export type HermesStopRoomResult = typeof HermesStopRoomResult.Type;

export const HermesApproveRoomInput = Schema.Struct({
  roomId: TrimmedNonEmptyString,
  memberId: TrimmedNonEmptyString,
  taskId: TrimmedNonEmptyString,
  executionGeneration: Schema.Number,
  choice: Schema.Literals(["once", "deny"]),
  requestId: TrimmedNonEmptyString,
});
export type HermesApproveRoomInput = typeof HermesApproveRoomInput.Type;

export const HermesApproveRoomResult = Schema.Struct({
  approved: Schema.Boolean,
  result: Schema.Unknown,
});
export type HermesApproveRoomResult = typeof HermesApproveRoomResult.Type;

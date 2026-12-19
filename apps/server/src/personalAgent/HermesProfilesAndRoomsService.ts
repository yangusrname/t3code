import {
  type HermesApproveRoomInput,
  type HermesApproveRoomResult,
  type HermesCreateProfileInput,
  type HermesCreateProfileResult,
  type HermesCreateRoomInput,
  type HermesCreateRoomResult,
  type HermesDelegationRouting,
  HermesGatewayError,
  type HermesGatewayEvent,
  type HermesGetRoomLogInput,
  type HermesListProfilesInput,
  type HermesListProfilesResult,
  type HermesListRoomsInput,
  type HermesListRoomsResult,
  type HermesProfileSummary,
  type HermesRoomLogResult,
  type HermesRoomMember,
  type HermesRoomRouting,
  type HermesRoomSummary,
  type HermesSendRoomMessageInput,
  type HermesSendRoomMessageResult,
  type HermesStopRoomInput,
  type HermesStopRoomResult,
  type HermesUpdateDelegationRoutingInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";

import * as DirectPushService from "../push/DirectPushService.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import { expandPersonalPath } from "./personalPathPolicy.ts";

export class HermesProfilesAndRoomsService extends Context.Service<
  HermesProfilesAndRoomsService,
  {
    readonly listProfiles: (
      input?: HermesListProfilesInput,
    ) => Effect.Effect<HermesListProfilesResult, HermesGatewayError>;
    readonly createProfile: (
      input: HermesCreateProfileInput,
    ) => Effect.Effect<HermesCreateProfileResult, HermesGatewayError>;
    readonly getDelegationRouting: (
      profileId?: string,
    ) => Effect.Effect<HermesDelegationRouting, HermesGatewayError>;
    readonly updateDelegationRouting: (
      input: HermesUpdateDelegationRoutingInput,
    ) => Effect.Effect<HermesDelegationRouting, HermesGatewayError>;
    readonly listRooms: (
      input?: HermesListRoomsInput,
    ) => Effect.Effect<HermesListRoomsResult, HermesGatewayError>;
    readonly createRoom: (
      input: HermesCreateRoomInput,
    ) => Effect.Effect<HermesCreateRoomResult, HermesGatewayError>;
    readonly getRoomLog: (
      input: HermesGetRoomLogInput,
    ) => Effect.Effect<HermesRoomLogResult, HermesGatewayError>;
    readonly sendRoomMessage: (
      input: HermesSendRoomMessageInput,
    ) => Effect.Effect<HermesSendRoomMessageResult, HermesGatewayError>;
    readonly stopRoom: (
      input: HermesStopRoomInput,
    ) => Effect.Effect<HermesStopRoomResult, HermesGatewayError>;
    readonly approveRoomRequest: (
      input: HermesApproveRoomInput,
    ) => Effect.Effect<HermesApproveRoomResult, HermesGatewayError>;
  }
>()("t3/personalAgent/HermesProfilesAndRoomsService") {}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseProfileYamlMetadata(raw: string): { displayName: string; description: string } {
  let displayName = "";
  let description = "";
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("display_name:")) {
      displayName = trimmed
        .slice("display_name:".length)
        .trim()
        .replace(/^['"]|['"]$/g, "");
    } else if (trimmed.startsWith("description:")) {
      description = trimmed
        .slice("description:".length)
        .trim()
        .replace(/^['"]|['"]$/g, "");
    }
  }
  return { displayName, description };
}

function normalizeProfileRow(raw: unknown): HermesProfileSummary | null {
  const row = asRecord(raw);
  if (!row) return null;
  const name = asString(row.name).trim();
  if (name.length === 0) return null;
  return {
    name,
    path: asString(row.path),
    isDefault: row.is_default === true || row.isDefault === true || name === "default",
    displayName: asString(row.display_name ?? row.displayName),
    description: asString(row.description),
    model: asString(row.model),
    provider: asString(row.provider),
    skillCount: asNumber(row.skill_count ?? row.skillCount, 0),
    hasAvatar: row.has_avatar === true || row.hasAvatar === true,
  };
}

function normalizeRoomMember(raw: unknown): HermesRoomMember | null {
  const row = asRecord(raw);
  if (!row) return null;
  const memberId = asString(row.member_id ?? row.memberId).trim();
  const profile = asString(row.profile, memberId).trim();
  const handle = asString(row.handle, memberId).trim();
  if (!memberId || !profile || !handle) return null;
  const displayName = asOptionalString(row.display_name ?? row.displayName);
  return {
    memberId,
    profile,
    handle,
    ...(displayName !== undefined ? { displayName } : {}),
  };
}

function normalizeRoomRouting(value: unknown): HermesRoomRouting | undefined {
  return value === "everyone" || value === "lead" ? value : undefined;
}

function normalizeRoomSummary(raw: unknown): HermesRoomSummary | null {
  const row = asRecord(raw);
  if (!row) return null;
  const roomId = asString(row.room_id ?? row.roomId).trim();
  if (!roomId) return null;
  const rawMembers = Array.isArray(row.members) ? row.members : [];
  const members = rawMembers
    .map(normalizeRoomMember)
    .filter((entry): entry is HermesRoomMember => entry !== null);
  const profile = asOptionalString(row.profile);
  const routing = normalizeRoomRouting(row.routing);
  const leadMemberIdRaw = row.lead_member_id ?? row.leadMemberId;
  const leadMemberId =
    leadMemberIdRaw === null
      ? null
      : typeof leadMemberIdRaw === "string" && leadMemberIdRaw.trim().length > 0
        ? leadMemberIdRaw.trim()
        : undefined;
  const updatedAt = asOptionalNumber(row.updated_at ?? row.updatedAt);
  const disbandedRaw = row.disbanded_at ?? row.disbandedAt;
  const disbandedAt = disbandedRaw === null ? null : asOptionalNumber(disbandedRaw);
  return {
    roomId,
    name: asString(row.name, roomId),
    ...(profile !== undefined ? { profile } : {}),
    members,
    ...(routing !== undefined ? { routing } : {}),
    ...(leadMemberId !== undefined ? { leadMemberId } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(disbandedAt !== undefined ? { disbandedAt } : {}),
  };
}

function normalizeDelegationRouting(raw: unknown): HermesDelegationRouting {
  const record = asRecord(raw) ?? {};
  const modelMapRaw = asRecord(record.model_map ?? record.modelMap) ?? {};
  const profileRoutesRaw = asRecord(record.profile_routes ?? record.profileRoutes) ?? {};
  const rawProfileEntries = Array.isArray(profileRoutesRaw.profiles)
    ? profileRoutesRaw.profiles
    : [];
  const profileEntries = rawProfileEntries
    .map((entry) => {
      const obj = asRecord(entry);
      const name = obj ? asString(obj.name).trim() : "";
      if (!name) return null;
      const description = obj ? asOptionalString(obj.description) : undefined;
      return {
        name,
        ...(description !== undefined ? { description } : {}),
      };
    })
    .filter((entry): entry is { name: string; description?: string } => entry !== null);

  return {
    configured: asString(record.configured, "default"),
    blockedReason: asOptionalString(record.blocked_reason ?? record.blockedReason) ?? null,
    backends: Array.isArray(record.backends) ? record.backends : [],
    modelMap: {
      options: Array.isArray(modelMapRaw.options) ? modelMapRaw.options : [],
      default: asOptionalString(modelMapRaw.default) ?? null,
    },
    profileRoutes: {
      profiles: profileEntries,
      default: asOptionalString(profileRoutesRaw.default) ?? null,
    },
    profiles: Array.isArray(record.profiles)
      ? record.profiles.filter((entry): entry is string => typeof entry === "string")
      : [],
  };
}

function withProfileQuery(path: string, profileId?: string): string {
  if (!profileId || profileId.trim().length === 0) return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}profile=${encodeURIComponent(profileId.trim())}`;
}

function classifyRoomAlert(
  event: HermesGatewayEvent,
): DirectPushService.DirectPushAlertInput | null {
  if (
    event.method !== "groups.changed" &&
    event.method !== "groups.approval" &&
    event.method !== "groups.approval_requested" &&
    event.method !== "groups.completed"
  ) {
    return null;
  }
  const params = asRecord(event.params) ?? {};
  const kind = asString(params.kind ?? params.status ?? "").toLowerCase();
  const roomName = asOptionalString(params.name ?? params.room_name) ?? "Agent Room";
  const roomId = asOptionalString(params.room_id ?? params.roomId);
  const summary = asOptionalString(params.summary ?? params.message ?? params.detail) ?? undefined;

  const isApproval =
    event.method === "groups.approval" ||
    event.method === "groups.approval_requested" ||
    kind.includes("approval") ||
    params.pending_approval === true;
  if (isApproval) {
    return {
      title: `Approval needed: ${roomName}`,
      message: summary ?? `A member in ${roomName} is waiting for your approval.`,
      priority: "urgent",
      ...(roomId ? { collapseKey: `hermes-room-approval:${roomId}` } : {}),
    };
  }

  const isCompletion =
    event.method === "groups.completed" ||
    kind === "completed" ||
    kind === "settled" ||
    kind === "done" ||
    kind === "turn.settled";
  if (isCompletion) {
    return {
      title: `Room completed: ${roomName}`,
      message: summary ?? `${roomName} finished its current round.`,
      priority: "routine",
      ...(roomId ? { collapseKey: `hermes-room-complete:${roomId}` } : {}),
    };
  }

  return null;
}

const make = Effect.gen(function* () {
  const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const random = yield* SecureRandom.SecureRandom;
  const directPushOpt = yield* Effect.serviceOption(DirectPushService.DirectPushService);

  const rawHermesHome = env.HERMES_HOME?.trim();
  const hermesHome = rawHermesHome
    ? path.resolve(expandPersonalPath(rawHermesHome, homeDir))
    : path.join(homeDir, ".hermes");

  if (Option.isSome(directPushOpt)) {
    const directPush = directPushOpt.value;
    yield* bridge.events.pipe(
      Stream.runForEach((event) => {
        const alert = classifyRoomAlert(event);
        if (!alert) return Effect.void;
        return directPush.sendAlert(alert).pipe(Effect.ignore);
      }),
      Effect.forkScoped,
    );
  }

  const readProfileMetadata = Effect.fn("HermesProfilesAndRoomsService.readProfileMetadata")(
    function* (dir: string) {
      const yamlPath = path.join(dir, "profile.yaml");
      const raw = yield* fs.readFileString(yamlPath).pipe(Effect.orElseSucceed(() => ""));
      return parseProfileYamlMetadata(raw);
    },
  );

  const scanProfilesFromFilesystem = Effect.fn(
    "HermesProfilesAndRoomsService.scanProfilesFromFilesystem",
  )(function* () {
    const profiles: Array<HermesProfileSummary> = [];
    const mainMeta = yield* readProfileMetadata(hermesHome);
    profiles.push({
      name: "main",
      path: hermesHome,
      isDefault: true,
      displayName: mainMeta.displayName || "Hermes",
      description: mainMeta.description,
      model: "",
      provider: "",
      skillCount: 0,
      hasAvatar: false,
    });

    const profilesDir = path.join(hermesHome, "profiles");
    const entries = yield* fs.readDirectory(profilesDir).pipe(Effect.orElseSucceed(() => []));
    for (const entry of [...entries].sort()) {
      if (!entry || entry.startsWith(".") || entry === "main" || entry === "default") continue;
      const entryPath = path.join(profilesDir, entry);
      const stat = yield* fs.stat(entryPath).pipe(Effect.option);
      if (Option.isNone(stat) || stat.value.type !== "Directory") continue;
      const meta = yield* readProfileMetadata(entryPath);
      profiles.push({
        name: entry,
        path: entryPath,
        isDefault: false,
        displayName: meta.displayName || entry,
        description: meta.description,
        model: "",
        provider: "",
        skillCount: 0,
        hasAvatar: false,
      });
    }

    return {
      profiles,
      source: "filesystem" as const,
    } satisfies HermesListProfilesResult;
  });

  const listProfiles: HermesProfilesAndRoomsService["Service"]["listProfiles"] = Effect.fn(
    "HermesProfilesAndRoomsService.listProfiles",
  )(function* (input) {
    const status = yield* bridge.getStatus();
    if (status === "offline") {
      return yield* scanProfilesFromFilesystem();
    }
    const raw = yield* bridge
      .wsRpc("profiles.list", {
        include_sessions: input?.includeSessions ?? true,
      })
      .pipe(
        Effect.catchIf(
          (error) => error.code === "offline",
          () => Effect.succeed(null),
        ),
      );
    if (raw === null) {
      return yield* scanProfilesFromFilesystem();
    }
    const record = asRecord(raw);
    const list = Array.isArray(raw) ? raw : Array.isArray(record?.profiles) ? record.profiles : [];
    const profiles = list
      .map(normalizeProfileRow)
      .filter((entry): entry is HermesProfileSummary => entry !== null);
    return {
      profiles,
      source: "gateway",
    } satisfies HermesListProfilesResult;
  });

  const createProfile: HermesProfilesAndRoomsService["Service"]["createProfile"] = Effect.fn(
    "HermesProfilesAndRoomsService.createProfile",
  )(function* (input) {
    const body: Record<string, unknown> = {
      name: input.name,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.soul !== undefined ? { soul: input.soul } : {}),
      ...(input.provider !== undefined ? { provider: input.provider } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.cloneFrom !== undefined ? { clone_from: input.cloneFrom } : {}),
      ...(input.cloneAll !== undefined ? { clone_all: input.cloneAll } : {}),
      ...(input.noSkills !== undefined ? { no_skills: input.noSkills } : {}),
      ...(input.mirrorCredentials !== undefined
        ? { mirror_credentials: input.mirrorCredentials }
        : {}),
      ...(input.shareAuth !== undefined ? { share_auth: input.shareAuth } : {}),
    };

    const raw = yield* bridge.httpJson({
      method: "POST",
      path: "/api/profiles",
      purpose: "native-profile-create",
      body,
    });
    const record = asRecord(raw) ?? {};
    const warnings = Array.isArray(record.warnings)
      ? record.warnings.filter((entry): entry is string => typeof entry === "string")
      : undefined;
    const modelErrorRaw = record.model_error ?? record.modelError;
    return {
      ok: record.ok !== false,
      name: asString(record.name, input.name),
      path: asString(record.path),
      ...(typeof (record.model_set ?? record.modelSet) === "boolean"
        ? { modelSet: (record.model_set ?? record.modelSet) as boolean }
        : {}),
      ...(modelErrorRaw === null || typeof modelErrorRaw === "string"
        ? { modelError: modelErrorRaw }
        : {}),
      ...(typeof (record.soul_set ?? record.soulSet) === "boolean"
        ? { soulSet: (record.soul_set ?? record.soulSet) as boolean }
        : {}),
      ...(warnings !== undefined ? { warnings } : {}),
    } satisfies HermesCreateProfileResult;
  });

  const getDelegationRouting: HermesProfilesAndRoomsService["Service"]["getDelegationRouting"] =
    Effect.fn("HermesProfilesAndRoomsService.getDelegationRouting")(function* (profileId) {
      const normalizedProfileId = profileId?.trim() || undefined;
      const raw = yield* bridge.httpJson({
        method: "GET",
        path: withProfileQuery("/api/delegation/routing", normalizedProfileId),
        purpose: "native-http",
        ...(normalizedProfileId ? { profileId: normalizedProfileId } : {}),
      });
      return normalizeDelegationRouting(raw);
    });

  const updateDelegationRouting: HermesProfilesAndRoomsService["Service"]["updateDelegationRouting"] =
    Effect.fn("HermesProfilesAndRoomsService.updateDelegationRouting")(function* (input) {
      const profileId = input.profileId?.trim() || undefined;
      const profileField = profileId ? { profile: profileId } : {};

      if (input.backend !== undefined) {
        yield* bridge.httpJson({
          method: "PUT",
          path: withProfileQuery("/api/delegation/backend", profileId),
          purpose: "native-http",
          ...(profileId ? { profileId } : {}),
          body: {
            backend: input.backend,
            ...profileField,
          },
        });
      }

      if (input.modelMap !== undefined) {
        yield* bridge.httpJson({
          method: "PUT",
          path: withProfileQuery("/api/delegation/backends/model_map", profileId),
          purpose: "native-http",
          ...(profileId ? { profileId } : {}),
          body: {
            options: input.modelMap.options,
            ...(input.modelMap.default !== undefined ? { default: input.modelMap.default } : {}),
            ...profileField,
          },
        });
      }

      if (input.profileRoutes !== undefined) {
        yield* bridge.httpJson({
          method: "PUT",
          path: withProfileQuery("/api/delegation/backends/profile_routes", profileId),
          purpose: "native-http",
          ...(profileId ? { profileId } : {}),
          body: {
            profiles: input.profileRoutes.profiles,
            ...(input.profileRoutes.default !== undefined
              ? { default: input.profileRoutes.default }
              : {}),
            ...profileField,
          },
        });
      }

      return yield* getDelegationRouting(profileId);
    });

  const listRooms: HermesProfilesAndRoomsService["Service"]["listRooms"] = Effect.fn(
    "HermesProfilesAndRoomsService.listRooms",
  )(function* (input) {
    const params: Record<string, unknown> = {
      ...(input?.limit !== undefined ? { limit: input.limit } : {}),
      ...(input?.offset !== undefined ? { offset: input.offset } : {}),
      ...(input?.includeDisbanded !== undefined
        ? { include_disbanded: input.includeDisbanded }
        : {}),
    };
    const raw = yield* bridge.wsRpc("groups.list_all", params);
    const record = asRecord(raw) ?? {};
    const rawRooms = Array.isArray(record.rooms) ? record.rooms : [];
    const rooms = rawRooms
      .map(normalizeRoomSummary)
      .filter((entry): entry is HermesRoomSummary => entry !== null);
    const nextOffset = asOptionalNumber(record.next_offset ?? record.nextOffset) ?? null;
    const unreadProfiles = Array.isArray(record.unread_profiles ?? record.unreadProfiles)
      ? ((record.unread_profiles ?? record.unreadProfiles) as Array<unknown>).filter(
          (entry): entry is string => typeof entry === "string",
        )
      : [];
    return { rooms, nextOffset, unreadProfiles } satisfies HermesListRoomsResult;
  });

  const createRoom: HermesProfilesAndRoomsService["Service"]["createRoom"] = Effect.fn(
    "HermesProfilesAndRoomsService.createRoom",
  )(function* (input) {
    if (input.routing === "lead" && !input.leadMemberId) {
      return yield* new HermesGatewayError({
        code: "protocol",
        detail: "Lead-routed room requires leadMemberId.",
      });
    }
    const uuid = yield* random.uuidV4();
    const roomId = input.roomId?.trim() || `room-${uuid}`;
    const members = input.members.map((member) => ({
      member_id: member,
      profile: member,
      handle: member,
    }));

    const createdRaw = yield* bridge.wsRpc("groups.create", {
      room_id: roomId,
      name: input.name,
      members,
    });
    const createdRecord = asRecord(createdRaw);
    const createdRoom: HermesRoomSummary = normalizeRoomSummary(
      createdRecord?.room ?? createdRaw,
    ) ?? {
      roomId,
      name: input.name,
      members: members.map((m) => ({
        memberId: m.member_id,
        profile: m.profile,
        handle: m.handle,
      })),
    };

    const shouldApplyContext =
      input.routing !== undefined || input.purpose !== undefined || input.notes !== undefined;
    let routingApplied = false;
    let routing = createdRoom.routing;
    let leadMemberId = createdRoom.leadMemberId;

    if (shouldApplyContext) {
      const ctxUuid = yield* random.uuidV4();
      yield* bridge.wsRpc("groups.context", {
        room_id: createdRoom.roomId,
        event_id: `ctx-${ctxUuid}`,
        purpose: input.purpose ?? "",
        notes: input.notes ?? "",
        ...(input.routing !== undefined ? { routing: input.routing } : {}),
        ...(input.routing === "lead" && input.leadMemberId
          ? { lead_member_id: input.leadMemberId }
          : {}),
      });
      routingApplied = true;
      if (input.routing !== undefined) {
        routing = input.routing;
      }
      if (input.routing === "lead" && input.leadMemberId) {
        leadMemberId = input.leadMemberId;
      }
    }

    return {
      room: {
        ...createdRoom,
        ...(routing !== undefined ? { routing } : {}),
        ...(leadMemberId !== undefined ? { leadMemberId } : {}),
      },
      routingApplied,
    } satisfies HermesCreateRoomResult;
  });

  const getRoomLog: HermesProfilesAndRoomsService["Service"]["getRoomLog"] = Effect.fn(
    "HermesProfilesAndRoomsService.getRoomLog",
  )(function* (input) {
    const raw = yield* bridge.wsRpc("groups.log", {
      room_id: input.roomId,
      ...(input.sinceSeq !== undefined ? { since_seq: input.sinceSeq } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.includeDisbanded !== undefined
        ? { include_disbanded: input.includeDisbanded }
        : {}),
    });
    const record = asRecord(raw) ?? {};
    const events = Array.isArray(record.events) ? record.events : [];
    const nextSeqRaw = record.next_seq ?? record.nextSeq;
    const nextSeq = nextSeqRaw === null ? null : asOptionalNumber(nextSeqRaw);
    return {
      roomId: asString(record.room_id ?? record.roomId, input.roomId),
      events,
      ...(nextSeq !== undefined ? { nextSeq } : {}),
    } satisfies HermesRoomLogResult;
  });

  const sendRoomMessage: HermesProfilesAndRoomsService["Service"]["sendRoomMessage"] = Effect.fn(
    "HermesProfilesAndRoomsService.sendRoomMessage",
  )(function* (input) {
    const uuid = yield* random.uuidV4();
    const eventId = input.eventId?.trim() || `msg-${uuid}`;
    const threadId = input.threadId?.trim() || `thread-${uuid}`;
    const raw = yield* bridge.wsRpc("groups.send", {
      room_id: input.roomId,
      event_id: eventId,
      payload: {
        thread_id: threadId,
        text: input.text,
      },
    });
    const record = asRecord(raw) ?? {};
    return {
      accepted: record.accepted !== false,
      driverStarted: record.driver_started === true || record.driverStarted === true,
      clientEventId: asString(record.client_event_id ?? record.clientEventId, eventId),
      event: record.event ?? null,
    } satisfies HermesSendRoomMessageResult;
  });

  const stopRoom: HermesProfilesAndRoomsService["Service"]["stopRoom"] = Effect.fn(
    "HermesProfilesAndRoomsService.stopRoom",
  )(function* (input) {
    const raw = yield* bridge.wsRpc("groups.stop", {
      room_id: input.roomId,
      ...(input.cancelId !== undefined ? { cancel_id: input.cancelId } : {}),
    });
    const record = asRecord(raw) ?? {};
    return {
      cancelled: record.cancelled ?? raw,
    } satisfies HermesStopRoomResult;
  });

  const approveRoomRequest: HermesProfilesAndRoomsService["Service"]["approveRoomRequest"] =
    Effect.fn("HermesProfilesAndRoomsService.approveRoomRequest")(function* (input) {
      const raw = yield* bridge.wsRpc("groups.approve", {
        room_id: input.roomId,
        member_id: input.memberId,
        task_id: input.taskId,
        execution_generation: input.executionGeneration,
        choice: input.choice,
        request_id: input.requestId,
      });
      const record = asRecord(raw) ?? {};
      return {
        approved: record.approved !== false,
        result: record.result ?? raw,
      } satisfies HermesApproveRoomResult;
    });

  return HermesProfilesAndRoomsService.of({
    listProfiles,
    createProfile,
    getDelegationRouting,
    updateDelegationRouting,
    listRooms,
    createRoom,
    getRoomLog,
    sendRoomMessage,
    stopRoom,
    approveRoomRequest,
  });
});

export const layer = Layer.effect(HermesProfilesAndRoomsService, make);

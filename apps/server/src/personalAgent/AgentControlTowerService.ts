import {
  CommandId,
  type ControlTowerAgentSession,
  type ControlTowerInterruptInput,
  type ControlTowerInterruptResult,
  type ControlTowerNeedsYouItem,
  type ControlTowerRespondInput,
  type ControlTowerRespondResult,
  type ControlTowerSnapshot,
  type ControlTowerSnapshotInput,
  type ControlTowerSteerInput,
  type ControlTowerSteerResult,
  type ControlTowerSubagentNode,
  type ControlTowerSubagentTailInput,
  type ControlTowerSubagentTailResult,
  type HermesGatewayEvent,
  type HermesGatewayError,
  MessageId,
  PersonalAgentHubError,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ExternalSessionAdopter from "./ExternalSessionAdopter.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import * as HermesProfilesAndRoomsService from "./HermesProfilesAndRoomsService.ts";

const LIVE_RUN_STATUSES = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const MAX_ALERTED_PROMPTS = 512;

export const ALLOWED_LOCAL_HERMES_SESSION_SOURCES =
  ExternalSessionAdopter.ALLOWED_LOCAL_HERMES_SESSION_SOURCES;

export const isAllowedLocalHermesSessionSource =
  ExternalSessionAdopter.isAllowedLocalHermesSessionSource;

export class AgentControlTowerService extends Context.Service<
  AgentControlTowerService,
  {
    readonly getSnapshot: (
      input?: ControlTowerSnapshotInput,
    ) => Effect.Effect<ControlTowerSnapshot, PersonalAgentHubError>;
    readonly respondNeedsYou: (
      input: ControlTowerRespondInput,
    ) => Effect.Effect<ControlTowerRespondResult, PersonalAgentHubError>;
    readonly getSubagentTail: (
      input: ControlTowerSubagentTailInput,
    ) => Effect.Effect<ControlTowerSubagentTailResult, PersonalAgentHubError>;
    readonly steerAgent: (
      input: ControlTowerSteerInput,
    ) => Effect.Effect<ControlTowerSteerResult, PersonalAgentHubError>;
    readonly interruptAgent: (
      input: ControlTowerInterruptInput,
    ) => Effect.Effect<ControlTowerInterruptResult, PersonalAgentHubError>;
  }
>()("t3/personalAgent/AgentControlTowerService") {}

interface TrackedHermesPrompt {
  readonly kind: "hermes_approval" | "hermes_clarify";
  readonly profileId: string;
  readonly sessionId: string;
  readonly promptId: string;
  readonly executionGeneration: number;
  readonly title: string;
  readonly summary: string;
  readonly choices: ReadonlyArray<string>;
  readonly allowPermanent: boolean;
  readonly multiSelect?: boolean;
  readonly command?: string;
  readonly createdAt: string;
}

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

function asOptionalPositiveInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) return undefined;
  return value;
}

function asStringArray(value: unknown): Array<string> {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function formatEpochIso(raw: unknown, fallbackIso: string): string {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw < 10_000_000_000 ? raw * 1000 : raw;
    const dt = DateTime.make(ms);
    if (Option.isSome(dt)) return DateTime.formatIso(dt.value);
  }
  if (typeof raw === "string") {
    const dt = DateTime.make(raw);
    if (Option.isSome(dt)) return DateTime.formatIso(dt.value);
  }
  return fallbackIso;
}

function secondaryProfileParam(profileId?: string): string | undefined {
  if (!profileId) return undefined;
  const trimmed = profileId.trim();
  // Hermes only aliases "default" to ~/.hermes; "main" is a named profile under profiles/main.
  if (!trimmed || trimmed === "default") return undefined;
  return trimmed;
}

function normalizeDisplayProfile(profileId?: string): string {
  const trimmed = profileId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "default";
}

function sessionMapKey(profileId: string, sessionId: string): string {
  return `${profileId}\0${sessionId}`;
}

function promptMapKey(profileId: string, sessionId: string, promptId: string): string {
  return `${profileId}\0${sessionId}\0${promptId}`;
}

function promptAlertKey(
  profileId: string,
  sessionId: string,
  promptId: string,
  executionGeneration: number,
): string {
  return `${profileId}\0${sessionId}\0${promptId}\0${executionGeneration}`;
}

function rememberBounded(seen: Set<string>, value: string, maxSize: number): boolean {
  if (seen.has(value)) return false;
  seen.add(value);
  if (seen.size > maxSize) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

function mapGatewayError(step: string, error: HermesGatewayError): PersonalAgentHubError {
  const detail = error.detail.toLowerCase();
  const code: PersonalAgentHubError["code"] = detail.includes("not_found")
    ? "not_found"
    : detail.includes("invalid_params")
      ? "invalid_input"
      : "io";
  return new PersonalAgentHubError({
    code,
    detail: `Failed to ${step}: ${error.detail}`,
    cause: error,
  });
}

function summarizeT3RuntimeRequestKind(kind: string): string {
  switch (kind) {
    case "command":
      return "Waiting for command approval";
    case "file-read":
      return "Waiting for file read approval";
    case "file-change":
      return "Waiting for file change approval";
    case "mcp-elicitation":
      return "Waiting for MCP input";
    case "permission":
      return "Waiting for permission approval";
    case "user_input":
      return "Waiting for your answer";
    case "auth_refresh":
      return "Waiting for authentication refresh";
    default:
      return `Waiting for response (${kind})`;
  }
}

function defaultChoicesForT3RuntimeRequestKind(kind: string): Array<string> {
  if (kind === "user_input" || kind === "auth_refresh") return [];
  return ["accept", "decline", "cancel"];
}

function extractHermesPromptEvent(
  event: HermesGatewayEvent,
  sessionProfileBySessionId: ReadonlyMap<string, string>,
): {
  readonly eventType: string;
  readonly sessionId: string;
  readonly profileId: string;
  readonly executionGeneration: number | undefined;
  readonly payload: Record<string, unknown>;
} | null {
  let eventType = event.method;
  let outer = asRecord(event.params);
  if (!outer) return null;
  let payload = outer;

  if (event.method === "event") {
    const innerType = asOptionalString(outer.type);
    if (!innerType) return null;
    eventType = innerType;
    payload = asRecord(outer.payload) ?? outer;
  }

  if (
    eventType !== "approval.request" &&
    eventType !== "clarify.request" &&
    eventType !== "approval.settled" &&
    eventType !== "clarify.settled"
  ) {
    return null;
  }

  const sessionId =
    asOptionalString(payload.session_id ?? payload.sessionId) ??
    asOptionalString(outer.session_id ?? outer.sessionId) ??
    "";
  if (!sessionId) return null;

  const explicitProfile =
    asOptionalString(payload.profile ?? payload.profile_id ?? payload.profileId) ??
    asOptionalString(outer.profile ?? outer.profile_id ?? outer.profileId);
  const profileId = normalizeDisplayProfile(
    explicitProfile ?? sessionProfileBySessionId.get(sessionId),
  );
  const executionGeneration =
    asOptionalPositiveInt(payload.execution_generation ?? payload.executionGeneration) ??
    asOptionalPositiveInt(outer.execution_generation ?? outer.executionGeneration);

  return { eventType, sessionId, profileId, executionGeneration, payload };
}

function trackedPromptToNeedsYouItem(prompt: TrackedHermesPrompt): ControlTowerNeedsYouItem {
  return {
    id: `${prompt.kind}:${prompt.profileId}:${prompt.sessionId}:${prompt.promptId}`,
    kind: prompt.kind,
    urgent: true,
    title: prompt.title,
    summary: prompt.summary,
    profileId: prompt.profileId,
    sessionId: prompt.sessionId,
    threadId: null,
    roomId: null,
    promptId: prompt.promptId,
    executionGeneration: prompt.executionGeneration,
    choices: [...prompt.choices],
    allowPermanent: prompt.allowPermanent,
    ...(prompt.multiSelect !== undefined ? { multiSelect: prompt.multiSelect } : {}),
    ...(prompt.command !== undefined ? { command: prompt.command } : {}),
    createdAt: prompt.createdAt,
  };
}

function compareNeedsYou(left: ControlTowerNeedsYouItem, right: ControlTowerNeedsYouItem): number {
  return (
    Number(right.urgent) - Number(left.urgent) ||
    right.createdAt.localeCompare(left.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

const make = Effect.gen(function* () {
  const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const directPushOpt = yield* Effect.serviceOption(DirectPushService.DirectPushService);
  const secretRequestsOpt = yield* Effect.serviceOption(SecretRequests.SecretRequests);
  const profilesAndRoomsOpt = yield* Effect.serviceOption(
    HermesProfilesAndRoomsService.HermesProfilesAndRoomsService,
  );
  const externalSessionAdopterOpt = yield* Effect.serviceOption(
    ExternalSessionAdopter.ExternalSessionAdopter,
  );

  const livePrompts = new Map<string, TrackedHermesPrompt>();
  const alertedPromptKeys = new Set<string>();
  const sessionProfileBySessionId = new Map<string, string>();
  const hydratedSessionKeys = new Set<string>();

  const sendUrgentPromptAlert = Effect.fn("AgentControlTowerService.sendUrgentPromptAlert")(
    function* (prompt: TrackedHermesPrompt) {
      if (Option.isNone(directPushOpt)) return;
      const key = promptAlertKey(
        prompt.profileId,
        prompt.sessionId,
        prompt.promptId,
        prompt.executionGeneration,
      );
      if (!rememberBounded(alertedPromptKeys, key, MAX_ALERTED_PROMPTS)) return;
      yield* directPushOpt.value
        .sendAlert({
          title:
            prompt.kind === "hermes_clarify"
              ? `Question from ${prompt.profileId}`
              : `Approval needed: ${prompt.profileId}`,
          message: prompt.summary,
          priority: "urgent",
          collapseKey: `hermes-control:${prompt.profileId}:${prompt.sessionId}:${prompt.promptId}`,
        })
        .pipe(Effect.ignore);
    },
  );

  const recordSessionProfile = (sessionId: string, profileId: string) => {
    const previous = sessionProfileBySessionId.get(sessionId);
    sessionProfileBySessionId.set(sessionId, profileId);
    if (previous === profileId || profileId === "default") return;
    // Re-key any live prompt that arrived before session.active_list revealed its profile.
    const defaultPrefix = promptMapKey("default", sessionId, "");
    const toMigrate: Array<readonly [string, TrackedHermesPrompt]> = [];
    for (const [key, entry] of livePrompts.entries()) {
      if (key.startsWith(defaultPrefix)) toMigrate.push([key, entry]);
    }
    for (const [key, entry] of toMigrate) {
      livePrompts.delete(key);
      const nextKey = promptMapKey(profileId, sessionId, entry.promptId);
      if (!livePrompts.has(nextKey)) {
        livePrompts.set(nextKey, { ...entry, profileId });
      }
      const oldAlertKey = promptAlertKey(
        "default",
        sessionId,
        entry.promptId,
        entry.executionGeneration,
      );
      if (alertedPromptKeys.has(oldAlertKey)) {
        rememberBounded(
          alertedPromptKeys,
          promptAlertKey(profileId, sessionId, entry.promptId, entry.executionGeneration),
          MAX_ALERTED_PROMPTS,
        );
      }
    }
  };

  const handleGatewayEvent = Effect.fn("AgentControlTowerService.handleGatewayEvent")(function* (
    event: HermesGatewayEvent,
  ) {
    if (event.method === "gateway.draining") {
      hydratedSessionKeys.clear();
      return;
    }
    const parsed = extractHermesPromptEvent(event, sessionProfileBySessionId);
    if (!parsed) return;

    const { eventType, sessionId, profileId, executionGeneration, payload } = parsed;
    const promptId = asOptionalString(
      payload.prompt_id ?? payload.promptId ?? payload.request_id ?? payload.requestId,
    );
    if (!promptId) return;

    const explicitProfile =
      asOptionalString(payload.profile ?? payload.profile_id ?? payload.profileId) ??
      asOptionalString(asRecord(event.params)?.profile ?? asRecord(event.params)?.profile_id);
    if (explicitProfile !== undefined) {
      recordSessionProfile(sessionId, profileId);
    }

    const key = promptMapKey(profileId, sessionId, promptId);

    if (eventType === "approval.settled" || eventType === "clarify.settled") {
      livePrompts.delete(key);
      return;
    }

    // Never fabricate execution_generation 0: Hermes PendingControls.respond destroys mismatched prompts.
    if (executionGeneration === undefined) return;

    const createdAt = event.receivedAt || DateTime.formatIso(yield* DateTime.now);
    const choices = asStringArray(payload.choices);

    if (eventType === "approval.request") {
      const command = asOptionalString(payload.command);
      const description = asOptionalString(payload.description);
      const tracked: TrackedHermesPrompt = {
        kind: "hermes_approval",
        profileId,
        sessionId,
        promptId,
        executionGeneration,
        title: description ?? command ?? `Approval (${profileId})`,
        summary: description ?? command ?? `Approval required in session ${sessionId}.`,
        choices: choices.length > 0 ? choices : ["once", "deny"],
        allowPermanent: choices.includes("always"),
        ...(command !== undefined ? { command } : {}),
        createdAt,
      };
      livePrompts.set(key, tracked);
      yield* sendUrgentPromptAlert(tracked);
      return;
    }

    const question = asOptionalString(payload.question) ?? "Clarification requested";
    const tracked: TrackedHermesPrompt = {
      kind: "hermes_clarify",
      profileId,
      sessionId,
      promptId,
      executionGeneration,
      title: `Clarify (${profileId})`,
      summary: question,
      choices,
      allowPermanent: false,
      ...(typeof payload.multi_select === "boolean" ? { multiSelect: payload.multi_select } : {}),
      createdAt,
    };
    livePrompts.set(key, tracked);
    yield* sendUrgentPromptAlert(tracked);
  });

  yield* bridge.events.pipe(Stream.runForEach(handleGatewayEvent), Effect.forkScoped);

  const hydrateSessionPrompts = Effect.fn("AgentControlTowerService.hydrateSessionPrompts")(
    function* (profileId: string, sessionId: string, capturedAt: string) {
      const profileParam = secondaryProfileParam(profileId);
      const raw = yield* bridge
        .wsRpc("session.resume", {
          session_id: sessionId,
          omit_messages: true,
          ...(profileParam !== undefined ? { profile: profileParam } : {}),
        })
        .pipe(Effect.option);
      if (Option.isNone(raw)) return null;
      const record = asRecord(raw.value);
      if (!record) return null;

      const topGen = asOptionalPositiveInt(
        record.execution_generation ?? record.executionGeneration,
      );
      const rawPrompts = Array.isArray(record.prompts) ? record.prompts : [];
      const seenKeys = new Set<string>();
      for (const rawPrompt of rawPrompts) {
        const prompt = asRecord(rawPrompt);
        if (!prompt) continue;
        const promptId = asOptionalString(
          prompt.prompt_id ?? prompt.promptId ?? prompt.request_id ?? prompt.requestId,
        );
        const promptGen =
          asOptionalPositiveInt(prompt.execution_generation ?? prompt.executionGeneration) ??
          topGen;
        if (!promptId || promptGen === undefined) continue;

        const key = promptMapKey(profileId, sessionId, promptId);
        seenKeys.add(key);
        const choices = asStringArray(prompt.choices);
        const kind = asString(prompt.kind).toLowerCase();

        if (kind === "clarify") {
          const question = asOptionalString(prompt.question) ?? "Clarification requested";
          const tracked: TrackedHermesPrompt = {
            kind: "hermes_clarify",
            profileId,
            sessionId,
            promptId,
            executionGeneration: promptGen,
            title: `Clarify (${profileId})`,
            summary: question,
            choices,
            allowPermanent: false,
            ...(typeof prompt.multi_select === "boolean"
              ? { multiSelect: prompt.multi_select }
              : {}),
            createdAt: livePrompts.get(key)?.createdAt ?? capturedAt,
          };
          livePrompts.set(key, tracked);
          yield* sendUrgentPromptAlert(tracked);
        } else if (kind === "approval") {
          const command = asOptionalString(prompt.command);
          const description = asOptionalString(prompt.description);
          const tracked: TrackedHermesPrompt = {
            kind: "hermes_approval",
            profileId,
            sessionId,
            promptId,
            executionGeneration: promptGen,
            title: description ?? command ?? `Approval (${profileId})`,
            summary: description ?? command ?? `Approval required in session ${sessionId}.`,
            choices: choices.length > 0 ? choices : ["once", "deny"],
            allowPermanent: choices.includes("always"),
            ...(command !== undefined ? { command } : {}),
            createdAt: livePrompts.get(key)?.createdAt ?? capturedAt,
          };
          livePrompts.set(key, tracked);
          yield* sendUrgentPromptAlert(tracked);
        }
      }

      hydratedSessionKeys.add(sessionMapKey(profileId, sessionId));
      return { executionGeneration: topGen, seenKeys };
    },
  );

  const listServedProfiles = Effect.fn("AgentControlTowerService.listServedProfiles")(function* () {
    if (bridge.getServedProfiles !== undefined) {
      const fromIdentity = yield* bridge.getServedProfiles();
      if (fromIdentity.length > 0) return [...fromIdentity];
    }
    const raw = yield* bridge
      .wsRpc("profiles.list", { include_sessions: false })
      .pipe(Effect.option);
    if (Option.isNone(raw)) return ["default"];
    const record = asRecord(raw.value);
    const entries = Array.isArray(raw.value)
      ? raw.value
      : Array.isArray(record?.profiles)
        ? record.profiles
        : [];
    const seen = new Set<string>();
    const names: Array<string> = [];
    for (const entry of entries) {
      const obj = asRecord(entry);
      if (obj && obj.served === false) continue;
      const name =
        typeof entry === "string"
          ? entry.trim()
          : (asOptionalString(obj?.name ?? obj?.profile_id) ?? "");
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
    return names.length > 0 ? names : ["default"];
  });

  const resolveThreadProjectId = Effect.fn("AgentControlTowerService.resolveThreadProjectId")(
    function* (threadId: ThreadId): Effect.fn.Return<ProjectId, PersonalAgentHubError> {
      const snapshot = yield* threads.getShellSnapshot({ threadIds: [threadId] }).pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentHubError({
              code: "io",
              detail: `Failed to load thread '${threadId}'.`,
              cause,
            }),
        ),
      );
      const match = snapshot.threads.find((thread) => thread.id === threadId);
      if (!match) {
        return yield* new PersonalAgentHubError({
          code: "not_found",
          detail: `Thread '${threadId}' was not found.`,
        });
      }
      return match.projectId;
    },
  );

  const getSnapshot: AgentControlTowerService["Service"]["getSnapshot"] = Effect.fn(
    "AgentControlTowerService.getSnapshot",
  )(function* (input) {
    const [gatewayStatus, shellSnapshot, now] = yield* Effect.all([
      bridge.getStatus(),
      threads
        .getShellSnapshot({ location: "active" })
        .pipe(Effect.orElseSucceed(() => ({ snapshotSequence: 0, threads: [] }))),
      DateTime.now,
    ]);
    const capturedAt = DateTime.formatIso(now);

    const needsYou: Array<ControlTowerNeedsYouItem> = [];
    const sessions: Array<ControlTowerAgentSession> = [];

    for (const shell of shellSnapshot.threads) {
      if (shell.deletedAt !== null || shell.archivedAt !== null) continue;
      const pending = shell.pendingRuntimeRequest;
      const isRunning =
        LIVE_RUN_STATUSES.has(shell.status) ||
        (shell.activityRunStatus !== null && shell.activityRunStatus !== undefined) ||
        (shell.runningSubagentCount ?? 0) > 0;
      let hasPendingSecretRequest = false;
      if (isRunning) {
        const recordsOpt = yield* threads
          .getThreadRecords(shell.id, ["runs", "turnItems"], {
            turnItemTypes: ["secret_request"],
            messageRoles: [],
          })
          .pipe(Effect.option);
        if (Option.isSome(recordsOpt)) {
          const runById = new Map(recordsOpt.value.runs.map((run) => [run.id, run]));
          for (const item of recordsOpt.value.turnItems) {
            if (item.type !== "secret_request" || item.secretStatus !== "pending") continue;
            const run =
              item.runId === null || item.runId === undefined ? undefined : runById.get(item.runId);
            if (!run || ThreadManagement.isTerminalRunStatus(run.status)) continue;
            hasPendingSecretRequest = true;
            needsYou.push({
              id: `t3_secret_request:${shell.id}:${item.id}`,
              kind: "t3_secret_request",
              urgent: true,
              title: item.label || shell.title,
              summary: item.reason,
              profileId: null,
              sessionId: null,
              threadId: shell.id,
              roomId: null,
              promptId: item.id,
              executionGeneration: null,
              choices: ["save", "decline"],
              allowPermanent: false,
              createdAt: DateTime.formatIso(item.updatedAt),
            });
          }
        }
      }
      const needsAttention =
        pending !== null ||
        hasPendingSecretRequest ||
        shell.hasActionableProposedPlan ||
        (shell.pendingGuestMessageCount ?? 0) > 0 ||
        shell.status === "failed";

      if (pending !== null) {
        needsYou.push({
          id: `t3_runtime_request:${shell.id}:${pending.id}`,
          kind: "t3_runtime_request",
          urgent: pending.blocking !== false,
          title: shell.title,
          summary: summarizeT3RuntimeRequestKind(pending.kind),
          profileId: null,
          sessionId: null,
          threadId: shell.id,
          roomId: null,
          promptId: pending.id,
          executionGeneration: null,
          choices: defaultChoicesForT3RuntimeRequestKind(pending.kind),
          allowPermanent: false,
          createdAt: DateTime.formatIso(pending.createdAt),
        });
      }

      if (!isRunning && !needsAttention) continue;

      sessions.push({
        id: `t3:${shell.id}`,
        source: "t3",
        profileId: null,
        sessionId: null,
        threadId: shell.id,
        title: shell.title,
        status: pending !== null ? "waiting_approval" : (shell.activityRunStatus ?? shell.status),
        model: shell.modelSelection.model ?? null,
        provider: shell.providerInstanceId ?? shell.modelSelection.instanceId ?? null,
        needsAttention,
        runningSubagentsCount: shell.runningSubagentCount ?? 0,
        runningProcessesCount: 0,
        updatedAt: DateTime.formatIso(shell.updatedAt),
        subagents: [],
        processes: [],
      });
    }

    let servedProfiles: Array<string> = [];
    if (gatewayStatus !== "connected") {
      hydratedSessionKeys.clear();
    } else {
      servedProfiles = yield* listServedProfiles();

      for (const profileId of servedProfiles) {
        const profileParam = secondaryProfileParam(profileId);
        const activeParams: Record<string, unknown> =
          profileParam !== undefined ? { profile: profileParam } : {};
        const activeRaw = yield* bridge
          .wsRpc("session.active_list", activeParams)
          .pipe(Effect.option);
        if (Option.isNone(activeRaw)) continue;

        const activeRecord = asRecord(activeRaw.value);
        const rawSessions = Array.isArray(activeRecord?.sessions) ? activeRecord.sessions : [];
        const activeSessionKeys = new Set<string>();

        for (const rawSession of rawSessions) {
          const row = asRecord(rawSession);
          if (!row) continue;
          if (!isAllowedLocalHermesSessionSource(row.source)) continue;
          const sessionId = asOptionalString(row.id ?? row.session_key);
          if (!sessionId) continue;

          const currentSessionKey = sessionMapKey(profileId, sessionId);
          activeSessionKeys.add(currentSessionKey);
          recordSessionProfile(sessionId, profileId);

          const scopedParams: Record<string, unknown> = {
            session_id: sessionId,
            ...(profileParam !== undefined ? { profile: profileParam } : {}),
          };

          const [approvalsRaw, subagentsRaw, processesRaw] = yield* Effect.all([
            bridge.wsRpc("approval.pending", scopedParams).pipe(Effect.option),
            bridge.wsRpc("subagent.list", scopedParams).pipe(Effect.option),
            bridge.wsRpc("process.list", scopedParams).pipe(Effect.option),
          ]);

          const rawStatus = asString(row.status, "idle");
          let hasPendingApproval = false;
          let sessionHydrated = false;
          let fallbackGeneration: number | undefined;

          if (Option.isSome(approvalsRaw)) {
            const approvalsRecord = asRecord(approvalsRaw.value);
            const rawApprovals = Array.isArray(approvalsRecord?.approvals)
              ? approvalsRecord.approvals
              : [];
            const activePromptKeys = new Set<string>();

            const alreadyHydrated = hydratedSessionKeys.has(currentSessionKey);
            const needsHydration =
              !alreadyHydrated &&
              rawApprovals.some((rawApproval) => {
                const approval = asRecord(rawApproval);
                if (!approval) return false;
                const promptId = asOptionalString(approval.request_id ?? approval.prompt_id);
                if (!promptId) return false;
                const key = promptMapKey(profileId, sessionId, promptId);
                const cachedGen = livePrompts.get(key)?.executionGeneration;
                const payloadGen = asOptionalPositiveInt(
                  approval.execution_generation ?? approval.executionGeneration,
                );
                return payloadGen === undefined && (cachedGen === undefined || cachedGen < 1);
              });

            if (needsHydration) {
              const hydrated = yield* hydrateSessionPrompts(profileId, sessionId, capturedAt);
              sessionHydrated = true;
              fallbackGeneration = hydrated?.executionGeneration;
            }

            for (const rawApproval of rawApprovals) {
              const approval = asRecord(rawApproval);
              if (!approval) continue;
              const promptId = asOptionalString(approval.request_id ?? approval.prompt_id);
              if (!promptId) continue;
              const key = promptMapKey(profileId, sessionId, promptId);
              const existing = livePrompts.get(key);
              const resolvedGen =
                asOptionalPositiveInt(
                  approval.execution_generation ?? approval.executionGeneration,
                ) ??
                (existing && existing.executionGeneration >= 1
                  ? existing.executionGeneration
                  : undefined) ??
                fallbackGeneration;

              // Never fabricate execution_generation 0; skip approvals whose live generation is unavailable.
              if (resolvedGen === undefined) continue;

              hasPendingApproval = true;
              activePromptKeys.add(key);

              const choices = asStringArray(approval.choices);
              const command = asOptionalString(approval.command);
              const description = asOptionalString(approval.description);
              const tracked: TrackedHermesPrompt =
                existing && existing.executionGeneration === resolvedGen
                  ? existing
                  : {
                      kind: "hermes_approval",
                      profileId,
                      sessionId,
                      promptId,
                      executionGeneration: resolvedGen,
                      title: description ?? command ?? `Approval (${profileId})`,
                      summary:
                        description ?? command ?? `Approval required in session ${sessionId}.`,
                      choices: choices.length > 0 ? choices : ["once", "deny"],
                      allowPermanent:
                        approval.allow_permanent === true || choices.includes("always"),
                      ...(command !== undefined ? { command } : {}),
                      createdAt: existing?.createdAt ?? capturedAt,
                    };
              if (!existing || existing.executionGeneration !== resolvedGen) {
                livePrompts.set(key, tracked);
              }
              yield* sendUrgentPromptAlert(tracked);
            }

            // Prune stale approval entries only for this polled session; keep live clarify prompts.
            for (const [key, entry] of livePrompts) {
              if (
                entry.kind === "hermes_approval" &&
                entry.profileId === profileId &&
                entry.sessionId === sessionId &&
                !activePromptKeys.has(key)
              ) {
                livePrompts.delete(key);
              }
            }
          }

          const hasLiveClarifyBeforeHydration = Array.from(livePrompts.values()).some(
            (entry) =>
              entry.kind === "hermes_clarify" &&
              entry.profileId === profileId &&
              entry.sessionId === sessionId,
          );
          if (
            !sessionHydrated &&
            !hydratedSessionKeys.has(currentSessionKey) &&
            rawStatus === "waiting" &&
            !hasPendingApproval &&
            !hasLiveClarifyBeforeHydration
          ) {
            yield* hydrateSessionPrompts(profileId, sessionId, capturedAt);
          }

          const subagents: Array<ControlTowerSubagentNode> = [];
          let runningSubagentsCount = 0;
          if (Option.isSome(subagentsRaw)) {
            const subRecord = asRecord(subagentsRaw.value);
            const rawSubagents = Array.isArray(subRecord?.subagents) ? subRecord.subagents : [];
            for (const rawSub of rawSubagents) {
              const sub = asRecord(rawSub);
              if (!sub) continue;
              const subagentId = asOptionalString(sub.subagent_id ?? sub.subagentId);
              if (!subagentId) continue;
              const status = asString(sub.status, "running");
              if (LIVE_RUN_STATUSES.has(status)) runningSubagentsCount += 1;
              subagents.push({
                id: `hermes_subagent:${profileId}:${sessionId}:${subagentId}`,
                source: "hermes_subagent",
                parentId: asOptionalString(sub.parent_id) ?? null,
                profileId,
                sessionId,
                subagentId,
                processId: null,
                threadId: null,
                childSessionId: asOptionalString(sub.child_session_id) ?? null,
                title: asOptionalString(sub.goal) ?? subagentId,
                status,
                model: asOptionalString(sub.model) ?? null,
                depth: Math.max(0, Math.trunc(asNumber(sub.depth, 0))),
                toolCount: Math.max(0, Math.trunc(asNumber(sub.tool_count, 0))),
                lastTool: asOptionalString(sub.last_tool) ?? null,
                acceptingSteer: sub.accepting_steer === true,
                needsAttention: status === "waiting" || status === "failed",
                startedAt:
                  sub.started_at !== undefined && sub.started_at !== null
                    ? formatEpochIso(sub.started_at, capturedAt)
                    : null,
                updatedAt: capturedAt,
              });
            }
          }

          const processes: Array<ControlTowerSubagentNode> = [];
          let runningProcessesCount = 0;
          if (Option.isSome(processesRaw)) {
            const procRecord = asRecord(processesRaw.value);
            const rawProcesses = Array.isArray(procRecord?.processes) ? procRecord.processes : [];
            for (const rawProc of rawProcesses) {
              const proc = asRecord(rawProc);
              if (!proc) continue;
              // Hermes process_snapshot reports the process ID in `session_id` (gateway/session_ancillary.py:803).
              const processId = asOptionalString(proc.process_id ?? proc.session_id);
              if (!processId) continue;
              const status = asString(proc.status, "running");
              if (status === "running") runningProcessesCount += 1;
              processes.push({
                id: `hermes_process:${profileId}:${sessionId}:${processId}`,
                source: "hermes_process",
                parentId: null,
                profileId,
                sessionId,
                subagentId: null,
                processId,
                threadId: null,
                childSessionId: null,
                title: asOptionalString(proc.command) ?? processId,
                status,
                model: null,
                depth: 0,
                toolCount: 0,
                lastTool: null,
                acceptingSteer: false,
                needsAttention:
                  status === "exited" && typeof proc.exit_code === "number" && proc.exit_code !== 0,
                startedAt:
                  proc.started_epoch !== undefined && proc.started_epoch !== null
                    ? formatEpochIso(proc.started_epoch, capturedAt)
                    : null,
                updatedAt:
                  proc.exited_at !== undefined && proc.exited_at !== null
                    ? formatEpochIso(proc.exited_at, capturedAt)
                    : capturedAt,
              });
            }
          }

          const hasLiveClarify = Array.from(livePrompts.values()).some(
            (entry) =>
              entry.kind === "hermes_clarify" &&
              entry.profileId === profileId &&
              entry.sessionId === sessionId,
          );
          const needsAttention = hasPendingApproval || hasLiveClarify || rawStatus === "waiting";
          const updatedAt = formatEpochIso(row.last_active ?? row.started_at, capturedAt);

          sessions.push({
            id: `hermes:${profileId}:${sessionId}`,
            source: "hermes",
            profileId,
            sessionId,
            threadId: null,
            title: asOptionalString(row.title) ?? sessionId,
            status: hasPendingApproval ? "waiting_approval" : rawStatus,
            model: asOptionalString(row.model) ?? null,
            provider: "hermes",
            needsAttention,
            runningSubagentsCount,
            runningProcessesCount,
            updatedAt,
            subagents,
            processes,
          });
        }

        const profilePrefix = sessionMapKey(profileId, "");
        for (const key of hydratedSessionKeys) {
          if (key.startsWith(profilePrefix) && !activeSessionKeys.has(key)) {
            hydratedSessionKeys.delete(key);
          }
        }
      }

      const roomsListOpt = yield* bridge
        .wsRpc("groups.list_all", { limit: 50 })
        .pipe(Effect.option);
      if (Option.isSome(roomsListOpt)) {
        const roomsRecord = asRecord(roomsListOpt.value);
        const rawRooms = Array.isArray(roomsListOpt.value)
          ? roomsListOpt.value
          : Array.isArray(roomsRecord?.rooms)
            ? roomsRecord.rooms
            : [];
        const activeRooms = rawRooms
          .map((rawRoom) => {
            const room = asRecord(rawRoom);
            if (!room) return null;
            if (room.disbanded_at !== undefined && room.disbanded_at !== null) return null;
            if (room.disbandedAt !== undefined && room.disbandedAt !== null) return null;
            const roomId = asOptionalString(room.room_id ?? room.roomId);
            if (!roomId) return null;
            const roomName = asOptionalString(room.name) ?? roomId;
            return { roomId, roomName };
          })
          .filter(
            (entry): entry is { readonly roomId: string; readonly roomName: string } =>
              entry !== null,
          );

        const roomStates = yield* Effect.forEach(
          activeRooms,
          (room) =>
            bridge.wsRpc("groups.state", { room_id: room.roomId }).pipe(
              Effect.option,
              Effect.map((stateOpt) => ({ room, stateOpt })),
            ),
          { concurrency: 4 },
        );

        for (const { room, stateOpt } of roomStates) {
          if (Option.isNone(stateOpt)) continue;
          const stateRecord = asRecord(stateOpt.value);
          const driverStatus = asRecord(stateRecord?.driver_status);
          const rawPending = Array.isArray(driverStatus?.pending_actions)
            ? driverStatus.pending_actions
            : [];
          for (const rawAction of rawPending) {
            const action = asRecord(rawAction);
            if (!action || action.kind !== "approval") continue;
            const requestId = asOptionalString(action.request_id ?? action.requestId);
            const memberId = asOptionalString(action.member_id ?? action.memberId);
            const taskId = asOptionalString(action.task_id ?? action.taskId);
            const executionGeneration = asOptionalPositiveInt(
              action.execution_generation ?? action.executionGeneration,
            );
            if (!requestId || !memberId || !taskId || executionGeneration === undefined) continue;
            const approval = asRecord(action.approval);
            const command = asOptionalString(approval?.command);
            const description = asOptionalString(approval?.description);
            needsYou.push({
              id: `hermes_room_approval:${room.roomId}:${requestId}`,
              kind: "hermes_room_approval",
              urgent: true,
              title: description ?? command ?? `Room approval (${room.roomName})`,
              summary: description ?? command ?? `${memberId} needs approval in ${room.roomName}.`,
              profileId: null,
              sessionId: asOptionalString(action.session_id ?? action.sessionId) ?? null,
              threadId: null,
              roomId: room.roomId,
              promptId: requestId,
              executionGeneration,
              memberId,
              taskId,
              choices: ["once", "deny"],
              allowPermanent: false,
              ...(command !== undefined ? { command } : {}),
              createdAt: capturedAt,
            });
          }
        }
      }
    }

    for (const prompt of livePrompts.values()) {
      needsYou.push(trackedPromptToNeedsYouItem(prompt));
    }

    needsYou.sort(compareNeedsYou);
    sessions.sort(
      (left, right) =>
        Number(right.needsAttention) - Number(left.needsAttention) ||
        right.updatedAt.localeCompare(left.updatedAt) ||
        left.id.localeCompare(right.id),
    );

    const externalSessions =
      input?.includeExternal === true && Option.isSome(externalSessionAdopterOpt)
        ? yield* externalSessionAdopterOpt.value
            .listExternalSessions()
            .pipe(Effect.orElseSucceed(() => []))
        : [];

    return {
      needsYou,
      sessions,
      externalSessions,
      gatewayStatus,
      servedProfiles,
      capturedAt,
    };
  });

  const resolveExecutionGenerationForRespond = Effect.fn(
    "AgentControlTowerService.resolveExecutionGenerationForRespond",
  )(function* (profileId: string, sessionId: string, promptId: string, provided: number) {
    if (Number.isInteger(provided) && provided >= 1) return provided;
    const key = promptMapKey(profileId, sessionId, promptId);
    const cached = livePrompts.get(key)?.executionGeneration;
    if (cached !== undefined && cached >= 1) return cached;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const hydrated = yield* hydrateSessionPrompts(profileId, sessionId, nowIso);
    const hydratedPromptGen = livePrompts.get(key)?.executionGeneration;
    if (hydratedPromptGen !== undefined && hydratedPromptGen >= 1) return hydratedPromptGen;
    if (hydrated?.executionGeneration !== undefined && hydrated.executionGeneration >= 1) {
      return hydrated.executionGeneration;
    }
    return yield* new PersonalAgentHubError({
      code: "invalid_input",
      detail: `Missing live execution_generation for prompt '${promptId}' in session '${sessionId}'.`,
    });
  });

  const respondNeedsYou: AgentControlTowerService["Service"]["respondNeedsYou"] = Effect.fn(
    "AgentControlTowerService.respondNeedsYou",
  )(function* (input) {
    if (input.kind === "hermes_approval") {
      const profileId = normalizeDisplayProfile(input.profileId);
      const profileParam = secondaryProfileParam(input.profileId);
      const executionGeneration = yield* resolveExecutionGenerationForRespond(
        profileId,
        input.sessionId,
        input.promptId,
        input.executionGeneration,
      );
      // Hermes enforces exact canonical keys for approval.respond (gateway/session_controls.py:1190).
      const params: Record<string, unknown> = {
        session_id: input.sessionId,
        execution_generation: executionGeneration,
        prompt_id: input.promptId,
        choice: input.choice,
        ...(profileParam !== undefined ? { profile: profileParam } : {}),
      };
      const raw = yield* bridge
        .wsRpc("approval.respond", params)
        .pipe(Effect.mapError((error) => mapGatewayError("respond to Hermes approval", error)));
      const record = asRecord(raw);
      const status = asString(record?.status);
      livePrompts.delete(promptMapKey(profileId, input.sessionId, input.promptId));
      return { resolved: status === "resolved" };
    }

    if (input.kind === "hermes_clarify") {
      const profileId = normalizeDisplayProfile(input.profileId);
      const profileParam = secondaryProfileParam(input.profileId);
      const executionGeneration = yield* resolveExecutionGenerationForRespond(
        profileId,
        input.sessionId,
        input.promptId,
        input.executionGeneration,
      );
      // Hermes enforces exact canonical keys for clarify.respond (gateway/session_controls.py:1196).
      const params: Record<string, unknown> = {
        session_id: input.sessionId,
        execution_generation: executionGeneration,
        prompt_id: input.promptId,
        answer: input.answer,
        ...(profileParam !== undefined ? { profile: profileParam } : {}),
      };
      const raw = yield* bridge
        .wsRpc("clarify.respond", params)
        .pipe(Effect.mapError((error) => mapGatewayError("respond to Hermes clarify", error)));
      const record = asRecord(raw);
      const status = asString(record?.status);
      livePrompts.delete(promptMapKey(profileId, input.sessionId, input.promptId));
      return { resolved: status === "resolved" };
    }

    if (input.kind === "hermes_room_approval") {
      if (Option.isSome(profilesAndRoomsOpt)) {
        const result = yield* profilesAndRoomsOpt.value
          .approveRoomRequest({
            roomId: input.roomId,
            memberId: input.memberId,
            taskId: input.taskId,
            executionGeneration: input.executionGeneration,
            choice: input.choice,
            requestId: input.requestId,
          })
          .pipe(Effect.mapError((error) => mapGatewayError("approve Hermes room request", error)));
        return { resolved: result.approved };
      }
      const raw = yield* bridge
        .wsRpc("groups.approve", {
          room_id: input.roomId,
          member_id: input.memberId,
          task_id: input.taskId,
          execution_generation: input.executionGeneration,
          choice: input.choice,
          request_id: input.requestId,
        })
        .pipe(Effect.mapError((error) => mapGatewayError("approve Hermes room request", error)));
      return { resolved: asRecord(raw)?.approved !== false };
    }

    if (input.kind === "t3_secret_request") {
      if (Option.isNone(secretRequestsOpt)) {
        return yield* new PersonalAgentHubError({
          code: "unsupported",
          detail: "Secret request handling is unavailable on this server.",
        });
      }
      yield* secretRequestsOpt.value
        .answer({
          threadId: input.threadId,
          turnItemId: input.turnItemId,
          answer: input.answer,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersonalAgentHubError({
                code: cause.reason === "not_found" ? "not_found" : "io",
                detail: cause.message,
                cause,
              }),
          ),
        );
      return { resolved: true };
    }

    const commandId = CommandId.make(`ct-respond-${yield* random.uuidV4()}`);
    yield* threads
      .dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId: input.threadId,
        requestId: input.requestId,
        ...(input.decision !== undefined ? { decision: input.decision } : {}),
        ...(input.feedback !== undefined ? { feedback: input.feedback } : {}),
        ...(input.answers !== undefined ? { answers: input.answers } : {}),
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentHubError({
              code: "io",
              detail: `Failed to respond to runtime request '${input.requestId}'.`,
              cause,
            }),
        ),
      );
    return { resolved: true };
  });

  const getSubagentTail: AgentControlTowerService["Service"]["getSubagentTail"] = Effect.fn(
    "AgentControlTowerService.getSubagentTail",
  )(function* (input) {
    const profileParam = secondaryProfileParam(input.profileId);
    const raw = yield* bridge
      .wsRpc("subagent.tail", {
        session_id: input.sessionId,
        subagent_id: input.subagentId,
        ...(profileParam !== undefined ? { profile: profileParam } : {}),
      })
      .pipe(Effect.mapError((error) => mapGatewayError("read Hermes subagent tail", error)));
    const record = asRecord(raw) ?? {};
    return {
      subagentId: asString(record.subagent_id ?? record.subagentId, input.subagentId),
      available: record.available === true,
      text: asString(record.text),
      truncated: record.truncated === true,
    };
  });

  const steerAgent: AgentControlTowerService["Service"]["steerAgent"] = Effect.fn(
    "AgentControlTowerService.steerAgent",
  )(function* (input) {
    if (input.target === "t3_thread") {
      if (Option.isSome(externalSessionAdopterOpt)) {
        const readOnly =
          yield* externalSessionAdopterOpt.value.isThreadReadOnlyWhileExternalRunning(
            input.threadId,
          );
        if (readOnly) {
          return yield* new PersonalAgentHubError({
            code: "conflict",
            detail:
              "External CLI session is still running; thread is read-only until the external run finishes.",
          });
        }
      }
      const projectId = yield* resolveThreadProjectId(input.threadId);
      const uuid = yield* random.uuidV4();
      yield* threads
        .sendToThread({
          projectId,
          commandId: CommandId.make(`ct-steer-${uuid}`),
          threadId: input.threadId,
          messageId: MessageId.make(`ct-steer-msg-${uuid}`),
          text: input.text,
          attachments: [],
          mode: "steer",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersonalAgentHubError({
                code: "io",
                detail: `Failed to steer thread '${input.threadId}'.`,
                cause,
              }),
          ),
        );
      return { accepted: true };
    }

    const profileParam = secondaryProfileParam(input.profileId);
    const raw = yield* bridge
      .wsRpc("subagent.steer", {
        session_id: input.sessionId,
        subagent_id: input.subagentId,
        text: input.text,
        ...(profileParam !== undefined ? { profile: profileParam } : {}),
      })
      .pipe(Effect.mapError((error) => mapGatewayError("steer Hermes subagent", error)));
    const record = asRecord(raw);
    return { accepted: record?.status === "queued" };
  });

  const interruptAgent: AgentControlTowerService["Service"]["interruptAgent"] = Effect.fn(
    "AgentControlTowerService.interruptAgent",
  )(function* (input) {
    if (input.target === "t3_thread") {
      const projectId = yield* resolveThreadProjectId(input.threadId);
      const uuid = yield* random.uuidV4();
      const result = yield* threads
        .interruptThread({
          projectId,
          commandId: CommandId.make(`ct-interrupt-${uuid}`),
          threadId: input.threadId,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersonalAgentHubError({
                code: "io",
                detail: `Failed to interrupt thread '${input.threadId}'.`,
                cause,
              }),
          ),
        );
      return { stopped: result.type === "interrupt_requested" };
    }

    const profileParam = secondaryProfileParam(input.profileId);
    if (input.target === "hermes_subagent") {
      const raw = yield* bridge
        .wsRpc("subagent.interrupt", {
          session_id: input.sessionId,
          subagent_id: input.subagentId,
          ...(profileParam !== undefined ? { profile: profileParam } : {}),
        })
        .pipe(Effect.mapError((error) => mapGatewayError("interrupt Hermes subagent", error)));
      return { stopped: asRecord(raw)?.found === true };
    }

    if (input.processId !== undefined) {
      const raw = yield* bridge
        .wsRpc("process.kill", {
          session_id: input.sessionId,
          process_id: input.processId,
          ...(profileParam !== undefined ? { profile: profileParam } : {}),
        })
        .pipe(Effect.mapError((error) => mapGatewayError("kill Hermes process", error)));
      const record = asRecord(raw);
      const status = asString(record?.status);
      return {
        stopped: status === "killed" || status === "already_exited",
      };
    }

    const raw = yield* bridge
      .wsRpc("process.stop", {
        session_id: input.sessionId,
        ...(profileParam !== undefined ? { profile: profileParam } : {}),
      })
      .pipe(Effect.mapError((error) => mapGatewayError("stop Hermes session processes", error)));
    const record = asRecord(raw);
    return {
      stopped: asNumber(record?.killed, 0) > 0 || asNumber(record?.delegations, 0) > 0,
    };
  });

  return AgentControlTowerService.of({
    getSnapshot,
    respondNeedsYou,
    getSubagentTail,
    steerAgent,
    interruptAgent,
  });
});

export const layer = Layer.effect(AgentControlTowerService, make);

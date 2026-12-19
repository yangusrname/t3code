import * as NodeOS from "node:os";

import {
  type AgentSessionImportSource,
  CommandId,
  type ControlTowerAdoptSessionInput,
  type ControlTowerAdoptSessionResult,
  type ControlTowerExternalLivenessBadge,
  type ControlTowerExternalSessionItem,
  type HermesGatewayError,
  PersonalAgentHubError,
  type PersonalOrcaSession,
  type PersonalTmuxSession,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as AcpRegistrySessions from "../provider/AcpRegistrySessions.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriver from "../vcs/VcsDriver.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import * as HostTasksInspector from "./HostTasksInspector.ts";
import * as PersonalAgentService from "./PersonalAgentService.ts";
import { expandPersonalPath } from "./personalPathPolicy.ts";

export const ALLOWED_LOCAL_HERMES_SESSION_SOURCES = new Set([
  "local",
  "acp",
  "cli",
  "tui",
  "cron",
  "tool",
  "kanban",
  "oneshot",
]);

export function isAllowedLocalHermesSessionSource(source: unknown): boolean {
  if (typeof source !== "string") return false;
  return ALLOWED_LOCAL_HERMES_SESSION_SOURCES.has(source.trim().toLowerCase());
}

const LIVE_RUN_STATUSES = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const HERMES_ACP_INSTANCE_ID = ProviderInstanceId.make("acp-hermes");
const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");
const MAX_GIT_WALK_DEPTH = 64;
const MIN_BADGE_MATCH_LENGTH = 3;

export class ExternalSessionAdopter extends Context.Service<
  ExternalSessionAdopter,
  {
    readonly listExternalSessions: () => Effect.Effect<
      ReadonlyArray<ControlTowerExternalSessionItem>,
      PersonalAgentHubError
    >;
    readonly adoptSession: (
      input: ControlTowerAdoptSessionInput,
    ) => Effect.Effect<ControlTowerAdoptSessionResult, PersonalAgentHubError>;
    readonly isThreadReadOnlyWhileExternalRunning: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/personalAgent/ExternalSessionAdopter") {}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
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

function hermesInstanceIdForProfile(profileId?: string): ProviderInstanceId {
  const trimmed = profileId?.trim() ?? "";
  if (trimmed.length === 0 || trimmed === "default" || trimmed === "main") {
    return HERMES_ACP_INSTANCE_ID;
  }
  return ProviderInstanceId.make(`acp-hermes-${trimmed}`);
}

function isRowRunning(row: Record<string, unknown>, fromActiveList: boolean): boolean {
  if (row.running === true) return true;
  if (row.running === false && !fromActiveList) return false;
  const status = asString(row.status).trim().toLowerCase();
  if (LIVE_RUN_STATUSES.has(status)) return true;
  return false;
}

function matchesToken(haystack: string, needle: string): boolean {
  const h = haystack.trim().toLowerCase();
  const n = needle.trim().toLowerCase();
  if (h.length < MIN_BADGE_MATCH_LENGTH || n.length < MIN_BADGE_MATCH_LENGTH) return false;
  return h === n || h.includes(n) || n.includes(h);
}

function matchLivenessBadges(input: {
  readonly sessionId: string;
  readonly title: string;
  readonly cwd: string | null;
  readonly tmuxSessions: ReadonlyArray<PersonalTmuxSession>;
  readonly orcaSessions: ReadonlyArray<PersonalOrcaSession>;
}): ReadonlyArray<ControlTowerExternalLivenessBadge> {
  const badges: Array<ControlTowerExternalLivenessBadge> = [];
  const cwdBase =
    input.cwd && input.cwd.trim().length > 0
      ? (input.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "")
      : "";
  const candidates = [input.sessionId, input.title, cwdBase].filter(
    (token) => token.trim().length >= MIN_BADGE_MATCH_LENGTH,
  );

  for (const tmux of input.tmuxSessions) {
    if (candidates.some((token) => matchesToken(token, tmux.name))) {
      badges.push({
        kind: "tmux",
        id: tmux.name,
        label: tmux.attached ? `tmux:${tmux.name} (attached)` : `tmux:${tmux.name}`,
        status: tmux.attached ? "attached" : "detached",
      });
    }
  }

  for (const orca of input.orcaSessions) {
    if (
      candidates.some((token) => matchesToken(token, orca.id) || matchesToken(token, orca.title))
    ) {
      badges.push({
        kind: "orca",
        id: orca.id,
        label: orca.title,
        status: orca.status,
      });
    }
  }

  return badges;
}

const make = Effect.gen(function* () {
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  const importer = yield* AgentSessionImporter.AgentSessionImporter;
  const acpSessions = yield* AcpRegistrySessions.AcpRegistrySessions;
  const projects = yield* ProjectService.ProjectService;
  const personalAgent = yield* PersonalAgentService.PersonalAgentService;
  const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const hostTasksOpt = yield* Effect.serviceOption(HostTasksInspector.HostTasksInspector);
  const vcsDriverOpt = yield* Effect.serviceOption(VcsDriver.VcsDriver);
  const threadManagementOpt = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  const settingsServiceOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const homeDirOpt = yield* Effect.serviceOption(HostProcess.HomeDirectory);
  const adoptedSessionsByThreadId = new Map<
    ThreadId,
    {
      readonly source: ControlTowerAdoptSessionInput["source"];
      readonly profileId?: string;
      readonly sessionId: string;
      readonly title?: string;
      readonly cwd?: string;
    }
  >();

  const recordAdoptedSession = (threadId: ThreadId, input: ControlTowerAdoptSessionInput) => {
    adoptedSessionsByThreadId.set(threadId, {
      source: input.source,
      ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
      sessionId: input.sessionId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(typeof input.cwd === "string" ? { cwd: input.cwd } : {}),
    });
  };

  const isScannerSessionCurrentlyRunning = Effect.fn(
    "ExternalSessionAdopter.isScannerSessionCurrentlyRunning",
  )(function* (input: {
    readonly sessionId: string;
    readonly title?: string;
    readonly cwd?: string | null;
  }) {
    if (Option.isNone(hostTasksOpt)) return false;
    const hostTasks = yield* hostTasksOpt.value.getSnapshot().pipe(
      Effect.orElseSucceed(() => ({
        tmuxSessions: [] as ReadonlyArray<PersonalTmuxSession>,
        orcaSessions: [] as ReadonlyArray<PersonalOrcaSession>,
        subagentThreads: [],
        capturedAt: "",
      })),
    );
    return (
      matchLivenessBadges({
        sessionId: input.sessionId,
        title: input.title ?? "",
        cwd: input.cwd ?? null,
        tmuxSessions: hostTasks.tmuxSessions,
        orcaSessions: hostTasks.orcaSessions,
      }).length > 0
    );
  });

  const isThreadReadOnlyWhileExternalRunning: ExternalSessionAdopter["Service"]["isThreadReadOnlyWhileExternalRunning"] =
    Effect.fn("ExternalSessionAdopter.isThreadReadOnlyWhileExternalRunning")(function* (threadId) {
      const entry = adoptedSessionsByThreadId.get(threadId);
      if (!entry) return false;
      const stillRunning =
        entry.source === "hermes"
          ? yield* isHermesSessionCurrentlyRunning(entry.profileId, entry.sessionId)
          : yield* isScannerSessionCurrentlyRunning({
              sessionId: entry.sessionId,
              ...(entry.title !== undefined ? { title: entry.title } : {}),
              cwd: entry.cwd ?? null,
            });
      if (!stillRunning) {
        adoptedSessionsByThreadId.delete(threadId);
        return false;
      }
      return true;
    });

  const loadCompletedSources = Effect.fn("ExternalSessionAdopter.loadCompletedSources")(
    function* () {
      const runtimeRows = yield* runtimes.list().pipe(Effect.orElseSucceed(() => []));
      const completed: Array<AgentSessionImportSource> = [];
      for (const runtime of runtimeRows) {
        const imported = AgentSessionScanner.decodeImportedTranscriptPayload(
          runtime.runtimePayload,
        ).pipe(Option.flatMapNullishOr((payload) => payload.importedTranscripts));
        if (Option.isNone(imported) || imported.value.length === 0) continue;
        if (Option.isSome(threadManagementOpt)) {
          const shell = yield* threadManagementOpt.value
            .getThreadShell(runtime.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (shell === null || shell.deletedAt !== null) continue;
        }
        completed.push(...imported.value);
      }
      return completed;
    },
  );

  const resolvePersonalProjectWithoutHermes = Effect.fn(
    "ExternalSessionAdopter.resolvePersonalProjectWithoutHermes",
  )(function* () {
    const settings = Option.isSome(settingsServiceOpt)
      ? yield* settingsServiceOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
      : null;
    const homeDir = Option.isSome(homeDirOpt) ? homeDirOpt.value : NodeOS.homedir();
    const defaultWorkspacePath = pathApi.join(homeDir, "work");
    const rawCandidate = settings?.personalAgent.workspacePath.trim() ?? "";
    const resolvedPath =
      rawCandidate.length > 0
        ? pathApi.resolve(expandPersonalPath(rawCandidate, homeDir))
        : defaultWorkspacePath;

    const persistProjectIdIfUnset = (projectId: ProjectId) =>
      Option.isSome(settingsServiceOpt) &&
      (settings === null || settings.personalAgent.projectId === null)
        ? settingsServiceOpt.value
            .updateSettings({ personalAgent: { projectId } })
            .pipe(Effect.ignore)
        : Effect.void;

    const savedProjectId = settings?.personalAgent.projectId ?? null;
    if (savedProjectId !== null) {
      const existingById = yield* projects
        .getById(savedProjectId)
        .pipe(Effect.orElseSucceed(Option.none));
      if (Option.isSome(existingById)) {
        return existingById.value.id;
      }
    }

    const existingByRoot = yield* projects
      .getByWorkspaceRoot(resolvedPath)
      .pipe(Effect.orElseSucceed(Option.none));
    if (Option.isSome(existingByRoot)) {
      yield* persistProjectIdIfUnset(existingByRoot.value.id);
      return existingByRoot.value.id;
    }

    const uuid = yield* random.uuidV4();
    const title = settings?.personalAgent.displayName.trim() || "Personal";
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`ct-adopt-personal-${uuid}`),
        projectId: ProjectId.make(`personal-agent-${uuid}`),
        title,
        workspaceRoot: resolvedPath,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentHubError({
              code: "io",
              detail: `Failed to resolve personal workspace project at '${resolvedPath}'.`,
              cause,
            }),
        ),
      );
    yield* persistProjectIdIfUnset(bootstrapped.project.id);
    return bootstrapped.project.id;
  });

  const resolveGitRoot = Effect.fn("ExternalSessionAdopter.resolveGitRoot")(function* (
    rawCwd: string | null | undefined,
  ) {
    const cwd = asOptionalString(rawCwd);
    if (cwd === undefined) return null;
    const resolvedCwd = pathApi.resolve(cwd);
    let current = resolvedCwd;
    for (let depth = 0; depth < MAX_GIT_WALK_DEPTH; depth += 1) {
      const hasGitMarker = yield* fileSystem
        .exists(pathApi.join(current, ".git"))
        .pipe(Effect.orElseSucceed(() => false));
      if (hasGitMarker) return current;
      const parent = pathApi.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    if (Option.isSome(vcsDriverOpt)) {
      const detected = yield* vcsDriverOpt.value
        .detectRepository(resolvedCwd)
        .pipe(Effect.orElseSucceed(() => null));
      if (detected !== null && detected.kind === "git" && detected.rootPath.trim().length > 0) {
        return pathApi.resolve(detected.rootPath);
      }
    }
    return null;
  });

  const listServedProfiles = Effect.fn("ExternalSessionAdopter.listServedProfiles")(function* () {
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

  const isHermesSessionCurrentlyRunning = Effect.fn(
    "ExternalSessionAdopter.isHermesSessionCurrentlyRunning",
  )(function* (profileId: string | undefined, sessionId: string) {
    const status = yield* bridge.getStatus();
    if (status !== "connected") return false;
    const profileParam = secondaryProfileParam(profileId);
    const raw = yield* bridge
      .wsRpc("session.active_list", profileParam !== undefined ? { profile: profileParam } : {})
      .pipe(Effect.option);
    if (Option.isNone(raw)) return false;
    const record = asRecord(raw.value);
    const rows = Array.isArray(record?.sessions) ? record.sessions : [];
    for (const rawRow of rows) {
      const row = asRecord(rawRow);
      if (!row) continue;
      const rowId = asOptionalString(row.session_id ?? row.id ?? row.session_key);
      if (rowId === sessionId && isRowRunning(row, true)) {
        return true;
      }
    }
    return false;
  });

  const listExternalSessions: ExternalSessionAdopter["Service"]["listExternalSessions"] = Effect.fn(
    "ExternalSessionAdopter.listExternalSessions",
  )(function* () {
    const [now, hostTasks, scanResultOpt, gatewayStatus] = yield* Effect.all([
      DateTime.now,
      Option.isSome(hostTasksOpt)
        ? hostTasksOpt.value.getSnapshot().pipe(
            Effect.orElseSucceed(() => ({
              tmuxSessions: [] as ReadonlyArray<PersonalTmuxSession>,
              orcaSessions: [] as ReadonlyArray<PersonalOrcaSession>,
              subagentThreads: [],
              capturedAt: "",
            })),
          )
        : Effect.succeed({
            tmuxSessions: [] as ReadonlyArray<PersonalTmuxSession>,
            orcaSessions: [] as ReadonlyArray<PersonalOrcaSession>,
            subagentThreads: [],
            capturedAt: "",
          }),
      scanner.scan.pipe(Effect.option),
      bridge.getStatus(),
    ]);
    const capturedAt = DateTime.formatIso(now);
    const items: Array<ControlTowerExternalSessionItem> = [];
    const seenIds = new Set<string>();

    if (Option.isSome(scanResultOpt)) {
      const completedSources = yield* loadCompletedSources();
      for (const candidate of scanResultOpt.value.candidates) {
        const recentOutcomes = yield* Stream.runCollect(
          scanner.recentThreads(candidate.path, completedSources),
        ).pipe(Effect.orElseSucceed(() => []));
        for (const outcome of recentOutcomes) {
          if (outcome._tag !== "Importable") continue;
          const thread = outcome.thread;
          const deterministicThreadId = ThreadId.make(
            `import:${thread.providerInstanceId}:${thread.providerSessionId}`,
          );
          if (Option.isSome(threadManagementOpt)) {
            const existingShell = yield* threadManagementOpt.value
              .getThreadShell(deterministicThreadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (existingShell !== null && existingShell.deletedAt === null) continue;
          }
          const itemId = `${thread.source}:${thread.providerInstanceId}:${thread.providerSessionId}`;
          if (seenIds.has(itemId)) continue;
          seenIds.add(itemId);
          const cwd = outcome.worktree?.path ?? candidate.path;
          const gitRoot = yield* resolveGitRoot(cwd);
          const livenessBadges = matchLivenessBadges({
            sessionId: thread.providerSessionId,
            title: thread.title,
            cwd,
            tmuxSessions: hostTasks.tmuxSessions,
            orcaSessions: hostTasks.orcaSessions,
          });
          const running = livenessBadges.length > 0;
          items.push({
            id: itemId,
            source: thread.source,
            profileId: null,
            providerInstanceId: thread.providerInstanceId,
            sessionId: thread.providerSessionId,
            title: thread.title.trim() || thread.providerSessionId,
            cwd,
            gitRoot,
            gitBranch: outcome.worktree?.branch ?? null,
            domain: gitRoot !== null ? "coding" : "personal",
            running,
            readOnlyWhileRunning: running,
            livenessBadges,
            updatedAt: thread.updatedAt,
            adoptedThreadId: null,
          });
        }
      }
    }

    if (gatewayStatus === "connected") {
      const servedProfiles = yield* listServedProfiles();
      for (const profileId of servedProfiles) {
        const displayProfile = normalizeDisplayProfile(profileId);
        const profileParam = secondaryProfileParam(profileId);
        const instanceId = hermesInstanceIdForProfile(displayProfile);
        const [storedRaw, activeRaw] = yield* Effect.all([
          bridge
            .wsRpc("session.list", {
              scope: "stored",
              picker: true,
              ...(profileParam !== undefined ? { profile: profileParam } : {}),
            })
            .pipe(Effect.option),
          bridge
            .wsRpc(
              "session.active_list",
              profileParam !== undefined ? { profile: profileParam } : {},
            )
            .pipe(Effect.option),
        ]);

        const merged = new Map<
          string,
          {
            readonly row: Record<string, unknown>;
            readonly running: boolean;
          }
        >();

        const storedSessions = Option.isSome(storedRaw)
          ? Array.isArray(asRecord(storedRaw.value)?.sessions)
            ? (asRecord(storedRaw.value)?.sessions as ReadonlyArray<unknown>)
            : []
          : [];
        for (const rawRow of storedSessions) {
          const row = asRecord(rawRow);
          if (!row) continue;
          if (!isAllowedLocalHermesSessionSource(row.source)) continue;
          const sessionId = asOptionalString(row.session_id ?? row.id ?? row.resolved_id);
          if (!sessionId) continue;
          merged.set(sessionId, { row, running: isRowRunning(row, false) });
        }

        const activeSessions = Option.isSome(activeRaw)
          ? Array.isArray(asRecord(activeRaw.value)?.sessions)
            ? (asRecord(activeRaw.value)?.sessions as ReadonlyArray<unknown>)
            : []
          : [];
        for (const rawRow of activeSessions) {
          const row = asRecord(rawRow);
          if (!row) continue;
          if (!isAllowedLocalHermesSessionSource(row.source)) continue;
          const sessionId = asOptionalString(row.session_id ?? row.id ?? row.session_key);
          if (!sessionId) continue;
          const existing = merged.get(sessionId);
          const mergedRow: Record<string, unknown> = existing ? { ...existing.row, ...row } : row;
          merged.set(sessionId, {
            row: mergedRow,
            running: (existing?.running ?? false) || isRowRunning(row, true),
          });
        }

        for (const [sessionId, entry] of merged.entries()) {
          const owner = yield* acpSessions
            .findOwner({
              driver: ACP_REGISTRY_DRIVER,
              instanceId,
              sessionId,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (owner !== null) continue;

          const itemId = `hermes:${displayProfile}:${sessionId}`;
          if (seenIds.has(itemId)) continue;
          seenIds.add(itemId);

          const cwd = asOptionalString(entry.row.cwd) ?? null;
          const gitRoot = yield* resolveGitRoot(cwd);
          const gitBranch = asOptionalString(entry.row.git_branch ?? entry.row.gitBranch) ?? null;
          const title =
            asOptionalString(entry.row.title) ?? asOptionalString(entry.row.preview) ?? sessionId;
          const updatedAt = formatEpochIso(
            entry.row.last_active_at ??
              entry.row.last_active ??
              entry.row.updated_at ??
              entry.row.started_at,
            capturedAt,
          );

          items.push({
            id: itemId,
            source: "hermes",
            profileId: displayProfile,
            providerInstanceId: instanceId,
            sessionId,
            title,
            cwd,
            gitRoot,
            gitBranch,
            domain: gitRoot !== null ? "coding" : "personal",
            running: entry.running,
            readOnlyWhileRunning: entry.running,
            livenessBadges: matchLivenessBadges({
              sessionId,
              title,
              cwd,
              tmuxSessions: hostTasks.tmuxSessions,
              orcaSessions: hostTasks.orcaSessions,
            }),
            updatedAt,
            adoptedThreadId: null,
          });
        }
      }
    }

    items.sort(
      (left, right) =>
        Number(right.running) - Number(left.running) ||
        right.updatedAt.localeCompare(left.updatedAt) ||
        left.id.localeCompare(right.id),
    );
    return items;
  });

  const adoptSession: ExternalSessionAdopter["Service"]["adoptSession"] = Effect.fn(
    "ExternalSessionAdopter.adoptSession",
  )(function* (input) {
    let isRunning = input.running === true;
    if (input.source === "hermes" && !isRunning) {
      isRunning = yield* isHermesSessionCurrentlyRunning(input.profileId, input.sessionId);
    } else if (input.source !== "hermes" && !isRunning) {
      isRunning = yield* isScannerSessionCurrentlyRunning({
        sessionId: input.sessionId,
        ...(input.title !== undefined ? { title: input.title } : {}),
        cwd: input.cwd ?? null,
      });
    }

    if (isRunning && input.takeover === true) {
      return yield* new PersonalAgentHubError({
        code: "conflict",
        detail: `Session '${input.sessionId}' is still running. Open it in read-only observation mode until it is idle.`,
      });
    }

    const gitRoot = yield* resolveGitRoot(input.cwd);
    const domain: "personal" | "coding" = gitRoot !== null ? "coding" : "personal";

    let projectId: ProjectId;
    let personalProviderInstanceId: ProviderInstanceId | undefined;

    if (gitRoot !== null) {
      const existing = yield* projects.getByWorkspaceRoot(gitRoot).pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentHubError({
              code: "io",
              detail: `Failed to inspect project for '${gitRoot}'.`,
              cause,
            }),
        ),
      );
      if (Option.isSome(existing)) {
        projectId = existing.value.id;
      } else {
        const uuid = yield* random.uuidV4();
        const title = pathApi.basename(gitRoot) || gitRoot;
        const bootstrapped = yield* projects
          .bootstrap({
            commandId: CommandId.make(`ct-adopt-project-${uuid}`),
            projectId: ProjectId.make(`project-${uuid}`),
            title,
            workspaceRoot: gitRoot,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new PersonalAgentHubError({
                  code: "io",
                  detail: `Failed to register project for '${gitRoot}'.`,
                  cause,
                }),
            ),
          );
        projectId = bootstrapped.project.id;
      }
    } else if (input.source === "hermes") {
      const ensured = yield* personalAgent
        .ensureWorkspaceAndProvider({
          ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
          autoConfigureHermes: true,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersonalAgentHubError({
                code: "io",
                detail: "Failed to resolve personal workspace project.",
                cause,
              }),
          ),
        );
      projectId = ensured.projectId;
      personalProviderInstanceId = ensured.providerInstanceId;
    } else {
      projectId = yield* resolvePersonalProjectWithoutHermes();
    }

    if (input.source === "hermes") {
      const instanceId =
        input.providerInstanceId ??
        personalProviderInstanceId ??
        hermesInstanceIdForProfile(input.profileId);

      const existingOwner = yield* acpSessions
        .findOwner({
          driver: ACP_REGISTRY_DRIVER,
          instanceId,
          sessionId: input.sessionId,
        })
        .pipe(Effect.orElseSucceed(() => null));

      if (existingOwner !== null) {
        recordAdoptedSession(existingOwner, input);
        return {
          threadId: existingOwner,
          projectId,
          domain,
          readOnlyWhileRunning: isRunning,
        };
      }

      const imported = yield* acpSessions
        .importSession({
          projectId,
          instanceId,
          sessionId: input.sessionId,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.updatedAt !== undefined ? { updatedAt: input.updatedAt } : {}),
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersonalAgentHubError({
                code: "io",
                detail: `Failed to import Hermes session '${input.sessionId}'.`,
                cause,
              }),
          ),
        );

      recordAdoptedSession(imported.threadId, input);
      return {
        threadId: imported.threadId,
        projectId,
        domain,
        readOnlyWhileRunning: isRunning,
      };
    }

    const providerInstanceId = input.providerInstanceId ?? ProviderInstanceId.make(input.source);
    const threadId = ThreadId.make(`import:${providerInstanceId}:${input.sessionId}`);

    const normalizedCwd = asOptionalString(input.cwd);
    const sourceWorkspaceRoot = normalizedCwd ?? gitRoot ?? undefined;
    const importResult = yield* importer
      .importRecentAgentThreads({
        projectId,
        ...(gitRoot !== null ? { expectedWorkspaceRoot: gitRoot } : {}),
        ...(sourceWorkspaceRoot !== undefined ? { sourceWorkspaceRoot } : {}),
        onlyProviderSessionId: input.sessionId,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentHubError({
              code: "io",
              detail: `Failed to import external ${input.source} session '${input.sessionId}'.`,
              cause,
            }),
        ),
      );

    if (importResult.importedCount === 0) {
      const existingShell = Option.isSome(threadManagementOpt)
        ? yield* threadManagementOpt.value
            .getThreadShell(threadId)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
      if (existingShell === null) {
        return yield* new PersonalAgentHubError({
          code: "not_found",
          detail: `External ${input.source} session '${input.sessionId}' was not found or could not be imported.`,
        });
      }
      recordAdoptedSession(existingShell.id, input);
      return {
        threadId: existingShell.id,
        projectId: existingShell.projectId,
        domain,
        readOnlyWhileRunning: isRunning,
      };
    }

    recordAdoptedSession(threadId, input);
    return {
      threadId,
      projectId,
      domain,
      readOnlyWhileRunning: isRunning,
    };
  });

  return ExternalSessionAdopter.of({
    listExternalSessions,
    adoptSession,
    isThreadReadOnlyWhileExternalRunning,
  });
});

export const layer = Layer.effect(ExternalSessionAdopter, make);

export type { HermesGatewayError };

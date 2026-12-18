import {
  PersonalAgentHubError,
  type PersonalHostTasksSnapshot,
  type PersonalOrcaSession,
  type PersonalSubagentThreadSummary,
  type PersonalTmuxSession,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { expandPersonalPath } from "./personalPathPolicy.ts";

const LIVE_RUN_STATUSES = new Set(["queued", "preparing", "starting", "running", "waiting"]);

function pickNonEmptyString(...candidates: ReadonlyArray<unknown>): string | null {
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function formatEpochMillis(ms: number): string | null {
  const dt = DateTime.make(ms);
  return Option.isSome(dt) ? DateTime.formatIso(dt.value) : null;
}

function formatTimestampValue(raw: unknown): string | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const ms = raw < 10_000_000_000 ? raw * 1000 : raw;
    return formatEpochMillis(ms);
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const numeric = Number.parseFloat(trimmed);
    if (!Number.isFinite(numeric) || numeric < 0) return null;
    const ms = numeric < 10_000_000_000 ? numeric * 1000 : numeric;
    return formatEpochMillis(ms);
  }
  const dt = DateTime.make(trimmed);
  return Option.isSome(dt) ? DateTime.formatIso(dt.value) : trimmed;
}

export function parseTmuxSessionsOutput(stdout: string): ReadonlyArray<PersonalTmuxSession> {
  const sessions: PersonalTmuxSession[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [rawName, rawWindows, rawAttached, rawCreated] = line.split("\t");
    const name = rawName?.trim() ?? "";
    if (!name) continue;
    const parsedWindows = Number.parseInt((rawWindows ?? "0").trim(), 10);
    const windows = Number.isFinite(parsedWindows) && parsedWindows >= 0 ? parsedWindows : 0;
    const attachedStr = (rawAttached ?? "0").trim().toLowerCase();
    const parsedAttached = Number.parseInt(attachedStr, 10);
    const attached =
      attachedStr === "true" || (Number.isFinite(parsedAttached) && parsedAttached > 0);
    sessions.push({
      name,
      windows,
      attached,
      createdAt: formatTimestampValue(rawCreated),
    });
  }
  return sessions;
}

export function parseOrcaSessionRecord(
  raw: unknown,
  fallbackId: string,
): PersonalOrcaSession | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const id = pickNonEmptyString(record.id, record.session_id, record.sessionId, fallbackId);
  if (id === null) return null;
  const title =
    pickNonEmptyString(record.title, record.name, record.goal, record.summary, id) ?? id;
  const status = pickNonEmptyString(record.status, record.state, "unknown") ?? "unknown";
  const updatedAt = formatTimestampValue(
    record.updatedAt ??
      record.updated_at ??
      record.lastActiveAt ??
      record.last_active_at ??
      record.createdAt ??
      record.created_at,
  );
  return {
    id,
    title,
    status,
    updatedAt,
  };
}

export class HostTasksInspector extends Context.Service<
  HostTasksInspector,
  {
    readonly getSnapshot: () => Effect.Effect<PersonalHostTasksSnapshot, PersonalAgentHubError>;
  }
>()("t3/personalAgent/HostTasksInspector") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;

  const resolveHermesHome = (): string => {
    const raw = env.HERMES_HOME?.trim();
    return raw
      ? pathApi.resolve(expandPersonalPath(raw, homeDir))
      : pathApi.join(homeDir, ".hermes");
  };

  const listTmuxSessions = Effect.fn("HostTasksInspector.listTmuxSessions")(function* () {
    return yield* processRunner
      .run({
        command: "tmux",
        args: [
          "list-sessions",
          "-F",
          "#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_created}",
        ],
        timeout: "2 seconds",
        outputMode: "truncate",
        timeoutBehavior: "timedOutResult",
        env,
      })
      .pipe(
        Effect.map((result) =>
          result.timedOut || result.code !== 0 ? [] : parseTmuxSessionsOutput(result.stdout),
        ),
        Effect.orElseSucceed(() => [] as ReadonlyArray<PersonalTmuxSession>),
      );
  });

  const listOrcaSessions = Effect.fn("HostTasksInspector.listOrcaSessions")(function* () {
    const orcaDir = pathApi.join(resolveHermesHome(), "orca-sessions");
    const entries = yield* fileSystem
      .readDirectory(orcaDir)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    const sessions: PersonalOrcaSession[] = [];
    for (const entryName of entries) {
      if (entryName.startsWith(".") || !entryName.toLowerCase().endsWith(".json")) continue;
      const fullPath = pathApi.join(orcaDir, entryName);
      const raw = yield* fileSystem
        .readFileString(fullPath)
        .pipe(Effect.orElseSucceed(() => null as string | null));
      if (raw === null || !raw.trim()) continue;
      const parsedOpt = yield* decodeUnknownJson(raw).pipe(Effect.option);
      if (Option.isNone(parsedOpt)) continue;
      const fallbackId = entryName.replace(/\.json$/i, "");
      const session = parseOrcaSessionRecord(parsedOpt.value, fallbackId);
      if (session !== null) {
        sessions.push(session);
      }
    }
    sessions.sort((left, right) => {
      const leftTs = left.updatedAt ?? "";
      const rightTs = right.updatedAt ?? "";
      return rightTs.localeCompare(leftTs) || left.id.localeCompare(right.id);
    });
    return sessions;
  });

  const listSubagentThreads = Effect.fn("HostTasksInspector.listSubagentThreads")(function* () {
    const [settings, shellSnapshot] = yield* Effect.all([
      settingsService.getSettings.pipe(Effect.option),
      threads
        .getShellSnapshot({ location: "active" })
        .pipe(Effect.orElseSucceed(() => ({ threads: [] }))),
    ]);
    const personalThreadId =
      settings._tag === "Some" ? settings.value.personalAgent.threadId : null;

    const summaries: PersonalSubagentThreadSummary[] = [];
    for (const shell of shellSnapshot.threads) {
      if (shell.deletedAt !== null || shell.archivedAt !== null) continue;
      if (shell.lineage.sideChat === true) continue;
      if (personalThreadId !== null && shell.id === personalThreadId) continue;

      const isRunning =
        LIVE_RUN_STATUSES.has(shell.status) ||
        (shell.activityRunStatus !== null && shell.activityRunStatus !== undefined) ||
        (shell.runningSubagentCount ?? 0) > 0;
      const needsAttention =
        shell.pendingRuntimeRequest !== null ||
        shell.hasActionableProposedPlan ||
        (shell.pendingGuestMessageCount ?? 0) > 0 ||
        shell.status === "failed";

      if (!isRunning && !needsAttention) continue;

      const status =
        shell.pendingRuntimeRequest !== null
          ? "waiting_approval"
          : (shell.activityRunStatus ?? shell.status);

      summaries.push({
        threadId: shell.id,
        title: shell.title,
        provider: shell.providerInstanceId ?? shell.modelSelection.instanceId ?? null,
        status,
        needsAttention,
        updatedAt: DateTime.formatIso(shell.updatedAt),
      });
    }

    summaries.sort(
      (left, right) =>
        Number(right.needsAttention) - Number(left.needsAttention) ||
        right.updatedAt.localeCompare(left.updatedAt) ||
        left.threadId.localeCompare(right.threadId),
    );
    return summaries;
  });

  const getSnapshot: HostTasksInspector["Service"]["getSnapshot"] = Effect.fn(
    "HostTasksInspector.getSnapshot",
  )(function* () {
    const [tmuxSessions, orcaSessions, subagentThreads, now] = yield* Effect.all([
      listTmuxSessions(),
      listOrcaSessions(),
      listSubagentThreads(),
      DateTime.now,
    ]);
    return {
      tmuxSessions,
      orcaSessions,
      subagentThreads,
      capturedAt: DateTime.formatIso(now),
    };
  });

  return HostTasksInspector.of({ getSnapshot });
});

export const layer = Layer.effect(HostTasksInspector, make);

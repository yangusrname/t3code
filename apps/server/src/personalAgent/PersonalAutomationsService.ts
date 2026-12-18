import {
  CommandId,
  hasEnabledHermesProvider,
  isCompactionCommandMessage,
  isHermesProviderInstance,
  MessageId,
  type PersonalAutomationItem,
  type PersonalAutomationsListResult,
  PersonalAgentHubError,
  type PersonalBriefingItem,
  type PersonalBriefingsListResult,
  type PersonalHermesCronIdInput,
  type PersonalHermesCronRunResult,
  type PersonalHermesCronToggleInput,
  type PersonalHermesCronUpsertInput,
  type ScheduledTask,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { expandPersonalPath } from "./personalPathPolicy.ts";

const MAX_BRIEFING_THREADS = 20;
const MAX_PERSONAL_BRIEFINGS_PER_THREAD = 10;
const MAX_BRIEFING_ITEMS = 30;
const MAX_SUMMARY_CHARS = 220;

const isPersonalAgentHubError = Schema.is(PersonalAgentHubError);
const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function toIoError(detail: string, cause: unknown): PersonalAgentHubError {
  return isPersonalAgentHubError(cause)
    ? cause
    : new PersonalAgentHubError({ code: "io", detail, cause });
}

function summarizeText(raw: string, maxChars = MAX_SUMMARY_CHARS): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

type RawHermesJobRecord = Record<string, unknown>;

interface RawHermesJobsFile {
  readonly jobs: ReadonlyArray<RawHermesJobRecord>;
  readonly root: Record<string, unknown>;
}

function formatHermesSchedule(job: RawHermesJobRecord): string {
  if (typeof job.schedule_display === "string" && job.schedule_display.trim().length > 0) {
    return job.schedule_display.trim();
  }
  const schedule = job.schedule;
  if (typeof schedule === "string") {
    return schedule.trim();
  }
  if (schedule !== null && typeof schedule === "object" && !Array.isArray(schedule)) {
    const record = schedule as Record<string, unknown>;
    if (typeof record.display === "string" && record.display.trim().length > 0) {
      return record.display.trim();
    }
    if (typeof record.expr === "string" && record.expr.trim().length > 0) {
      return record.expr.trim();
    }
    if (record.kind === "interval" && typeof record.minutes === "number") {
      return `every ${record.minutes}m`;
    }
    if (record.kind === "once" && typeof record.run_at === "string") {
      return record.run_at;
    }
  }
  return "";
}

function parseHermesScheduleInput(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const intervalMatch =
    /^(?:every\s+)?(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i.exec(
      trimmed,
    );
  if (intervalMatch?.[1] && intervalMatch[2]) {
    const amount = Number.parseInt(intervalMatch[1], 10);
    const unit = intervalMatch[2].toLowerCase();
    const minutes = unit.startsWith("d")
      ? amount * 24 * 60
      : unit.startsWith("h")
        ? amount * 60
        : amount;
    return {
      kind: "interval",
      minutes: Math.max(1, minutes),
      display: trimmed,
    };
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    return {
      kind: "once",
      run_at: trimmed,
      display: trimmed,
    };
  }
  return {
    kind: "cron",
    expr: trimmed,
    display: trimmed,
  };
}

function formatT3Schedule(task: ScheduledTask): string {
  switch (task.schedule.type) {
    case "interval": {
      const minutes = Math.round(task.schedule.everyMs / 60_000);
      return minutes >= 1
        ? `Every ${minutes}m`
        : `Every ${Math.max(1, Math.round(task.schedule.everyMs / 1000))}s`;
    }
    case "fixed_time": {
      const days = task.schedule.weekdays?.length ? ` (${task.schedule.weekdays.join(",")})` : "";
      return `Daily at ${task.schedule.timeOfDay}${days}`;
    }
    case "once":
      return `Once at ${task.schedule.runAt}`;
    case "webhook":
      return "Webhook";
  }
}

function toHermesAutomationItem(job: RawHermesJobRecord): PersonalAutomationItem | null {
  const id = typeof job.id === "string" ? job.id.trim() : "";
  if (!id) return null;
  const name = typeof job.name === "string" && job.name.trim().length > 0 ? job.name.trim() : id;
  const prompt = typeof job.prompt === "string" ? job.prompt : "";
  const enabled = job.enabled !== false && job.state !== "paused";
  return {
    id,
    source: "hermes",
    name,
    schedule: formatHermesSchedule(job),
    prompt,
    enabled,
    nextRunAt: typeof job.next_run_at === "string" ? job.next_run_at : null,
    lastRunAt: typeof job.last_run_at === "string" ? job.last_run_at : null,
    lastStatus: typeof job.last_status === "string" ? job.last_status : null,
  };
}

function toT3AutomationItem(task: ScheduledTask): PersonalAutomationItem {
  return {
    id: task.id,
    source: "t3",
    name: task.title,
    schedule: formatT3Schedule(task),
    prompt: task.prompt,
    enabled: task.enabled,
    nextRunAt: task.nextRunAt,
    lastRunAt: task.lastRunAt,
    lastStatus: task.lastRunStatus,
  };
}

function countProjectionDeliverables(projection: {
  readonly messages: ReadonlyArray<{
    readonly attachments: ReadonlyArray<{ readonly id: string }>;
  }>;
  readonly turnItems: ReadonlyArray<{
    readonly type: string;
    readonly fileName?: string;
    readonly changes?: ReadonlyArray<{ readonly path: string }> | undefined;
    readonly toolName?: string | null;
    readonly input?: unknown;
  }>;
}): number {
  const seenAttachments = new Set<string>();
  const seenPaths = new Set<string>();
  for (const message of projection.messages) {
    for (const attachment of message.attachments) {
      seenAttachments.add(attachment.id);
    }
  }
  for (const item of projection.turnItems) {
    if (item.type === "file_change") {
      if (item.fileName) seenPaths.add(item.fileName);
      for (const change of item.changes ?? []) {
        if (change.path) seenPaths.add(change.path);
      }
    } else if (
      item.type === "dynamic_tool" &&
      item.input !== null &&
      typeof item.input === "object" &&
      !Array.isArray(item.input)
    ) {
      const toolName = (item.toolName ?? "").toLowerCase();
      if (
        toolName.includes("write") ||
        toolName.includes("save") ||
        toolName.includes("create") ||
        toolName.includes("export") ||
        toolName.includes("edit") ||
        toolName.includes("file")
      ) {
        const record = item.input as Record<string, unknown>;
        for (const key of [
          "path",
          "file_path",
          "filePath",
          "target_path",
          "targetPath",
          "output_path",
          "outputPath",
        ]) {
          const candidate = record[key];
          if (typeof candidate === "string" && candidate.trim().length > 0) {
            seenPaths.add(candidate.trim());
          }
        }
      }
    }
  }
  return seenAttachments.size + seenPaths.size;
}

export class PersonalAutomationsService extends Context.Service<
  PersonalAutomationsService,
  {
    readonly listAutomations: () => Effect.Effect<
      PersonalAutomationsListResult,
      PersonalAgentHubError
    >;
    readonly upsertHermesCron: (
      input: PersonalHermesCronUpsertInput,
    ) => Effect.Effect<PersonalAutomationsListResult, PersonalAgentHubError>;
    readonly toggleHermesCron: (
      input: PersonalHermesCronToggleInput,
    ) => Effect.Effect<PersonalAutomationsListResult, PersonalAgentHubError>;
    readonly runHermesCronNow: (
      input: PersonalHermesCronIdInput,
    ) => Effect.Effect<PersonalHermesCronRunResult, PersonalAgentHubError>;
    readonly deleteHermesCron: (
      input: PersonalHermesCronIdInput,
    ) => Effect.Effect<PersonalAutomationsListResult, PersonalAgentHubError>;
    readonly listBriefings: () => Effect.Effect<PersonalBriefingsListResult, PersonalAgentHubError>;
  }
>()("t3/personalAgent/PersonalAutomationsService") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const random = yield* SecureRandom.SecureRandom;
  const jobsLock = Semaphore.makeUnsafe(1);

  const resolveHermesHome = (): string => {
    const raw = env.HERMES_HOME?.trim();
    return raw
      ? pathApi.resolve(expandPersonalPath(raw, homeDir))
      : pathApi.join(homeDir, ".hermes");
  };

  const resolveJobsFilePath = (): string => pathApi.join(resolveHermesHome(), "cron", "jobs.json");

  const readJobsFileUnlocked = Effect.fn("PersonalAutomationsService.readJobsFileUnlocked")(
    function* (): Effect.fn.Return<RawHermesJobsFile, PersonalAgentHubError> {
      const jobsPath = resolveJobsFilePath();
      const exists = yield* fileSystem.exists(jobsPath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) {
        return { jobs: [], root: {} };
      }
      const raw = yield* fileSystem
        .readFileString(jobsPath)
        .pipe(Effect.mapError((cause) => toIoError(`Failed to read '${jobsPath}'.`, cause)));
      if (!raw.trim()) {
        return { jobs: [], root: {} };
      }
      const parsed = yield* decodeUnknownJson(raw).pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentHubError({
              code: "io",
              detail: `Failed to parse '${jobsPath}' as JSON.`,
              cause,
            }),
        ),
      );
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { jobs: [], root: {} };
      }
      const root = parsed as Record<string, unknown>;
      const rawJobs = Array.isArray(root.jobs) ? root.jobs : [];
      const jobs = rawJobs.filter(
        (entry): entry is RawHermesJobRecord =>
          entry !== null && typeof entry === "object" && !Array.isArray(entry),
      );
      return { jobs, root };
    },
  );

  const writeJobsFileUnlocked = Effect.fn("PersonalAutomationsService.writeJobsFileUnlocked")(
    function* (
      root: Record<string, unknown>,
      jobs: ReadonlyArray<RawHermesJobRecord>,
      nowIso: string,
    ): Effect.fn.Return<void, PersonalAgentHubError> {
      const jobsPath = resolveJobsFilePath();
      yield* fileSystem
        .makeDirectory(pathApi.dirname(jobsPath), { recursive: true })
        .pipe(
          Effect.mapError((cause) => toIoError("Failed to create Hermes cron directory.", cause)),
        );
      const nextPayload = {
        ...root,
        jobs,
        updated_at: nowIso,
      };
      const encoded = yield* encodeUnknownJson(nextPayload).pipe(
        Effect.mapError((cause) => toIoError(`Failed to encode '${jobsPath}'.`, cause)),
      );
      yield* writeFileStringAtomically({
        filePath: jobsPath,
        contents: `${encoded}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathApi),
        Effect.mapError((cause) => toIoError(`Failed to persist '${jobsPath}'.`, cause)),
      );
    },
  );

  const findHermesExecutable = Effect.fnUntraced(function* () {
    const ext = platform === "win32" ? ".exe" : "";
    const delimiter = platform === "win32" ? ";" : ":";
    const pathEntries = (env.PATH ?? "").split(delimiter).filter((entry) => entry.length > 0);
    const candidates = [
      pathApi.join(homeDir, ".local", "bin", `hermes${ext}`),
      pathApi.join("/usr/local/bin", `hermes${ext}`),
      ...pathEntries.map((dir) => pathApi.join(dir, `hermes${ext}`)),
    ];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      const exists = yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
      if (exists) return Option.some(candidate);
    }
    return Option.none<string>();
  });

  const readSettings = settingsService.getSettings.pipe(
    Effect.mapError((cause) => toIoError("Failed to read server settings.", cause)),
  );

  const buildAutomationsList = Effect.fnUntraced(function* (settings: ServerSettings) {
    const [{ jobs }, t3List] = yield* Effect.all([
      jobsLock.withPermits(1)(readJobsFileUnlocked()),
      scheduledTasks
        .list()
        .pipe(Effect.orElseSucceed(() => ({ tasks: [] as ReadonlyArray<ScheduledTask> }))),
    ]);
    const hermesItems = jobs
      .map(toHermesAutomationItem)
      .filter((item): item is PersonalAutomationItem => item !== null);
    const t3Items = t3List.tasks.map(toT3AutomationItem);
    return {
      items: [...hermesItems, ...t3Items],
      defaultBackend: settings.personalAgent.defaultCronBackend,
    } satisfies PersonalAutomationsListResult;
  });

  const listAutomations: PersonalAutomationsService["Service"]["listAutomations"] = Effect.fn(
    "PersonalAutomationsService.listAutomations",
  )(function* () {
    const settings = yield* readSettings;
    return yield* buildAutomationsList(settings);
  });

  const upsertHermesCron: PersonalAutomationsService["Service"]["upsertHermesCron"] = Effect.fn(
    "PersonalAutomationsService.upsertHermesCron",
  )(function* (input) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const generatedId = (yield* random.uuidV4()).replace(/-/g, "").slice(0, 12);

    yield* jobsLock.withPermits(1)(
      Effect.gen(function* () {
        const { jobs, root } = yield* readJobsFileUnlocked();
        const existingIndex =
          input.id !== undefined ? jobs.findIndex((job) => job.id === input.id) : -1;

        if (existingIndex >= 0) {
          const existing = jobs[existingIndex]!;
          const currentEnabled = existing.enabled !== false && existing.state !== "paused";
          const nextEnabled = input.enabled ?? currentEnabled;
          const previousDisplay = formatHermesSchedule(existing);
          const nextSchedule =
            input.schedule === previousDisplay && existing.schedule !== undefined
              ? existing.schedule
              : parseHermesScheduleInput(input.schedule);
          const updated: RawHermesJobRecord = {
            ...existing,
            name: input.name,
            prompt: input.prompt,
            schedule: nextSchedule,
            schedule_display: input.schedule,
            enabled: nextEnabled,
            state: nextEnabled ? "scheduled" : "paused",
            paused_at: nextEnabled ? null : (existing.paused_at ?? nowIso),
          };
          const nextJobs = jobs.map((job, idx) => (idx === existingIndex ? updated : job));
          yield* writeJobsFileUnlocked(root, nextJobs, nowIso);
          return;
        }

        const enabled = input.enabled ?? true;
        const jobId = input.id ?? generatedId;
        const created: RawHermesJobRecord = {
          id: jobId,
          name: input.name,
          prompt: input.prompt,
          schedule: parseHermesScheduleInput(input.schedule),
          schedule_display: input.schedule,
          repeat: { times: null, completed: 0 },
          enabled,
          state: enabled ? "scheduled" : "paused",
          paused_at: enabled ? null : nowIso,
          created_at: nowIso,
          next_run_at: null,
          last_run_at: null,
          last_status: null,
          deliver: "local",
        };
        yield* writeJobsFileUnlocked(root, [...jobs, created], nowIso);
      }),
    );

    const settings = yield* readSettings;
    return yield* buildAutomationsList(settings);
  });

  const toggleHermesCron: PersonalAutomationsService["Service"]["toggleHermesCron"] = Effect.fn(
    "PersonalAutomationsService.toggleHermesCron",
  )(function* (input) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* jobsLock.withPermits(1)(
      Effect.gen(function* () {
        const { jobs, root } = yield* readJobsFileUnlocked();
        const index = jobs.findIndex((job) => job.id === input.id);
        if (index < 0) {
          return yield* new PersonalAgentHubError({
            code: "not_found",
            detail: `Hermes cron job '${input.id}' was not found.`,
          });
        }
        const existing = jobs[index]!;
        const updated: RawHermesJobRecord = {
          ...existing,
          enabled: input.enabled,
          state: input.enabled ? "scheduled" : "paused",
          paused_at: input.enabled ? null : nowIso,
        };
        const nextJobs = jobs.map((job, idx) => (idx === index ? updated : job));
        yield* writeJobsFileUnlocked(root, nextJobs, nowIso);
      }),
    );

    const settings = yield* readSettings;
    return yield* buildAutomationsList(settings);
  });

  const deleteHermesCron: PersonalAutomationsService["Service"]["deleteHermesCron"] = Effect.fn(
    "PersonalAutomationsService.deleteHermesCron",
  )(function* (input) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* jobsLock.withPermits(1)(
      Effect.gen(function* () {
        const { jobs, root } = yield* readJobsFileUnlocked();
        const nextJobs = jobs.filter((job) => job.id !== input.id);
        if (nextJobs.length === jobs.length) {
          return yield* new PersonalAgentHubError({
            code: "not_found",
            detail: `Hermes cron job '${input.id}' was not found.`,
          });
        }
        yield* writeJobsFileUnlocked(root, nextJobs, nowIso);
      }),
    );

    const settings = yield* readSettings;
    return yield* buildAutomationsList(settings);
  });

  const runHermesCronNow: PersonalAutomationsService["Service"]["runHermesCronNow"] = Effect.fn(
    "PersonalAutomationsService.runHermesCronNow",
  )(function* (input) {
    const settings = yield* readSettings;
    const { jobs } = yield* jobsLock.withPermits(1)(readJobsFileUnlocked());
    const job = jobs.find((entry) => entry.id === input.id);
    if (!job) {
      return yield* new PersonalAgentHubError({
        code: "not_found",
        detail: `Hermes cron job '${input.id}' was not found.`,
      });
    }
    const item = toHermesAutomationItem(job);
    const jobName = item?.name ?? input.id;
    const jobPrompt = item?.prompt ?? "";

    const hermesBin = yield* findHermesExecutable();
    if (Option.isSome(hermesBin)) {
      const outcome = yield* processRunner
        .run({
          command: hermesBin.value,
          args: ["cron", "run", input.id],
          timeout: "30 seconds",
          outputMode: "truncate",
          timeoutBehavior: "timedOutResult",
          env: {
            ...env,
            HERMES_HOME: resolveHermesHome(),
          },
        })
        .pipe(
          Effect.map((result) => {
            if (result.timedOut) {
              return {
                id: input.id,
                dispatched: false,
                detail: "Timed out waiting for 'hermes cron run' after 30 seconds.",
              } satisfies PersonalHermesCronRunResult;
            }
            if (result.code === 0) {
              return {
                id: input.id,
                dispatched: true,
                detail: result.stdout.trim() || `Dispatched Hermes cron '${jobName}'.`,
              } satisfies PersonalHermesCronRunResult;
            }
            return {
              id: input.id,
              dispatched: false,
              detail:
                result.stderr.trim() ||
                result.stdout.trim() ||
                `hermes cron run exited with status ${String(result.code ?? "unknown")}.`,
            } satisfies PersonalHermesCronRunResult;
          }),
          Effect.catch((error) =>
            Effect.succeed({
              id: input.id,
              dispatched: false,
              detail: error.message,
            } satisfies PersonalHermesCronRunResult),
          ),
        );
      return outcome;
    }

    const personalThreadId = settings.personalAgent.threadId;
    if (personalThreadId !== null && jobPrompt.trim().length > 0) {
      const snapOpt = yield* threads.getThreadSnapshot(personalThreadId).pipe(Effect.option);
      if (Option.isSome(snapOpt) && snapOpt.value.projection.thread.deletedAt === null) {
        const uuid = yield* random.uuidV4();
        const sendResult = yield* threads
          .sendToThread({
            projectId: snapOpt.value.projection.thread.projectId,
            commandId: CommandId.make(`hermes-cron-run:${uuid}`),
            threadId: personalThreadId,
            messageId: MessageId.make(`hermes-cron-msg:${uuid}`),
            text: `[Cron: ${jobName}]\n\n${jobPrompt}`,
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(
            Effect.as({
              id: input.id,
              dispatched: true,
              detail: `Dispatched '${jobName}' to personal agent thread.`,
            } satisfies PersonalHermesCronRunResult),
            Effect.catch((error) =>
              Effect.succeed({
                id: input.id,
                dispatched: false,
                detail: `Failed to dispatch to personal agent thread: ${error.message}`,
              } satisfies PersonalHermesCronRunResult),
            ),
          );
        return sendResult;
      }
    }

    return {
      id: input.id,
      dispatched: false,
      detail: "Hermes CLI binary was not found and no active personal agent thread is configured.",
    };
  });

  const listBriefings: PersonalAutomationsService["Service"]["listBriefings"] = Effect.fn(
    "PersonalAutomationsService.listBriefings",
  )(function* () {
    const settings = yield* readSettings;
    const savedId = settings.personalAgent.providerInstanceId;
    const isHermes =
      (savedId !== null && isHermesProviderInstance(settings.providerInstances[savedId])) ||
      hasEnabledHermesProvider(settings.providerInstances);
    const personalSource = isHermes ? ("hermes" as const) : ("t3" as const);

    const [t3List, listedThreads] = yield* Effect.all([
      scheduledTasks
        .list()
        .pipe(Effect.orElseSucceed(() => ({ tasks: [] as ReadonlyArray<ScheduledTask> }))),
      threads.listProjectThreads({ includeSubagents: false }).pipe(Effect.orElseSucceed(() => [])),
    ]);

    const taskByThreadId = new Map<ThreadId, ScheduledTask>();
    for (const task of t3List.tasks) {
      if (task.threadId !== null) {
        taskByThreadId.set(task.threadId, task);
      }
    }

    const candidateIds: ThreadId[] = [];
    const seenIds = new Set<string>();
    const addCandidate = (id: ThreadId | null | undefined) => {
      if (!id || seenIds.has(id) || candidateIds.length >= MAX_BRIEFING_THREADS) return;
      seenIds.add(id);
      candidateIds.push(id);
    };

    addCandidate(settings.personalAgent.threadId);
    for (const task of t3List.tasks) {
      addCandidate(task.threadId);
    }
    for (const entry of listedThreads) {
      if (entry.projectId === settings.personalAgent.projectId || taskByThreadId.has(entry.id)) {
        addCandidate(entry.id);
      }
    }

    const items: PersonalBriefingItem[] = [];
    for (const threadId of candidateIds) {
      const snapOpt = yield* threads.getThreadSnapshot(threadId).pipe(Effect.option);
      if (Option.isNone(snapOpt)) continue;
      const projection = snapOpt.value.projection;
      if (projection.thread.deletedAt !== null) continue;

      const isPersonalThread = threadId === settings.personalAgent.threadId;
      const linkedTask = taskByThreadId.get(threadId);
      const isScheduledThread =
        linkedTask !== undefined ||
        projection.messages.some((message) => message.scheduledTaskId !== undefined);
      if (!isPersonalThread && !isScheduledThread) continue;

      const assistantMessages = projection.messages.filter(
        (message) =>
          message.role === "assistant" &&
          !isCompactionCommandMessage(message) &&
          message.text.trim().length > 0,
      );
      if (assistantMessages.length === 0) continue;

      const deliverableCount = countProjectionDeliverables(projection);
      if (isPersonalThread) {
        const recent = assistantMessages.slice(-MAX_PERSONAL_BRIEFINGS_PER_THREAD).toReversed();
        for (const msg of recent) {
          items.push({
            id: `${threadId}:${msg.id}`,
            threadId,
            title: projection.thread.title,
            summary: summarizeText(msg.text),
            createdAt: DateTime.formatIso(msg.createdAt),
            source: personalSource,
            deliverableCount,
          });
        }
      } else {
        const latest = assistantMessages[assistantMessages.length - 1]!;
        items.push({
          id: `${threadId}:${latest.id}`,
          threadId,
          title: linkedTask?.title ?? projection.thread.title,
          summary: summarizeText(latest.text),
          createdAt: DateTime.formatIso(latest.createdAt),
          source: "t3",
          deliverableCount,
        });
      }
    }

    items.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return {
      items: items.slice(0, MAX_BRIEFING_ITEMS),
    } satisfies PersonalBriefingsListResult;
  });

  return PersonalAutomationsService.of({
    listAutomations,
    upsertHermesCron,
    toggleHermesCron,
    runHermesCronNow,
    deleteHermesCron,
    listBriefings,
  });
});

export const layer = Layer.effect(PersonalAutomationsService, make);

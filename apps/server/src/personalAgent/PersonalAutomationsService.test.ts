import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PersonalAutomationsService from "./PersonalAutomationsService.ts";

function buildThreadProjection(input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly creationSource: "server" | "scheduled_task";
  readonly assistantText: string;
  readonly attachmentIds?: ReadonlyArray<string>;
}): OrchestrationV2ThreadProjection {
  const now = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
  return {
    thread: {
      id: input.threadId,
      projectId: input.projectId,
      title: input.title,
      titleRenamed: false,
      modelSelection: {
        instanceId: ProviderInstanceId.make("acp-hermes"),
        model: "default",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      archivedAt: null,
      autoSettleDisabledAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      createdBy: "user",
      creationSource: input.creationSource,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [
      {
        id: MessageId.make(`msg-${input.threadId}`),
        role: "assistant",
        text: input.assistantText,
        attachments: (input.attachmentIds ?? []).map((id) => ({
          id,
          name: `${id}.txt`,
          mimeType: "text/plain",
          sizeBytes: 12,
        })),
        turnId: null,
        streaming: false,
        createdAt: now,
        updatedAt: now,
      },
    ],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
}

function makeAutomationsTestLayer(options: {
  readonly homeDir: string;
  readonly personalThreadId?: ThreadId;
  readonly projections?: ReadonlyMap<ThreadId, OrchestrationV2ThreadProjection>;
  readonly dispatchedPrompts?: Array<string>;
}) {
  const projectId = ProjectId.make("project-1");
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
    personalAgent: {
      ...(options.personalThreadId ? { threadId: options.personalThreadId } : {}),
      projectId,
      defaultCronBackend: "hermes",
    },
  });
  const scheduledTaskId = ScheduledTaskId.make("t3-task-1");
  const scheduledThreadId = ThreadId.make("thread-scheduled-1");
  const scheduledLayer = Layer.succeed(ScheduledTaskService.ScheduledTaskService, {
    list: () =>
      Effect.succeed({
        tasks: [
          {
            id: scheduledTaskId,
            projectId,
            threadId: scheduledThreadId,
            threadMode: "continue",
            title: "Morning T3 Digest",
            prompt: "Summarize repo PRs",
            schedule: { type: "fixed_time", timeOfDay: "09:00" },
            workspaceStrategy: { type: "direct" },
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            enabled: true,
            createdBy: "user",
            creationSource: "server",
            nextRunAt: "2026-12-19T09:00:00.000Z",
            lastRunAt: "2026-12-18T09:00:00.000Z",
            lastRunStatus: "succeeded",
            lastRunError: null,
            runCount: 1,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-18T09:00:00.000Z",
          },
        ],
      } as never),
  } as unknown as ScheduledTaskService.ScheduledTaskService["Service"]);

  const threadsLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
    listProjectThreads: () => Effect.succeed([]),
    getThreadSnapshot: (id: ThreadId) => {
      const projection = options.projections?.get(id);
      return projection
        ? Effect.succeed({ projection, lastEventSequence: 1 } as never)
        : Effect.fail(new Error("Thread not found") as never);
    },
    sendToThread: (input: { readonly text: string }) => {
      options.dispatchedPrompts?.push(input.text);
      return Effect.succeed({ delivery: "started" } as never);
    },
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);

  const processRunnerLayer = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: () =>
      Effect.succeed({
        stdout: "ran",
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
  });

  const deps = Layer.mergeAll(
    settingsLayer,
    scheduledLayer,
    threadsLayer,
    processRunnerLayer,
    Layer.succeed(HostProcess.HomeDirectory, options.homeDir),
    Layer.succeed(HostProcess.Environment, {}),
    Layer.succeed(HostProcess.Platform, "linux" as NodeJS.Platform),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

  return PersonalAutomationsService.layer.pipe(Layer.provideMerge(deps));
}

describe("PersonalAutomationsService", () => {
  it.effect(
    "preserves unknown Hermes cron job fields across upsert, toggle, and delete while aggregating T3 tasks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cron-home-" });
        const cronDir = path.join(homeDir, ".hermes", "cron");
        yield* fs.makeDirectory(cronDir, { recursive: true });
        const jobsPath = path.join(cronDir, "jobs.json");
        yield* fs.writeFileString(
          jobsPath,
          JSON.stringify({
            custom_root_flag: "keep-me",
            jobs: [
              {
                id: "job-alpha",
                name: "Alpha Job",
                prompt: "Check inbox",
                schedule: { kind: "cron", expr: "0 8 * * *", display: "0 8 * * *" },
                schedule_display: "0 8 * * *",
                enabled: true,
                state: "scheduled",
                deliver: "origin",
                origin: { channel: "telegram", chat_id: "12345" },
                custom_field: { preserved: true },
              },
            ],
          }),
        );

        const serviceLayer = makeAutomationsTestLayer({ homeDir });
        yield* Effect.gen(function* () {
          const service = yield* PersonalAutomationsService.PersonalAutomationsService;

          const initial = yield* service.listAutomations();
          expect(initial.defaultBackend).toBe("hermes");
          expect(initial.items).toHaveLength(2);
          expect(initial.items[0]).toMatchObject({
            id: "job-alpha",
            source: "hermes",
            name: "Alpha Job",
            schedule: "0 8 * * *",
            enabled: true,
          });
          expect(initial.items[1]).toMatchObject({
            id: "t3-task-1",
            source: "t3",
            name: "Morning T3 Digest",
            schedule: "Daily at 09:00",
          });

          // Update existing job and check unknown fields remain intact
          yield* service.upsertHermesCron({
            id: "job-alpha",
            name: "Alpha Renamed",
            schedule: "0 8 * * *",
            prompt: "Check inbox and Slack",
          });

          // Create new job
          const afterCreate = yield* service.upsertHermesCron({
            name: "Every Half Hour",
            schedule: "every 30m",
            prompt: "Ping healthcheck",
          });
          const created = afterCreate.items.find((item) => item.name === "Every Half Hour");
          expect(created).toBeDefined();

          // Toggle pause
          const afterPause = yield* service.toggleHermesCron({
            id: "job-alpha",
            enabled: false,
          });
          expect(afterPause.items.find((item) => item.id === "job-alpha")?.enabled).toBe(false);

          // Delete created job
          const afterDelete = yield* service.deleteHermesCron({ id: created!.id });
          expect(afterDelete.items.some((item) => item.id === created!.id)).toBe(false);
        }).pipe(Effect.provide(serviceLayer));

        const persisted = JSON.parse(yield* fs.readFileString(jobsPath)) as {
          custom_root_flag: string;
          jobs: Array<Record<string, unknown>>;
        };
        expect(persisted.custom_root_flag).toBe("keep-me");
        expect(persisted.jobs).toHaveLength(1);
        expect(persisted.jobs[0]).toMatchObject({
          id: "job-alpha",
          name: "Alpha Renamed",
          enabled: false,
          deliver: "origin",
          origin: { channel: "telegram", chat_id: "12345" },
          custom_field: { preserved: true },
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "runs Hermes cron via personal agent thread fallback and aggregates briefings with deliverable count",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-briefings-home-" });
        const cronDir = path.join(homeDir, ".hermes", "cron");
        yield* fs.makeDirectory(cronDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(cronDir, "jobs.json"),
          JSON.stringify({
            jobs: [
              {
                id: "job-fallback",
                name: "Fallback Job",
                prompt: "Run daily summary",
                schedule: { kind: "cron", expr: "0 18 * * *", display: "0 18 * * *" },
                enabled: true,
              },
            ],
          }),
        );

        const projectId = ProjectId.make("project-1");
        const personalThreadId = ThreadId.make("personal-main");
        const scheduledThreadId = ThreadId.make("thread-scheduled-1");
        const projections = new Map<ThreadId, OrchestrationV2ThreadProjection>([
          [
            personalThreadId,
            buildThreadProjection({
              threadId: personalThreadId,
              projectId,
              title: "Hermes",
              creationSource: "server",
              assistantText: "Completed personal briefing with two reports.",
              attachmentIds: ["att-1", "att-2"],
            }),
          ],
          [
            scheduledThreadId,
            buildThreadProjection({
              threadId: scheduledThreadId,
              projectId,
              title: "Scheduled Run",
              creationSource: "scheduled_task",
              assistantText: "All PR checks green.",
            }),
          ],
        ]);
        const dispatchedPrompts: string[] = [];

        const result = yield* Effect.gen(function* () {
          const service = yield* PersonalAutomationsService.PersonalAutomationsService;
          const runResult = yield* service.runHermesCronNow({ id: "job-fallback" });
          const briefings = yield* service.listBriefings();
          return { runResult, briefings };
        }).pipe(
          Effect.provide(
            makeAutomationsTestLayer({
              homeDir,
              personalThreadId,
              projections,
              dispatchedPrompts,
            }),
          ),
        );

        expect(result.runResult.dispatched).toBe(true);
        expect(dispatchedPrompts).toEqual(["[Cron: Fallback Job]\n\nRun daily summary"]);
        expect(result.briefings.items).toHaveLength(2);
        const personalBriefing = result.briefings.items.find(
          (item) => item.threadId === personalThreadId,
        );
        expect(personalBriefing?.deliverableCount).toBe(2);
        const scheduledBriefing = result.briefings.items.find(
          (item) => item.threadId === scheduledThreadId,
        );
        expect(scheduledBriefing?.title).toBe("Morning T3 Digest");
        expect(scheduledBriefing?.source).toBe("t3");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

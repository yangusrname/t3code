import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AcpRegistryOperationError,
  type HermesGatewayEvent,
  HermesGatewayError,
  MessageId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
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
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as AcpRegistrySessions from "../provider/AcpRegistrySessions.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import * as PersonalAgentService from "./PersonalAgentService.ts";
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
  readonly personalProjectId?: ProjectId | null;
  readonly providerInstances?: Parameters<
    typeof ServerSettings.ServerSettingsService.layerTest
  >[0] extends infer S
    ? S extends { readonly providerInstances?: infer P }
      ? P
      : never
    : never;
  readonly projections?: ReadonlyMap<ThreadId, OrchestrationV2ThreadProjection>;
  readonly dispatchedPrompts?: Array<string>;
  readonly gatewayStatus?: "connected" | "offline" | "draining";
  readonly httpJson?: (
    input: HermesGatewayBridge.HermesGatewayHttpJsonInput,
  ) => Effect.Effect<unknown, HermesGatewayError>;
  readonly wsRpc?: (
    method: string,
    params?: Record<string, unknown>,
  ) => Effect.Effect<unknown, HermesGatewayError>;
  readonly ensureWorkspaceAndProvider?: (input?: {
    readonly profileId?: string;
    readonly autoConfigureHermes?: boolean;
  }) => Effect.Effect<{
    readonly projectId: ProjectId;
    readonly providerInstanceId: ProviderInstanceId;
  }>;
  readonly ensure?: (input: {
    readonly profileId?: string;
    readonly autoConfigureHermes?: boolean;
  }) => Effect.Effect<{
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly providerInstanceId: ProviderInstanceId;
    readonly displayName: string;
    readonly created: boolean;
    readonly configuredHermesProvider: boolean;
  }>;
  readonly sessionManagerResult?: Effect.Effect<
    {
      readonly instance: {
        readonly driverKind: ProviderDriverKind;
        readonly snapshot: {
          readonly getSnapshot: Effect.Effect<{
            readonly nativeSessions?: { readonly canLoad?: boolean; readonly canResume?: boolean };
          }>;
        };
      };
    },
    AcpRegistryOperationError
  >;
  readonly existingOwner?: ThreadId | null;
  readonly importSession?: (input: {
    readonly projectId: ProjectId;
    readonly instanceId: ProviderInstanceId;
    readonly sessionId: string;
    readonly title?: string;
  }) => Effect.Effect<{ readonly threadId: ThreadId; readonly imported: boolean }>;
  readonly pushAlerts?: Array<DirectPushService.DirectPushAlertInput>;
}) {
  const projectId = ProjectId.make("project-1");
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
    ...(options.providerInstances !== undefined
      ? { providerInstances: options.providerInstances }
      : {}),
    personalAgent: {
      ...(options.personalThreadId ? { threadId: options.personalThreadId } : {}),
      projectId: options.personalProjectId === undefined ? projectId : options.personalProjectId,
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

  const bridgeLayer = Layer.succeed(HermesGatewayBridge.HermesGatewayBridge, {
    getStatus: () => Effect.succeed(options.gatewayStatus ?? "offline"),
    wsRpc: <Res = unknown>(method: string, params?: Record<string, unknown>) =>
      (options.wsRpc
        ? options.wsRpc(method, params)
        : Effect.fail(
            new HermesGatewayError({ code: "offline", detail: "Hermes gateway is offline." }),
          )
      ).pipe(Effect.map((res) => res as Res)),
    httpJson: <Res = unknown>(input: HermesGatewayBridge.HermesGatewayHttpJsonInput) =>
      (options.httpJson
        ? options.httpJson(input)
        : Effect.fail(
            new HermesGatewayError({ code: "offline", detail: "Hermes gateway is offline." }),
          )
      ).pipe(Effect.map((res) => res as Res)),
    events: Stream.empty as Stream.Stream<HermesGatewayEvent>,
  });

  const acpSessionsLayer = Layer.succeed(AcpRegistrySessions.AcpRegistrySessions, {
    project: (id: ProjectId) => Effect.succeed({ id, workspaceRoot: options.homeDir }),
    sessionManager: () =>
      options.sessionManagerResult ??
      Effect.succeed({
        instance: {
          driverKind: ProviderDriverKind.make("acpRegistry"),
          snapshot: {
            getSnapshot: Effect.succeed({
              nativeSessions: { canLoad: true, canResume: true },
            }),
          },
        },
      }),
    findOwner: () => Effect.succeed(options.existingOwner ?? null),
    importSession: (input: {
      readonly projectId: ProjectId;
      readonly instanceId: ProviderInstanceId;
      readonly sessionId: string;
      readonly title?: string;
    }) =>
      options.importSession
        ? options.importSession(input)
        : Effect.succeed({
            threadId: ThreadId.make(`imported-${input.sessionId}`),
            imported: true,
          }),
  } as unknown as AcpRegistrySessions.AcpRegistrySessions["Service"]);

  const personalAgentLayer = Layer.succeed(PersonalAgentService.PersonalAgentService, {
    ensureWorkspaceAndProvider: (input?: {
      readonly profileId?: string;
      readonly autoConfigureHermes?: boolean;
    }) =>
      options.ensureWorkspaceAndProvider
        ? options.ensureWorkspaceAndProvider(input)
        : Effect.succeed({
            projectId,
            providerInstanceId: ProviderInstanceId.make(
              input?.profileId ? `acp-hermes-${input.profileId}` : "acp-hermes",
            ),
          }),
    ensure: (input: { readonly profileId?: string; readonly autoConfigureHermes?: boolean }) =>
      options.ensure
        ? options.ensure(input)
        : Effect.succeed({
            threadId: ThreadId.make("personal-thread-default"),
            projectId,
            providerInstanceId: ProviderInstanceId.make(
              input.profileId ? `acp-hermes-${input.profileId}` : "acp-hermes",
            ),
            displayName: "Hermes",
            created: false,
            configuredHermesProvider: true,
          }),
  } as unknown as PersonalAgentService.PersonalAgentService["Service"]);

  const pushLayer = Layer.succeed(DirectPushService.DirectPushService, {
    sendAlert: (input: DirectPushService.DirectPushAlertInput) => {
      options.pushAlerts?.push(input);
      return Effect.succeed({ sent: 1, pruned: 0 });
    },
  } as unknown as DirectPushService.DirectPushService["Service"]);

  const deps = Layer.mergeAll(
    settingsLayer,
    scheduledLayer,
    threadsLayer,
    processRunnerLayer,
    bridgeLayer,
    acpSessionsLayer,
    personalAgentLayer,
    pushLayer,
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

  it.effect(
    "uses gateway /api/cron/jobs* and cron.submit when online without mutating jobs.json",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-automations-gw-" });
        const httpCalls: Array<HermesGatewayBridge.HermesGatewayHttpJsonInput> = [];
        const wsCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];

        const result = yield* Effect.gen(function* () {
          const service = yield* PersonalAutomationsService.PersonalAutomationsService;
          const upserted = yield* service.upsertHermesCron({
            name: "Gateway Morning Brief",
            schedule: "0 9 * * *",
            prompt: "Send morning brief",
          });
          const toggled = yield* service.toggleHermesCron({
            id: "gw-job-1",
            enabled: false,
          });
          const runResult = yield* service.runHermesCronNow({ id: "gw-job-1" });
          return { upserted, toggled, runResult };
        }).pipe(
          Effect.provide(
            makeAutomationsTestLayer({
              homeDir,
              gatewayStatus: "connected",
              httpJson: (input) => {
                httpCalls.push(input);
                if (input.method === "GET" && input.path.startsWith("/api/cron/jobs")) {
                  return Effect.succeed([
                    {
                      id: "gw-job-1",
                      name: "Gateway Morning Brief",
                      schedule_display: "0 9 * * *",
                      prompt: "Send morning brief",
                      enabled: true,
                      state: "scheduled",
                      next_run_at: "2026-12-20T09:00:00.000Z",
                    },
                  ]);
                }
                return Effect.succeed({ ok: true, id: "gw-job-1" });
              },
              wsRpc: (method, params) => {
                wsCalls.push({ method, ...(params ? { params } : {}) });
                if (method === "cron.submit") {
                  return Effect.succeed({ session_id: "cron-sess-1", admission_id: "adm-1" });
                }
                return Effect.succeed({});
              },
            }),
          ),
        );

        expect(result.runResult.dispatched).toBe(true);
        const createCall = httpCalls.find(
          (call) => call.method === "POST" && call.path === "/api/cron/jobs?profile=default",
        );
        expect(createCall).toBeDefined();
        expect(createCall?.profileId).toBeUndefined();
        expect(createCall?.body).toEqual({
          name: "Gateway Morning Brief",
          schedule: "0 9 * * *",
          prompt: "Send morning brief",
          paused: false,
          deliver: "local",
        });

        const pauseCall = httpCalls.find(
          (call) =>
            call.method === "POST" && call.path === "/api/cron/jobs/gw-job-1/pause?profile=default",
        );
        expect(pauseCall).toBeDefined();

        expect(wsCalls).toHaveLength(1);
        expect(wsCalls[0]?.method).toBe("cron.submit");
        expect(wsCalls[0]?.params?.job_id).toBe("gw-job-1");
        expect(wsCalls[0]?.params?.extra_prompt).toBeNull();
        expect(typeof wsCalls[0]?.params?.request_id).toBe("string");
        expect(String(wsCalls[0]?.params?.request_id)).not.toContain(":");
        expect(result.upserted.items.find((item) => item.id === "gw-job-1")?.nextRunAt).toBe(
          "2026-12-20T09:00:00.000Z",
        );

        // No offline jobs.json was written when gateway handled the mutation.
        const jobsPath = `${homeDir}/.hermes/cron/jobs.json`;
        expect(yield* fs.exists(jobsPath)).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "seeds unread inbox items silently on cold start, alerts only on newly arriving unread items, marks read, and continues via ensure + preconditions + prompt.submit + importSession",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-automations-inbox-" });
        const wsCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
        const ensureWorkspaceCalls: Array<{
          readonly profileId?: string;
          readonly autoConfigureHermes?: boolean;
        }> = [];
        const ensureThreadCalls: Array<unknown> = [];
        const importedCalls: Array<{
          projectId: ProjectId;
          instanceId: ProviderInstanceId;
          sessionId: string;
        }> = [];
        const pushAlerts: Array<DirectPushService.DirectPushAlertInput> = [];
        let inboxCallCount = 0;

        const result = yield* Effect.gen(function* () {
          const service = yield* PersonalAutomationsService.PersonalAutomationsService;
          const firstList = yield* service.listInbox({ profileId: "researcher" });
          const secondList = yield* service.listInbox({ profileId: "researcher" });
          const thirdList = yield* service.listInbox({ profileId: "researcher" });
          const readRes = yield* service.markInboxRead({
            profileId: "researcher",
            sessionId: "inbox-sess-1",
          });
          const continued = yield* service.continueInboxItem({
            profileId: "researcher",
            sessionId: "inbox-sess-1",
            replyText: "Please dig deeper into item #2.",
          });
          return { firstList, secondList, thirdList, readRes, continued };
        }).pipe(
          Effect.provide(
            makeAutomationsTestLayer({
              homeDir,
              personalProjectId: null,
              gatewayStatus: "connected",
              pushAlerts,
              ensureWorkspaceAndProvider: (input) => {
                ensureWorkspaceCalls.push(input ?? {});
                return Effect.succeed({
                  projectId: ProjectId.make("project-ensured"),
                  providerInstanceId: ProviderInstanceId.make("acp-hermes-researcher"),
                });
              },
              ensure: (input) => {
                ensureThreadCalls.push(input);
                return Effect.succeed({
                  threadId: ThreadId.make("spurious-blank-thread"),
                  projectId: ProjectId.make("project-ensured"),
                  providerInstanceId: ProviderInstanceId.make("acp-hermes-researcher"),
                  displayName: "Hermes (researcher)",
                  created: true,
                  configuredHermesProvider: true,
                });
              },
              importSession: (input) => {
                importedCalls.push(input);
                return Effect.succeed({
                  threadId: ThreadId.make("t3-thread-inbox-1"),
                  imported: true,
                });
              },
              wsRpc: (method, params) => {
                wsCalls.push({ method, ...(params ? { params } : {}) });
                if (method === "inbox.list") {
                  inboxCallCount += 1;
                  const baseItems = [
                    {
                      session_id: "inbox-sess-1",
                      job_id: "job-digest",
                      job_name: "Daily Digest",
                      delivered_at: 1_766_000_000,
                      preview: "3 important updates ready",
                      unread: true,
                      running: false,
                    },
                  ];
                  if (inboxCallCount >= 3) {
                    baseItems.unshift({
                      session_id: "inbox-sess-2",
                      job_id: "job-breaking",
                      job_name: "Breaking Alert",
                      delivered_at: 1_766_000_100,
                      preview: "New unread briefing arrived",
                      unread: true,
                      running: false,
                    });
                  }
                  return Effect.succeed({
                    items: baseItems,
                    unread_count: baseItems.length,
                  });
                }
                if (method === "inbox.read") {
                  return Effect.succeed({ session_id: "inbox-sess-1", unread: false });
                }
                if (method === "session.resume") {
                  return Effect.succeed({ session_id: "inbox-sess-1" });
                }
                if (method === "prompt.submit") {
                  return Effect.succeed({ admission_id: "adm-inbox-1" });
                }
                return Effect.succeed({});
              },
            }),
          ),
        );

        expect(result.firstList.unreadCount).toBe(1);
        expect(result.firstList.items[0]).toEqual({
          sessionId: "inbox-sess-1",
          jobId: "job-digest",
          jobName: "Daily Digest",
          deliveredAt: 1_766_000_000,
          preview: "3 important updates ready",
          unread: true,
          running: false,
        });
        expect(result.secondList.unreadCount).toBe(1);
        expect(result.thirdList.unreadCount).toBe(2);
        // Cold start seeded inbox-sess-1 silently; only newly arriving inbox-sess-2 alerted.
        expect(pushAlerts).toHaveLength(1);
        expect(pushAlerts[0]?.title).toBe("Breaking Alert");

        expect(ensureWorkspaceCalls).toEqual([
          { autoConfigureHermes: true, profileId: "researcher" },
        ]);
        expect(ensureThreadCalls).toEqual([]);
        expect(result.readRes).toEqual({ sessionId: "inbox-sess-1", unread: false });
        expect(result.continued).toEqual({ threadId: ThreadId.make("t3-thread-inbox-1") });
        expect(importedCalls).toHaveLength(1);
        expect(importedCalls[0]?.projectId).toBe(ProjectId.make("project-ensured"));
        expect(importedCalls[0]?.instanceId).toBe(ProviderInstanceId.make("acp-hermes-researcher"));
        expect(importedCalls[0]?.sessionId).toBe("inbox-sess-1");

        const resumeIdx = wsCalls.findIndex((c) => c.method === "session.resume");
        const submitIdx = wsCalls.findIndex((c) => c.method === "prompt.submit");
        expect(resumeIdx).toBeGreaterThanOrEqual(0);
        expect(submitIdx).toBeGreaterThan(resumeIdx);
        expect(wsCalls[submitIdx]?.params?.session_id).toBe("inbox-sess-1");
        expect(wsCalls[submitIdx]?.params?.text).toBe("Please dig deeper into item #2.");
        expect(wsCalls[submitIdx]?.params?.profile).toBe("researcher");
        expect(typeof wsCalls[submitIdx]?.params?.submission_id).toBe("string");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "continueInboxItem validates ACP sessionManager preconditions before calling session.resume or prompt.submit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-automations-precond-" });
        const wsCalls: Array<string> = [];

        const err = yield* Effect.gen(function* () {
          const service = yield* PersonalAutomationsService.PersonalAutomationsService;
          return yield* service
            .continueInboxItem({
              sessionId: "inbox-sess-guard",
              replyText: "Should never be submitted",
            })
            .pipe(Effect.flip);
        }).pipe(
          Effect.provide(
            makeAutomationsTestLayer({
              homeDir,
              gatewayStatus: "connected",
              providerInstances: {
                [ProviderInstanceId.make("acp-hermes")]: {
                  driver: ProviderDriverKind.make("acpRegistry"),
                  displayName: "Hermes",
                  enabled: true,
                  config: { commandPath: "/usr/local/bin/hermes" },
                },
              },
              sessionManagerResult: Effect.fail(
                new AcpRegistryOperationError({
                  reason: "instance_not_found",
                  message: "Provider instance acp-hermes was not found.",
                }),
              ),
              wsRpc: (method) => {
                wsCalls.push(method);
                return Effect.succeed({});
              },
            }),
          ),
        );

        expect(err.code).toBe("io");
        expect(err.detail).toContain("acp-hermes");
        expect(wsCalls).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "secondary-profile continueInboxItem with null projectId persists projectId and creates zero blank threads",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-automations-real-pa-" });
        const fakeBinDir = path.join(homeDir, ".local", "bin");
        yield* fs.makeDirectory(fakeBinDir, { recursive: true });
        yield* fs.writeFileString(path.join(fakeBinDir, "hermes"), "#!/bin/sh\nexit 0\n");

        const dispatchedThreadCommands: Array<unknown> = [];
        const createdProjectId = ProjectId.make("project-work-created");
        const importedThreadId = ThreadId.make("t3-imported-only-1");
        const importedCalls: Array<{
          readonly projectId: ProjectId;
          readonly instanceId: ProviderInstanceId;
          readonly sessionId: string;
        }> = [];

        const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
          personalAgent: {
            projectId: null,
            threadId: null,
            providerInstanceId: null,
            defaultCronBackend: "hermes",
          },
        });
        const projectsLayer = Layer.succeed(ProjectService.ProjectService, {
          getById: (id: ProjectId) =>
            id === createdProjectId
              ? Effect.succeedSome({ id, workspaceRoot: path.join(homeDir, "work") } as never)
              : Effect.succeedNone,
          getByWorkspaceRoot: () => Effect.succeedNone,
          list: () => Effect.succeed([]),
          create: () => Effect.succeed({ id: createdProjectId } as never),
        } as unknown as ProjectService.ProjectService["Service"]);
        const threadsLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
          dispatch: (command: unknown) => {
            dispatchedThreadCommands.push(command);
            return Effect.succeed({} as never);
          },
          listProjectThreads: () => Effect.succeed([]),
          getThreadSnapshot: () => Effect.fail(new Error("no thread") as never),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]);
        const scheduledLayer = Layer.succeed(ScheduledTaskService.ScheduledTaskService, {
          list: () => Effect.succeed({ tasks: [] } as never),
        } as unknown as ScheduledTaskService.ScheduledTaskService["Service"]);
        const processRunnerLayer = Layer.succeed(ProcessRunner.ProcessRunner, {
          run: () =>
            Effect.succeed({
              stdout: "",
              stderr: "",
              code: ChildProcessSpawner.ExitCode(0),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            }),
        });
        const bridgeLayer = Layer.succeed(HermesGatewayBridge.HermesGatewayBridge, {
          getStatus: () => Effect.succeed("connected"),
          wsRpc: <Res = unknown>(method: string) =>
            Effect.succeed(
              (method === "session.resume"
                ? { session_id: "inbox-sec-1" }
                : { admission_id: "adm-sec-1" }) as Res,
            ),
          httpJson: <Res = unknown>() =>
            Effect.fail(
              new HermesGatewayError({ code: "offline", detail: "unused" }),
            ) as Effect.Effect<Res, HermesGatewayError>,
          events: Stream.empty as Stream.Stream<HermesGatewayEvent>,
        });
        const acpSessionsLayer = Layer.succeed(AcpRegistrySessions.AcpRegistrySessions, {
          project: (id: ProjectId) =>
            Effect.succeed({ id, workspaceRoot: path.join(homeDir, "work") }),
          sessionManager: () =>
            Effect.succeed({
              instance: {
                driverKind: ProviderDriverKind.make("acpRegistry"),
                snapshot: {
                  getSnapshot: Effect.succeed({
                    nativeSessions: { canLoad: true, canResume: true },
                  }),
                },
              },
            }),
          findOwner: () => Effect.succeed(null),
          importSession: (input: {
            readonly projectId: ProjectId;
            readonly instanceId: ProviderInstanceId;
            readonly sessionId: string;
          }) => {
            importedCalls.push(input);
            return Effect.succeed({ threadId: importedThreadId, imported: true });
          },
        } as unknown as AcpRegistrySessions.AcpRegistrySessions["Service"]);
        const pushLayer = Layer.succeed(DirectPushService.DirectPushService, {
          sendAlert: () => Effect.succeed({ sent: 0, pruned: 0 }),
        } as unknown as DirectPushService.DirectPushService["Service"]);

        const baseDeps = Layer.mergeAll(
          settingsLayer,
          projectsLayer,
          threadsLayer,
          scheduledLayer,
          processRunnerLayer,
          bridgeLayer,
          acpSessionsLayer,
          pushLayer,
          Layer.succeed(HostProcess.HomeDirectory, homeDir),
          Layer.succeed(HostProcess.Environment, {}),
          Layer.succeed(HostProcess.Platform, "linux" as NodeJS.Platform),
        ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

        const testLayer = PersonalAutomationsService.layer.pipe(
          Layer.provideMerge(PersonalAgentService.layer.pipe(Layer.provideMerge(baseDeps))),
        );

        const outcome = yield* Effect.gen(function* () {
          const automations = yield* PersonalAutomationsService.PersonalAutomationsService;
          const settingsService = yield* ServerSettings.ServerSettingsService;
          const continued = yield* automations.continueInboxItem({
            profileId: "researcher",
            sessionId: "inbox-sec-1",
            replyText: "Follow up on research brief",
          });
          const savedSettings = yield* settingsService.getSettings;
          return { continued, savedSettings };
        }).pipe(Effect.provide(testLayer));

        expect(outcome.continued).toEqual({ threadId: importedThreadId });
        expect(dispatchedThreadCommands).toEqual([]);
        expect(outcome.savedSettings.personalAgent.projectId).toBe(createdProjectId);
        expect(outcome.savedSettings.personalAgent.threadId).toBeNull();
        expect(
          outcome.savedSettings.providerInstances[ProviderInstanceId.make("acp-hermes-researcher")],
        ).toBeDefined();
        expect(importedCalls).toEqual([
          {
            projectId: createdProjectId,
            instanceId: ProviderInstanceId.make("acp-hermes-researcher"),
            sessionId: "inbox-sec-1",
            title: "Inbox Follow-up",
          },
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

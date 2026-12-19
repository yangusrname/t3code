import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type HermesGatewayEvent,
  HermesGatewayError,
  MessageId,
  NodeId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PhoneDeviceBridgeService from "../phoneDevice/PhoneDeviceBridgeService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import * as PersonalAgentHubService from "./PersonalAgentHubService.ts";

function buildFakeProjection(input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly messages: OrchestrationV2ThreadProjection["messages"];
  readonly turnItems: OrchestrationV2ThreadProjection["turnItems"];
}): OrchestrationV2ThreadProjection {
  const now = DateTime.makeUnsafe("2026-12-18T10:00:00.000Z");
  return {
    thread: {
      id: input.threadId,
      projectId: input.projectId,
      title: "Hermes Assistant",
      titleRenamed: false,
      modelSelection: {
        instanceId: ProviderInstanceId.make("acp-hermes"),
        model: "default",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: input.workspaceRoot,
      latestTurn: null,
      archivedAt: null,
      autoSettleDisabledAt: now,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      createdBy: "user",
      creationSource: "server",
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [
      {
        id: NodeId.make("sub-1"),
        threadId: input.threadId,
        runId: RunId.make("run-1"),
        parentNodeId: NodeId.make("node-1"),
        origin: "provider_native",
        createdBy: "agent",
        driver: ProviderDriverKind.make("acpRegistry"),
        providerInstanceId: ProviderInstanceId.make("acp-hermes"),
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Research",
        title: "Researcher",
        model: null,
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        promptOmitted: false,
        resultOmitted: false,
      },
      {
        id: NodeId.make("sub-2"),
        threadId: input.threadId,
        runId: RunId.make("run-1"),
        parentNodeId: NodeId.make("node-1"),
        origin: "provider_native",
        createdBy: "agent",
        driver: ProviderDriverKind.make("acpRegistry"),
        providerInstanceId: ProviderInstanceId.make("acp-hermes"),
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Done",
        title: "Done",
        model: null,
        status: "completed",
        result: "ok",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        promptOmitted: false,
        resultOmitted: false,
      },
    ],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [
      {
        id: RuntimeRequestId.make("req-1"),
        nodeId: NodeId.make("node-1"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command_execution_approval",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: null,
        payload: {},
      },
    ],
    messages: input.messages,
    plans: [],
    turnItems: input.turnItems,
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
}

function makeServiceLayer(options: {
  readonly baseDir: string;
  readonly homeDir: string;
  readonly initialSettings?: Parameters<typeof ServerSettings.ServerSettingsService.layerTest>[0];
  readonly projection?: OrchestrationV2ThreadProjection;
  readonly projectWorkspace?: string;
  readonly gatewayStatus?: "connected" | "offline" | "draining";
  readonly wsRpc?: (
    method: string,
    params?: Record<string, unknown>,
  ) => Effect.Effect<unknown, HermesGatewayError>;
}) {
  const threadId = options.projection?.thread.id ?? ThreadId.make("personal-1");
  const projectId = options.projection?.thread.projectId ?? ProjectId.make("project-1");

  const configLayer = ServerConfig.ServerConfig.layerTest(options.baseDir, {
    prefix: "t3-personal-hub-test-",
  });
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest(options.initialSettings);
  const threadsLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
    getThreadSnapshot: (id: ThreadId) =>
      options.projection && id === threadId
        ? Effect.succeed({
            projection: options.projection,
            lastEventSequence: 1,
          } as never)
        : Effect.fail(new Error("Thread not found") as never),
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);
  const projectsLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) =>
      id === projectId && options.projectWorkspace
        ? Effect.succeedSome({
            id: projectId,
            workspaceRoot: options.projectWorkspace,
          } as never)
        : Effect.succeedNone,
  } as unknown as ProjectService.ProjectService["Service"]);
  const pushLayer = Layer.succeed(DirectPushService.DirectPushService, {
    getStatus: () =>
      Effect.succeed({
        configured: true,
        projectId: "proj-fcm",
        deviceCount: 1,
        onlineMobileCount: 0,
        quietWhileActive: true,
        desktopActiveRecently: false,
        devices: [],
        feishu: {
          configured: false,
          appId: null,
          hasAppSecret: false,
          receiveIdType: "open_id",
          receiveId: null,
          baseUrl: "https://open.feishu.cn",
          externalBaseUrl: null,
          deliveryMode: "offline_only",
        },
      }),
  } as unknown as DirectPushService.DirectPushService["Service"]);
  const phoneLayer = Layer.succeed(PhoneDeviceBridgeService.PhoneDeviceBridgeService, {
    listDevices: () =>
      Effect.succeed([
        {
          deviceId: "phone-1",
          label: "Pixel",
          platform: "android",
          online: true,
          capabilities: [],
          disabledCapabilities: [],
          calendars: [],
          lastSeenAt: "2026-12-18T10:00:00.000Z",
        },
        {
          deviceId: "phone-2",
          label: "Old Phone",
          platform: "ios",
          online: false,
          capabilities: [],
          disabledCapabilities: [],
          calendars: [],
          lastSeenAt: "2026-12-17T10:00:00.000Z",
        },
      ]),
  } as unknown as PhoneDeviceBridgeService.PhoneDeviceBridgeService["Service"]);

  const bridgeLayer = Layer.succeed(HermesGatewayBridge.HermesGatewayBridge, {
    getStatus: () => Effect.succeed(options.gatewayStatus ?? "offline"),
    wsRpc: <Res = unknown>(method: string, params?: Record<string, unknown>) =>
      (options.wsRpc
        ? options.wsRpc(method, params)
        : Effect.fail(
            new HermesGatewayError({
              code: "offline",
              detail: "Hermes gateway is offline.",
            }),
          )
      ).pipe(Effect.map((res) => res as Res)),
    httpJson: <Res = unknown>() =>
      Effect.fail(
        new HermesGatewayError({
          code: "offline",
          detail: "Hermes gateway is offline.",
        }),
      ) as Effect.Effect<Res, HermesGatewayError>,
    events: Stream.empty as Stream.Stream<HermesGatewayEvent>,
  });

  const deps = Layer.mergeAll(
    configLayer,
    settingsLayer,
    threadsLayer,
    projectsLayer,
    pushLayer,
    phoneLayer,
    bridgeLayer,
    Layer.succeed(HostProcess.HomeDirectory, options.homeDir),
    Layer.succeed(HostProcess.Environment, {}),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

  return PersonalAgentHubService.layer.pipe(Layer.provideMerge(deps));
}

describe("PersonalAgentHubService", () => {
  it.effect(
    "auto-detects builtin vs hermes adapter and returns hub overview + settings updates",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hub-base-" });
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hub-home-" });

        // Builtin mode when ~/.hermes does not exist
        const builtinOverview = yield* Effect.gen(function* () {
          const hub = yield* PersonalAgentHubService.PersonalAgentHubService;
          return yield* hub.getHubOverview();
        }).pipe(Effect.provide(makeServiceLayer({ baseDir, homeDir })));

        expect(builtinOverview.capabilities.adapterKind).toBe("builtin");
        expect(builtinOverview.capabilities.hermesHome).toBeNull();
        expect(builtinOverview.capabilities.supportsSoul).toBe(true);
        expect(builtinOverview.capabilities.supportsSkills).toBe(false);
        expect(builtinOverview.onlinePhoneDevicesCount).toBe(1);
        expect(builtinOverview.directPushConfigured).toBe(true);

        // Hermes mode when ~/.hermes exists and Hermes provider is enabled
        yield* fs.makeDirectory(path.join(homeDir, ".hermes"), { recursive: true });
        const hermesId = ProviderInstanceId.make("acp-hermes");
        const threadId = ThreadId.make("personal-1");
        const projectId = ProjectId.make("project-1");
        const projection = buildFakeProjection({
          threadId,
          projectId,
          workspaceRoot: homeDir,
          messages: [],
          turnItems: [],
        });

        yield* Effect.gen(function* () {
          const hub = yield* PersonalAgentHubService.PersonalAgentHubService;
          const overview = yield* hub.getHubOverview();
          expect(overview.capabilities.adapterKind).toBe("hermes");
          expect(overview.capabilities.hermesHome).toBe(path.join(homeDir, ".hermes"));
          expect(overview.capabilities.supportsSkills).toBe(true);
          expect(overview.capabilities.supportsHermesCron).toBe(true);
          expect(overview.activeThreadTitle).toBe("Hermes Assistant");
          expect(overview.pendingApprovalsCount).toBe(1);
          expect(overview.runningSubagentsCount).toBe(1);

          const updated = yield* hub.updateSettings({
            quietPushWhileActive: false,
            defaultCronBackend: "t3",
            allowedFileRoots: ["~", "/tmp"],
          });
          expect(updated.quietPushWhileActive).toBe(false);
          expect(updated.defaultCronBackend).toBe("t3");
          expect(updated.allowedFileRoots).toEqual(["~", "/tmp"]);

          const rootErr = yield* hub.updateSettings({ allowedFileRoots: ["/"] }).pipe(Effect.flip);
          expect(rootErr.code).toBe("invalid_input");
        }).pipe(
          Effect.provide(
            makeServiceLayer({
              baseDir,
              homeDir,
              projection,
              projectWorkspace: homeDir,
              initialSettings: {
                personalAgent: {
                  enabled: true,
                  providerInstanceId: hermesId,
                  projectId,
                  threadId,
                },
                providerInstances: {
                  [hermesId]: {
                    driver: ProviderDriverKind.make("acpRegistry"),
                    displayName: "Hermes",
                    enabled: true,
                    config: { commandPath: "/usr/local/bin/hermes" },
                  },
                },
              },
            }),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads/saves SOUL.md with backup, etag conflict check, and backup restore", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-soul-base-" });
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-soul-home-" });
      yield* fs.makeDirectory(path.join(homeDir, ".hermes"), { recursive: true });
      const hermesId = ProviderInstanceId.make("acp-hermes");

      yield* Effect.gen(function* () {
        const hub = yield* PersonalAgentHubService.PersonalAgentHubService;

        const initial = yield* hub.getSoul();
        expect(initial.content).toBe("");
        expect(initial.hasBackup).toBe(false);
        expect(initial.presets.length).toBeGreaterThan(0);

        const firstSave = yield* hub.saveSoul({
          content: "# Soul v1",
          expectedEtag: initial.etag,
        });
        expect(firstSave.content).toBe("# Soul v1");
        expect(firstSave.hasBackup).toBe(false);

        const conflict = yield* hub
          .saveSoul({
            content: "# Soul stale",
            expectedEtag: initial.etag,
          })
          .pipe(Effect.flip);
        expect(conflict.code).toBe("conflict");

        const secondSave = yield* hub.saveSoul({
          content: "# Soul v2",
          expectedEtag: firstSave.etag,
        });
        expect(secondSave.content).toBe("# Soul v2");
        expect(secondSave.hasBackup).toBe(true);

        const restored = yield* hub.restoreSoulBackup();
        expect(restored.content).toBe("# Soul v1");
      }).pipe(
        Effect.provide(
          makeServiceLayer({
            baseDir,
            homeDir,
            initialSettings: {
              personalAgent: { providerInstanceId: hermesId },
              providerInstances: {
                [hermesId]: {
                  driver: ProviderDriverKind.make("acpRegistry"),
                  displayName: "Hermes",
                  enabled: true,
                  config: {},
                },
              },
            },
          }),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "reads config.yaml memory limits, manages MEMORY/USER entries, and distills threads",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mem-base-" });
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mem-home-" });
        const hermesDir = path.join(homeDir, ".hermes");
        yield* fs.makeDirectory(hermesDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(hermesDir, "config.yaml"),
          [
            "api_key: super-secret-never-return",
            "memory_char_limit: 3000",
            "user_char_limit: 1500",
          ].join("\n"),
        );

        const hermesId = ProviderInstanceId.make("acp-hermes");
        const threadId = ThreadId.make("personal-distill");
        const projectId = ProjectId.make("project-distill");
        const now = DateTime.makeUnsafe("2026-12-18T10:00:00.000Z");

        const projection = buildFakeProjection({
          threadId,
          projectId,
          workspaceRoot: homeDir,
          messages: [
            {
              id: MessageId.make("m1"),
              threadId,
              runId: null,
              nodeId: null,
              role: "user",
              text: "I prefer concise TypeScript examples without filler.",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
              createdBy: "user",
              creationSource: "web",
            },
            {
              id: MessageId.make("m2"),
              threadId,
              runId: null,
              nodeId: null,
              role: "assistant",
              text: "We decided to run the local gateway on port 3773 with SQLite storage.",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
              createdBy: "agent",
              creationSource: "server",
            },
          ],
          turnItems: [],
        });

        yield* Effect.gen(function* () {
          const hub = yield* PersonalAgentHubService.PersonalAgentHubService;

          const initial = yield* hub.getMemory();
          expect(initial.memory.charLimit).toBe(3000);
          expect(initial.user.charLimit).toBe(1500);

          const afterUpsert = yield* hub.upsertMemoryEntry({
            scope: "memory",
            content: "Uses Effect v4 services",
            expectedEtag: initial.memory.etag,
          });
          expect(afterUpsert.memory.entries).toHaveLength(1);
          expect(afterUpsert.memory.raw).toBe("Uses Effect v4 services");

          const afterEdit = yield* hub.upsertMemoryEntry({
            scope: "memory",
            index: 0,
            content: "Uses Effect v4 services and SQLite",
          });
          expect(afterEdit.memory.entries[0]?.content).toBe("Uses Effect v4 services and SQLite");

          const afterSaveRaw = yield* hub.saveMemoryDocument({
            scope: "user",
            raw: "Name: Alex\n§\nTimezone: UTC+8",
          });
          expect(afterSaveRaw.user.entries).toHaveLength(2);

          const afterDelete = yield* hub.deleteMemoryEntry({
            scope: "user",
            index: 0,
          });
          expect(afterDelete.user.entries.map((e) => e.content)).toEqual(["Timezone: UTC+8"]);
          expect(afterDelete.user.hasBackup).toBe(true);

          const preview = yield* hub.distillThreadToMemory({ threadId });
          expect(preview.appliedCount).toBe(0);
          expect(preview.candidates.length).toBeGreaterThanOrEqual(2);
          expect(preview.candidates.some((c) => c.scope === "user")).toBe(true);
          expect(preview.candidates.some((c) => c.scope === "memory")).toBe(true);

          const applied = yield* hub.distillThreadToMemory({
            threadId,
            applyEntries: preview.candidates,
          });
          expect(applied.appliedCount).toBe(preview.candidates.length);

          const reapplied = yield* hub.distillThreadToMemory({
            threadId,
            applyEntries: preview.candidates,
          });
          expect(reapplied.appliedCount).toBe(0);
        }).pipe(
          Effect.provide(
            makeServiceLayer({
              baseDir,
              homeDir,
              projection,
              projectWorkspace: homeDir,
              initialSettings: {
                personalAgent: { providerInstanceId: hermesId },
                providerInstances: {
                  [hermesId]: {
                    driver: ProviderDriverKind.make("acpRegistry"),
                    displayName: "Hermes",
                    enabled: true,
                    config: {},
                  },
                },
              },
            }),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "lists allowed files safely (hiding sensitive entries) and extracts thread deliverables",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-files-base-" });
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-files-home-" });
        const workspaceDir = path.join(homeDir, "workspace");
        const hermesDir = path.join(homeDir, ".hermes");
        const sshDir = path.join(homeDir, ".ssh");
        yield* fs.makeDirectory(workspaceDir, { recursive: true });
        yield* fs.makeDirectory(hermesDir, { recursive: true });
        yield* fs.makeDirectory(sshDir, { recursive: true });

        const reportFile = path.join(workspaceDir, "report.pdf");
        const summaryFile = path.join(homeDir, "summary.md");
        yield* fs.writeFileString(reportFile, "%PDF-1.4");
        yield* fs.writeFileString(summaryFile, "# Summary");
        yield* fs.writeFileString(path.join(sshDir, "id_rsa"), "secret");
        yield* fs.writeFileString(path.join(hermesDir, ".env"), "SECRET=1");
        yield* fs.writeFileString(path.join(hermesDir, "SOUL.md"), "# Soul");

        const threadId = ThreadId.make("personal-deliverables");
        const projectId = ProjectId.make("project-deliverables");
        const now = DateTime.makeUnsafe("2026-12-18T10:00:00.000Z");

        const projection = buildFakeProjection({
          threadId,
          projectId,
          workspaceRoot: workspaceDir,
          messages: [
            {
              id: MessageId.make("m-deliv"),
              threadId,
              runId: RunId.make("run-1"),
              nodeId: NodeId.make("node-1"),
              role: "assistant",
              text: `Here is your summary at \`${summaryFile}\` and secret at ${path.join(sshDir, "id_rsa")}.`,
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
              createdBy: "agent",
              creationSource: "server",
            },
          ],
          turnItems: [
            {
              id: TurnItemId.make("fc-1"),
              type: "file_change",
              threadId,
              runId: RunId.make("run-1"),
              nodeId: NodeId.make("node-1"),
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: null,
              fileName: "report.pdf",
              operation: "create",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          ],
        });

        yield* Effect.gen(function* () {
          const hub = yield* PersonalAgentHubService.PersonalAgentHubService;

          const homeListing = yield* hub.listFiles({ directory: "~" });
          const names = homeListing.entries.map((entry) => entry.name);
          expect(names).toContain("workspace");
          expect(names).toContain("summary.md");
          expect(names).toContain(".hermes");
          expect(names).not.toContain(".ssh");
          // Directory appears before file
          expect(homeListing.entries[0]?.kind).toBe("directory");

          const hermesListing = yield* hub.listFiles({ directory: "~/.hermes" });
          expect(hermesListing.entries.map((e) => e.name)).toEqual(["SOUL.md"]);

          const forbidden = yield* hub.listFiles({ directory: "/etc" }).pipe(Effect.flip);
          expect(forbidden.code).toBe("forbidden_path");

          const deliverables = yield* hub.listThreadDeliverables({ threadId });
          const deliverableNames = deliverables.items.map((item) => item.name);
          expect(deliverableNames).toContain("report.pdf");
          expect(deliverableNames).toContain("summary.md");
          expect(deliverableNames).not.toContain("id_rsa");
        }).pipe(
          Effect.provide(
            makeServiceLayer({
              baseDir,
              homeDir,
              projection,
              projectWorkspace: workspaceDir,
              initialSettings: {
                personalAgent: {
                  allowedFileRoots: ["~"],
                },
              },
            }),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "scopes SOUL.md and memory reads/writes to named profileId and rejects path traversal",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hub-prof-base-" });
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hub-prof-home-" });
        const hermesDir = path.join(homeDir, ".hermes");
        const researcherDir = path.join(hermesDir, "profiles", "researcher");
        yield* fs.makeDirectory(researcherDir, { recursive: true });
        yield* fs.writeFileString(path.join(hermesDir, "SOUL.md"), "# Default Soul\n");
        yield* fs.writeFileString(path.join(researcherDir, "SOUL.md"), "# Researcher Soul\n");

        const hermesId = ProviderInstanceId.make("acp-hermes");
        yield* Effect.gen(function* () {
          const hub = yield* PersonalAgentHubService.PersonalAgentHubService;

          const defaultSoul = yield* hub.getSoul({ profileId: "main" });
          expect(defaultSoul.content).toBe("# Default Soul\n");
          expect(defaultSoul.path).toBe(path.join(hermesDir, "SOUL.md"));

          const researcherSoul = yield* hub.getSoul({ profileId: "researcher" });
          expect(researcherSoul.content).toBe("# Researcher Soul\n");
          expect(researcherSoul.path).toBe(path.join(researcherDir, "SOUL.md"));

          const updated = yield* hub.saveSoul({
            profileId: "researcher",
            content: "# Updated Researcher Soul\n",
            expectedEtag: researcherSoul.etag,
          });
          expect(updated.content).toBe("# Updated Researcher Soul\n");
          expect(updated.hasBackup).toBe(true);

          const defaultAfter = yield* hub.getSoul();
          expect(defaultAfter.content).toBe("# Default Soul\n");

          const invalid = yield* hub.getSoul({ profileId: "../escape" }).pipe(Effect.flip);
          expect(invalid.code).toBe("invalid_input");
        }).pipe(
          Effect.provide(
            makeServiceLayer({
              baseDir,
              homeDir,
              initialSettings: {
                providerInstances: {
                  [hermesId]: {
                    driver: ProviderDriverKind.make("acpRegistry"),
                    enabled: true,
                    displayName: "Hermes",
                    config: { commandPath: "/usr/local/bin/hermes" },
                  },
                },
                personalAgent: { providerInstanceId: hermesId },
              },
            }),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "distillThreadToMemory uses llm.oneshot when gateway is connected and falls back on 4001/offline",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hub-distill-base-" });
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hub-distill-home-" });
        const hermesDir = path.join(homeDir, ".hermes");
        yield* fs.makeDirectory(hermesDir, { recursive: true });
        const hermesId = ProviderInstanceId.make("acp-hermes");
        const threadId = ThreadId.make("thread-distill-1");
        const now = DateTime.makeUnsafe("2026-12-18T10:00:00.000Z");

        const projection = buildFakeProjection({
          threadId,
          projectId: ProjectId.make("project-1"),
          workspaceRoot: homeDir,
          turnItems: [],
          messages: [
            {
              id: MessageId.make("msg-1"),
              role: "user",
              text: "I prefer concise TypeScript examples without extra boilerplate.",
              attachments: [],
              turnId: null,
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
            {
              id: MessageId.make("msg-2"),
              role: "assistant",
              text: "We decided to deploy the webhook relay on port 8787.",
              attachments: [],
              turnId: null,
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          ] as unknown as OrchestrationV2ThreadProjection["messages"],
        });

        const wsCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
        const llmResult = yield* Effect.gen(function* () {
          const hub = yield* PersonalAgentHubService.PersonalAgentHubService;
          return yield* hub.distillThreadToMemory({ threadId, profileId: "researcher" });
        }).pipe(
          Effect.provide(
            makeServiceLayer({
              baseDir,
              homeDir,
              projection,
              gatewayStatus: "connected",
              wsRpc: (method, params) => {
                wsCalls.push({ method, ...(params ? { params } : {}) });
                return Effect.succeed({
                  text: JSON.stringify({
                    candidates: [
                      { scope: "user", content: "Prefers concise TypeScript examples." },
                      { scope: "memory", content: "Webhook relay runs on port 8787." },
                    ],
                  }),
                });
              },
              initialSettings: {
                providerInstances: {
                  [hermesId]: {
                    driver: ProviderDriverKind.make("acpRegistry"),
                    enabled: true,
                    displayName: "Hermes",
                    config: { commandPath: "/usr/local/bin/hermes" },
                  },
                },
                personalAgent: { providerInstanceId: hermesId },
              },
            }),
          ),
        );

        expect(wsCalls).toHaveLength(1);
        expect(wsCalls[0]?.method).toBe("llm.oneshot");
        expect(wsCalls[0]?.params?.profile).toBe("researcher");
        expect(llmResult.candidates).toEqual([
          { scope: "user", content: "Prefers concise TypeScript examples." },
          { scope: "memory", content: "Webhook relay runs on port 8787." },
        ]);

        // Fallback when gateway returns 4001 (draining)
        const drainingFallback = yield* Effect.gen(function* () {
          const hub = yield* PersonalAgentHubService.PersonalAgentHubService;
          return yield* hub.distillThreadToMemory({ threadId });
        }).pipe(
          Effect.provide(
            makeServiceLayer({
              baseDir,
              homeDir,
              projection,
              gatewayStatus: "connected",
              wsRpc: () =>
                Effect.fail(
                  new HermesGatewayError({
                    code: "protocol",
                    detail: "4001 runtime_draining",
                  }),
                ),
              initialSettings: {
                providerInstances: {
                  [hermesId]: {
                    driver: ProviderDriverKind.make("acpRegistry"),
                    enabled: true,
                    displayName: "Hermes",
                    config: { commandPath: "/usr/local/bin/hermes" },
                  },
                },
                personalAgent: { providerInstanceId: hermesId },
              },
            }),
          ),
        );

        expect(drainingFallback.candidates.length).toBeGreaterThan(0);
        expect(drainingFallback.candidates.some((c) => c.scope === "user")).toBe(true);
        expect(drainingFallback.candidates.some((c) => c.scope === "memory")).toBe(true);

        // Fallback when gateway is offline
        const offlineFallback = yield* Effect.gen(function* () {
          const hub = yield* PersonalAgentHubService.PersonalAgentHubService;
          return yield* hub.distillThreadToMemory({ threadId });
        }).pipe(
          Effect.provide(
            makeServiceLayer({
              baseDir,
              homeDir,
              projection,
              gatewayStatus: "offline",
              initialSettings: {
                providerInstances: {
                  [hermesId]: {
                    driver: ProviderDriverKind.make("acpRegistry"),
                    enabled: true,
                    displayName: "Hermes",
                    config: { commandPath: "/usr/local/bin/hermes" },
                  },
                },
                personalAgent: { providerInstanceId: hermesId },
              },
            }),
          ),
        );

        expect(offlineFallback.candidates.length).toBeGreaterThan(0);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

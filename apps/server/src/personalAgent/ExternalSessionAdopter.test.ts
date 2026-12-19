import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import { describe, expect, it } from "@effect/vitest";
import {
  type AgentSessionProjectCandidate,
  type AgentSessionScanResult,
  type HermesGatewayEvent,
  HermesGatewayError,
  type OrchestrationV2ThreadShell,
  PersonalAgentHubError,
  type Project,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type AcpRegistryImportSessionInput,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as AcpRegistrySessions from "../provider/AcpRegistrySessions.ts";
import * as AgentControlTowerService from "./AgentControlTowerService.ts";
import * as ExternalSessionAdopter from "./ExternalSessionAdopter.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import * as HostTasksInspector from "./HostTasksInspector.ts";
import * as PersonalAgentService from "./PersonalAgentService.ts";

interface RecordedWsCall {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

const makeProject = (id: string, workspaceRoot: string, title = id): Project => {
  const now = DateTime.makeUnsafe("2026-12-19T06:00:00.000Z");
  return {
    id: ProjectId.make(id),
    title,
    workspaceRoot,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: "local",
    autoPull: false,
    projectIcon: null,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  } as unknown as Project;
};

const makeHarness = (options?: {
  readonly existingDirs?: ReadonlyArray<string>;
  readonly gitMarkers?: ReadonlyArray<string>;
  readonly existingProjects?: ReadonlyArray<Project>;
  readonly scanCandidates?: ReadonlyArray<AgentSessionProjectCandidate>;
  readonly recentThreadsByPath?: Readonly<
    Record<string, ReadonlyArray<AgentSessionScanner.AgentSessionRecentThread>>
  >;
  readonly ownedHermesSessions?: Readonly<Record<string, ThreadId>>;
  readonly gatewayStatus?: "connected" | "offline" | "draining";
  readonly servedProfiles?: ReadonlyArray<string>;
  readonly wsRpcHandler?: (
    method: string,
    params?: Record<string, unknown>,
  ) => Effect.Effect<unknown, HermesGatewayError>;
  readonly tmuxSessions?: ReadonlyArray<{
    readonly name: string;
    readonly windows: number;
    readonly attached: boolean;
    readonly createdAt: string | null;
  }>;
  readonly orcaSessions?: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly updatedAt: string | null;
  }>;
  readonly personalProjectId?: ProjectId;
  readonly importResult?: { readonly importedCount: number; readonly skippedCount: number };
  readonly threadShells?: Readonly<
    Record<string, { readonly id: ThreadId; readonly projectId: ProjectId }>
  >;
}) =>
  Effect.gen(function* () {
    const gitMarkers = new Set(options?.gitMarkers ?? []);
    const projectMap = new Map<string, Project>();
    for (const p of options?.existingProjects ?? []) {
      projectMap.set(p.workspaceRoot, p);
    }
    const bootstrapped: Array<{ projectId: ProjectId; workspaceRoot: string; title: string }> = [];
    const importerCalls: Array<AgentSessionImporter.AgentSessionImportOptions> = [];
    const acpImportCalls: Array<AcpRegistryImportSessionInput> = [];
    const personalEnsureCalls: Array<{ profileId?: string; autoConfigureHermes?: boolean }> = [];
    const wsCalls = yield* Ref.make<Array<RecordedWsCall>>([]);
    const statusRef = yield* Ref.make<"connected" | "offline" | "draining">(
      options?.gatewayStatus ?? "connected",
    );
    const eventPubSub = yield* PubSub.unbounded<HermesGatewayEvent>();
    const personalProjectId = options?.personalProjectId ?? ProjectId.make("project-personal-work");

    const fileSystem = {
      exists: (target: string) => Effect.succeed(gitMarkers.has(target)),
    } as unknown as FileSystem.FileSystem;

    const projectService = {
      getByWorkspaceRoot: (root: string) =>
        Effect.succeed(Option.fromUndefinedOr(projectMap.get(root))),
      bootstrap: (input: ProjectService.ProjectBootstrapInput) =>
        Effect.sync(() => {
          const existing = projectMap.get(input.workspaceRoot);
          if (existing) {
            return { project: existing, created: false };
          }
          const created = makeProject(input.projectId, input.workspaceRoot, input.title);
          projectMap.set(input.workspaceRoot, created);
          bootstrapped.push({
            projectId: created.id,
            workspaceRoot: created.workspaceRoot,
            title: created.title,
          });
          return { project: created, created: true };
        }),
    } as unknown as ProjectService.ProjectService["Service"];

    const personalAgentService = {
      ensureWorkspaceAndProvider: (input?: {
        readonly profileId?: string;
        readonly autoConfigureHermes?: boolean;
      }) =>
        Effect.sync(() => {
          personalEnsureCalls.push({ ...input });
          const profile = input?.profileId?.trim();
          const instanceId =
            !profile || profile === "default" || profile === "main"
              ? ProviderInstanceId.make("acp-hermes")
              : ProviderInstanceId.make(`acp-hermes-${profile}`);
          return { projectId: personalProjectId, providerInstanceId: instanceId };
        }),
    } as unknown as PersonalAgentService.PersonalAgentService["Service"];

    const scannerService = {
      scan: Effect.succeed({
        candidates: [...(options?.scanCandidates ?? [])],
        scannedAt: "2026-12-19T06:00:00.000Z",
      } satisfies AgentSessionScanResult),
      recentThreads: (workspaceRoot: string) =>
        Stream.fromIterable(options?.recentThreadsByPath?.[workspaceRoot] ?? []),
    } as unknown as AgentSessionScanner.AgentSessionScanner["Service"];

    const importerService = {
      importRecentAgentThreads: (input: AgentSessionImporter.AgentSessionImportOptions) =>
        Effect.sync(() => {
          importerCalls.push(input);
          return options?.importResult ?? { importedCount: 1, skippedCount: 0 };
        }),
    } as unknown as AgentSessionImporter.AgentSessionImporter["Service"];

    const acpSessionsService = {
      findOwner: (input: {
        readonly driver: ProviderDriverKind;
        readonly instanceId: ProviderInstanceId;
        readonly sessionId: string;
      }) =>
        Effect.succeed(
          options?.ownedHermesSessions?.[`${input.instanceId}:${input.sessionId}`] ??
            options?.ownedHermesSessions?.[input.sessionId] ??
            null,
        ),
      importSession: (input: AcpRegistryImportSessionInput) =>
        Effect.sync(() => {
          acpImportCalls.push(input);
          return {
            threadId: ThreadId.make(`adopted:${input.instanceId}:${input.sessionId}`),
            imported: true,
          };
        }),
    } as unknown as AcpRegistrySessions.AcpRegistrySessions["Service"];

    const bridgeService = {
      getStatus: () => Ref.get(statusRef),
      getServedProfiles: () => Effect.succeed([...(options?.servedProfiles ?? ["default"])]),
      events: Stream.fromPubSub(eventPubSub),
      wsRpc: (method: string, params?: Record<string, unknown>) =>
        Ref.update(wsCalls, (prev) => [
          ...prev,
          { method, ...(params !== undefined ? { params } : {}) },
        ]).pipe(
          Effect.andThen(() =>
            options?.wsRpcHandler
              ? options.wsRpcHandler(method, params)
              : Effect.succeed({ sessions: [] }),
          ),
        ),
    } as unknown as HermesGatewayBridge.HermesGatewayBridge["Service"];

    const hostTasksService = {
      getSnapshot: () =>
        Effect.succeed({
          tmuxSessions: [...(options?.tmuxSessions ?? [])],
          orcaSessions: [...(options?.orcaSessions ?? [])],
          subagentThreads: [],
          capturedAt: "2026-12-19T06:00:00.000Z",
        }),
    } as unknown as HostTasksInspector.HostTasksInspector["Service"];

    const threadsService = {
      getShellSnapshot: () => Effect.succeed({ snapshotSequence: 0, threads: [] }),
      getThreadShell: (threadId: ThreadId) =>
        Effect.succeed(
          (options?.threadShells?.[threadId] ??
            null) as unknown as OrchestrationV2ThreadShell | null,
        ),
    } as unknown as ThreadManagement.ThreadManagementService["Service"];

    const deps = Layer.mergeAll(
      Layer.succeed(FileSystem.FileSystem, fileSystem),
      Layer.succeed(ProjectService.ProjectService, projectService),
      Layer.succeed(PersonalAgentService.PersonalAgentService, personalAgentService),
      Layer.succeed(AgentSessionScanner.AgentSessionScanner, scannerService),
      Layer.succeed(AgentSessionImporter.AgentSessionImporter, importerService),
      Layer.succeed(AcpRegistrySessions.AcpRegistrySessions, acpSessionsService),
      Layer.succeed(HermesGatewayBridge.HermesGatewayBridge, bridgeService),
      Layer.succeed(HostTasksInspector.HostTasksInspector, hostTasksService),
      Layer.succeed(ThreadManagement.ThreadManagementService, threadsService),
    ).pipe(Layer.provideMerge(NodeCrypto.layer), Layer.provideMerge(NodePath.layer));

    const adopterLayer = ExternalSessionAdopter.layer.pipe(Layer.provideMerge(deps));
    const fullLayer = AgentControlTowerService.layer.pipe(Layer.provideMerge(adopterLayer));

    return {
      adopterLayer,
      fullLayer,
      bootstrapped,
      importerCalls,
      acpImportCalls,
      personalEnsureCalls,
      wsCalls,
      projectMap,
    };
  });

describe("ExternalSessionAdopter", () => {
  it.effect(
    "lists external Claude/Codex and local Hermes sessions with tmux/orca badges while filtering IM and T3-owned sessions",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          gitMarkers: ["/repo/app/.git"],
          scanCandidates: [
            {
              path: "/repo/app/packages/ui",
              title: "ui",
              sources: ["claudeAgent", "codex"],
              threadCount: 2,
              lastActiveAt: "2026-12-19T05:30:00.000Z",
              alreadyImported: false,
            },
          ],
          recentThreadsByPath: {
            "/repo/app/packages/ui": [
              {
                _tag: "Importable",
                thread: {
                  source: "claudeAgent",
                  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                  providerSessionId: "11111111-1111-4111-8111-111111111111",
                  title: "Refactor button tokens",
                  model: "claude-sonnet-4",
                  createdAt: "2026-12-19T05:00:00.000Z",
                  updatedAt: "2026-12-19T05:30:00.000Z",
                  messages: [],
                  omittedMessageCount: 0,
                },
                source: {
                  provider: "claudeAgent",
                  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                  providerSessionId: "11111111-1111-4111-8111-111111111111",
                  filePath: "/home/user/.claude/s1.jsonl",
                  size: 100,
                  mtimeMs: 1,
                  device: 1,
                  inode: 1,
                  birthtimeMs: 1,
                },
                worktree: null,
              },
              {
                _tag: "AlreadyImported",
                source: {
                  provider: "codex",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  providerSessionId: "already-imported-id",
                  filePath: "/home/user/.codex/s2.jsonl",
                  size: 100,
                  mtimeMs: 1,
                  device: 1,
                  inode: 2,
                  birthtimeMs: 1,
                },
              },
            ],
          },
          ownedHermesSessions: {
            "acp-hermes:hermes-owned-1": ThreadId.make("thread-already-owned"),
          },
          servedProfiles: ["default"],
          wsRpcHandler: (method, params) => {
            if (method === "session.list") {
              expect(params).toMatchObject({ scope: "stored", picker: true });
              return Effect.succeed({
                sessions: [
                  {
                    id: "hermes-cli-1",
                    session_id: "hermes-cli-1",
                    title: "Fix deploy script",
                    source: "cli",
                    cwd: "/repo/app/packages/ui",
                    git_branch: "main",
                    last_active_at: 1_797_658_000,
                    running: false,
                  },
                  {
                    id: "hermes-owned-1",
                    session_id: "hermes-owned-1",
                    title: "Already owned in T3",
                    source: "cli",
                    cwd: "/repo/app",
                    last_active_at: 1_797_658_100,
                    running: false,
                  },
                  {
                    id: "hermes-weixin-1",
                    session_id: "hermes-weixin-1",
                    title: "Weixin DM",
                    source: "weixin",
                    cwd: "/home/user",
                    last_active_at: 1_797_658_200,
                    running: false,
                  },
                  {
                    id: "hermes-qqbot-1",
                    session_id: "hermes-qqbot-1",
                    title: "QQ chat",
                    source: "qqbot",
                    cwd: "/home/user",
                    last_active_at: 1_797_658_250,
                    running: false,
                  },
                ],
              });
            }
            if (method === "session.active_list") {
              return Effect.succeed({
                sessions: [
                  {
                    id: "hermes-tui-live",
                    session_id: "hermes-tui-live",
                    title: "Scratch notes live",
                    source: "tui",
                    cwd: "/tmp/scratch-notes",
                    status: "running",
                    last_active_at: 1_797_659_000,
                  },
                ],
              });
            }
            return Effect.succeed({});
          },
          tmuxSessions: [
            {
              name: "hermes-cli-1",
              windows: 2,
              attached: true,
              createdAt: "2026-12-19T05:00:00.000Z",
            },
          ],
          orcaSessions: [
            {
              id: "orca-refactor",
              title: "Refactor button tokens",
              status: "running",
              updatedAt: "2026-12-19T05:25:00.000Z",
            },
          ],
        });

        const sessions = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.listExternalSessions();
        }).pipe(Effect.provide(harness.adopterLayer));

        const ids = sessions.map((s) => s.sessionId);
        expect(ids).toContain("11111111-1111-4111-8111-111111111111");
        expect(ids).toContain("hermes-cli-1");
        expect(ids).toContain("hermes-tui-live");
        expect(ids).not.toContain("already-imported-id");
        expect(ids).not.toContain("hermes-owned-1");
        expect(ids).not.toContain("hermes-weixin-1");
        expect(ids).not.toContain("hermes-qqbot-1");

        const claude = sessions.find((s) => s.sessionId === "11111111-1111-4111-8111-111111111111");
        expect(claude?.domain).toBe("coding");
        expect(claude?.gitRoot).toBe("/repo/app");
        expect(claude?.running).toBe(false);
        expect(claude?.livenessBadges.some((b) => b.kind === "orca")).toBe(true);

        const cli = sessions.find((s) => s.sessionId === "hermes-cli-1");
        expect(cli?.domain).toBe("coding");
        expect(cli?.gitRoot).toBe("/repo/app");
        expect(cli?.gitBranch).toBe("main");
        expect(cli?.livenessBadges.some((b) => b.kind === "tmux")).toBe(true);

        const liveTui = sessions.find((s) => s.sessionId === "hermes-tui-live");
        expect(liveTui?.domain).toBe("personal");
        expect(liveTui?.gitRoot).toBeNull();
        expect(liveTui?.running).toBe(true);
        expect(liveTui?.readOnlyWhileRunning).toBe(true);

        // AgentControlTowerService.getSnapshot({ includeExternal: true }) includes them; default skips.
        const towerDefault = yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;
          return yield* tower.getSnapshot();
        }).pipe(Effect.provide(harness.fullLayer));
        expect(towerDefault.externalSessions).toEqual([]);

        const towerWithExternal = yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;
          return yield* tower.getSnapshot({ includeExternal: true });
        }).pipe(Effect.provide(harness.fullLayer));
        expect(towerWithExternal.externalSessions.length).toBe(sessions.length);
      }),
  );

  it.effect(
    "resolves Git top-level root, bootstraps/reuses a coding Project, and delegates transcript import for Claude/Codex and Hermes",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          gitMarkers: ["/repo/app/.git"],
        });

        const claudeAdopted = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "claudeAgent",
            sessionId: "11111111-1111-4111-8111-111111111111",
            providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            cwd: "/repo/app/packages/ui",
            title: "Refactor button tokens",
          });
        }).pipe(Effect.provide(harness.adopterLayer));

        expect(claudeAdopted.domain).toBe("coding");
        expect(claudeAdopted.readOnlyWhileRunning).toBe(false);
        expect(harness.bootstrapped).toHaveLength(1);
        expect(harness.bootstrapped[0]?.workspaceRoot).toBe("/repo/app");
        expect(harness.importerCalls).toEqual([
          {
            projectId: claudeAdopted.projectId,
            expectedWorkspaceRoot: "/repo/app",
            sourceWorkspaceRoot: "/repo/app",
            onlyProviderSessionId: "11111111-1111-4111-8111-111111111111",
          },
        ]);
        expect(harness.personalEnsureCalls).toHaveLength(0);

        // Adopting a second Hermes session inside the same Git repo reuses the project.
        const hermesAdopted = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "hermes",
            sessionId: "hermes-cli-99",
            profileId: "default",
            cwd: "/repo/app/apps/web",
            title: "Fix deploy script",
          });
        }).pipe(Effect.provide(harness.adopterLayer));

        expect(hermesAdopted.domain).toBe("coding");
        expect(hermesAdopted.projectId).toBe(claudeAdopted.projectId);
        expect(hermesAdopted.readOnlyWhileRunning).toBe(false);
        expect(harness.bootstrapped).toHaveLength(1);
        expect(harness.acpImportCalls).toHaveLength(1);
        expect(harness.acpImportCalls[0]).toMatchObject({
          projectId: claudeAdopted.projectId,
          instanceId: ProviderInstanceId.make("acp-hermes"),
          sessionId: "hermes-cli-99",
          title: "Fix deploy script",
        });
      }),
  );

  it.effect(
    "routes non-Git external sessions (/tmp/scratch-notes, /home/user) to personal workspace without creating a Project",
    () =>
      Effect.gen(function* () {
        const personalProjectId = ProjectId.make("project-home-work");
        const harness = yield* makeHarness({
          gitMarkers: [],
          personalProjectId,
        });

        const scratchResult = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "hermes",
            sessionId: "hermes-scratch-1",
            profileId: "default",
            cwd: "/tmp/scratch-notes",
            title: "Scratch notes",
          });
        }).pipe(Effect.provide(harness.adopterLayer));

        expect(scratchResult.domain).toBe("personal");
        expect(scratchResult.projectId).toBe(personalProjectId);
        expect(scratchResult.readOnlyWhileRunning).toBe(false);
        expect(harness.bootstrapped).toHaveLength(0);
        expect(harness.personalEnsureCalls).toHaveLength(1);
        expect(harness.acpImportCalls[0]).toMatchObject({
          projectId: personalProjectId,
          instanceId: ProviderInstanceId.make("acp-hermes"),
          sessionId: "hermes-scratch-1",
        });

        const homeClaudeResult = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "claudeAgent",
            sessionId: "22222222-2222-4222-8222-222222222222",
            cwd: "/home/user",
            title: "Quick bash question",
          });
        }).pipe(Effect.provide(harness.adopterLayer));

        expect(homeClaudeResult.domain).toBe("personal");
        expect(homeClaudeResult.projectId).toBe(personalProjectId);
        expect(harness.bootstrapped).toHaveLength(0);
        expect(harness.personalEnsureCalls).toHaveLength(2);
        expect(harness.importerCalls).toEqual([
          {
            projectId: personalProjectId,
            sourceWorkspaceRoot: "/home/user",
            onlyProviderSessionId: "22222222-2222-4222-8222-222222222222",
          },
        ]);
      }),
  );

  it.effect(
    "returns readOnlyWhileRunning: true for running sessions and refuses destructive takeover until idle",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          gitMarkers: ["/repo/app/.git"],
          wsRpcHandler: (method) => {
            if (method === "session.active_list") {
              return Effect.succeed({
                sessions: [
                  {
                    id: "hermes-live-1",
                    session_id: "hermes-live-1",
                    source: "cli",
                    status: "running",
                    cwd: "/repo/app",
                  },
                ],
              });
            }
            return Effect.succeed({ sessions: [] });
          },
        });

        // Read-only observation adoption succeeds with readOnlyWhileRunning: true and no mutating import.
        const observed = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "hermes",
            sessionId: "hermes-live-1",
            cwd: "/repo/app",
            running: true,
          });
        }).pipe(Effect.provide(harness.adopterLayer));

        expect(observed.readOnlyWhileRunning).toBe(true);
        expect(observed.domain).toBe("coding");
        expect(harness.acpImportCalls).toHaveLength(0);

        // Even if caller passes running: false, live active_list blocks destructive takeover.
        const takeoverResult = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "hermes",
            sessionId: "hermes-live-1",
            cwd: "/repo/app",
            running: false,
            takeover: true,
          });
        }).pipe(Effect.result, Effect.provide(harness.adopterLayer));

        expect(Result.isFailure(takeoverResult)).toBe(true);
        if (Result.isFailure(takeoverResult)) {
          expect(takeoverResult.failure).toBeInstanceOf(PersonalAgentHubError);
          expect(takeoverResult.failure.code).toBe("conflict");
        }
        expect(harness.acpImportCalls).toHaveLength(0);

        // Claude session flagged running: true also refuses takeover and avoids mutating import.
        const claudeObserved = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "claudeAgent",
            sessionId: "33333333-3333-4333-8333-333333333333",
            cwd: "/repo/app",
            running: true,
          });
        }).pipe(Effect.provide(harness.adopterLayer));

        expect(claudeObserved.readOnlyWhileRunning).toBe(true);
        expect(harness.importerCalls).toHaveLength(0);

        const claudeTakeover = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "claudeAgent",
            sessionId: "33333333-3333-4333-8333-333333333333",
            cwd: "/repo/app",
            running: true,
            takeover: true,
          });
        }).pipe(Effect.result, Effect.provide(harness.adopterLayer));

        expect(Result.isFailure(claudeTakeover)).toBe(true);
        if (Result.isFailure(claudeTakeover)) {
          expect(claudeTakeover.failure.code).toBe("conflict");
        }
      }),
  );

  it.effect(
    "fails with not_found when import produces 0 threads and no existing thread exists, and returns existing shell when already imported",
    () =>
      Effect.gen(function* () {
        const missingHarness = yield* makeHarness({
          gitMarkers: [],
          personalProjectId: ProjectId.make("project-home-work"),
          importResult: { importedCount: 0, skippedCount: 0 },
          threadShells: {},
        });

        const missingResult = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "claudeAgent",
            sessionId: "44444444-4444-4444-8444-444444444444",
            cwd: "/tmp/scratch-notes",
          });
        }).pipe(Effect.result, Effect.provide(missingHarness.adopterLayer));

        expect(Result.isFailure(missingResult)).toBe(true);
        if (Result.isFailure(missingResult)) {
          expect(missingResult.failure).toBeInstanceOf(PersonalAgentHubError);
          expect(missingResult.failure.code).toBe("not_found");
        }

        const existingThreadId = ThreadId.make(
          "import:claudeAgent:55555555-5555-4555-8555-555555555555",
        );
        const existingProjectId = ProjectId.make("project-home-work");
        const existingHarness = yield* makeHarness({
          gitMarkers: [],
          personalProjectId: existingProjectId,
          importResult: { importedCount: 0, skippedCount: 0 },
          threadShells: {
            [existingThreadId]: { id: existingThreadId, projectId: existingProjectId },
          },
        });

        const existingResult = yield* Effect.gen(function* () {
          const adopter = yield* ExternalSessionAdopter.ExternalSessionAdopter;
          return yield* adopter.adoptSession({
            source: "claudeAgent",
            sessionId: "55555555-5555-4555-8555-555555555555",
            cwd: "/tmp/scratch-notes",
          });
        }).pipe(Effect.provide(existingHarness.adopterLayer));

        expect(existingResult).toEqual({
          threadId: existingThreadId,
          projectId: existingProjectId,
          domain: "personal",
          readOnlyWhileRunning: false,
        });
      }),
  );
});

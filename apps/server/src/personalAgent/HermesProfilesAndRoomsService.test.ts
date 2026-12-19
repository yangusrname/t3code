// oxlint-disable effecttsgo/node-builtin-import -- Tests need temp dirs on disk for offline ~/.hermes/profiles fallback and PersonalAgentService tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type HermesGatewayEvent,
  HermesGatewayError,
  HermesGatewayIdentifyResponse,
  ProjectId,
  ProviderInstanceId,
  type ServerSettings,
  type ServerSettingsPatch,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import * as HermesProfilesAndRoomsService from "./HermesProfilesAndRoomsService.ts";
import * as PersonalAgentService from "./PersonalAgentService.ts";

const makeTempDir = Effect.acquireRelease(
  Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-hermes-profiles-"))),
  (dir) =>
    Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => undefined)),
);

interface RecordedWsCall {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

interface RecordedHttpCall {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  readonly purpose?: string;
  readonly profileId?: string;
}

const makeFakeBridge = (options?: {
  readonly status?: "connected" | "offline" | "draining";
  readonly wsHandler?: (
    method: string,
    params?: Record<string, unknown>,
  ) => Effect.Effect<unknown, HermesGatewayError>;
  readonly httpHandler?: (
    input: HermesGatewayBridge.HermesGatewayHttpJsonInput,
  ) => Effect.Effect<unknown, HermesGatewayError>;
}) =>
  Effect.gen(function* () {
    const wsCalls = yield* Ref.make<Array<RecordedWsCall>>([]);
    const httpCalls = yield* Ref.make<Array<RecordedHttpCall>>([]);
    const eventPubSub = yield* PubSub.unbounded<HermesGatewayEvent>();
    const subscribed = yield* Deferred.make<void>();

    const service: HermesGatewayBridge.HermesGatewayBridge["Service"] = {
      getStatus: () => Effect.succeed(options?.status ?? "connected"),
      wsRpc: <Res = unknown>(method: string, params?: Record<string, unknown>) =>
        Ref.update(wsCalls, (prev) => [...prev, { method, ...(params ? { params } : {}) }]).pipe(
          Effect.andThen(
            options?.wsHandler ? options.wsHandler(method, params) : Effect.succeed({} as unknown),
          ),
          Effect.map((result) => result as Res),
        ),
      httpJson: <Res = unknown>(input: HermesGatewayBridge.HermesGatewayHttpJsonInput) =>
        Ref.update(httpCalls, (prev) => [
          ...prev,
          {
            method: input.method,
            path: input.path,
            ...(input.body !== undefined ? { body: input.body } : {}),
            ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
            ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
          },
        ]).pipe(
          Effect.andThen(
            options?.httpHandler ? options.httpHandler(input) : Effect.succeed({} as unknown),
          ),
          Effect.map((result) => result as Res),
        ),
      events: Stream.unwrap(
        Effect.map(PubSub.subscribe(eventPubSub), (subscription) => {
          Deferred.doneUnsafe(subscribed, Exit.void);
          return Stream.fromSubscription(subscription);
        }),
      ),
    };

    return {
      wsCalls,
      httpCalls,
      eventPubSub,
      awaitSubscribed: Deferred.await(subscribed),
      layer: Layer.succeed(HermesGatewayBridge.HermesGatewayBridge, service),
    };
  });

const makeFakeDirectPush = () =>
  Effect.gen(function* () {
    const alerts = yield* Ref.make<Array<DirectPushService.DirectPushAlertInput>>([]);
    const alertReceived = yield* Deferred.make<DirectPushService.DirectPushAlertInput>();

    const service: DirectPushService.DirectPushService["Service"] = {
      registerDevice: () => Effect.die("unused"),
      unregisterDevice: () => Effect.die("unused"),
      getStatus: () => Effect.die("unused"),
      setServiceAccount: () => Effect.die("unused"),
      setFeishuConfig: () => Effect.die("unused"),
      sendTest: () => Effect.die("unused"),
      sendFeishuTest: () => Effect.die("unused"),
      sendAlert: (input) =>
        Ref.update(alerts, (prev) => [...prev, input]).pipe(
          Effect.tap(() => Deferred.succeed(alertReceived, input).pipe(Effect.ignore)),
          Effect.as({ sent: 1, pruned: 0 }),
        ),
      wakeDevice: () => Effect.succeed(false),
      registerOnlineMobile: () => Effect.void,
      unregisterOnlineMobile: () => Effect.void,
      recordDesktopActivity: () => Effect.void,
      start: () => Effect.void,
    };

    return {
      alerts,
      awaitFirstAlert: Deferred.await(alertReceived),
      layer: Layer.succeed(DirectPushService.DirectPushService, service),
    };
  });

const makeTestEnv = (homeDir: string, hermesHome?: string) =>
  Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layerSecureRandom,
    Layer.succeed(HostProcess.HomeDirectory, homeDir),
    Layer.succeed(HostProcess.Environment, {
      PATH: NodePath.join(homeDir, ".local", "bin"),
      ...(hermesHome !== undefined ? { HERMES_HOME: hermesHome } : {}),
    }),
    Layer.succeed(HostProcess.Platform, "linux"),
  );

describe("HermesGatewayIdentifyResponse served_profiles ruling", () => {
  it("decodes both string entries and live { profile_id, home } objects", () => {
    const decode = Schema.decodeUnknownSync(HermesGatewayIdentifyResponse);
    const stringShape = decode({
      instance_id: "gw-1",
      api_origin: "http://127.0.0.1:18789",
      state: "running",
      served_profiles: ["main", "researcher"],
    });
    const objectShape = decode({
      instance_id: "gw-2",
      api_origin: "http://127.0.0.1:18789",
      state: "running",
      served_profiles: [{ profile_id: "/home/user/.hermes", home: "/home/user/.hermes" }],
    });
    expect(stringShape.served_profiles).toEqual(["main", "researcher"]);
    expect(objectShape.served_profiles).toEqual([
      { profile_id: "/home/user/.hermes", home: "/home/user/.hermes" },
    ]);
  });
});

describe("HermesProfilesAndRoomsService", () => {
  it.effect(
    "formats exact WS/REST requests for listProfiles, createProfile, getDelegationRouting, and updateDelegationRouting",
    () =>
      Effect.gen(function* () {
        const homeDir = yield* makeTempDir;
        const fakeBridge = yield* makeFakeBridge({
          wsHandler: (method) => {
            if (method === "profiles.list") {
              return Effect.succeed({
                profiles: [
                  {
                    name: "default",
                    path: NodePath.join(homeDir, ".hermes"),
                    is_default: true,
                    display_name: "Hermes",
                    description: "Main assistant",
                    model: "gpt-5",
                    provider: "openai",
                    skill_count: 12,
                    has_avatar: false,
                  },
                  {
                    name: "researcher",
                    path: NodePath.join(homeDir, ".hermes", "profiles", "researcher"),
                    is_default: false,
                    display_name: "Researcher",
                    description: "Deep research",
                    model: "claude-sonnet-4",
                    provider: "anthropic",
                    skill_count: 4,
                    has_avatar: true,
                  },
                ],
              });
            }
            return Effect.succeed({});
          },
          httpHandler: (input) => {
            if (input.method === "POST" && input.path === "/api/profiles") {
              return Effect.succeed({
                ok: true,
                name: "coder",
                path: NodePath.join(homeDir, ".hermes", "profiles", "coder"),
                model_set: true,
                model_error: null,
                soul_set: true,
                warnings: [],
              });
            }
            if (input.method === "GET" && input.path.startsWith("/api/delegation/routing")) {
              return Effect.succeed({
                configured: "model_map",
                blocked_reason: null,
                backends: [{ name: "default", builtin: true }],
                model_map: { options: [], default: null },
                profile_routes: { profiles: [], default: null },
                profiles: ["default", "researcher"],
              });
            }
            return Effect.succeed({ ok: true });
          },
        });

        const result = yield* Effect.gen(function* () {
          const service = yield* HermesProfilesAndRoomsService.HermesProfilesAndRoomsService;
          const profiles = yield* service.listProfiles({ includeSessions: false });
          const created = yield* service.createProfile({
            name: "coder",
            description: "Coding specialist",
            soul: "# Coder",
            provider: "anthropic",
            model: "claude-sonnet-4",
          });
          const updated = yield* service.updateDelegationRouting({
            profileId: "default",
            backend: "profile_routes",
            modelMap: {
              options: [
                {
                  name: "fast",
                  description: "Fast helper",
                  provider: "openai",
                  model: "gpt-4o-mini",
                },
              ],
              default: "fast",
            },
            profileRoutes: {
              profiles: [{ name: "researcher", description: "Deep web research" }],
              default: "researcher",
            },
          });
          return { profiles, created, updated };
        }).pipe(
          Effect.provide(
            HermesProfilesAndRoomsService.layer.pipe(
              Layer.provide(fakeBridge.layer),
              Layer.provide(makeTestEnv(homeDir)),
            ),
          ),
        );

        expect(result.profiles.source).toBe("gateway");
        expect(result.profiles.profiles.map((p) => p.name)).toEqual(["default", "researcher"]);
        expect(result.created.ok).toBe(true);
        expect(result.created.name).toBe("coder");
        expect(result.updated.configured).toBe("model_map");

        const wsCalls = yield* Ref.get(fakeBridge.wsCalls);
        expect(wsCalls).toContainEqual({
          method: "profiles.list",
          params: { include_sessions: false },
        });

        const httpCalls = yield* Ref.get(fakeBridge.httpCalls);
        expect(httpCalls[0]).toEqual({
          method: "POST",
          path: "/api/profiles",
          purpose: "native-profile-create",
          body: {
            name: "coder",
            description: "Coding specialist",
            soul: "# Coder",
            provider: "anthropic",
            model: "claude-sonnet-4",
          },
        });
        expect(httpCalls[1]).toEqual({
          method: "PUT",
          path: "/api/delegation/backends/model_map",
          purpose: "native-http",
          body: {
            options: [
              {
                name: "fast",
                description: "Fast helper",
                provider: "openai",
                model: "gpt-4o-mini",
              },
            ],
            default: "fast",
          },
        });
        expect(httpCalls[2]).toEqual({
          method: "PUT",
          path: "/api/delegation/backends/profile_routes",
          purpose: "native-http",
          body: {
            profiles: [{ name: "researcher", description: "Deep web research" }],
            default: "researcher",
          },
        });
        expect(httpCalls[3]).toEqual({
          method: "PUT",
          path: "/api/delegation/backend",
          purpose: "native-http",
          body: { backend: "profile_routes" },
        });
        expect(httpCalls[4]).toEqual({
          method: "GET",
          path: "/api/delegation/routing",
          purpose: "native-http",
        });
      }),
  );

  it.effect(
    "falls back to scanning ~/.hermes and ~/.hermes/profiles/* when gateway is offline",
    () =>
      Effect.gen(function* () {
        const homeDir = yield* makeTempDir;
        const hermesDir = NodePath.join(homeDir, ".hermes");
        const researcherDir = NodePath.join(hermesDir, "profiles", "researcher");
        yield* Effect.promise(() => NodeFSP.mkdir(researcherDir, { recursive: true }));
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(researcherDir, "profile.yaml"),
            "display_name: Researcher\ndescription: Finds papers\n",
          ),
        );

        const fakeBridge = yield* makeFakeBridge({ status: "offline" });

        const listed = yield* Effect.gen(function* () {
          const service = yield* HermesProfilesAndRoomsService.HermesProfilesAndRoomsService;
          return yield* service.listProfiles({});
        }).pipe(
          Effect.provide(
            HermesProfilesAndRoomsService.layer.pipe(
              Layer.provide(fakeBridge.layer),
              Layer.provide(makeTestEnv(homeDir)),
            ),
          ),
        );

        expect(listed.source).toBe("filesystem");
        expect(listed.profiles.map((p) => p.name)).toEqual(["default", "researcher"]);
        expect(listed.profiles[0]?.isDefault).toBe(true);
        expect(listed.profiles[1]?.displayName).toBe("Researcher");
        expect(listed.profiles[1]?.description).toBe("Finds papers");
        expect(yield* Ref.get(fakeBridge.wsCalls)).toHaveLength(0);
      }),
  );

  it.effect(
    "calls groups.create followed by groups.context when creating a Lead-routed room, maps live log cursors, and forwards groups.changed transitions to DirectPushService",
    () =>
      Effect.gen(function* () {
        const homeDir = yield* makeTempDir;
        const fakeDirectPush = yield* makeFakeDirectPush();
        const secondAlertReceived = yield* Deferred.make<DirectPushService.DirectPushAlertInput>();
        let roomStateCallCount = 0;

        const trackingPushService: DirectPushService.DirectPushService["Service"] = {
          registerDevice: () => Effect.die("unused"),
          unregisterDevice: () => Effect.die("unused"),
          getStatus: () => Effect.die("unused"),
          setServiceAccount: () => Effect.die("unused"),
          setFeishuConfig: () => Effect.die("unused"),
          sendTest: () => Effect.die("unused"),
          sendFeishuTest: () => Effect.die("unused"),
          sendAlert: (input) =>
            Ref.updateAndGet(fakeDirectPush.alerts, (prev) => [...prev, input]).pipe(
              Effect.tap((all) =>
                all.length === 2
                  ? Deferred.succeed(secondAlertReceived, input).pipe(Effect.ignore)
                  : Effect.void,
              ),
              Effect.as({ sent: 1, pruned: 0 }),
            ),
          wakeDevice: () => Effect.succeed(false),
          registerOnlineMobile: () => Effect.void,
          unregisterOnlineMobile: () => Effect.void,
          recordDesktopActivity: () => Effect.void,
          start: () => Effect.void,
        };

        const fakeBridge = yield* makeFakeBridge({
          wsHandler: (method, params) => {
            if (method === "groups.create") {
              return Effect.succeed({
                room: {
                  room_id: params?.room_id,
                  name: params?.name,
                  members: params?.members ?? [],
                  updated_at: 100,
                },
              });
            }
            if (method === "groups.context") {
              return Effect.succeed({
                routing: params?.routing,
                lead_member_id: params?.lead_member_id,
              });
            }
            if (method === "groups.list_all") {
              return Effect.succeed({ rooms: [], next_offset: null, unread_profiles: [] });
            }
            if (method === "groups.log") {
              return Effect.succeed({
                events: [{ seq: 1 }, { seq: 2 }],
                cursor: 2,
                latest_seq: 5,
                has_more: true,
              });
            }
            if (method === "groups.state") {
              roomStateCallCount += 1;
              if (roomStateCallCount === 1) {
                return Effect.succeed({
                  room: { room_id: params?.room_id, name: "War Room" },
                  driver_status: {
                    running: true,
                    working: true,
                    pending_actions: [
                      {
                        kind: "approval",
                        member_id: "researcher",
                        task_id: "task-1",
                        execution_generation: 1,
                        request_id: "req-1",
                        summary: "Researcher needs approval to run shell command",
                      },
                    ],
                  },
                });
              }
              return Effect.succeed({
                room: { room_id: params?.room_id, name: "War Room" },
                driver_status: {
                  running: true,
                  working: false,
                  pending_actions: [],
                },
              });
            }
            if (method === "groups.send") {
              return Effect.succeed({
                accepted: true,
                driver_started: true,
                client_event_id: params?.event_id,
                event: { seq: 1 },
              });
            }
            if (method === "groups.stop") {
              return Effect.succeed({ cancelled: true });
            }
            if (method === "groups.approve") {
              return Effect.succeed({ approved: true, result: { ok: true } });
            }
            return Effect.succeed({});
          },
        });

        const result = yield* Effect.gen(function* () {
          const service = yield* HermesProfilesAndRoomsService.HermesProfilesAndRoomsService;
          const alertsFiber = yield* Effect.forkScoped(Deferred.await(secondAlertReceived));
          yield* fakeBridge.awaitSubscribed;

          const created = yield* service.createRoom({
            name: "War Room",
            members: ["main", "researcher"],
            routing: "lead",
            leadMemberId: "main",
            purpose: "Coordinate research",
          });
          const sent = yield* service.sendRoomMessage({
            roomId: created.room.roomId,
            text: "Start synthesis",
          });
          const log = yield* service.getRoomLog({
            roomId: created.room.roomId,
            sinceSeq: 0,
            limit: 50,
          });
          const stopped = yield* service.stopRoom({ roomId: created.room.roomId });
          const approved = yield* service.approveRoomRequest({
            roomId: created.room.roomId,
            memberId: "researcher",
            taskId: "task-1",
            executionGeneration: 1,
            choice: "once",
            requestId: "req-1",
          });

          // First broadcast triggers groups.state -> urgent approval alert.
          yield* PubSub.publish(fakeBridge.eventPubSub, {
            method: "groups.changed",
            params: {
              room_ids: [created.room.roomId],
              broadcast_id: "b-1",
            },
            receivedAt: "2026-12-19T05:00:00.000Z",
          });
          // Duplicate broadcast_id must be ignored without calling groups.state again.
          yield* PubSub.publish(fakeBridge.eventPubSub, {
            method: "groups.changed",
            params: {
              room_ids: [created.room.roomId],
              broadcast_id: "b-1",
            },
            receivedAt: "2026-12-19T05:00:01.000Z",
          });
          // Second broadcast transitions working: true -> false with no pending approvals -> routine completion alert.
          yield* PubSub.publish(fakeBridge.eventPubSub, {
            method: "groups.changed",
            params: {
              room_ids: [created.room.roomId],
              broadcast_id: "b-2",
            },
            receivedAt: "2026-12-19T05:00:02.000Z",
          });
          yield* Fiber.join(alertsFiber);

          const alerts = yield* Ref.get(fakeDirectPush.alerts);
          return { created, sent, log, stopped, approved, alerts };
        }).pipe(
          Effect.provide(
            HermesProfilesAndRoomsService.layer.pipe(
              Layer.provide(fakeBridge.layer),
              Layer.provide(
                Layer.succeed(DirectPushService.DirectPushService, trackingPushService),
              ),
              Layer.provide(makeTestEnv(homeDir)),
            ),
          ),
        );

        expect(result.created.routingApplied).toBe(true);
        expect(result.created.room.routing).toBe("lead");
        expect(result.created.room.leadMemberId).toBe("default");
        expect(result.sent.accepted).toBe(true);
        expect(result.log).toEqual({
          roomId: result.created.room.roomId,
          events: [{ seq: 1 }, { seq: 2 }],
          nextSeq: 2,
          latestSeq: 5,
          hasMore: true,
        });
        expect(result.stopped.cancelled).toBe(true);
        expect(result.approved.approved).toBe(true);

        expect(roomStateCallCount).toBe(2);
        expect(result.alerts).toHaveLength(2);
        expect(result.alerts[0]?.priority).toBe("urgent");
        expect(result.alerts[0]?.title).toContain("War Room");
        expect(result.alerts[0]?.message).toContain("Researcher needs approval");
        expect(result.alerts[1]?.priority).toBe("routine");
        expect(result.alerts[1]?.title).toContain("War Room");

        const wsCalls = yield* Ref.get(fakeBridge.wsCalls);
        expect(wsCalls[0]?.method).toBe("groups.create");
        expect(wsCalls[0]?.params).toMatchObject({
          room_id: result.created.room.roomId,
          name: "War Room",
          members: [
            { member_id: "default", profile: "default", handle: "default" },
            { member_id: "researcher", profile: "researcher", handle: "researcher" },
          ],
        });
        expect(wsCalls[1]?.method).toBe("groups.context");
        expect(wsCalls[1]?.params).toMatchObject({
          room_id: result.created.room.roomId,
          purpose: "Coordinate research",
          notes: "",
          routing: "lead",
          lead_member_id: "default",
        });
        expect(wsCalls[2]?.method).toBe("groups.send");
        expect(wsCalls[2]?.params?.payload).toMatchObject({ text: "Start synthesis" });
        expect(wsCalls[3]?.method).toBe("groups.log");
        expect(wsCalls[4]?.method).toBe("groups.stop");
        expect(wsCalls[5]?.method).toBe("groups.approve");
        expect(wsCalls[5]?.params).toMatchObject({
          room_id: result.created.room.roomId,
          member_id: "researcher",
          task_id: "task-1",
          execution_generation: 1,
          choice: "once",
          request_id: "req-1",
        });
      }),
  );
});

describe("PersonalAgentService multi-profile provisioning", () => {
  it.effect(
    "ensure({ profileId: 'researcher', createNew: true }) registers acp-hermes-researcher with HERMES_HOME and preserves sibling primary thread",
    () =>
      Effect.gen(function* () {
        const homeDir = yield* makeTempDir;
        const binDir = NodePath.join(homeDir, ".local", "bin");
        const hermesBin = NodePath.join(binDir, "hermes");
        yield* Effect.promise(() => NodeFSP.mkdir(binDir, { recursive: true }));
        yield* Effect.promise(() => NodeFSP.writeFile(hermesBin, "#!/bin/sh\n", { mode: 0o755 }));

        const existingPrimaryThreadId = ThreadId.make("personal-primary-1");
        const existingProjectId = ProjectId.make("personal-agent-proj-1");
        const initialSettings: ServerSettings = {
          ...DEFAULT_SERVER_SETTINGS,
          personalAgent: {
            ...DEFAULT_SERVER_SETTINGS.personalAgent,
            enabled: true,
            displayName: "Hermes",
            providerInstanceId: ProviderInstanceId.make("acp-hermes"),
            projectId: existingProjectId,
            threadId: existingPrimaryThreadId,
            workspacePath: NodePath.join(homeDir, "work"),
          },
        };

        const settingsRef = yield* Ref.make<ServerSettings>(initialSettings);
        const dispatchedCommands = yield* Ref.make<Array<Record<string, unknown>>>([]);

        const fakeSettingsService = {
          getSettings: Ref.get(settingsRef),
          updateSettings: (patch: ServerSettingsPatch) =>
            Ref.updateAndGet(
              settingsRef,
              (current) =>
                ({
                  ...current,
                  ...patch,
                  personalAgent: {
                    ...current.personalAgent,
                    ...patch.personalAgent,
                  },
                  providerInstances: patch.providerInstances ?? current.providerInstances,
                }) as ServerSettings,
            ),
        } as unknown as ServerSettingsService.ServerSettingsService["Service"];

        const fakeProjects = {
          getById: (id: ProjectId) =>
            id === existingProjectId
              ? Effect.succeedSome({
                  id: existingProjectId,
                  title: "Hermes",
                  workspaceRoot: NodePath.join(homeDir, "work"),
                })
              : Effect.succeedNone,
          getByWorkspaceRoot: (workspaceRoot: string) =>
            workspaceRoot === NodePath.join(homeDir, "work")
              ? Effect.succeedSome({
                  id: existingProjectId,
                  title: "Hermes",
                  workspaceRoot,
                })
              : Effect.succeedNone,
        } as unknown as ProjectService.ProjectService["Service"];

        const fakeThreads: ThreadManagement.ThreadManagementService["Service"] = {
          dispatch: (command: Record<string, unknown>) =>
            Ref.update(dispatchedCommands, (prev) => [...prev, command]).pipe(
              Effect.as({} as never),
            ),
          getThreadSnapshot: () => Effect.die("should not reuse sibling thread"),
        } as unknown as ThreadManagement.ThreadManagementService["Service"];

        const ensured = yield* Effect.gen(function* () {
          const personalAgent = yield* PersonalAgentService.PersonalAgentService;
          return yield* personalAgent.ensure({
            profileId: "researcher",
            createNew: true,
          });
        }).pipe(
          Effect.provide(
            PersonalAgentService.layer.pipe(
              Layer.provide(
                Layer.succeed(ServerSettingsService.ServerSettingsService, fakeSettingsService),
              ),
              Layer.provide(Layer.succeed(ProjectService.ProjectService, fakeProjects)),
              Layer.provide(Layer.succeed(ThreadManagement.ThreadManagementService, fakeThreads)),
              Layer.provide(makeTestEnv(homeDir)),
            ),
          ),
        );

        const expectedInstanceId = ProviderInstanceId.make("acp-hermes-researcher");
        const expectedProfileHome = NodePath.join(homeDir, ".hermes", "profiles", "researcher");

        expect(ensured.created).toBe(true);
        expect(ensured.configuredHermesProvider).toBe(true);
        expect(ensured.providerInstanceId).toBe(expectedInstanceId);
        expect(ensured.threadId).not.toBe(existingPrimaryThreadId);

        const savedSettings = yield* Ref.get(settingsRef);
        // Primary sibling thread binding must stay intact.
        expect(savedSettings.personalAgent.threadId).toBe(existingPrimaryThreadId);
        expect(savedSettings.personalAgent.providerInstanceId).toBe(
          ProviderInstanceId.make("acp-hermes"),
        );

        const instance = savedSettings.providerInstances[expectedInstanceId];
        expect(instance).toBeDefined();
        expect(instance?.environment).toEqual([
          { name: "HERMES_HOME", value: expectedProfileHome, sensitive: false },
        ]);

        const commands = yield* Ref.get(dispatchedCommands);
        expect(commands.some((c) => c.type === "thread.archive")).toBe(false);
        expect(
          commands.some((c) => c.type === "thread.create" && c.threadId === ensured.threadId),
        ).toBe(true);
        expect(
          commands.some(
            (c) =>
              c.type === "thread.auto-settle.set" &&
              c.threadId === ensured.threadId &&
              c.enabled === false,
          ),
        ).toBe(true);
      }),
  );
});

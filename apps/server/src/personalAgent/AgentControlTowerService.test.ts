import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  type HermesGatewayEvent,
  HermesGatewayError,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  type SecretRequestAnswerInput,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as AgentControlTowerService from "./AgentControlTowerService.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";

interface RecordedWsCall {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

function buildThreadShell(input: {
  readonly id: ThreadId;
  readonly title: string;
  readonly status: OrchestrationV2ThreadShell["status"];
  readonly activityRunStatus?: OrchestrationV2ThreadShell["activityRunStatus"];
  readonly pendingRuntimeRequest?: {
    readonly id: RuntimeRequestId;
    readonly kind: "command" | "user_input";
    readonly blocking?: boolean;
    readonly createdAtIso: string;
  } | null;
  readonly updatedAtIso: string;
}): OrchestrationV2ThreadShell {
  const updatedAt = DateTime.makeUnsafe(input.updatedAtIso);
  return {
    id: input.id,
    projectId: ProjectId.make("project-1"),
    title: input.title,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      relationshipToParent: null,
      parentThreadId: null,
      rootThreadId: input.id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    activityRunStatus: input.activityRunStatus ?? null,
    status: input.status,
    pendingRuntimeRequest: input.pendingRuntimeRequest
      ? {
          id: input.pendingRuntimeRequest.id,
          kind: input.pendingRuntimeRequest.kind,
          ...(input.pendingRuntimeRequest.blocking !== undefined
            ? { blocking: input.pendingRuntimeRequest.blocking }
            : {}),
          createdAt: DateTime.makeUnsafe(input.pendingRuntimeRequest.createdAtIso),
        }
      : null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: updatedAt,
    updatedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    createdBy: "user",
    creationSource: "web",
  } as unknown as OrchestrationV2ThreadShell;
}

const makeHarness = (options?: {
  readonly status?: "connected" | "offline" | "draining";
  readonly servedProfiles?: ReadonlyArray<string>;
  readonly shells?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly threadRecordsById?: Readonly<
    Record<
      string,
      {
        readonly runs: ReadonlyArray<{ readonly id: string; readonly status: string }>;
        readonly turnItems: ReadonlyArray<Record<string, unknown>>;
      }
    >
  >;
  readonly wsHandler?: (
    method: string,
    params?: Record<string, unknown>,
  ) => Effect.Effect<unknown, HermesGatewayError>;
}) =>
  Effect.gen(function* () {
    const wsCalls = yield* Ref.make<Array<RecordedWsCall>>([]);
    const dispatchedCommands = yield* Ref.make<Array<OrchestrationV2Command>>([]);
    const sentSteers = yield* Ref.make<Array<ThreadManagement.ThreadManagementSendInput>>([]);
    const sentInterrupts = yield* Ref.make<Array<ThreadManagement.ThreadManagementInterruptInput>>(
      [],
    );
    const secretAnswers = yield* Ref.make<Array<SecretRequestAnswerInput>>([]);
    const alerts = yield* Ref.make<Array<DirectPushService.DirectPushAlertInput>>([]);
    const eventPubSub = yield* PubSub.unbounded<HermesGatewayEvent>();
    const subscribed = yield* Deferred.make<void>();
    const statusRef = yield* Ref.make<"connected" | "offline" | "draining">(
      options?.status ?? "connected",
    );

    const bridgeService: HermesGatewayBridge.HermesGatewayBridge["Service"] = {
      getStatus: () => Ref.get(statusRef),
      ...(options?.servedProfiles !== undefined
        ? { getServedProfiles: () => Effect.succeed(options.servedProfiles!) }
        : {}),
      wsRpc: <Res = unknown>(method: string, params?: Record<string, unknown>) =>
        Ref.update(wsCalls, (prev) => [...prev, { method, ...(params ? { params } : {}) }]).pipe(
          Effect.andThen(
            options?.wsHandler ? options.wsHandler(method, params) : Effect.succeed({} as unknown),
          ),
          Effect.map((result) => result as Res),
        ),
      httpJson: () =>
        Effect.fail(
          new HermesGatewayError({
            code: "offline",
            detail: "HTTP not used in test",
          }),
        ),
      events: Stream.unwrap(
        Effect.map(PubSub.subscribe(eventPubSub), (subscription) =>
          Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
            Stream.flatMap(() => Stream.fromSubscription(subscription)),
          ),
        ),
      ),
    };

    const threadsService = {
      getShellSnapshot: (opts?: { readonly threadIds?: ReadonlyArray<ThreadId> }) => {
        const all = options?.shells ?? [];
        const filtered =
          opts?.threadIds !== undefined
            ? all.filter((shell) => opts.threadIds!.includes(shell.id))
            : all;
        return Effect.succeed({
          snapshotSequence: 1,
          threads: filtered,
        });
      },
      getThreadRecords: (threadId: ThreadId) =>
        Effect.succeed(
          options?.threadRecordsById?.[threadId] ?? {
            runs: [],
            turnItems: [],
          },
        ),
      dispatch: (command: OrchestrationV2Command) =>
        Ref.update(dispatchedCommands, (prev) => [...prev, command]).pipe(
          Effect.as({
            commandId: command.commandId,
            sequence: 1,
            replayed: false,
            events: [],
          }),
        ),
      sendToThread: (input: ThreadManagement.ThreadManagementSendInput) =>
        Ref.update(sentSteers, (prev) => [...prev, input]).pipe(
          Effect.as({
            dispatch: { commandId: input.commandId, sequence: 2, replayed: false, events: [] },
            message: {} as never,
            run: {} as never,
            turnItem: null,
            delivery: "steered" as const,
          }),
        ),
      interruptThread: (input: ThreadManagement.ThreadManagementInterruptInput) =>
        Ref.update(sentInterrupts, (prev) => [...prev, input]).pipe(
          Effect.as({
            type: "interrupt_requested" as const,
            run: {} as never,
            dispatch: { commandId: input.commandId, sequence: 3, replayed: false, events: [] },
          }),
        ),
    } as unknown as ThreadManagement.ThreadManagementService["Service"];

    const pushService = {
      sendAlert: (input: DirectPushService.DirectPushAlertInput) =>
        Ref.update(alerts, (prev) => [...prev, input]).pipe(Effect.as({ sent: 1, pruned: 0 })),
    } as unknown as DirectPushService.DirectPushService["Service"];

    const secretRequestsService = {
      answer: (input: SecretRequestAnswerInput) =>
        Ref.update(secretAnswers, (prev) => [...prev, input]),
    } as unknown as SecretRequests.SecretRequests["Service"];

    const deps = Layer.mergeAll(
      Layer.succeed(HermesGatewayBridge.HermesGatewayBridge, bridgeService),
      Layer.succeed(ThreadManagement.ThreadManagementService, threadsService),
      Layer.succeed(DirectPushService.DirectPushService, pushService),
      Layer.succeed(SecretRequests.SecretRequests, secretRequestsService),
    ).pipe(Layer.provideMerge(NodeCrypto.layer));

    const layer = AgentControlTowerService.layer.pipe(Layer.provideMerge(deps));

    return {
      layer,
      wsCalls,
      dispatchedCommands,
      sentSteers,
      sentInterrupts,
      secretAnswers,
      alerts,
      subscribed,
      publishEvent: (event: HermesGatewayEvent) => PubSub.publish(eventPubSub, event),
      setStatus: (status: "connected" | "offline" | "draining") => Ref.set(statusRef, status),
    };
  });

describe("AgentControlTowerService", () => {
  it("filters local/automation Hermes session sources and rejects IM platforms", () => {
    for (const allowed of ["local", "acp", "cli", "tui", "cron", "tool", "kanban", "oneshot"]) {
      expect(AgentControlTowerService.isAllowedLocalHermesSessionSource(allowed)).toBe(true);
    }
    for (const rejected of [
      "weixin",
      "qqbot",
      "telegram",
      "discord",
      "slack",
      "whatsapp",
      "whatsapp_cloud",
      "",
      null,
      undefined,
    ]) {
      expect(AgentControlTowerService.isAllowedLocalHermesSessionSource(rejected)).toBe(false);
    }
  });

  it.effect(
    "merges T3 pendingRuntimeRequest and Hermes approval.pending + live clarify across served profiles sorted with urgent first, without calling subagent.tail",
    () =>
      Effect.gen(function* () {
        const blockingThreadId = ThreadId.make("thread-urgent");
        const asyncThreadId = ThreadId.make("thread-async");
        const shells = [
          buildThreadShell({
            id: asyncThreadId,
            title: "Async Question Thread",
            status: "running",
            activityRunStatus: "running",
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("req-async"),
              kind: "user_input",
              blocking: false,
              createdAtIso: "2026-12-19T05:59:00.000Z",
            },
            updatedAtIso: "2026-12-19T05:59:00.000Z",
          }),
          buildThreadShell({
            id: blockingThreadId,
            title: "Blocking Approval Thread",
            status: "waiting",
            activityRunStatus: "waiting",
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("req-blocking"),
              kind: "command",
              blocking: true,
              createdAtIso: "2026-12-19T05:55:00.000Z",
            },
            updatedAtIso: "2026-12-19T05:55:00.000Z",
          }),
        ];

        const harness = yield* makeHarness({
          shells,
          servedProfiles: ["main", "ops"],
          wsHandler: (method, params) => {
            if (method === "profiles.list") {
              return Effect.succeed({
                profiles: [{ name: "main" }, { name: "ops" }, { name: "unserved-meta" }],
              });
            }
            if (method === "session.resume") {
              if (params?.session_id === "sess-ops-1" && params?.profile === "ops") {
                return Effect.succeed({
                  session_id: "sess-ops-1",
                  execution_generation: 11,
                  prompts: [
                    {
                      kind: "approval",
                      prompt_id: "apr-ops-1",
                      execution_generation: 11,
                      command: "systemctl restart app",
                      description: "Restart service",
                      choices: ["once", "deny", "always"],
                    },
                  ],
                });
              }
              return Effect.succeed({ session_id: params?.session_id, execution_generation: 1 });
            }
            if (method === "session.active_list") {
              if (params?.profile === "ops") {
                return Effect.succeed({
                  sessions: [
                    {
                      id: "sess-ops-1",
                      title: "Ops Deploy",
                      source: "cli",
                      status: "waiting",
                      model: "gpt-5",
                      last_active: 1797659800,
                    },
                    {
                      id: "sess-ops-weixin",
                      title: "Weixin Chat",
                      source: "weixin",
                      status: "waiting",
                      model: "gpt-5",
                      last_active: 1797659800,
                    },
                    {
                      id: "sess-ops-qq",
                      title: "QQ Bot",
                      source: "qqbot",
                      status: "working",
                      model: "gpt-5",
                      last_active: 1797659800,
                    },
                  ],
                });
              }
              return Effect.succeed({
                sessions: [
                  {
                    id: "sess-main-1",
                    title: "Main Coding",
                    source: "local",
                    status: "waiting",
                    model: "claude-sonnet",
                    last_active: 1797659700,
                  },
                ],
              });
            }
            if (method === "approval.pending") {
              if (params?.session_id === "sess-ops-1" && params?.profile === "ops") {
                return Effect.succeed({
                  approvals: [
                    {
                      request_id: "apr-ops-1",
                      command: "systemctl restart app",
                      description: "Restart service",
                      choices: ["once", "deny", "always"],
                      allow_permanent: true,
                    },
                  ],
                });
              }
              return Effect.succeed({ approvals: [] });
            }
            if (method === "subagent.list") {
              if (params?.session_id === "sess-main-1") {
                return Effect.succeed({
                  subagents: [
                    {
                      subagent_id: "sub-1",
                      parent_id: null,
                      depth: 1,
                      goal: "Run lint checks",
                      model: "claude-haiku",
                      started_at: 1797659600,
                      status: "running",
                      tool_count: 4,
                      last_tool: "shell",
                      accepting_steer: true,
                      child_session_id: "child-1",
                    },
                  ],
                  delegations: [],
                });
              }
              return Effect.succeed({ subagents: [], delegations: [] });
            }
            if (method === "process.list") {
              if (params?.session_id === "sess-ops-1") {
                return Effect.succeed({
                  processes: [
                    {
                      session_id: "proc-1",
                      command: "tail -f /var/log/app.log",
                      status: "running",
                      exit_code: null,
                      started_epoch: 1797659500,
                    },
                  ],
                });
              }
              return Effect.succeed({ processes: [] });
            }
            if (method === "subagent.tail") {
              return Effect.fail(
                new HermesGatewayError({
                  code: "protocol",
                  detail: "subagent.tail must not be called in getSnapshot",
                }),
              );
            }
            return Effect.succeed({});
          },
        });

        yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;
          yield* Deferred.await(harness.subscribed);

          yield* harness.publishEvent({
            method: "event",
            params: {
              type: "clarify.request",
              session_id: "sess-main-1",
              profile: "main",
              execution_generation: 7,
              payload: {
                kind: "clarify",
                prompt_id: "clar-main-1",
                execution_generation: 7,
                question: "Which target environment?",
                choices: ["staging", "prod"],
                multi_select: false,
              },
            },
            receivedAt: "2026-12-19T05:58:00.000Z",
          });
          // Let the forked event fiber drain the published event deterministically.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const snapshot = yield* tower.getSnapshot();
          expect(snapshot.gatewayStatus).toBe("connected");
          expect(snapshot.servedProfiles).toEqual(["main", "ops"]);
          expect(snapshot.externalSessions).toEqual([]);

          // Urgent items must all precede non-urgent items
          const firstNonUrgent = snapshot.needsYou.findIndex((item) => !item.urgent);
          expect(firstNonUrgent).toBeGreaterThan(0);
          expect(snapshot.needsYou.slice(0, firstNonUrgent).every((item) => item.urgent)).toBe(
            true,
          );
          expect(snapshot.needsYou.slice(firstNonUrgent).every((item) => !item.urgent)).toBe(true);

          const kinds = snapshot.needsYou.map((item) => item.kind);
          expect(kinds).toContain("hermes_approval");
          expect(kinds).toContain("hermes_clarify");
          expect(kinds).toContain("t3_runtime_request");

          const opsApproval = snapshot.needsYou.find((item) => item.promptId === "apr-ops-1");
          expect(opsApproval?.profileId).toBe("ops");
          expect(opsApproval?.allowPermanent).toBe(true);
          expect(opsApproval?.executionGeneration).toBe(11);

          const mainClarify = snapshot.needsYou.find((item) => item.promptId === "clar-main-1");
          expect(mainClarify?.profileId).toBe("main");
          expect(mainClarify?.executionGeneration).toBe(7);
          expect(mainClarify?.choices).toEqual(["staging", "prod"]);

          // IM sessions must be excluded from sessions list
          const sessionIds = snapshot.sessions.map((s) => s.sessionId).filter(Boolean);
          expect(sessionIds).toContain("sess-main-1");
          expect(sessionIds).toContain("sess-ops-1");
          expect(sessionIds).not.toContain("sess-ops-weixin");
          expect(sessionIds).not.toContain("sess-ops-qq");

          // Verify subagents and processes attached
          const mainSession = snapshot.sessions.find((s) => s.sessionId === "sess-main-1");
          expect(mainSession?.subagents).toHaveLength(1);
          expect(mainSession?.subagents[0]?.subagentId).toBe("sub-1");
          expect(mainSession?.runningSubagentsCount).toBe(1);

          const opsSession = snapshot.sessions.find((s) => s.sessionId === "sess-ops-1");
          expect(opsSession?.processes).toHaveLength(1);
          expect(opsSession?.processes[0]?.processId).toBe("proc-1");
          expect(opsSession?.runningProcessesCount).toBe(1);

          // subagent.tail must NEVER be called during getSnapshot
          const calls = yield* Ref.get(harness.wsCalls);
          expect(calls.some((call) => call.method === "subagent.tail")).toBe(false);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "dispatches exact canonical parameters for hermes_approval, hermes_clarify, hermes_room_approval, t3_runtime_request, and t3_secret_request",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-1");
        const harness = yield* makeHarness({
          wsHandler: (method) => {
            if (method === "approval.respond" || method === "clarify.respond") {
              return Effect.succeed({ status: "resolved", prompt_id: "p-1" });
            }
            if (method === "groups.approve") {
              return Effect.succeed({ approved: true });
            }
            return Effect.succeed({});
          },
        });

        yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;

          const r1 = yield* tower.respondNeedsYou({
            kind: "hermes_approval",
            profileId: "main",
            sessionId: "sess-1",
            executionGeneration: 3,
            promptId: "apr-1",
            choice: "once",
          });
          expect(r1).toEqual({ resolved: true });

          const r2 = yield* tower.respondNeedsYou({
            kind: "hermes_approval",
            profileId: "ops",
            sessionId: "sess-2",
            executionGeneration: 4,
            promptId: "apr-2",
            choice: "always",
          });
          expect(r2).toEqual({ resolved: true });

          const r3 = yield* tower.respondNeedsYou({
            kind: "hermes_clarify",
            profileId: "default",
            sessionId: "sess-3",
            executionGeneration: 5,
            promptId: "clar-1",
            answer: "staging",
          });
          expect(r3).toEqual({ resolved: true });

          const r4 = yield* tower.respondNeedsYou({
            kind: "hermes_room_approval",
            roomId: "room-1",
            memberId: "ops",
            taskId: "task-1",
            executionGeneration: 2,
            choice: "once",
            requestId: "req-room-1",
          });
          expect(r4).toEqual({ resolved: true });

          const r5 = yield* tower.respondNeedsYou({
            kind: "t3_runtime_request",
            threadId,
            requestId: RuntimeRequestId.make("rt-1"),
            decision: "accept",
          });
          expect(r5).toEqual({ resolved: true });

          const r6 = yield* tower.respondNeedsYou({
            kind: "t3_secret_request",
            threadId,
            turnItemId: TurnItemId.make("item-1"),
            answer: { type: "decline" },
          });
          expect(r6).toEqual({ resolved: true });

          const calls = yield* Ref.get(harness.wsCalls);
          const approvalMain = calls.find(
            (c) => c.method === "approval.respond" && c.params?.session_id === "sess-1",
          );
          // Hermes treats "main" as a named profile under profiles/main; only "default" omits profile.
          expect(Object.keys(approvalMain?.params ?? {}).sort()).toEqual([
            "choice",
            "execution_generation",
            "profile",
            "prompt_id",
            "session_id",
          ]);
          expect(approvalMain?.params).toEqual({
            profile: "main",
            session_id: "sess-1",
            execution_generation: 3,
            prompt_id: "apr-1",
            choice: "once",
          });

          const approvalOps = calls.find(
            (c) => c.method === "approval.respond" && c.params?.session_id === "sess-2",
          );
          expect(Object.keys(approvalOps?.params ?? {}).sort()).toEqual([
            "choice",
            "execution_generation",
            "profile",
            "prompt_id",
            "session_id",
          ]);
          expect(approvalOps?.params).toEqual({
            profile: "ops",
            session_id: "sess-2",
            execution_generation: 4,
            prompt_id: "apr-2",
            choice: "always",
          });

          const clarifyCall = calls.find((c) => c.method === "clarify.respond");
          expect(Object.keys(clarifyCall?.params ?? {}).sort()).toEqual([
            "answer",
            "execution_generation",
            "prompt_id",
            "session_id",
          ]);
          expect(clarifyCall?.params).toEqual({
            session_id: "sess-3",
            execution_generation: 5,
            prompt_id: "clar-1",
            answer: "staging",
          });

          const roomApprove = calls.find((c) => c.method === "groups.approve");
          expect(roomApprove?.params).toEqual({
            room_id: "room-1",
            member_id: "ops",
            task_id: "task-1",
            execution_generation: 2,
            choice: "once",
            request_id: "req-room-1",
          });

          const commands = yield* Ref.get(harness.dispatchedCommands);
          expect(commands).toHaveLength(1);
          expect(commands[0]?.type).toBe("runtime-request.respond");
          if (commands[0]?.type === "runtime-request.respond") {
            expect(commands[0].threadId).toBe(threadId);
            expect(commands[0].requestId).toBe(RuntimeRequestId.make("rt-1"));
            expect(commands[0].decision).toBe("accept");
            expect(commands[0].createdBy).toBe("user");
            expect(commands[0].creationSource).toBe("server");
          }

          const secrets = yield* Ref.get(harness.secretAnswers);
          expect(secrets).toEqual([
            {
              threadId,
              turnItemId: TurnItemId.make("item-1"),
              answer: { type: "decline" },
            },
          ]);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "deduplicates urgent DirectPushService.sendAlert calls across gateway reconnect snapshots",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          wsHandler: (method) => {
            if (method === "profiles.list") {
              return Effect.succeed({ profiles: [{ name: "main" }] });
            }
            if (method === "session.active_list") {
              return Effect.succeed({
                sessions: [
                  {
                    id: "sess-1",
                    title: "Main",
                    source: "local",
                    status: "waiting",
                    model: "claude-sonnet",
                    last_active: 1797659800,
                  },
                ],
              });
            }
            if (method === "approval.pending") {
              return Effect.succeed({
                approvals: [
                  {
                    request_id: "apr-dup",
                    command: "rm -rf /tmp/foo",
                    description: "Remove temp dir",
                    choices: ["once", "deny"],
                    allow_permanent: false,
                  },
                ],
              });
            }
            if (method === "subagent.list") {
              return Effect.succeed({ subagents: [], delegations: [] });
            }
            if (method === "process.list") {
              return Effect.succeed({ processes: [] });
            }
            return Effect.succeed({});
          },
        });

        yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;
          yield* Deferred.await(harness.subscribed);

          // Live event arrives for execution_generation 9
          yield* harness.publishEvent({
            method: "event",
            params: {
              type: "approval.request",
              session_id: "sess-1",
              profile: "main",
              execution_generation: 9,
              payload: {
                kind: "approval",
                prompt_id: "apr-dup",
                execution_generation: 9,
                command: "rm -rf /tmp/foo",
                description: "Remove temp dir",
                choices: ["once", "deny"],
              },
            },
            receivedAt: "2026-12-19T05:58:00.000Z",
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          // Snapshot poll finds the same prompt
          yield* tower.getSnapshot();

          // Gateway drains and reconnects, and replays snapshot + event
          yield* harness.setStatus("draining");
          yield* harness.publishEvent({
            method: "gateway.draining",
            params: { code: 4001, reason: "restart" },
            receivedAt: "2026-12-19T05:58:05.000Z",
          });
          yield* harness.setStatus("connected");
          yield* harness.publishEvent({
            method: "event",
            params: {
              type: "approval.request",
              session_id: "sess-1",
              profile: "main",
              execution_generation: 9,
              payload: {
                kind: "approval",
                prompt_id: "apr-dup",
                execution_generation: 9,
                command: "rm -rf /tmp/foo",
                description: "Remove temp dir",
                choices: ["once", "deny"],
              },
            },
            receivedAt: "2026-12-19T05:58:10.000Z",
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* tower.getSnapshot();

          const alertsAfterDup = yield* Ref.get(harness.alerts);
          expect(alertsAfterDup).toHaveLength(1);
          expect(alertsAfterDup[0]?.priority).toBe("urgent");

          // Same promptId on a NEW execution_generation MUST alert again
          yield* harness.publishEvent({
            method: "event",
            params: {
              type: "approval.request",
              session_id: "sess-1",
              profile: "main",
              execution_generation: 10,
              payload: {
                kind: "approval",
                prompt_id: "apr-dup",
                execution_generation: 10,
                command: "rm -rf /tmp/foo",
                description: "Remove temp dir",
                choices: ["once", "deny"],
              },
            },
            receivedAt: "2026-12-19T05:58:20.000Z",
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const alertsAfterNewGen = yield* Ref.get(harness.alerts);
          expect(alertsAfterNewGen).toHaveLength(2);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "routes getSubagentTail, steerAgent, and interruptAgent accurately across T3 threads, Hermes subagents, and Hermes processes",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-steer-1");
        const harness = yield* makeHarness({
          shells: [
            buildThreadShell({
              id: threadId,
              title: "Worker Thread",
              status: "running",
              activityRunStatus: "running",
              updatedAtIso: "2026-12-19T05:55:00.000Z",
            }),
          ],
          wsHandler: (method) => {
            if (method === "subagent.tail") {
              return Effect.succeed({
                subagent_id: "sub-1",
                available: true,
                text: "last lines of transcript",
                truncated: true,
              });
            }
            if (method === "subagent.steer") {
              return Effect.succeed({ status: "queued", subagent_id: "sub-1", text: "focus" });
            }
            if (method === "subagent.interrupt") {
              return Effect.succeed({ found: true, subagent_id: "sub-1" });
            }
            if (method === "process.kill") {
              return Effect.succeed({ status: "killed" });
            }
            if (method === "process.stop") {
              return Effect.succeed({ killed: 2, delegations: 0 });
            }
            return Effect.succeed({});
          },
        });

        yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;

          const tail = yield* tower.getSubagentTail({
            profileId: "ops",
            sessionId: "sess-ops",
            subagentId: "sub-1",
          });
          expect(tail).toEqual({
            subagentId: "sub-1",
            available: true,
            text: "last lines of transcript",
            truncated: true,
          });

          const steerT3 = yield* tower.steerAgent({
            target: "t3_thread",
            threadId,
            text: "Please check failing tests",
          });
          expect(steerT3).toEqual({ accepted: true });

          const steerHermes = yield* tower.steerAgent({
            target: "hermes_subagent",
            profileId: "ops",
            sessionId: "sess-ops",
            subagentId: "sub-1",
            text: "Focus on auth.ts",
          });
          expect(steerHermes).toEqual({ accepted: true });

          const stopT3 = yield* tower.interruptAgent({
            target: "t3_thread",
            threadId,
            reason: "User stopped",
          });
          expect(stopT3).toEqual({ stopped: true });

          const stopSub = yield* tower.interruptAgent({
            target: "hermes_subagent",
            profileId: "ops",
            sessionId: "sess-ops",
            subagentId: "sub-1",
          });
          expect(stopSub).toEqual({ stopped: true });

          const killProc = yield* tower.interruptAgent({
            target: "hermes_process",
            profileId: "ops",
            sessionId: "sess-ops",
            processId: "proc-1",
          });
          expect(killProc).toEqual({ stopped: true });

          const stopAllProc = yield* tower.interruptAgent({
            target: "hermes_process",
            profileId: "main",
            sessionId: "sess-main",
          });
          expect(stopAllProc).toEqual({ stopped: true });

          const steers = yield* Ref.get(harness.sentSteers);
          expect(steers).toHaveLength(1);
          expect(steers[0]?.threadId).toBe(threadId);
          expect(steers[0]?.mode).toBe("steer");
          expect(steers[0]?.text).toBe("Please check failing tests");

          const interrupts = yield* Ref.get(harness.sentInterrupts);
          expect(interrupts).toHaveLength(1);
          expect(interrupts[0]?.threadId).toBe(threadId);
          expect(interrupts[0]?.reason).toBe("User stopped");

          const calls = yield* Ref.get(harness.wsCalls);
          expect(calls).toContainEqual({
            method: "subagent.tail",
            params: { session_id: "sess-ops", subagent_id: "sub-1", profile: "ops" },
          });
          expect(calls).toContainEqual({
            method: "subagent.steer",
            params: {
              session_id: "sess-ops",
              subagent_id: "sub-1",
              text: "Focus on auth.ts",
              profile: "ops",
            },
          });
          expect(calls).toContainEqual({
            method: "subagent.interrupt",
            params: { session_id: "sess-ops", subagent_id: "sub-1", profile: "ops" },
          });
          expect(calls).toContainEqual({
            method: "process.kill",
            params: { session_id: "sess-ops", process_id: "proc-1", profile: "ops" },
          });
          expect(calls).toContainEqual({
            method: "process.stop",
            params: { session_id: "sess-main", profile: "main" },
          });
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "hydrates real execution_generation via session.resume({ omit_messages: true }), never sends 0, and maps already_resolved to resolved: false",
    () =>
      Effect.gen(function* () {
        let resumeAvailable = true;
        const harness = yield* makeHarness({
          servedProfiles: ["default", "ops"],
          wsHandler: (method, params) => {
            if (method === "session.active_list") {
              if (params?.profile === "ops") {
                return Effect.succeed({
                  sessions: [
                    {
                      id: "sess-ops-pre",
                      title: "Pre-existing Approval",
                      source: "cli",
                      status: "waiting",
                      last_active: 1797659800,
                    },
                  ],
                });
              }
              return Effect.succeed({ sessions: [] });
            }
            if (method === "approval.pending") {
              return Effect.succeed({
                approvals: [
                  {
                    request_id: "apr-pre-1",
                    command: "ls -la",
                    description: "List dir",
                    choices: ["once", "deny"],
                    allow_permanent: false,
                  },
                ],
              });
            }
            if (method === "session.resume") {
              if (!resumeAvailable) {
                return Effect.fail(new HermesGatewayError({ code: "rpc", detail: "not_found" }));
              }
              return Effect.succeed({
                session_id: "sess-ops-pre",
                execution_generation: 42,
                prompts: [
                  {
                    kind: "approval",
                    prompt_id: "apr-pre-1",
                    execution_generation: 42,
                    command: "ls -la",
                    description: "List dir",
                    choices: ["once", "deny"],
                  },
                ],
              });
            }
            if (method === "approval.respond") {
              return Effect.succeed({ status: "already_resolved", prompt_id: "apr-pre-1" });
            }
            if (method === "subagent.list") {
              return Effect.succeed({ subagents: [], delegations: [] });
            }
            if (method === "process.list") {
              return Effect.succeed({ processes: [] });
            }
            return Effect.succeed({});
          },
        });

        yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;
          const snapshot = yield* tower.getSnapshot();

          const approval = snapshot.needsYou.find((item) => item.promptId === "apr-pre-1");
          expect(approval?.executionGeneration).toBe(42);
          expect(approval?.profileId).toBe("ops");

          const calls = yield* Ref.get(harness.wsCalls);
          expect(calls).toContainEqual({
            method: "session.resume",
            params: { session_id: "sess-ops-pre", omit_messages: true, profile: "ops" },
          });

          // already_resolved must return { resolved: false }
          const res = yield* tower.respondNeedsYou({
            kind: "hermes_approval",
            profileId: "ops",
            sessionId: "sess-ops-pre",
            executionGeneration: 42,
            promptId: "apr-pre-1",
            choice: "once",
          });
          expect(res).toEqual({ resolved: false });

          // With session.resume unavailable, executionGeneration: 0 must fail rather than sending 0 to Hermes.
          resumeAvailable = false;
          const err = yield* Effect.flip(
            tower.respondNeedsYou({
              kind: "hermes_approval",
              profileId: "ops",
              sessionId: "sess-ops-pre",
              executionGeneration: 0,
              promptId: "apr-missing-gen",
              choice: "once",
            }),
          );
          expect(err.code).toBe("invalid_input");

          const callsAfter = yield* Ref.get(harness.wsCalls);
          const sentZero = callsAfter.some(
            (c) =>
              c.method === "approval.respond" &&
              (c.params?.execution_generation === 0 || c.params?.prompt_id === "apr-missing-gen"),
          );
          expect(sentZero).toBe(false);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "maps live prompt events without params.profile to secondary profiles (ops, main) via sessionProfileBySessionId and skips unserved metadata-only profiles",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          servedProfiles: ["default", "ops", "main"],
          wsHandler: (method, params) => {
            if (method === "profiles.list") {
              return Effect.succeed({
                profiles: [
                  { name: "default" },
                  { name: "ops" },
                  { name: "main" },
                  { name: "unserved-meta" },
                ],
              });
            }
            if (method === "session.active_list") {
              if (params?.profile === "ops") {
                return Effect.succeed({
                  sessions: [
                    {
                      id: "sess-ops-live",
                      title: "Ops Live",
                      source: "cli",
                      status: "working",
                      last_active: 1797659800,
                    },
                  ],
                });
              }
              if (params?.profile === "main") {
                return Effect.succeed({
                  sessions: [
                    {
                      id: "sess-main-live",
                      title: "Main Live",
                      source: "local",
                      status: "working",
                      last_active: 1797659800,
                    },
                  ],
                });
              }
              return Effect.succeed({ sessions: [] });
            }
            if (method === "approval.pending") {
              return Effect.succeed({ approvals: [] });
            }
            if (method === "subagent.list") {
              return Effect.succeed({ subagents: [], delegations: [] });
            }
            if (method === "process.list") {
              return Effect.succeed({ processes: [] });
            }
            if (method === "clarify.respond") {
              return Effect.succeed({ status: "resolved", prompt_id: params?.prompt_id });
            }
            return Effect.succeed({});
          },
        });

        yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;
          yield* Deferred.await(harness.subscribed);

          // Pre-snapshot event for "ops" WITHOUT params.profile gets migrated once getSnapshot runs.
          yield* harness.publishEvent({
            method: "event",
            params: {
              type: "clarify.request",
              session_id: "sess-ops-live",
              execution_generation: 5,
              payload: {
                kind: "clarify",
                prompt_id: "clar-ops-no-profile",
                execution_generation: 5,
                question: "Proceed with ops deploy?",
                choices: ["yes", "no"],
                multi_select: false,
              },
            },
            receivedAt: "2026-12-19T06:00:00.000Z",
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const snap1 = yield* tower.getSnapshot();
          expect(snap1.servedProfiles).toEqual(["default", "ops", "main"]);
          expect(snap1.servedProfiles).not.toContain("unserved-meta");

          // Verify unserved-meta was NEVER polled via session.active_list
          const calls = yield* Ref.get(harness.wsCalls);
          expect(
            calls.some(
              (c) => c.method === "session.active_list" && c.params?.profile === "unserved-meta",
            ),
          ).toBe(false);

          const opsClarify = snap1.needsYou.find((i) => i.promptId === "clar-ops-no-profile");
          expect(opsClarify?.profileId).toBe("ops");
          // No duplicate alert on migration
          expect(yield* Ref.get(harness.alerts)).toHaveLength(1);

          // Post-snapshot event for named profile "main" WITHOUT params.profile resolves directly to "main"
          yield* harness.publishEvent({
            method: "event",
            params: {
              type: "clarify.request",
              session_id: "sess-main-live",
              execution_generation: 6,
              payload: {
                kind: "clarify",
                prompt_id: "clar-main-no-profile",
                execution_generation: 6,
                question: "Which branch?",
                choices: ["dev", "prod"],
                multi_select: false,
              },
            },
            receivedAt: "2026-12-19T06:00:05.000Z",
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const snap2 = yield* tower.getSnapshot();
          const mainClarify = snap2.needsYou.find((i) => i.promptId === "clar-main-no-profile");
          expect(mainClarify?.profileId).toBe("main");

          const respondRes = yield* tower.respondNeedsYou({
            kind: "hermes_clarify",
            profileId: mainClarify!.profileId!,
            sessionId: "sess-main-live",
            executionGeneration: 6,
            promptId: "clar-main-no-profile",
            answer: "dev",
          });
          expect(respondRes).toEqual({ resolved: true });

          const callsAfter = yield* Ref.get(harness.wsCalls);
          expect(callsAfter).toContainEqual({
            method: "clarify.respond",
            params: {
              profile: "main",
              session_id: "sess-main-live",
              execution_generation: 6,
              prompt_id: "clar-main-no-profile",
              answer: "dev",
            },
          });
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "calls session.resume only once per active waiting session with no prompts, ignores unknown prompt kinds, and re-hydrates after gateway.draining or session exit",
    () =>
      Effect.gen(function* () {
        let sessionPresent = true;
        const harness = yield* makeHarness({
          servedProfiles: ["default"],
          wsHandler: (method) => {
            if (method === "session.active_list") {
              return Effect.succeed({
                sessions: sessionPresent
                  ? [
                      {
                        id: "sess-sudo-wait",
                        title: "Sudo Wait",
                        source: "local",
                        status: "waiting",
                        last_active: 1797659800,
                      },
                    ]
                  : [],
              });
            }
            if (method === "approval.pending") {
              return Effect.succeed({ approvals: [] });
            }
            if (method === "session.resume") {
              return Effect.succeed({
                session_id: "sess-sudo-wait",
                execution_generation: 15,
                prompts: [
                  {
                    kind: "sudo_prompt",
                    prompt_id: "sudo-1",
                    execution_generation: 15,
                  },
                ],
              });
            }
            if (method === "subagent.list") {
              return Effect.succeed({ subagents: [], delegations: [] });
            }
            if (method === "process.list") {
              return Effect.succeed({ processes: [] });
            }
            return Effect.succeed({});
          },
        });

        const resumeCallCount = () =>
          Ref.get(harness.wsCalls).pipe(
            Effect.map((calls) => calls.filter((c) => c.method === "session.resume").length),
          );

        yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;
          yield* Deferred.await(harness.subscribed);

          // First snapshot hydrates once; unknown kind "sudo_prompt" is NOT coerced into hermes_approval.
          const snap1 = yield* tower.getSnapshot();
          expect(snap1.needsYou).toEqual([]);
          expect(yield* resumeCallCount()).toBe(1);

          // Repeated snapshots on the same active waiting session must NOT re-call session.resume.
          yield* tower.getSnapshot();
          yield* tower.getSnapshot();
          expect(yield* resumeCallCount()).toBe(1);

          // gateway.draining clears hydratedSessionKeys so reconnect re-hydrates once.
          yield* harness.publishEvent({
            method: "gateway.draining",
            params: { code: 4001, reason: "restart" },
            receivedAt: "2026-12-19T06:22:00.000Z",
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          yield* tower.getSnapshot();
          expect(yield* resumeCallCount()).toBe(2);
          yield* tower.getSnapshot();
          expect(yield* resumeCallCount()).toBe(2);

          // Session disappears then reappears -> pruned on exit, re-hydrated once on return.
          sessionPresent = false;
          yield* tower.getSnapshot();
          expect(yield* resumeCallCount()).toBe(2);

          sessionPresent = true;
          yield* tower.getSnapshot();
          expect(yield* resumeCallCount()).toBe(3);
          yield* tower.getSnapshot();
          expect(yield* resumeCallCount()).toBe(3);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "populates t3_secret_request and hermes_room_approval in needsYou and responds to both",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("t3-secret-thread");
        const turnItemId = TurnItemId.make("secret-item-1");
        const nowIso = "2026-12-19T06:30:00.000Z";
        const harness = yield* makeHarness({
          servedProfiles: ["default"],
          shells: [
            buildThreadShell({
              id: threadId,
              title: "Deploy app",
              status: "running",
              updatedAtIso: nowIso,
            }),
          ],
          threadRecordsById: {
            [threadId]: {
              runs: [{ id: "run-1", status: "running" }],
              turnItems: [
                {
                  id: turnItemId,
                  type: "secret_request",
                  runId: "run-1",
                  label: "OPENAI_API_KEY",
                  reason: "Needed for deploy verification",
                  secretStatus: "pending",
                  createdAt: DateTime.makeUnsafe(nowIso),
                  updatedAt: DateTime.makeUnsafe(nowIso),
                },
              ],
            },
          },
          wsHandler: (method, params) => {
            if (method === "session.active_list") {
              return Effect.succeed({ sessions: [] });
            }
            if (method === "groups.list_all") {
              return Effect.succeed({
                rooms: [{ room_id: "room-1", name: "Ops Room", disbanded_at: null }],
              });
            }
            if (method === "groups.state") {
              expect(params).toEqual({ room_id: "room-1" });
              return Effect.succeed({
                driver_status: {
                  pending_actions: [
                    {
                      kind: "approval",
                      member_id: "ops-agent",
                      task_id: "task-7",
                      execution_generation: 3,
                      request_id: "req-room-1",
                      session_id: "room-sess-1",
                      approval: {
                        description: "Approve production restart",
                        command: "systemctl restart app",
                      },
                    },
                  ],
                },
              });
            }
            if (method === "groups.approve") {
              return Effect.succeed({ approved: true });
            }
            return Effect.succeed({});
          },
        });

        yield* Effect.gen(function* () {
          const tower = yield* AgentControlTowerService.AgentControlTowerService;
          const snap = yield* tower.getSnapshot();

          const secretItem = snap.needsYou.find((item) => item.kind === "t3_secret_request");
          expect(secretItem).toMatchObject({
            id: `t3_secret_request:${threadId}:${turnItemId}`,
            kind: "t3_secret_request",
            urgent: true,
            title: "OPENAI_API_KEY",
            summary: "Needed for deploy verification",
            threadId,
            promptId: turnItemId,
            choices: ["save", "decline"],
          });
          const session = snap.sessions.find((entry) => entry.threadId === threadId);
          expect(session?.needsAttention).toBe(true);

          const roomItem = snap.needsYou.find((item) => item.kind === "hermes_room_approval");
          expect(roomItem).toMatchObject({
            id: "hermes_room_approval:room-1:req-room-1",
            kind: "hermes_room_approval",
            urgent: true,
            title: "Approve production restart",
            summary: "Approve production restart",
            roomId: "room-1",
            promptId: "req-room-1",
            memberId: "ops-agent",
            taskId: "task-7",
            executionGeneration: 3,
            command: "systemctl restart app",
            choices: ["once", "deny"],
          });

          expect(
            yield* tower.respondNeedsYou({
              kind: "t3_secret_request",
              threadId,
              turnItemId,
              answer: { type: "save", secret: "sk-test" },
            }),
          ).toEqual({ resolved: true });
          expect(yield* Ref.get(harness.secretAnswers)).toEqual([
            {
              threadId,
              turnItemId,
              answer: { type: "save", secret: "sk-test" },
            },
          ]);

          expect(
            yield* tower.respondNeedsYou({
              kind: "hermes_room_approval",
              roomId: "room-1",
              memberId: "ops-agent",
              taskId: "task-7",
              executionGeneration: 3,
              choice: "once",
              requestId: "req-room-1",
            }),
          ).toEqual({ resolved: true });
          const approveCalls = (yield* Ref.get(harness.wsCalls)).filter(
            (call) => call.method === "groups.approve",
          );
          expect(approveCalls).toEqual([
            {
              method: "groups.approve",
              params: {
                room_id: "room-1",
                member_id: "ops-agent",
                task_id: "task-7",
                execution_generation: 3,
                choice: "once",
                request_id: "req-room-1",
              },
            },
          ]);
        }).pipe(Effect.provide(harness.layer));
      }),
  );
});

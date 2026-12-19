import { describe, expect, it } from "@effect/vitest";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";

import {
  buildLocalNotificationBodyJson,
  countWorkingThreads,
  createLocalNotificationTracker,
  isSnoozedForNotification,
  shouldSuppressLocalNotification,
  threadNotificationDeepLink,
} from "./localNotificationCoordinator.logic.ts";

const ENV_1 = EnvironmentId.make("env-1");
const ENV_2 = EnvironmentId.make("env-2");
const THREAD_1 = ThreadId.make("thread-1");
const THREAD_2 = ThreadId.make("thread-2");
const RUN_1 = RunId.make("run-1");
const RUN_2 = RunId.make("run-2");

function makeShell(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    environmentId: ENV_1,
    id: THREAD_1,
    title: "Refactor auth",
    archivedAt: null,
    deletedAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    settledAt: null,
    settledOverride: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    pendingSubagentRequest: null,
    pendingBackgroundTasks: [],
    latestRun: null,
    runtime: null,
    source: {
      pendingRuntimeRequest: null,
    },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("localNotificationCoordinator.logic", () => {
  it("builds deep link and notification body JSON matching rootNavigation", () => {
    const deepLink = threadNotificationDeepLink("env/1", "thread 2");
    expect(deepLink).toBe("/threads/env%2F1/thread%202");
    expect(JSON.parse(buildLocalNotificationBodyJson("env/1", "thread 2"))).toEqual({
      environmentId: "env/1",
      threadId: "thread 2",
      deepLink,
    });
  });

  it("suppresses only when app is active and viewing the exact thread", () => {
    expect(
      shouldSuppressLocalNotification({
        appState: "active",
        activeThreadDeepLink: "/threads/env-1/thread-1",
        threadDeepLink: "/threads/env-1/thread-1",
      }),
    ).toBe(true);
    expect(
      shouldSuppressLocalNotification({
        appState: "background",
        activeThreadDeepLink: "/threads/env-1/thread-1",
        threadDeepLink: "/threads/env-1/thread-1",
      }),
    ).toBe(false);
    expect(
      shouldSuppressLocalNotification({
        appState: "active",
        activeThreadDeepLink: "/threads/env-1/thread-2",
        threadDeepLink: "/threads/env-1/thread-1",
      }),
    ).toBe(false);
    expect(
      shouldSuppressLocalNotification({
        appState: "active",
        activeThreadDeepLink: undefined,
        threadDeepLink: "/threads/env-1/thread-1",
      }),
    ).toBe(false);
  });

  it("seeds baseline silently on first sighting and never floods historical state", () => {
    const tracker = createLocalNotificationTracker();
    const events = tracker.reconcile({
      shells: [
        makeShell({
          hasPendingApprovals: true,
          latestRun: {
            runId: RUN_1,
            status: "failed",
            requestedAt: null,
            startedAt: null,
            completedAt: "2026-12-19T12:00:00.000Z",
            assistantMessageId: null,
          },
        }),
        makeShell({
          id: THREAD_2,
          latestRun: {
            runId: RUN_2,
            status: "completed",
            requestedAt: null,
            startedAt: null,
            completedAt: "2026-12-19T12:00:00.000Z",
            assistantMessageId: null,
          },
        }),
      ],
      connectedEnvironmentIds: new Set([ENV_1]),
      notificationsOnlyWhenNeeded: false,
    });
    expect(events).toEqual([]);
  });

  it("re-seeds baseline silently after environment disconnect and reconnect", () => {
    const tracker = createLocalNotificationTracker();
    const connected = new Set([ENV_1]);

    tracker.reconcile({
      shells: [makeShell()],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: false,
    });

    // Disconnect clears observations for ENV_1
    expect(
      tracker.reconcile({
        shells: [makeShell({ hasPendingApprovals: true })],
        connectedEnvironmentIds: new Set(),
        notificationsOnlyWhenNeeded: false,
      }),
    ).toEqual([]);

    // Reconnect re-seeds silently even if thread now needs approval
    expect(
      tracker.reconcile({
        shells: [makeShell({ hasPendingApprovals: true })],
        connectedEnvironmentIds: connected,
        notificationsOnlyWhenNeeded: false,
      }),
    ).toEqual([]);
  });

  it("emits approval and input transitions once per request key", () => {
    const tracker = createLocalNotificationTracker();
    const connected = new Set([ENV_1]);

    tracker.reconcile({
      shells: [makeShell()],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: true,
    });

    const approval = tracker.reconcile({
      shells: [
        makeShell({
          hasPendingApprovals: true,
          source: {
            pendingRuntimeRequest: { kind: "permission", id: "req-1" },
          } as unknown as EnvironmentThreadShell["source"],
        }),
      ],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: true,
    });
    expect(approval.map((e) => e.kind)).toEqual(["approval"]);

    // Repeated snapshot with same request id does not re-emit
    expect(
      tracker.reconcile({
        shells: [
          makeShell({
            hasPendingApprovals: true,
            source: {
              pendingRuntimeRequest: { kind: "permission", id: "req-1" },
            } as unknown as EnvironmentThreadShell["source"],
          }),
        ],
        connectedEnvironmentIds: connected,
        notificationsOnlyWhenNeeded: true,
      }),
    ).toEqual([]);

    // New approval request id emits again
    const approval2 = tracker.reconcile({
      shells: [
        makeShell({
          hasPendingApprovals: true,
          source: {
            pendingRuntimeRequest: { kind: "permission", id: "req-2" },
          } as unknown as EnvironmentThreadShell["source"],
        }),
      ],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: true,
    });
    expect(approval2.map((e) => e.kind)).toEqual(["approval"]);

    // New subagent user input request emits
    const input = tracker.reconcile({
      shells: [makeShell({ pendingSubagentRequest: "user_input" })],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: true,
    });
    expect(input.map((e) => e.kind)).toEqual(["input"]);
  });

  it("emits failed once per runId and suppresses duplicates", () => {
    const tracker = createLocalNotificationTracker();
    const connected = new Set([ENV_1]);

    tracker.reconcile({
      shells: [
        makeShell({
          runtime: {
            status: "running",
            activeRunId: RUN_1,
            providerInstanceId: "p1" as never,
            providerName: null,
            lastError: null,
            updatedAt: "2026-12-19T12:00:00.000Z",
          },
          latestRun: {
            runId: RUN_1,
            status: "running",
            requestedAt: null,
            startedAt: null,
            completedAt: null,
            assistantMessageId: null,
          },
        }),
      ],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: true,
    });

    const failedRun1 = makeShell({
      latestRun: {
        runId: RUN_1,
        status: "failed",
        requestedAt: null,
        startedAt: null,
        completedAt: "2026-12-19T12:01:00.000Z",
        assistantMessageId: null,
      },
    });
    expect(
      tracker
        .reconcile({
          shells: [failedRun1],
          connectedEnvironmentIds: connected,
          notificationsOnlyWhenNeeded: true,
        })
        .map((e) => e.kind),
    ).toEqual(["failed"]);

    expect(
      tracker.reconcile({
        shells: [failedRun1],
        connectedEnvironmentIds: connected,
        notificationsOnlyWhenNeeded: true,
      }),
    ).toEqual([]);

    expect(
      tracker
        .reconcile({
          shells: [
            makeShell({
              latestRun: {
                runId: RUN_2,
                status: "failed",
                requestedAt: null,
                startedAt: null,
                completedAt: "2026-12-19T12:02:00.000Z",
                assistantMessageId: null,
              },
            }),
          ],
          connectedEnvironmentIds: connected,
          notificationsOnlyWhenNeeded: true,
        })
        .map((e) => e.kind),
    ).toEqual(["failed"]);
  });

  it("gates completions on notificationsOnlyWhenNeeded, archived, and snoozed", () => {
    const nowMs = Date.parse("2026-12-19T12:05:00.000Z");
    const completedAt = "2026-12-19T12:04:00.000Z";
    const tracker = createLocalNotificationTracker();
    const connected = new Set([ENV_1]);

    const working = (id: ThreadId) =>
      makeShell({
        id,
        runtime: {
          status: "running",
          activeRunId: RUN_1,
          providerInstanceId: "p1" as never,
          providerName: null,
          lastError: null,
          updatedAt: "2026-12-19T12:00:00.000Z",
        },
        latestRun: {
          runId: RUN_1,
          status: "running",
          requestedAt: null,
          startedAt: null,
          completedAt: null,
          assistantMessageId: null,
        },
      });

    tracker.reconcile({
      shells: [working(THREAD_1), working(THREAD_2)],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: false,
      nowMs,
    });

    const completedNormal = makeShell({
      id: THREAD_1,
      latestRun: {
        runId: RUN_1,
        status: "completed",
        requestedAt: null,
        startedAt: null,
        completedAt,
        assistantMessageId: null,
      },
    });
    const completedSnoozed = makeShell({
      id: THREAD_2,
      snoozedAt: "2026-12-19T12:00:00.000Z",
      snoozedUntil: "2026-12-19T13:00:00.000Z",
      latestRun: {
        runId: RUN_1,
        status: "completed",
        requestedAt: null,
        startedAt: null,
        completedAt,
        assistantMessageId: null,
      },
    });

    const quietEvents = tracker.reconcile({
      shells: [completedNormal, completedSnoozed],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: true,
      nowMs,
    });
    expect(quietEvents).toEqual([]);

    // Turning off quiet mode afterwards must not replay the already-skipped completion
    expect(
      tracker.reconcile({
        shells: [completedNormal, completedSnoozed],
        connectedEnvironmentIds: connected,
        notificationsOnlyWhenNeeded: false,
        nowMs,
      }),
    ).toEqual([]);

    // A newer completion on the non-snoozed thread notifies; snoozed stays quiet
    const nextRun = tracker.reconcile({
      shells: [
        makeShell({
          id: THREAD_1,
          latestRun: {
            runId: RUN_2,
            status: "completed",
            requestedAt: null,
            startedAt: null,
            completedAt: "2026-12-19T12:06:00.000Z",
            assistantMessageId: null,
          },
        }),
        makeShell({
          id: THREAD_2,
          snoozedAt: "2026-12-19T12:00:00.000Z",
          snoozedUntil: "2026-12-19T13:00:00.000Z",
          latestRun: {
            runId: RUN_2,
            status: "completed",
            requestedAt: null,
            startedAt: null,
            completedAt: "2026-12-19T12:06:00.000Z",
            assistantMessageId: null,
          },
        }),
      ],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: false,
      nowMs,
    });
    expect(nextRun.map((e) => [e.threadId, e.kind])).toEqual([[THREAD_1, "completion"]]);

    // Archived thread never emits completion or approval
    const archivedTracker = createLocalNotificationTracker();
    archivedTracker.reconcile({
      shells: [makeShell({ archivedAt: "2026-12-19T11:00:00.000Z" })],
      connectedEnvironmentIds: connected,
      notificationsOnlyWhenNeeded: false,
      nowMs,
    });
    expect(
      archivedTracker.reconcile({
        shells: [
          makeShell({
            archivedAt: "2026-12-19T11:00:00.000Z",
            hasPendingApprovals: true,
          }),
        ],
        connectedEnvironmentIds: connected,
        notificationsOnlyWhenNeeded: false,
        nowMs,
      }),
    ).toEqual([]);
  });

  it("suppresses completions that landed during an expired snooze window", () => {
    const shell = makeShell({
      snoozedAt: "2026-12-19T10:00:00.000Z",
      snoozedUntil: "2026-12-19T11:00:00.000Z",
    });
    expect(
      isSnoozedForNotification(
        shell,
        Date.parse("2026-12-19T10:30:00.000Z"),
        Date.parse("2026-12-19T12:00:00.000Z"),
      ),
    ).toBe(true);
    expect(
      isSnoozedForNotification(
        shell,
        Date.parse("2026-12-19T11:30:00.000Z"),
        Date.parse("2026-12-19T12:00:00.000Z"),
      ),
    ).toBe(false);
  });

  it("counts only non-archived, non-deleted working threads", () => {
    const runningRuntime = {
      status: "running" as const,
      activeRunId: RUN_1,
      providerInstanceId: "p1" as never,
      providerName: null,
      lastError: null,
      updatedAt: "2026-12-19T12:00:00.000Z",
    };
    expect(
      countWorkingThreads([
        makeShell({ runtime: runningRuntime }),
        makeShell({ id: THREAD_2, remoteWorking: true }),
        makeShell({
          environmentId: ENV_2,
          runtime: runningRuntime,
          archivedAt: "2026-12-19T11:00:00.000Z",
        }),
        makeShell({
          environmentId: ENV_2,
          id: THREAD_2,
          runtime: runningRuntime,
          deletedAt: "2026-12-19T11:00:00.000Z",
        }),
        makeShell({ environmentId: ENV_2, id: ThreadId.make("idle") }),
      ]),
    ).toBe(2);
  });
});

import {
  ProviderInstanceId,
  ThreadId,
  type ControlTowerAgentSession,
  type ControlTowerExternalSessionItem,
  type ControlTowerNeedsYouItem,
  type ControlTowerSubagentNode,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildAdoptSessionInput,
  buildNeedsYouRespondInput,
  buildSubagentInterruptInput,
  buildSubagentSteerInput,
  buildSubagentTree,
  countControlTowerTotals,
  countNeedsYouAcrossEnvironments,
  externalSessionAdoptionState,
  formatControlTowerBadgeCount,
  groupControlTowerSessions,
  isExternalSessionReadOnly,
  normalizeControlTowerTimestampMs,
  sortExternalSessions,
  sortNeedsYouItems,
} from "./controlTower.logic";

function makeSubagent(
  overrides: Partial<ControlTowerSubagentNode> & { id: string; title: string },
): ControlTowerSubagentNode {
  return {
    source: "hermes_subagent",
    parentId: null,
    profileId: "default",
    sessionId: "sess-1",
    subagentId: overrides.id,
    processId: null,
    threadId: null,
    childSessionId: null,
    status: "running",
    model: "claude-sonnet-4",
    depth: 0,
    toolCount: 1,
    lastTool: "bash",
    acceptingSteer: true,
    needsAttention: false,
    startedAt: "2026-12-19T06:00:00.000Z",
    updatedAt: "2026-12-19T06:05:00.000Z",
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<ControlTowerAgentSession> & { id: string; title: string },
): ControlTowerAgentSession {
  return {
    source: "hermes",
    profileId: "default",
    sessionId: "sess-1",
    threadId: null,
    status: "running",
    model: "claude-sonnet-4",
    provider: "hermes",
    needsAttention: false,
    runningSubagentsCount: 0,
    runningProcessesCount: 0,
    updatedAt: "2026-12-19T06:05:00.000Z",
    subagents: [],
    processes: [],
    ...overrides,
  };
}

function makeNeedsYou(
  overrides: Partial<ControlTowerNeedsYouItem> & Pick<ControlTowerNeedsYouItem, "id" | "kind">,
): ControlTowerNeedsYouItem {
  return {
    urgent: false,
    title: "Needs decision",
    summary: "Action required",
    profileId: "default",
    sessionId: "sess-1",
    threadId: null,
    roomId: null,
    promptId: "prompt-1",
    executionGeneration: 1,
    choices: ["once", "deny"],
    allowPermanent: false,
    createdAt: "2026-12-19T06:05:00.000Z",
    ...overrides,
  };
}

function makeExternal(
  overrides: Partial<ControlTowerExternalSessionItem> & { id: string; sessionId: string },
): ControlTowerExternalSessionItem {
  return {
    source: "claudeAgent",
    profileId: null,
    providerInstanceId: ProviderInstanceId.make("claude-main"),
    title: "External CLI session",
    cwd: "/workspace/app",
    gitRoot: "/workspace/app",
    gitBranch: "main",
    domain: "coding",
    running: false,
    readOnlyWhileRunning: false,
    livenessBadges: [],
    updatedAt: "2026-12-19T06:05:00.000Z",
    adoptedThreadId: null,
    ...overrides,
  };
}

describe("controlTower.logic", () => {
  it("groups nested Hermes subagents by parentId and guards against cycles", () => {
    const root = makeSubagent({
      id: "sub-root",
      subagentId: "sub-root",
      title: "Root planner",
      parentId: null,
      depth: 0,
    });
    const child = makeSubagent({
      id: "sub-child",
      subagentId: "sub-child",
      title: "Code editor",
      parentId: "sub-root",
      depth: 1,
      needsAttention: true,
    });
    const grandchild = makeSubagent({
      id: "sub-grandchild",
      subagentId: "sub-grandchild",
      title: "Test runner",
      parentId: "sub-child",
      depth: 2,
    });
    const cycleA = makeSubagent({
      id: "cycle-a",
      subagentId: "cycle-a",
      title: "Cycle A",
      parentId: "cycle-b",
    });
    const cycleB = makeSubagent({
      id: "cycle-b",
      subagentId: "cycle-b",
      title: "Cycle B",
      parentId: "cycle-a",
    });

    const tree = buildSubagentTree([grandchild, root, child, cycleA, cycleB]);
    expect(tree.map((entry) => entry.node.id)).toEqual(["sub-root", "cycle-a"]);
    expect(tree[0]?.children.map((entry) => entry.node.id)).toEqual(["sub-child"]);
    expect(tree[0]?.children[0]?.children.map((entry) => entry.node.id)).toEqual([
      "sub-grandchild",
    ]);
    expect(tree[1]?.children.map((entry) => entry.node.id)).toEqual(["cycle-b"]);
  });

  it("groups T3 parent threads and Hermes sessions with subagent trees and process children", () => {
    const t3Thread = makeSession({
      id: "t3:t-1",
      source: "t3",
      profileId: null,
      sessionId: null,
      threadId: ThreadId.make("t-1"),
      title: "Refactor sidebar",
      needsAttention: false,
      runningSubagentsCount: 2,
      updatedAt: "2026-12-19T06:06:00.000Z",
      subagents: [
        makeSubagent({
          id: "t3-sub-1",
          source: "t3_thread",
          sessionId: null,
          subagentId: null,
          threadId: ThreadId.make("t-sub-1"),
          title: "Check tests",
        }),
      ],
    });
    const hermesSession = makeSession({
      id: "hermes:default:sess-1",
      source: "hermes",
      title: "Release watcher",
      needsAttention: true,
      runningProcessesCount: 1,
      updatedAt: "2026-12-19T06:01:00.000Z",
      subagents: [
        makeSubagent({ id: "h-sub-1", subagentId: "h-sub-1", title: "Inspect logs" }),
        makeSubagent({
          id: "h-sub-2",
          subagentId: "h-sub-2",
          parentId: "h-sub-1",
          title: "Diff commits",
          depth: 1,
        }),
      ],
      processes: [
        makeSubagent({
          id: "proc-1",
          source: "hermes_process",
          subagentId: null,
          processId: "proc-1",
          title: "vitest watch",
          acceptingSteer: false,
        }),
      ],
    });

    const grouped = groupControlTowerSessions([t3Thread, hermesSession]);
    expect(grouped.map((entry) => entry.session.id)).toEqual(["hermes:default:sess-1", "t3:t-1"]);
    expect(grouped[0]?.subagentTree[0]?.children).toHaveLength(1);
    expect(grouped[0]?.processes).toHaveLength(1);
    expect(grouped[0]?.activeCount).toBe(3);
    expect(grouped[1]?.activeCount).toBe(2);
  });

  it("counts Needs You badges across environments and caps display at 99+", () => {
    const total = countNeedsYouAcrossEnvironments([
      { needsYou: [makeNeedsYou({ id: "1", kind: "hermes_approval" })] },
      {
        needsYou: [
          makeNeedsYou({ id: "2", kind: "hermes_clarify" }),
          makeNeedsYou({ id: "3", kind: "t3_runtime_request" }),
        ],
      },
      null,
      undefined,
    ]);
    expect(total).toBe(3);
    expect(formatControlTowerBadgeCount(0)).toBeUndefined();
    expect(formatControlTowerBadgeCount(total)).toBe("3");
    expect(formatControlTowerBadgeCount(120)).toBe("99+");

    const totals = countControlTowerTotals({
      needsYou: [makeNeedsYou({ id: "1", kind: "hermes_approval" })],
      sessions: [
        makeSession({
          id: "s1",
          title: "One",
          runningSubagentsCount: 2,
          runningProcessesCount: 1,
        }),
      ],
      externalSessions: [makeExternal({ id: "e1", sessionId: "ext-1" })],
    });
    expect(totals).toEqual({
      needsYou: 1,
      sessions: 1,
      subagents: 2,
      processes: 1,
      external: 1,
    });
  });

  it("sorts urgent Needs You items before non-urgent items", () => {
    const items = sortNeedsYouItems([
      makeNeedsYou({
        id: "normal-new",
        kind: "hermes_clarify",
        urgent: false,
        createdAt: "2026-12-19T06:10:00.000Z",
      }),
      makeNeedsYou({
        id: "urgent-old",
        kind: "hermes_approval",
        urgent: true,
        createdAt: "2026-12-19T06:01:00.000Z",
      }),
    ]);
    expect(items.map((item) => item.id)).toEqual(["urgent-old", "normal-new"]);
  });

  it("marks running external CLI sessions as read-only while running and handles adoption state", () => {
    const live = makeExternal({
      id: "ext-live",
      sessionId: "claude-1",
      running: true,
      readOnlyWhileRunning: true,
      updatedAt: "2026-12-19T06:01:00.000Z",
    });
    const idle = makeExternal({
      id: "ext-idle",
      sessionId: "codex-1",
      source: "codex",
      running: false,
      readOnlyWhileRunning: false,
      updatedAt: "2026-12-19T06:09:00.000Z",
    });
    const adopted = makeExternal({
      id: "ext-adopted",
      sessionId: "pi-1",
      source: "pi",
      adoptedThreadId: ThreadId.make("adopted-1"),
    });

    const runningWithoutFlag = makeExternal({
      id: "ext-running-no-flag",
      sessionId: "claude-2",
      running: true,
      readOnlyWhileRunning: false,
      adoptedThreadId: null,
    });

    expect(isExternalSessionReadOnly(live)).toBe(true);
    expect(externalSessionAdoptionState(live)).toBe("read_only_live");
    expect(isExternalSessionReadOnly(runningWithoutFlag)).toBe(true);
    expect(externalSessionAdoptionState(runningWithoutFlag)).toBe("read_only_live");
    expect(isExternalSessionReadOnly(idle)).toBe(false);
    expect(externalSessionAdoptionState(idle)).toBe("adoptable");
    expect(externalSessionAdoptionState(adopted)).toBe("adopted");

    const sorted = sortExternalSessions([idle, live]);
    expect(sorted.map((item) => item.id)).toEqual(["ext-live", "ext-idle"]);

    expect(buildAdoptSessionInput(live)).toMatchObject({
      source: "claudeAgent",
      sessionId: "claude-1",
      running: true,
    });
  });

  it("builds typed respond, steer, and interrupt payloads for all 5 Needs You variants", () => {
    const threadId = ThreadId.make("t-99");
    expect(
      buildNeedsYouRespondInput(
        makeNeedsYou({
          id: "a",
          kind: "hermes_approval",
          profileId: "ops",
          sessionId: "s-1",
          promptId: "p-1",
          executionGeneration: 3,
        }),
        { type: "choice", choice: "always" },
      ),
    ).toEqual({
      kind: "hermes_approval",
      profileId: "ops",
      sessionId: "s-1",
      executionGeneration: 3,
      promptId: "p-1",
      choice: "always",
    });

    expect(
      buildNeedsYouRespondInput(
        makeNeedsYou({
          id: "b",
          kind: "hermes_clarify",
          sessionId: "s-1",
          promptId: "p-2",
          executionGeneration: 4,
        }),
        { type: "clarify", answer: "Use staging" },
      ),
    ).toEqual({
      kind: "hermes_clarify",
      profileId: "default",
      sessionId: "s-1",
      executionGeneration: 4,
      promptId: "p-2",
      answer: "Use staging",
    });

    expect(
      buildNeedsYouRespondInput(
        makeNeedsYou({
          id: "c",
          kind: "hermes_room_approval",
          roomId: "room-1",
          memberId: "lead",
          taskId: "task-1",
          promptId: "req-1",
          executionGeneration: 2,
        }),
        { type: "choice", choice: "deny" },
      ),
    ).toEqual({
      kind: "hermes_room_approval",
      roomId: "room-1",
      memberId: "lead",
      taskId: "task-1",
      executionGeneration: 2,
      choice: "deny",
      requestId: "req-1",
    });

    expect(
      buildNeedsYouRespondInput(
        makeNeedsYou({
          id: "c-invalid",
          kind: "hermes_room_approval",
          roomId: "room-1",
          memberId: "lead",
          taskId: "task-1",
          promptId: "req-1",
          executionGeneration: 2,
        }),
        { type: "choice", choice: "always" },
      ),
    ).toBeNull();

    expect(
      buildNeedsYouRespondInput(
        makeNeedsYou({
          id: "d",
          kind: "t3_runtime_request",
          threadId,
          promptId: "rt-1",
        }),
        { type: "runtime_decision", decision: "accept" },
      ),
    ).toEqual({
      kind: "t3_runtime_request",
      threadId,
      requestId: "rt-1",
      decision: "accept",
    });

    expect(
      buildNeedsYouRespondInput(
        makeNeedsYou({
          id: "e",
          kind: "t3_secret_request",
          threadId,
          promptId: "item-1",
        }),
        { type: "secret_save", secret: "sk-123" },
      ),
    ).toEqual({
      kind: "t3_secret_request",
      threadId,
      turnItemId: "item-1",
      answer: { type: "save", secret: "sk-123" },
    });

    expect(
      buildSubagentSteerInput(
        makeSubagent({
          id: "sub-1",
          subagentId: "sub-1",
          title: "Helper subagent",
          sessionId: "s-1",
          profileId: "ops",
        }),
        "  focus on tests  ",
      ),
    ).toEqual({
      target: "hermes_subagent",
      profileId: "ops",
      sessionId: "s-1",
      subagentId: "sub-1",
      text: "focus on tests",
    });

    expect(
      buildSubagentInterruptInput(
        makeSubagent({
          id: "proc-1",
          source: "hermes_process",
          title: "Background process",
          subagentId: null,
          processId: "proc-1",
          sessionId: "s-1",
        }),
      ),
    ).toEqual({
      target: "hermes_process",
      profileId: "default",
      sessionId: "s-1",
      processId: "proc-1",
    });
  });

  it("normalizes epoch-second and ISO timestamps", () => {
    expect(normalizeControlTowerTimestampMs(1_766_124_000)).toBe(1_766_124_000_000);
    expect(normalizeControlTowerTimestampMs("1766124000")).toBe(1_766_124_000_000);
    expect(normalizeControlTowerTimestampMs("2026-12-19T06:00:00.000Z")).toBe(
      Date.parse("2026-12-19T06:00:00.000Z"),
    );
    expect(normalizeControlTowerTimestampMs(null)).toBeNull();
  });
});

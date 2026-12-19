import {
  RuntimeRequestId,
  TurnItemId,
  type ControlTowerAdoptSessionInput,
  ControlTowerAgentSession,
  ControlTowerExternalSessionItem,
  ControlTowerInterruptInput,
  ControlTowerNeedsYouItem,
  ControlTowerRespondInput,
  ControlTowerSnapshot,
  ControlTowerSteerInput,
  ControlTowerSubagentNode,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
} from "@t3tools/contracts";

import { normalizeRoomTimestampMs } from "./hermesRoom.ts";

export interface ControlTowerSubagentTreeNode {
  readonly node: ControlTowerSubagentNode;
  readonly children: ReadonlyArray<ControlTowerSubagentTreeNode>;
}

export interface ControlTowerGroupedSession {
  readonly session: ControlTowerAgentSession;
  readonly subagentTree: ReadonlyArray<ControlTowerSubagentTreeNode>;
  readonly processes: ReadonlyArray<ControlTowerSubagentNode>;
  readonly activeCount: number;
}

export type ControlTowerExternalAdoptionState = "adopted" | "read_only_live" | "adoptable";

const RUNNING_STATUSES = new Set([
  "running",
  "starting",
  "preparing",
  "queued",
  "active",
  "online",
  "working",
  "waiting",
  "waiting_approval",
  "waiting_input",
  "pending",
]);

const FAILED_STATUSES = new Set(["failed", "error", "errored", "crashed", "killed"]);

export function isControlTowerRunningStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return RUNNING_STATUSES.has(normalized) || normalized.includes("running");
}

export function isControlTowerFailedStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return FAILED_STATUSES.has(normalized);
}

export function isControlTowerWaitingStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return normalized.includes("waiting") || normalized === "pending" || normalized === "paused";
}

export function normalizeControlTowerTimestampMs(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return normalizeRoomTimestampMs(value);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return normalizeRoomTimestampMs(numeric);
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function compareDescTimestamp(left: string, right: string): number {
  const leftMs = normalizeControlTowerTimestampMs(left) ?? 0;
  const rightMs = normalizeControlTowerTimestampMs(right) ?? 0;
  if (rightMs !== leftMs) return rightMs - leftMs;
  return right.localeCompare(left);
}

export function formatControlTowerBadgeCount(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  if (count > 99) return "99+";
  return String(Math.floor(count));
}

export function countNeedsYouAcrossEnvironments(
  snapshots: ReadonlyArray<Pick<ControlTowerSnapshot, "needsYou"> | null | undefined>,
): number {
  let total = 0;
  for (const snapshot of snapshots) {
    if (!snapshot) continue;
    total += snapshot.needsYou.length;
  }
  return total;
}

export function countControlTowerTotals(
  snapshot:
    | Pick<ControlTowerSnapshot, "sessions" | "needsYou" | "externalSessions">
    | null
    | undefined,
): {
  readonly needsYou: number;
  readonly sessions: number;
  readonly subagents: number;
  readonly processes: number;
  readonly external: number;
} {
  if (!snapshot) {
    return { needsYou: 0, sessions: 0, subagents: 0, processes: 0, external: 0 };
  }
  let subagents = 0;
  let processes = 0;
  for (const session of snapshot.sessions) {
    subagents += Math.max(session.runningSubagentsCount, session.subagents.length);
    processes += Math.max(session.runningProcessesCount, session.processes.length);
  }
  return {
    needsYou: snapshot.needsYou.length,
    sessions: snapshot.sessions.length,
    subagents,
    processes,
    external: snapshot.externalSessions.length,
  };
}

export function sortNeedsYouItems(
  items: ReadonlyArray<ControlTowerNeedsYouItem>,
): ReadonlyArray<ControlTowerNeedsYouItem> {
  return [...items].sort((left, right) => {
    if (left.urgent !== right.urgent) return left.urgent ? -1 : 1;
    return compareDescTimestamp(left.createdAt, right.createdAt);
  });
}

function sortSubagentNodes(
  nodes: ReadonlyArray<ControlTowerSubagentNode>,
): ReadonlyArray<ControlTowerSubagentNode> {
  return [...nodes].sort((left, right) => {
    if (left.needsAttention !== right.needsAttention) return left.needsAttention ? -1 : 1;
    const leftRunning = isControlTowerRunningStatus(left.status);
    const rightRunning = isControlTowerRunningStatus(right.status);
    if (leftRunning !== rightRunning) return leftRunning ? -1 : 1;
    return compareDescTimestamp(left.updatedAt, right.updatedAt);
  });
}

export function buildSubagentTree(
  subagents: ReadonlyArray<ControlTowerSubagentNode>,
): ReadonlyArray<ControlTowerSubagentTreeNode> {
  if (subagents.length === 0) return [];
  const sorted = sortSubagentNodes(subagents);
  const byKey = new Map<string, ControlTowerSubagentNode>();
  for (const node of sorted) {
    byKey.set(node.id, node);
    if (node.subagentId) {
      byKey.set(node.subagentId, node);
    }
  }

  const childrenByParentId = new Map<string, Array<ControlTowerSubagentNode>>();
  const roots: Array<ControlTowerSubagentNode> = [];

  for (const node of sorted) {
    const parent =
      node.parentId && node.parentId !== node.id && node.parentId !== node.subagentId
        ? byKey.get(node.parentId)
        : undefined;
    if (!parent || parent.id === node.id) {
      roots.push(node);
      continue;
    }
    const existing = childrenByParentId.get(parent.id);
    if (existing) {
      existing.push(node);
    } else {
      childrenByParentId.set(parent.id, [node]);
    }
  }

  const visited = new Set<string>();
  const buildBranch = (node: ControlTowerSubagentNode): ControlTowerSubagentTreeNode => {
    visited.add(node.id);
    const rawChildren = childrenByParentId.get(node.id) ?? [];
    const children: Array<ControlTowerSubagentTreeNode> = [];
    for (const child of rawChildren) {
      if (visited.has(child.id)) continue;
      children.push(buildBranch(child));
    }
    return { node, children };
  };

  const tree: Array<ControlTowerSubagentTreeNode> = [];
  for (const root of roots) {
    if (visited.has(root.id)) continue;
    tree.push(buildBranch(root));
  }
  for (const node of sorted) {
    if (visited.has(node.id)) continue;
    tree.push(buildBranch(node));
  }
  return tree;
}

export function groupControlTowerSessions(
  sessions: ReadonlyArray<ControlTowerAgentSession>,
): ReadonlyArray<ControlTowerGroupedSession> {
  const sorted = [...sessions].sort((left, right) => {
    if (left.needsAttention !== right.needsAttention) return left.needsAttention ? -1 : 1;
    const leftRunning = isControlTowerRunningStatus(left.status);
    const rightRunning = isControlTowerRunningStatus(right.status);
    if (leftRunning !== rightRunning) return leftRunning ? -1 : 1;
    return compareDescTimestamp(left.updatedAt, right.updatedAt);
  });

  return sorted.map((session) => ({
    session,
    subagentTree: buildSubagentTree(session.subagents),
    processes: sortSubagentNodes(session.processes),
    activeCount:
      Math.max(session.runningSubagentsCount, session.subagents.length) +
      Math.max(session.runningProcessesCount, session.processes.length),
  }));
}

export function sortExternalSessions(
  sessions: ReadonlyArray<ControlTowerExternalSessionItem>,
): ReadonlyArray<ControlTowerExternalSessionItem> {
  return [...sessions].sort((left, right) => {
    if (left.running !== right.running) return left.running ? -1 : 1;
    return compareDescTimestamp(left.updatedAt, right.updatedAt);
  });
}

export function isExternalSessionReadOnly(
  session: Pick<ControlTowerExternalSessionItem, "running" | "readOnlyWhileRunning">,
): boolean {
  return session.readOnlyWhileRunning || session.running;
}

export function externalSessionAdoptionState(
  session: Pick<
    ControlTowerExternalSessionItem,
    "running" | "readOnlyWhileRunning" | "adoptedThreadId"
  >,
): ControlTowerExternalAdoptionState {
  if (session.adoptedThreadId !== null) return "adopted";
  if (isExternalSessionReadOnly(session)) return "read_only_live";
  return "adoptable";
}

export function formatExternalSessionSourceLabel(
  source: ControlTowerExternalSessionItem["source"],
): string {
  switch (source) {
    case "claudeAgent":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "pi":
      return "Pi";
    case "hermes":
      return "Hermes";
  }
}

export function buildAdoptSessionInput(
  session: ControlTowerExternalSessionItem,
  options?: { readonly takeover?: boolean },
): ControlTowerAdoptSessionInput {
  return {
    id: session.id,
    source: session.source,
    sessionId: session.sessionId,
    ...(session.profileId ? { profileId: session.profileId } : {}),
    ...(session.providerInstanceId ? { providerInstanceId: session.providerInstanceId } : {}),
    cwd: session.cwd,
    title: session.title,
    updatedAt: session.updatedAt,
    running: session.running,
    ...(options?.takeover !== undefined ? { takeover: options.takeover } : {}),
  };
}

export function buildSubagentSteerInput(
  node: ControlTowerSubagentNode,
  text: string,
): ControlTowerSteerInput | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (node.source === "t3_thread" && node.threadId !== null) {
    return { target: "t3_thread", threadId: node.threadId, text: trimmed };
  }
  if (node.source === "hermes_subagent" && node.sessionId && node.subagentId) {
    return {
      target: "hermes_subagent",
      ...(node.profileId ? { profileId: node.profileId } : {}),
      sessionId: node.sessionId,
      subagentId: node.subagentId,
      text: trimmed,
    };
  }
  return null;
}

export function buildSessionSteerInput(
  session: ControlTowerAgentSession,
  text: string,
): ControlTowerSteerInput | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (session.threadId !== null) {
    return { target: "t3_thread", threadId: session.threadId, text: trimmed };
  }
  return null;
}

export function buildSubagentInterruptInput(
  node: ControlTowerSubagentNode,
  reason?: string,
): ControlTowerInterruptInput | null {
  if (node.source === "t3_thread" && node.threadId !== null) {
    return {
      target: "t3_thread",
      threadId: node.threadId,
      ...(reason ? { reason } : {}),
    };
  }
  if (node.source === "hermes_subagent" && node.sessionId && node.subagentId) {
    return {
      target: "hermes_subagent",
      ...(node.profileId ? { profileId: node.profileId } : {}),
      sessionId: node.sessionId,
      subagentId: node.subagentId,
    };
  }
  if (node.source === "hermes_process" && node.sessionId) {
    return {
      target: "hermes_process",
      ...(node.profileId ? { profileId: node.profileId } : {}),
      sessionId: node.sessionId,
      ...(node.processId ? { processId: node.processId } : {}),
    };
  }
  return null;
}

export function buildSessionInterruptInput(
  session: ControlTowerAgentSession,
  reason?: string,
): ControlTowerInterruptInput | null {
  if (session.threadId !== null) {
    return {
      target: "t3_thread",
      threadId: session.threadId,
      ...(reason ? { reason } : {}),
    };
  }
  return null;
}

export function buildNeedsYouRespondInput(
  item: ControlTowerNeedsYouItem,
  payload:
    | { readonly type: "choice"; readonly choice: string }
    | { readonly type: "clarify"; readonly answer: string }
    | {
        readonly type: "runtime_decision";
        readonly decision: ProviderApprovalDecision;
        readonly feedback?: string;
      }
    | { readonly type: "runtime_answers"; readonly answers: ProviderUserInputAnswers }
    | { readonly type: "secret_save"; readonly secret: string }
    | { readonly type: "secret_decline" },
): ControlTowerRespondInput | null {
  switch (item.kind) {
    case "hermes_approval": {
      if (
        payload.type !== "choice" ||
        !item.sessionId ||
        !item.promptId ||
        item.executionGeneration === null
      ) {
        return null;
      }
      const trimmed = payload.choice.trim();
      if (!trimmed) return null;
      return {
        kind: "hermes_approval",
        ...(item.profileId ? { profileId: item.profileId } : {}),
        sessionId: item.sessionId,
        executionGeneration: item.executionGeneration,
        promptId: item.promptId,
        choice: trimmed,
      };
    }
    case "hermes_clarify": {
      if (
        payload.type !== "clarify" ||
        !item.sessionId ||
        !item.promptId ||
        item.executionGeneration === null
      ) {
        return null;
      }
      return {
        kind: "hermes_clarify",
        ...(item.profileId ? { profileId: item.profileId } : {}),
        sessionId: item.sessionId,
        executionGeneration: item.executionGeneration,
        promptId: item.promptId,
        answer: payload.answer,
      };
    }
    case "hermes_room_approval": {
      if (
        payload.type !== "choice" ||
        !item.roomId ||
        !item.memberId ||
        !item.taskId ||
        !item.promptId ||
        item.executionGeneration === null
      ) {
        return null;
      }
      if (payload.choice !== "once" && payload.choice !== "deny") {
        return null;
      }
      return {
        kind: "hermes_room_approval",
        roomId: item.roomId,
        memberId: item.memberId,
        taskId: item.taskId,
        executionGeneration: item.executionGeneration,
        choice: payload.choice,
        requestId: item.promptId,
      };
    }
    case "t3_runtime_request": {
      if (item.threadId === null || !item.promptId) return null;
      const requestId = RuntimeRequestId.make(item.promptId);
      if (payload.type === "runtime_decision") {
        return {
          kind: "t3_runtime_request",
          threadId: item.threadId,
          requestId,
          decision: payload.decision,
          ...(payload.feedback !== undefined ? { feedback: payload.feedback } : {}),
        };
      }
      if (payload.type === "runtime_answers") {
        return {
          kind: "t3_runtime_request",
          threadId: item.threadId,
          requestId,
          answers: payload.answers,
        };
      }
      return null;
    }
    case "t3_secret_request": {
      if (item.threadId === null || !item.promptId) return null;
      const turnItemId = TurnItemId.make(item.promptId);
      if (payload.type === "secret_decline") {
        return {
          kind: "t3_secret_request",
          threadId: item.threadId,
          turnItemId,
          answer: { type: "decline" },
        };
      }
      if (payload.type === "secret_save") {
        const secret = payload.secret.trim();
        if (!secret) return null;
        return {
          kind: "t3_secret_request",
          threadId: item.threadId,
          turnItemId,
          answer: { type: "save", secret },
        };
      }
      return null;
    }
  }
}

export function isProviderApprovalDecision(value: string): value is ProviderApprovalDecision {
  return (
    value === "accept" ||
    value === "acceptForSession" ||
    value === "acceptAlways" ||
    value === "decline" ||
    value === "cancel"
  );
}

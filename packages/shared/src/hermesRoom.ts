import type { HermesRoomMember, PersonalInboxItem } from "@t3tools/contracts";

export interface RoomAssignmentTimelineEvent {
  readonly kind: "assignment";
  readonly id: string;
  readonly seq: number | null;
  readonly timestampMs: number | null;
  readonly assigned: ReadonlyArray<string>;
  readonly fromHandle: string | null;
  readonly summary: string;
}

export interface RoomApprovalTimelineEvent {
  readonly kind: "approval";
  readonly id: string;
  readonly seq: number | null;
  readonly timestampMs: number | null;
  readonly memberId: string;
  readonly taskId: string;
  readonly executionGeneration: number;
  readonly requestId: string;
  readonly prompt: string;
  readonly toolName: string | null;
}

export interface RoomMessageTimelineEvent {
  readonly kind: "message";
  readonly id: string;
  readonly seq: number | null;
  readonly timestampMs: number | null;
  readonly role: "user" | "assistant" | "system";
  readonly sender: string;
  readonly handle: string | null;
  readonly memberId: string | null;
  readonly text: string;
}

export interface RoomStatusTimelineEvent {
  readonly kind: "status";
  readonly id: string;
  readonly seq: number | null;
  readonly timestampMs: number | null;
  readonly eventType: string;
  readonly text: string;
}

export type NormalizedRoomTimelineEvent =
  | RoomAssignmentTimelineEvent
  | RoomApprovalTimelineEvent
  | RoomMessageTimelineEvent
  | RoomStatusTimelineEvent;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseTimestampMs(record: Record<string, unknown>): number | null {
  const candidates = [record.timestampMs, record.ts, record.createdAt, record.updatedAt, record.at];
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
      return candidate < 1e12 ? candidate * 1000 : candidate;
    }
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

function extractAssignArray(value: unknown): ReadonlyArray<string> | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      return extractAssignArray(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  const record = asRecord(value);
  if (!record) return null;

  const direct = record.assign;
  if (Array.isArray(direct)) {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const entry of direct) {
      const name = asNonEmptyString(entry);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
    return names.length > 0 ? names : null;
  }

  return (
    extractAssignArray(record.payload) ??
    extractAssignArray(record.data) ??
    extractAssignArray(record.body) ??
    extractAssignArray(record.content) ??
    extractAssignArray(record.text)
  );
}

/**
 * Extracts deduplicated target profile/member names from a `room.assignment` payload
 * such as `{"assign": ["researcher", "ops"]}` (or a JSON string / nested payload wrapper).
 */
export function parseRoomAssignment(raw: unknown): ReadonlyArray<string> | null {
  return extractAssignArray(raw);
}

export function formatRoomAssignmentSummary(assigned: ReadonlyArray<string>): string {
  return assigned
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .join(", ");
}

function eventTypeOf(record: Record<string, unknown>): string {
  return (
    asNonEmptyString(record.type) ??
    asNonEmptyString(record.event) ??
    asNonEmptyString(record.kind) ??
    asNonEmptyString(record.method) ??
    ""
  ).toLowerCase();
}

export function normalizeRoomTimelineEvent(
  raw: unknown,
  index: number,
  members?: ReadonlyArray<HermesRoomMember>,
): NormalizedRoomTimelineEvent {
  const record = asRecord(raw);
  if (!record) {
    return {
      kind: "status",
      id: `event-${index}`,
      seq: null,
      timestampMs: null,
      eventType: "event",
      text: typeof raw === "string" ? raw : JSON.stringify(raw),
    };
  }

  const seq = asFiniteNumber(record.seq);
  const id =
    asNonEmptyString(record.eventId) ??
    asNonEmptyString(record.id) ??
    (seq !== null ? `seq-${seq}` : `event-${index}`);
  const timestampMs = parseTimestampMs(record);
  const eventType = eventTypeOf(record);
  const payload = asRecord(record.payload) ?? asRecord(record.data) ?? record;

  const memberId =
    asNonEmptyString(record.memberId) ??
    asNonEmptyString(payload.memberId) ??
    asNonEmptyString(record.member_id) ??
    asNonEmptyString(payload.member_id);
  const matchedMember =
    memberId !== null && members ? members.find((m) => m.memberId === memberId) : undefined;
  const rawHandle =
    asNonEmptyString(record.handle) ??
    asNonEmptyString(payload.handle) ??
    asNonEmptyString(record.profile) ??
    asNonEmptyString(payload.profile) ??
    matchedMember?.handle ??
    matchedMember?.profile ??
    null;

  if (eventType === "room.assignment" || eventType === "assignment") {
    const assigned = parseRoomAssignment(record) ?? [];
    return {
      kind: "assignment",
      id,
      seq,
      timestampMs,
      assigned,
      fromHandle: rawHandle ?? matchedMember?.displayName ?? null,
      summary:
        asNonEmptyString(payload.summary) ??
        asNonEmptyString(payload.reason) ??
        asNonEmptyString(record.summary) ??
        formatRoomAssignmentSummary(assigned),
    };
  }

  const assignedFromPayload =
    eventType.includes("assign") || asRecord(record.payload)?.assign !== undefined
      ? parseRoomAssignment(record)
      : null;
  if (assignedFromPayload !== null) {
    return {
      kind: "assignment",
      id,
      seq,
      timestampMs,
      assigned: assignedFromPayload,
      fromHandle: rawHandle ?? matchedMember?.displayName ?? null,
      summary:
        asNonEmptyString(payload.summary) ??
        asNonEmptyString(payload.reason) ??
        formatRoomAssignmentSummary(assignedFromPayload),
    };
  }

  const requestId =
    asNonEmptyString(record.requestId) ??
    asNonEmptyString(payload.requestId) ??
    asNonEmptyString(record.request_id) ??
    asNonEmptyString(payload.request_id);
  const taskId =
    asNonEmptyString(record.taskId) ??
    asNonEmptyString(payload.taskId) ??
    asNonEmptyString(record.task_id) ??
    asNonEmptyString(payload.task_id);
  const executionGeneration =
    asFiniteNumber(record.executionGeneration) ??
    asFiniteNumber(payload.executionGeneration) ??
    asFiniteNumber(record.execution_generation) ??
    asFiniteNumber(payload.execution_generation) ??
    0;

  if (
    requestId !== null &&
    taskId !== null &&
    memberId !== null &&
    (eventType.includes("approval") || eventType.includes("permission"))
  ) {
    return {
      kind: "approval",
      id,
      seq,
      timestampMs,
      memberId,
      taskId,
      executionGeneration,
      requestId,
      prompt:
        asNonEmptyString(payload.prompt) ??
        asNonEmptyString(payload.message) ??
        asNonEmptyString(payload.detail) ??
        asNonEmptyString(payload.command) ??
        asNonEmptyString(record.text) ??
        requestId,
      toolName:
        asNonEmptyString(payload.toolName) ??
        asNonEmptyString(payload.tool) ??
        asNonEmptyString(payload.tool_name) ??
        null,
    };
  }

  const text =
    asNonEmptyString(record.text) ??
    asNonEmptyString(payload.text) ??
    asNonEmptyString(record.message) ??
    asNonEmptyString(payload.message) ??
    asNonEmptyString(payload.content) ??
    asNonEmptyString(record.content);

  if (text !== null) {
    const rawRole = (
      asNonEmptyString(record.role) ??
      asNonEmptyString(payload.role) ??
      asNonEmptyString(record.senderRole) ??
      ""
    ).toLowerCase();
    const isUser =
      rawRole === "user" ||
      rawRole === "human" ||
      eventType === "room.user" ||
      eventType === "user.message" ||
      eventType === "message.user";
    const isSystem =
      rawRole === "system" || eventType === "room.system" || eventType === "room.notice";
    const sender =
      asNonEmptyString(record.senderName) ??
      asNonEmptyString(payload.senderName) ??
      asNonEmptyString(record.sender) ??
      asNonEmptyString(payload.sender) ??
      matchedMember?.displayName ??
      rawHandle ??
      (isUser ? "You" : isSystem ? "System" : "Agent");

    return {
      kind: "message",
      id,
      seq,
      timestampMs,
      role: isUser ? "user" : isSystem ? "system" : "assistant",
      sender,
      handle: rawHandle,
      memberId,
      text,
    };
  }

  return {
    kind: "status",
    id,
    seq,
    timestampMs,
    eventType: eventType || "event",
    text: JSON.stringify(payload),
  };
}

/**
 * Appends an `@handle` mention cleanly to the room message draft.
 * Avoids duplicating an already-present trailing mention of the same handle.
 */
export function insertProfileMention(draft: string, rawHandle: string): string {
  const handle = rawHandle.trim().replace(/^@+/, "");
  if (!handle) return draft;
  const token = `@${handle}`;
  const trimmedEnd = draft.trimEnd();
  if (trimmedEnd.length === 0) {
    return `${token} `;
  }
  const trailingToken = trimmedEnd.split(/\s+/).at(-1) ?? "";
  if (trailingToken.toLowerCase() === token.toLowerCase()) {
    return draft.endsWith(" ") ? draft : `${draft} `;
  }
  const separator = /\s$/.test(draft) ? "" : " ";
  return `${draft}${separator}${token} `;
}

/**
 * Sorts inbox items with unread items first, then newest `deliveredAt` descending,
 * with a deterministic `sessionId` tie-breaker.
 */
export function sortInboxItems<
  T extends Pick<PersonalInboxItem, "unread" | "deliveredAt" | "sessionId">,
>(items: ReadonlyArray<T>): ReadonlyArray<T> {
  return [...items].sort((left, right) => {
    if (left.unread !== right.unread) {
      return left.unread ? -1 : 1;
    }
    if (left.deliveredAt !== right.deliveredAt) {
      return right.deliveredAt - left.deliveredAt;
    }
    return left.sessionId.localeCompare(right.sessionId);
  });
}

export function normalizeRoomTimestampMs(updatedAt: number | undefined): number | null {
  if (updatedAt === undefined || !Number.isFinite(updatedAt) || updatedAt <= 0) return null;
  return updatedAt < 1e12 ? updatedAt * 1000 : updatedAt;
}

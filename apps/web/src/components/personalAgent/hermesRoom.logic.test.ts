import { describe, expect, it } from "vite-plus/test";

import {
  formatRoomAssignmentSummary,
  insertProfileMention,
  normalizeRoomTimelineEvent,
  parseRoomAssignment,
  sortInboxItems,
} from "./hermesRoom.logic";

describe("parseRoomAssignment", () => {
  it("parses direct assign arrays and deduplicates trimmed entries", () => {
    expect(parseRoomAssignment({ assign: ["researcher", " ops ", "researcher", ""] })).toEqual([
      "researcher",
      "ops",
    ]);
  });

  it("parses JSON string payloads and nested data wrappers", () => {
    expect(parseRoomAssignment('{"assign": ["researcher", "ops"]}')).toEqual(["researcher", "ops"]);
    expect(parseRoomAssignment({ payload: { assign: ["lead", "ops"] } })).toEqual(["lead", "ops"]);
    expect(parseRoomAssignment({ data: { text: '{"assign":["writer"]}' } })).toEqual(["writer"]);
  });

  it("returns null for empty or invalid payloads", () => {
    expect(parseRoomAssignment(null)).toBeNull();
    expect(parseRoomAssignment({ assign: [] })).toBeNull();
    expect(parseRoomAssignment("not-json")).toBeNull();
    expect(parseRoomAssignment({ other: ["a"] })).toBeNull();
  });
});

describe("normalizeRoomTimelineEvent", () => {
  it("normalizes room.assignment events with formatted summary", () => {
    const event = normalizeRoomTimelineEvent(
      {
        id: "ev-1",
        seq: 4,
        type: "room.assignment",
        handle: "lead",
        payload: { assign: ["researcher", "ops"] },
      },
      0,
    );
    expect(event).toEqual({
      kind: "assignment",
      id: "ev-1",
      seq: 4,
      timestampMs: null,
      assigned: ["researcher", "ops"],
      fromHandle: "lead",
      summary: "researcher, ops",
    });
    expect(formatRoomAssignmentSummary(["researcher", "ops"])).toBe("researcher, ops");
  });

  it("normalizes approval requests with action identifiers", () => {
    const event = normalizeRoomTimelineEvent(
      {
        eventId: "ap-1",
        seq: 7,
        type: "room.approval_requested",
        memberId: "m-ops",
        taskId: "t-12",
        executionGeneration: 2,
        requestId: "req-99",
        payload: { toolName: "bash", prompt: "Restart staging worker?" },
      },
      1,
    );
    expect(event).toEqual({
      kind: "approval",
      id: "ap-1",
      seq: 7,
      timestampMs: null,
      memberId: "m-ops",
      taskId: "t-12",
      executionGeneration: 2,
      requestId: "req-99",
      prompt: "Restart staging worker?",
      toolName: "bash",
    });
  });

  it("normalizes member messages using room member metadata", () => {
    const event = normalizeRoomTimelineEvent(
      {
        id: "msg-1",
        seq: 8,
        role: "assistant",
        memberId: "m-res",
        text: "Found 3 relevant PRs.",
      },
      2,
      [
        {
          memberId: "m-res",
          profile: "researcher",
          handle: "researcher",
          displayName: "Researcher",
        },
      ],
    );
    expect(event).toMatchObject({
      kind: "message",
      id: "msg-1",
      seq: 8,
      role: "assistant",
      sender: "Researcher",
      handle: "researcher",
      text: "Found 3 relevant PRs.",
    });
  });

  it("returns null sender when no explicit sender or handle exists", () => {
    const event = normalizeRoomTimelineEvent(
      {
        id: "msg-2",
        seq: 9,
        role: "user",
        text: "Hello room",
      },
      3,
    );
    expect(event).toMatchObject({
      kind: "message",
      id: "msg-2",
      seq: 9,
      role: "user",
      sender: null,
      handle: null,
      text: "Hello room",
    });
  });
});

describe("insertProfileMention", () => {
  it("inserts @handle into empty and populated drafts cleanly", () => {
    expect(insertProfileMention("", "researcher")).toBe("@researcher ");
    expect(insertProfileMention("Check logs", "@ops")).toBe("Check logs @ops ");
    expect(insertProfileMention("Check logs ", "ops")).toBe("Check logs @ops ");
  });

  it("avoids duplicating a trailing mention of the same handle", () => {
    expect(insertProfileMention("@researcher ", "researcher")).toBe("@researcher ");
    expect(insertProfileMention("Ask @ops", "ops")).toBe("Ask @ops ");
  });
});

describe("sortInboxItems", () => {
  it("sorts unread items before read items and newest deliveredAt first", () => {
    const sorted = sortInboxItems([
      { sessionId: "s-read-new", unread: false, deliveredAt: 500 },
      { sessionId: "s-unread-old", unread: true, deliveredAt: 100 },
      { sessionId: "s-unread-new", unread: true, deliveredAt: 300 },
      { sessionId: "s-read-old", unread: false, deliveredAt: 200 },
      { sessionId: "s-unread-tie-b", unread: true, deliveredAt: 300 },
    ]);
    expect(sorted.map((item) => item.sessionId)).toEqual([
      "s-unread-new",
      "s-unread-tie-b",
      "s-unread-old",
      "s-read-new",
      "s-read-old",
    ]);
  });
});

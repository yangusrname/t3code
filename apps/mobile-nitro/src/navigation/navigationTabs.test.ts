import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_NAVIGATION_TAB_CAPACITY,
  enabledNavigationTabs,
  NAVIGATION_TAB_ORDER,
  overflowNavigationTabs,
  resolveHiddenNavigationTabs,
  resolveNavigationTabOrder,
  toggleNavigationTabVisibility,
  visibleNavigationTabs,
} from "./navigationTabs.ts";

describe("navigationTabs", () => {
  it("defaults to chats, agents, code, hub and migrates legacy stored tab arrays without duplicates", () => {
    expect(NAVIGATION_TAB_ORDER).toEqual(["chats", "agents", "code", "hub"]);
    expect(DEFAULT_NAVIGATION_TAB_CAPACITY).toBe(4);
    expect(resolveNavigationTabOrder(undefined)).toEqual(["chats", "agents", "code", "hub"]);
    expect(resolveNavigationTabOrder(["threads", "pullRequests", "usage", "issues"])).toEqual([
      "chats",
      "code",
      "hub",
      "agents",
    ]);
    expect(visibleNavigationTabs(undefined, [])).toEqual(["chats", "agents", "code", "hub"]);
    expect(overflowNavigationTabs(undefined, [], DEFAULT_NAVIGATION_TAB_CAPACITY)).toEqual([]);
  });

  it("completes partial or unknown saved orders and migrates legacy keys without duplicates", () => {
    expect(
      resolveNavigationTabOrder(["issues", "unknown", 123, null, "threads", "issues"]),
    ).toEqual(["code", "chats", "agents", "hub"]);
    expect(resolveNavigationTabOrder(["hub", "pullRequests", "code", "usage"])).toEqual([
      "hub",
      "code",
      "chats",
      "agents",
    ]);
  });

  it("toggles visibility and handles legacy hidden tab keys without hiding hub", () => {
    const hidden = toggleNavigationTabVisibility([], "agents");
    expect(resolveHiddenNavigationTabs(hidden)).toEqual(["agents"]);
    expect(resolveHiddenNavigationTabs(["usage", "pullRequests", "issues", "unknown"])).toEqual([
      "code",
    ]);
    expect(toggleNavigationTabVisibility([], "hub")).toEqual([]);
    expect(visibleNavigationTabs(undefined, ["usage"])).toEqual(["chats", "agents", "code", "hub"]);
    expect(enabledNavigationTabs(NAVIGATION_TAB_ORDER, hidden)).toEqual(["chats", "code", "hub"]);
    expect(visibleNavigationTabs(NAVIGATION_TAB_ORDER, hidden)).toEqual(["chats", "code", "hub"]);
    expect(overflowNavigationTabs(NAVIGATION_TAB_ORDER, hidden)).toEqual([]);
    expect(toggleNavigationTabVisibility(hidden, "agents")).toEqual([]);
  });
});

import { msg, type Msg } from "gt-i18n";

export const NAVIGATION_TAB_ORDER = ["chats", "agents", "code", "hub"] as const;
export type NavigationTab = (typeof NAVIGATION_TAB_ORDER)[number];

/** Maximum customizable tabs shown in the bottom bar alongside the floating compose action. */
export const DEFAULT_NAVIGATION_TAB_CAPACITY = 4;

export const NAVIGATION_TAB_LABELS: Readonly<Record<NavigationTab, string | Msg>> = {
  chats: msg({ context: "navigation tab, list of chat threads" })`Chats`,
  agents: msg({ context: "navigation tab, control tower for agents and automations" })`Agents`,
  code: msg({ context: "navigation tab, projects, pull requests, and issues" })`Code`,
  hub: msg({ context: "navigation tab, personal agent hub, usage, and settings" })`Hub`,
};

export const NAVIGATION_TAB_SETTINGS_LABELS: Readonly<Record<NavigationTab, string | Msg>> = {
  chats: msg({ context: "navigation tab, list of chat threads" })`Chats`,
  agents: msg({ context: "navigation tab, control tower for agents and automations" })`Agents`,
  code: msg({ context: "navigation tab, projects, pull requests, and issues" })`Code`,
  hub: msg({ context: "navigation tab, personal agent hub, usage, and settings" })`Hub`,
};

export function isNavigationTab(value: unknown): value is NavigationTab {
  return NAVIGATION_TAB_ORDER.some((tab) => tab === value);
}

/** Maps canonical and legacy saved navigation tab keys onto the 4-domain tab layout. */
export function migrateLegacyTabKey(raw: unknown): NavigationTab | null {
  if (isNavigationTab(raw)) return raw;
  switch (raw) {
    case "threads":
      return "chats";
    case "pullRequests":
    case "issues":
      return "code";
    case "usage":
      return "hub";
    default:
      return null;
  }
}

function migrateSavedTabs(saved?: readonly unknown[]): readonly NavigationTab[] {
  if (!saved?.length) return [];
  const migrated: NavigationTab[] = [];
  for (const raw of saved) {
    const tab = migrateLegacyTabKey(raw);
    if (tab !== null && !migrated.includes(tab)) migrated.push(tab);
  }
  return migrated;
}

/** Complete older preferences without losing their order or retaining removed sections. */
export function resolveNavigationTabOrder(saved?: readonly unknown[]): readonly NavigationTab[] {
  if (!saved?.length) return NAVIGATION_TAB_ORDER;
  return [...new Set([...migrateSavedTabs(saved), ...NAVIGATION_TAB_ORDER])];
}

export function moveNavigationTab(
  saved: readonly unknown[] | undefined,
  tab: NavigationTab,
  position: number,
): readonly NavigationTab[] {
  const order = [...resolveNavigationTabOrder(saved)];
  const from = order.indexOf(tab);
  if (from === -1) return order;
  const to = Math.max(0, Math.min(order.length - 1, position));
  order.splice(from, 1);
  order.splice(to, 0, tab);
  return order;
}

export function resolveHiddenNavigationTabs(saved?: readonly unknown[]): readonly NavigationTab[] {
  return migrateSavedTabs(saved).filter((tab) => tab !== "hub");
}

export function toggleNavigationTabVisibility(
  saved: readonly unknown[] | undefined,
  tab: NavigationTab,
): readonly NavigationTab[] {
  const hidden = resolveHiddenNavigationTabs(saved);
  if (tab === "hub") return hidden;
  return hidden.includes(tab) ? hidden.filter((candidate) => candidate !== tab) : [...hidden, tab];
}

export function enabledNavigationTabs(
  saved?: readonly unknown[],
  hidden?: readonly unknown[],
): readonly NavigationTab[] {
  const excluded = resolveHiddenNavigationTabs(hidden);
  return resolveNavigationTabOrder(saved).filter((tab) => !excluded.includes(tab));
}

export function visibleNavigationTabs(
  saved?: readonly unknown[],
  hidden?: readonly unknown[],
  capacity = DEFAULT_NAVIGATION_TAB_CAPACITY,
): readonly NavigationTab[] {
  return enabledNavigationTabs(saved, hidden).slice(0, capacity);
}

export function overflowNavigationTabs(
  saved?: readonly unknown[],
  hidden?: readonly unknown[],
  capacity = DEFAULT_NAVIGATION_TAB_CAPACITY,
): readonly NavigationTab[] {
  return enabledNavigationTabs(saved, hidden).slice(capacity);
}

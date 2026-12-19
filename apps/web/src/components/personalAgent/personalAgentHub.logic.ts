import { PersonalAgentHubError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const isPersonalAgentHubError = Schema.is(PersonalAgentHubError);

export const PERSONAL_AGENT_HUB_TABS = [
  "overview",
  "soul",
  "memory",
  "files",
  "skills",
  "automations",
  "profiles",
  "devices",
] as const;

export type PersonalAgentHubTab = (typeof PERSONAL_AGENT_HUB_TABS)[number];

export interface PersonalAgentHubSearch {
  readonly env?: string | undefined;
  readonly tab?: PersonalAgentHubTab | undefined;
  readonly profile?: string | undefined;
}

export function parsePersonalAgentHubTab(value: unknown): PersonalAgentHubTab | undefined {
  if (typeof value !== "string") return undefined;
  return (PERSONAL_AGENT_HUB_TABS as ReadonlyArray<string>).includes(value)
    ? (value as PersonalAgentHubTab)
    : undefined;
}

export function formatPersonalFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unitIndex]}`;
}

export function formatPersonalTimestamp(mtimeMs: number): string {
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) return "";
  return new Date(mtimeMs).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatPersonalIsoTimestamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms <= 0) return iso;
  return formatPersonalTimestamp(ms);
}

export function formatPersonalDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "0 ms";
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`;
  const seconds = durationMs / 1000;
  return seconds >= 10 ? `${Math.round(seconds)} s` : `${Math.round(seconds * 10) / 10} s`;
}

export function parseAllowedFileRootsInput(text: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const raw of text.split(/[\n,]+/)) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    roots.push(trimmed);
  }
  return roots;
}

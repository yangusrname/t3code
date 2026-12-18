import type { PersonalAgentMemoryEntry } from "@t3tools/contracts";

export const HERMES_MEMORY_DELIMITER = "\n§\n";

function fnv1aHex(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function stableEntryId(content: string, occurrence: number): string {
  const shortHash = `${fnv1aHex(content, 0x811c9dc5)}${fnv1aHex(content, 0x01000193).slice(0, 4)}`;
  return occurrence === 0 ? shortHash : `${shortHash}-${occurrence}`;
}

export function normalizeMemoryComparisonKey(content: string): string {
  return content.trim().replace(/\s+/g, " ").toLowerCase();
}

export function splitMemorySegments(raw: string): ReadonlyArray<string> {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (normalized.trim().length === 0) {
    return [];
  }
  const segments = normalized.split("\n§\n");
  const result: string[] = [];
  for (const segment of segments) {
    const trimmed = segment.trim();
    if (trimmed.length === 0 || trimmed === "§") {
      continue;
    }
    const stripped = trimmed
      .replace(/^§\s*\n/, "")
      .replace(/\n\s*§$/, "")
      .trim();
    if (stripped.length > 0) {
      result.push(stripped);
    }
  }
  return result;
}

export function parseMemoryEntries(raw: string): ReadonlyArray<PersonalAgentMemoryEntry> {
  const segments = splitMemorySegments(raw);
  const occurrences = new Map<string, number>();
  return segments.map((content) => {
    const count = occurrences.get(content) ?? 0;
    occurrences.set(content, count + 1);
    return {
      id: stableEntryId(content, count),
      content,
      charCount: content.length,
    };
  });
}

export function serializeMemoryEntries(entries: ReadonlyArray<string>): string {
  return entries
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .join(HERMES_MEMORY_DELIMITER);
}

export type MemoryMutationResult =
  | {
      readonly ok: true;
      readonly raw: string;
      readonly entries: ReadonlyArray<PersonalAgentMemoryEntry>;
    }
  | {
      readonly ok: false;
      readonly reason: "empty_content" | "index_out_of_bounds";
    };

export function upsertMemoryEntry(
  raw: string,
  content: string,
  index?: number,
): MemoryMutationResult {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "empty_content" };
  }
  const segments = [...splitMemorySegments(raw)];
  if (index !== undefined) {
    if (!Number.isInteger(index) || index < 0 || index >= segments.length) {
      return { ok: false, reason: "index_out_of_bounds" };
    }
    segments[index] = trimmed;
  } else {
    segments.push(trimmed);
  }
  const nextRaw = serializeMemoryEntries(segments);
  return {
    ok: true,
    raw: nextRaw,
    entries: parseMemoryEntries(nextRaw),
  };
}

export function deleteMemoryEntry(raw: string, index: number): MemoryMutationResult {
  const segments = [...splitMemorySegments(raw)];
  if (!Number.isInteger(index) || index < 0 || index >= segments.length) {
    return { ok: false, reason: "index_out_of_bounds" };
  }
  segments.splice(index, 1);
  const nextRaw = serializeMemoryEntries(segments);
  return {
    ok: true,
    raw: nextRaw,
    entries: parseMemoryEntries(nextRaw),
  };
}

export function appendDeduplicatedMemoryEntries(
  raw: string,
  additions: ReadonlyArray<string>,
): {
  readonly raw: string;
  readonly entries: ReadonlyArray<PersonalAgentMemoryEntry>;
  readonly addedCount: number;
} {
  const segments = [...splitMemorySegments(raw)];
  const seen = new Set(segments.map(normalizeMemoryComparisonKey));
  let addedCount = 0;
  for (const candidate of additions) {
    const trimmed = candidate.trim();
    if (trimmed.length === 0) continue;
    const key = normalizeMemoryComparisonKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    segments.push(trimmed);
    addedCount += 1;
  }
  const nextRaw = serializeMemoryEntries(segments);
  return {
    raw: nextRaw,
    entries: parseMemoryEntries(nextRaw),
    addedCount,
  };
}

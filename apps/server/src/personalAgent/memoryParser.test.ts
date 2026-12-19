import { describe, expect, it } from "@effect/vitest";
import {
  appendDeduplicatedMemoryEntries,
  deleteMemoryEntry,
  HERMES_MEMORY_DELIMITER,
  parseMemoryEntries,
  serializeMemoryEntries,
  upsertMemoryEntry,
} from "./memoryParser.ts";

describe("memoryParser", () => {
  it("parses Hermes delimiter entries and ignores whitespace-only segments", () => {
    const raw = "  First fact  \n§\n   \n§\nSecond\nmultiline fact\n§\n\n";
    const entries = parseMemoryEntries(raw);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.content).toBe("First fact");
    expect(entries[0]?.charCount).toBe("First fact".length);
    expect(entries[1]?.content).toBe("Second\nmultiline fact");
    expect(entries[1]?.charCount).toBe("Second\nmultiline fact".length);
    expect(entries[0]?.id).not.toBe(entries[1]?.id);
  });

  it("produces unique deterministic ids for duplicate entries and empty list for blank raw", () => {
    expect(parseMemoryEntries("")).toEqual([]);
    expect(parseMemoryEntries("  \n \t ")).toEqual([]);

    const duplicate = parseMemoryEntries("same\n§\nsame");
    expect(duplicate).toHaveLength(2);
    expect(duplicate[0]?.id).not.toBe(duplicate[1]?.id);
    expect(parseMemoryEntries("same\n§\nsame")).toEqual(duplicate);
  });

  it("serializes entries with exact Hermes delimiter", () => {
    expect(serializeMemoryEntries([" alpha ", "", "  ", "beta"])).toBe(
      `alpha${HERMES_MEMORY_DELIMITER}beta`,
    );
    expect(serializeMemoryEntries([])).toBe("");
  });

  it("upserts by index, appends when index is omitted, and deletes by index", () => {
    const appended = upsertMemoryEntry("one\n§\ntwo", "three");
    expect(appended.ok).toBe(true);
    if (!appended.ok) return;
    expect(appended.raw).toBe("one\n§\ntwo\n§\nthree");

    const updated = upsertMemoryEntry(appended.raw, "TWO-edited", 1);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.raw).toBe("one\n§\nTWO-edited\n§\nthree");

    const deleted = deleteMemoryEntry(updated.raw, 0);
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.raw).toBe("TWO-edited\n§\nthree");

    expect(upsertMemoryEntry("one", "x", 5)).toEqual({ ok: false, reason: "index_out_of_bounds" });
    expect(deleteMemoryEntry("one", -1)).toEqual({ ok: false, reason: "index_out_of_bounds" });
    expect(upsertMemoryEntry("one", "   ")).toEqual({ ok: false, reason: "empty_content" });
  });

  it("appends only deduplicated non-empty entries", () => {
    const result = appendDeduplicatedMemoryEntries("User prefers TypeScript\n§\nLives in PST", [
      "  user   prefers typescript ",
      "Uses Neovim",
      "",
      "uses neovim",
      "Works on T3 Code",
    ]);
    expect(result.addedCount).toBe(2);
    expect(result.entries.map((entry) => entry.content)).toEqual([
      "User prefers TypeScript",
      "Lives in PST",
      "Uses Neovim",
      "Works on T3 Code",
    ]);
  });
});

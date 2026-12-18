import {
  PersonalAgentHubError,
  type PersonalSkillDetail,
  type PersonalSkillGetInput,
  type PersonalSkillLockInput,
  type PersonalSkillSaveInput,
  type PersonalSkillsListResult,
  type PersonalSkillSource,
  type PersonalSkillSummary,
  type PersonalSkillToggleInput,
  type ServerSettings,
} from "@t3tools/contracts";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Yaml from "yaml";

import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { expandPersonalPath } from "./personalPathPolicy.ts";

const MAX_SCAN_DEPTH = 3;
const TEXT_ENCODER = new TextEncoder();
const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

const isPersonalAgentHubError = Schema.is(PersonalAgentHubError);
const encodeUnknownJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function toIoError(detail: string, cause: unknown): PersonalAgentHubError {
  return isPersonalAgentHubError(cause)
    ? cause
    : new PersonalAgentHubError({ code: "io", detail, cause });
}

interface ParsedSkillFrontmatter {
  readonly name: string | null;
  readonly description: string | null;
  readonly category: string | null;
}

function parseSkillFrontmatter(content: string): ParsedSkillFrontmatter {
  const match = FRONTMATTER_REGEX.exec(content);
  if (!match?.[1]) {
    return { name: null, description: null, category: null };
  }
  const rawYaml = match[1];
  try {
    const parsed = Yaml.parse(rawYaml);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const metadata =
        record.metadata !== null &&
        typeof record.metadata === "object" &&
        !Array.isArray(record.metadata)
          ? (record.metadata as Record<string, unknown>)
          : null;
      const hermesMeta =
        metadata?.hermes !== null &&
        typeof metadata?.hermes === "object" &&
        !Array.isArray(metadata?.hermes)
          ? (metadata.hermes as Record<string, unknown>)
          : null;
      const name =
        typeof record.name === "string" && record.name.trim() ? record.name.trim() : null;
      const description = typeof record.description === "string" ? record.description.trim() : null;
      const categoryCandidate = hermesMeta?.category ?? record.category;
      const category =
        typeof categoryCandidate === "string" && categoryCandidate.trim()
          ? categoryCandidate.trim()
          : null;
      return { name, description, category };
    }
  } catch {
    // Fall back to line-based extraction for loosely formatted frontmatter.
  }

  let name: string | null = null;
  let description: string | null = null;
  let category: string | null = null;
  for (const line of rawYaml.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!name && trimmed.startsWith("name:")) {
      const value = trimmed
        .slice("name:".length)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (value) name = value;
    } else if (!description && trimmed.startsWith("description:")) {
      const value = trimmed
        .slice("description:".length)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (value) description = value;
    } else if (!category && trimmed.startsWith("category:")) {
      const value = trimmed
        .slice("category:".length)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (value) category = value;
    }
  }
  return { name, description, category };
}

interface UsageEntryRecord {
  readonly use_count?: unknown;
  readonly locked?: unknown;
  readonly [key: string]: unknown;
}

type UsageFileRecord = Record<string, UsageEntryRecord>;

function parseUsageJson(raw: string): UsageFileRecord {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as UsageFileRecord;
    }
  } catch {
    // Ignore malformed usage JSON on read.
  }
  return {};
}

type LocksFileFormat =
  | { readonly kind: "json-array"; readonly keys: Set<string> }
  | { readonly kind: "json-object"; readonly map: Record<string, boolean> }
  | { readonly kind: "lines"; readonly keys: Set<string> };

function parseLocksFile(raw: string): LocksFileFormat {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return {
          kind: "json-array",
          keys: new Set(parsed.filter((entry): entry is string => typeof entry === "string")),
        };
      }
    } catch {
      // Fall through to lines parser.
    }
  }
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const map: Record<string, boolean> = {};
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === "boolean") map[key] = value;
        }
        return { kind: "json-object", map };
      }
    } catch {
      // Fall through to lines parser.
    }
  }
  const keys = new Set(
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#")),
  );
  return { kind: "lines", keys };
}

function serializeLocksFile(format: LocksFileFormat, key: string, locked: boolean): string {
  if (format.kind === "json-array") {
    const next = new Set(format.keys);
    if (locked) next.add(key);
    else next.delete(key);
    return `${JSON.stringify([...next].toSorted(), null, 2)}\n`;
  }
  if (format.kind === "json-object") {
    const next = { ...format.map };
    if (locked) next[key] = true;
    else delete next[key];
    return `${JSON.stringify(next, null, 2)}\n`;
  }
  const next = new Set(format.keys);
  if (locked) next.add(key);
  else next.delete(key);
  return next.size === 0 ? "" : `${[...next].toSorted().join("\n")}\n`;
}

interface DiscoveredSkill {
  readonly summary: PersonalSkillSummary;
  readonly dirName: string;
  readonly relDir: string;
}

export class PersonalSkillsService extends Context.Service<
  PersonalSkillsService,
  {
    readonly listSkills: () => Effect.Effect<PersonalSkillsListResult, PersonalAgentHubError>;
    readonly getSkill: (
      input: PersonalSkillGetInput,
    ) => Effect.Effect<PersonalSkillDetail, PersonalAgentHubError>;
    readonly toggleSkill: (
      input: PersonalSkillToggleInput,
    ) => Effect.Effect<PersonalSkillsListResult, PersonalAgentHubError>;
    readonly saveSkill: (
      input: PersonalSkillSaveInput,
    ) => Effect.Effect<PersonalSkillDetail, PersonalAgentHubError>;
    readonly setSkillLock: (
      input: PersonalSkillLockInput,
    ) => Effect.Effect<PersonalSkillDetail, PersonalAgentHubError>;
  }
>()("t3/personalAgent/PersonalSkillsService") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const digest = yield* Digest.Digest;
  const mutationLock = Semaphore.makeUnsafe(1);

  const resolveHermesSkillsDir = (): string => {
    const rawHermesHome = env.HERMES_HOME?.trim();
    const hermesHome = rawHermesHome
      ? pathApi.resolve(expandPersonalPath(rawHermesHome, homeDir))
      : pathApi.join(homeDir, ".hermes");
    return pathApi.join(hermesHome, "skills");
  };

  const resolveWorkspaceRoot = Effect.fnUntraced(function* (settings: ServerSettings) {
    const configured = settings.personalAgent.workspacePath.trim();
    if (configured.length > 0) {
      return pathApi.resolve(expandPersonalPath(configured, homeDir));
    }
    if (settings.personalAgent.projectId !== null) {
      const projectOpt = yield* projects
        .getById(settings.personalAgent.projectId)
        .pipe(Effect.orElseSucceed(Option.none));
      if (Option.isSome(projectOpt)) {
        return pathApi.resolve(projectOpt.value.workspaceRoot);
      }
    }
    return null;
  });

  const readFileWithEtag = Effect.fn("PersonalSkillsService.readFileWithEtag")(function* (
    filePath: string,
  ) {
    const stat = yield* fileSystem.stat(filePath).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError((cause) => toIoError(`Failed to inspect '${filePath}'.`, cause)),
    );
    if (Option.isNone(stat) || stat.value.type !== "File") {
      return yield* new PersonalAgentHubError({
        code: "not_found",
        detail: `Skill file '${filePath}' was not found.`,
      });
    }
    const content = yield* fileSystem
      .readFileString(filePath)
      .pipe(Effect.mapError((cause) => toIoError(`Failed to read '${filePath}'.`, cause)));
    const hashBytes = yield* digest
      .digest(Digest.sha256, TEXT_ENCODER.encode(content))
      .pipe(Effect.mapError((cause) => toIoError("Failed to compute skill file digest.", cause)));
    const mtimeMs = Option.isSome(stat.value.mtime) ? stat.value.mtime.value.getTime() : 0;
    return {
      content,
      mtimeMs,
      etag: `${Math.trunc(mtimeMs)}:${content.length}:${Hex.encode(hashBytes).slice(0, 16)}`,
    };
  });

  const readHermesUsageAndLocks = Effect.fnUntraced(function* (hermesSkillsDir: string) {
    const usagePath = pathApi.join(hermesSkillsDir, ".usage.json");
    const locksPath = pathApi.join(hermesSkillsDir, ".locks");

    const usageRaw = yield* fileSystem
      .readFileString(usagePath)
      .pipe(Effect.orElseSucceed(() => ""));
    const usage = parseUsageJson(usageRaw);

    const lockedKeys = new Set<string>();
    for (const [key, record] of Object.entries(usage)) {
      if (record && record.locked === true) {
        lockedKeys.add(key);
      }
    }

    // Hermes uses ~/.hermes/skills/.locks/ as a directory for fcntl advisory locks, while
    // custom/test profiles may use .locks as a regular file (JSON array/object or line list).
    const locksStat = yield* fileSystem.stat(locksPath).pipe(Effect.option);
    if (Option.isSome(locksStat) && locksStat.value.type === "File") {
      const locksRaw = yield* fileSystem
        .readFileString(locksPath)
        .pipe(Effect.orElseSucceed(() => ""));
      const parsed = parseLocksFile(locksRaw);
      if (parsed.kind === "json-object") {
        for (const [key, isLocked] of Object.entries(parsed.map)) {
          if (isLocked) lockedKeys.add(key);
        }
      } else {
        for (const key of parsed.keys) lockedKeys.add(key);
      }
    }

    return { usage, lockedKeys };
  });

  const scanRoot = Effect.fnUntraced(function* (input: {
    readonly rootDir: string;
    readonly source: PersonalSkillSource;
    readonly disabledSkills: ReadonlyArray<string>;
    readonly usage: UsageFileRecord;
    readonly lockedKeys: ReadonlySet<string>;
  }) {
    const rootStat = yield* fileSystem.stat(input.rootDir).pipe(Effect.option);
    if (Option.isNone(rootStat) || rootStat.value.type !== "Directory") {
      return [] as ReadonlyArray<DiscoveredSkill>;
    }

    const found: DiscoveredSkill[] = [];
    const visit = Effect.fnUntraced(function* (dir: string, depth: number): Effect.fn.Return<void> {
      const skillFilePath = pathApi.join(dir, "SKILL.md");
      const skillStat = yield* fileSystem.stat(skillFilePath).pipe(Effect.option);
      if (Option.isSome(skillStat) && skillStat.value.type === "File" && depth > 0) {
        const content = yield* fileSystem
          .readFileString(skillFilePath)
          .pipe(Effect.orElseSucceed(() => ""));
        const parsed = parseSkillFrontmatter(content);
        const relDir = pathApi.relative(input.rootDir, dir).split(pathApi.sep).join("/");
        const segments = relDir.split("/").filter((s) => s.length > 0);
        const dirName = pathApi.basename(dir);
        const name = parsed.name ?? dirName;
        const category = segments.length >= 2 ? segments[0]! : (parsed.category ?? "general");

        const usageRecord =
          input.usage[dirName] ?? input.usage[relDir] ?? input.usage[name] ?? undefined;
        const rawUseCount = Number(usageRecord?.use_count ?? 0);
        const usageCount =
          Number.isFinite(rawUseCount) && rawUseCount > 0 ? Math.trunc(rawUseCount) : 0;

        const id = `${input.source}:${relDir}`;
        const locked =
          input.lockedKeys.has(dirName) ||
          input.lockedKeys.has(relDir) ||
          input.lockedKeys.has(name) ||
          input.lockedKeys.has(id);

        found.push({
          dirName,
          relDir,
          summary: {
            id,
            name,
            category,
            description: parsed.description ?? "",
            source: input.source,
            path: skillFilePath,
            enabled: !isSkillDisabled(input.disabledSkills, name),
            locked,
            usageCount,
          },
        });
        return;
      }

      if (depth >= MAX_SCAN_DEPTH) return;
      const entries = yield* fileSystem
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      for (const entryName of entries) {
        if (entryName.startsWith(".") || entryName === "node_modules") continue;
        const childPath = pathApi.join(dir, entryName);
        const childStat = yield* fileSystem.stat(childPath).pipe(Effect.option);
        if (Option.isSome(childStat) && childStat.value.type === "Directory") {
          yield* visit(childPath, depth + 1);
        }
      }
    });

    yield* visit(input.rootDir, 0);
    return found;
  });

  const scanAllSkills = Effect.fn("PersonalSkillsService.scanAllSkills")(function* () {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) => toIoError("Failed to read server settings.", cause)),
    );
    const hermesSkillsDir = resolveHermesSkillsDir();
    const userSkillsDir = pathApi.join(homeDir, ".agents", "skills");
    const workspaceRoot = yield* resolveWorkspaceRoot(settings);
    const resolvedHome = pathApi.resolve(homeDir);
    const projectSkillsDir =
      workspaceRoot !== null && workspaceRoot !== resolvedHome
        ? pathApi.join(workspaceRoot, ".agents", "skills")
        : null;

    const { usage, lockedKeys } = yield* readHermesUsageAndLocks(hermesSkillsDir);

    const roots: Array<{ readonly dir: string; readonly source: PersonalSkillSource }> = [
      { dir: hermesSkillsDir, source: "hermes" },
      { dir: userSkillsDir, source: "user" },
      ...(projectSkillsDir !== null ? [{ dir: projectSkillsDir, source: "project" as const }] : []),
    ];

    const scanned = yield* Effect.forEach(roots, (root) =>
      scanRoot({
        rootDir: root.dir,
        source: root.source,
        disabledSkills: settings.disabledSkills,
        usage,
        lockedKeys,
      }),
    );

    const skills = scanned.flat();
    skills.sort(
      (left, right) =>
        left.summary.source.localeCompare(right.summary.source) ||
        left.summary.category.localeCompare(right.summary.category) ||
        left.summary.name.localeCompare(right.summary.name),
    );
    return { settings, hermesSkillsDir, skills };
  });

  const findSkillById = Effect.fnUntraced(function* (id: string) {
    const state = yield* scanAllSkills();
    const found = state.skills.find((entry) => entry.summary.id === id);
    if (!found) {
      return yield* new PersonalAgentHubError({
        code: "not_found",
        detail: `Skill '${id}' was not found.`,
      });
    }
    return { ...state, found };
  });

  const buildSkillDetail = Effect.fnUntraced(function* (summary: PersonalSkillSummary) {
    const file = yield* readFileWithEtag(summary.path);
    return {
      ...summary,
      content: file.content,
      etag: file.etag,
      mtimeMs: file.mtimeMs,
    } satisfies PersonalSkillDetail;
  });

  const listSkills: PersonalSkillsService["Service"]["listSkills"] = Effect.fn(
    "PersonalSkillsService.listSkills",
  )(function* () {
    const { skills } = yield* scanAllSkills();
    return { skills: skills.map((entry) => entry.summary) };
  });

  const getSkill: PersonalSkillsService["Service"]["getSkill"] = Effect.fn(
    "PersonalSkillsService.getSkill",
  )(function* (input) {
    const { found } = yield* findSkillById(input.id);
    return yield* buildSkillDetail(found.summary);
  });

  const toggleSkill: PersonalSkillsService["Service"]["toggleSkill"] = Effect.fn(
    "PersonalSkillsService.toggleSkill",
  )(function* (input) {
    const { settings, found } = yield* findSkillById(input.id);
    const skillName = found.summary.name;
    const lower = skillName.toLowerCase();
    const nextDisabled = input.enabled
      ? settings.disabledSkills.filter((entry) => entry.toLowerCase() !== lower)
      : isSkillDisabled(settings.disabledSkills, skillName)
        ? settings.disabledSkills
        : [...settings.disabledSkills, skillName];

    yield* settingsService
      .updateSettings({ disabledSkills: nextDisabled })
      .pipe(Effect.mapError((cause) => toIoError("Failed to update disabled skills.", cause)));

    return yield* listSkills();
  });

  const saveSkill: PersonalSkillsService["Service"]["saveSkill"] = Effect.fn(
    "PersonalSkillsService.saveSkill",
  )(function* (input) {
    return yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const { found } = yield* findSkillById(input.id);
        if (found.summary.locked) {
          return yield* new PersonalAgentHubError({
            code: "forbidden_path",
            detail: `Skill '${found.summary.name}' is locked and cannot be edited until unlocked.`,
          });
        }
        const current = yield* readFileWithEtag(found.summary.path);
        if (input.expectedEtag !== undefined && input.expectedEtag !== current.etag) {
          return yield* new PersonalAgentHubError({
            code: "conflict",
            detail: `Skill '${found.summary.name}' was modified externally. Reload before saving.`,
          });
        }
        yield* writeFileStringAtomically({
          filePath: found.summary.path,
          contents: input.content,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, pathApi),
          Effect.mapError((cause) =>
            toIoError(`Failed to save skill '${found.summary.name}'.`, cause),
          ),
        );
        const refreshed = yield* findSkillById(input.id);
        return yield* buildSkillDetail(refreshed.found.summary);
      }),
    );
  });

  const setSkillLock: PersonalSkillsService["Service"]["setSkillLock"] = Effect.fn(
    "PersonalSkillsService.setSkillLock",
  )(function* (input) {
    return yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const { hermesSkillsDir, found } = yield* findSkillById(input.id);
        const locksPath = pathApi.join(hermesSkillsDir, ".locks");
        const usagePath = pathApi.join(hermesSkillsDir, ".usage.json");

        yield* fileSystem
          .makeDirectory(hermesSkillsDir, { recursive: true })
          .pipe(
            Effect.mapError((cause) => toIoError("Failed to prepare skills directory.", cause)),
          );

        // If a regular .locks file exists (custom/test fixture), update it atomically in its format.
        // Never overwrite Hermes's .locks/ directory used for fcntl advisory locks.
        const locksStat = yield* fileSystem.stat(locksPath).pipe(Effect.option);
        if (Option.isSome(locksStat) && locksStat.value.type === "File") {
          const locksRaw = yield* fileSystem
            .readFileString(locksPath)
            .pipe(Effect.orElseSucceed(() => ""));
          const format = parseLocksFile(locksRaw);
          const nextLocks = serializeLocksFile(format, found.dirName, input.locked);
          yield* writeFileStringAtomically({
            filePath: locksPath,
            contents: nextLocks,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, pathApi),
            Effect.mapError((cause) => toIoError("Failed to update skill locks file.", cause)),
          );
        }

        // Persist lock in Hermes's canonical ~/.hermes/skills/.usage.json (`locked: boolean`).
        const usageRaw = yield* fileSystem
          .readFileString(usagePath)
          .pipe(Effect.orElseSucceed(() => ""));
        const usage = parseUsageJson(usageRaw);
        const existingKey = Object.hasOwn(usage, found.dirName)
          ? found.dirName
          : Object.hasOwn(usage, found.relDir)
            ? found.relDir
            : Object.hasOwn(usage, found.summary.name)
              ? found.summary.name
              : found.dirName;
        const existingRecord = usage[existingKey] ?? {};
        const nextUsage: UsageFileRecord = {
          ...usage,
          [existingKey]: {
            ...existingRecord,
            locked: input.locked,
          },
        };
        const encodedUsage = yield* encodeUnknownJson(nextUsage).pipe(
          Effect.mapError((cause) => toIoError("Failed to encode skill lock state.", cause)),
        );
        yield* writeFileStringAtomically({
          filePath: usagePath,
          contents: `${encodedUsage}\n`,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, pathApi),
          Effect.mapError((cause) => toIoError("Failed to persist skill lock state.", cause)),
        );

        const refreshed = yield* findSkillById(input.id);
        return yield* buildSkillDetail(refreshed.found.summary);
      }),
    );
  });

  return PersonalSkillsService.of({
    listSkills,
    getSkill,
    toggleSkill,
    saveSkill,
    setSkillLock,
  });
});

export const layer = Layer.effect(PersonalSkillsService, make);

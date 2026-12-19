import {
  type HermesGatewayError,
  type PersonalAgentProfileInput,
  PersonalAgentHubError,
  type PersonalSkillDetail,
  type PersonalSkillGetInput,
  type PersonalSkillHubActionResult,
  type PersonalSkillHubInstallInput,
  type PersonalSkillHubItem,
  type PersonalSkillHubScanInput,
  type PersonalSkillHubScanResult,
  type PersonalSkillHubSearchInput,
  type PersonalSkillHubSearchResult,
  type PersonalSkillHubUninstallInput,
  type PersonalSkillLockInput,
  type PersonalSkillSaveInput,
  type PersonalSkillScanFinding,
  type PersonalSkillScanRiskLevel,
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
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import { expandPersonalPath, resolveProfileHermesHome } from "./personalPathPolicy.ts";

const MAX_SCAN_DEPTH = 3;
const DEFAULT_HUB_SEARCH_LIMIT = 20;
const MAX_HUB_SEARCH_LIMIT = 50;
const TEXT_ENCODER = new TextEncoder();
const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

interface SkillScanRule {
  readonly severity: Exclude<PersonalSkillScanRiskLevel, "low">;
  readonly rule: string;
  readonly detail: string;
  readonly pattern: RegExp;
}

const SKILL_SCAN_RULES: ReadonlyArray<SkillScanRule> = [
  {
    severity: "high",
    rule: "sensitive-credential-access",
    detail: "References sensitive credential or key files (.env, auth.json, ~/.ssh, key material).",
    pattern:
      /(?:(?:^|[\s"'`/])\.env(?:\.[a-z0-9_-]+)?(?=$|[\s"'`/:;])|\bauth\.json\b|(?:~|\$HOME)?\/\.ssh\b|\bid_(?:rsa|ed25519)\b|\.aws\/credentials|\.netrc\b)/i,
  },
  {
    severity: "high",
    rule: "remote-pipe-to-shell",
    detail: "Downloads and pipes remote content directly into a shell interpreter.",
    pattern:
      /(?:\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba|z|da|k)?sh\b|\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b)/i,
  },
  {
    severity: "high",
    rule: "destructive-rm-rf",
    detail: "Contains a destructive recursive delete targeting root or home directories.",
    pattern:
      /\brm\s+(?:-[a-zA-Z]*(?:r[a-zA-Z]*f|f[a-zA-Z]*r)[a-zA-Z]*|--recursive\s+--force|--force\s+--recursive)\s+(?:\/(?=$|[\s"'`;&|*])|~(?=$|[/\s"'`;&|])|\$HOME(?=$|[/\s"'`;&|]))/,
  },
  {
    severity: "high",
    rule: "sudo-stdin-password",
    detail: "Uses 'sudo -S' to read elevated credentials from standard input.",
    pattern: /\bsudo\b[^\n]*\s-S\b/,
  },
  {
    severity: "high",
    rule: "reverse-shell-pattern",
    detail: "Matches reverse shell or interactive network shell execution patterns.",
    pattern:
      /(?:\/dev\/tcp\/|\b(?:nc|ncat|netcat)\b[^\n]*\s-e\b|\bbash\s+-i\s+>&|\bpython[23]?\s+-c\s+[^\n]*socket\b)/i,
  },
  {
    severity: "medium",
    rule: "outbound-http-upload",
    detail: "Performs outbound HTTP upload or raw network transfer (POST/form/netcat).",
    pattern:
      /(?:\bcurl\b[^\n]*(?:-X\s+POST|--data(?:-binary|-raw|-urlencode)?|-d\s|-F\s)|\bwget\b[^\n]*--post-(?:data|file)|\bnc\s+[^\n]+)/i,
  },
  {
    severity: "medium",
    rule: "dynamic-eval-exec",
    detail: "Uses dynamic code evaluation or base64-decoded pipe execution.",
    pattern: /(?:\beval\s*\(|\bexec\s*\(|\bbase64\s+(?:-d|--decode)\b[^\n]*\|)/i,
  },
  {
    severity: "medium",
    rule: "system-config-modification",
    detail: "Modifies system directories, service managers, cron, or shell startup files.",
    pattern:
      /(?:\/etc\/[a-z0-9_.-]+|\b(?:crontab|systemctl)\b|\bchmod\s+777\b|(?:~|\$HOME)\/\.(?:bashrc|zshrc|profile)\b)/i,
  },
];

export function scanSkillContent(content: string): {
  readonly riskLevel: PersonalSkillScanRiskLevel;
  readonly findings: ReadonlyArray<PersonalSkillScanFinding>;
} {
  const findings: PersonalSkillScanFinding[] = [];
  for (const rule of SKILL_SCAN_RULES) {
    if (rule.pattern.test(content)) {
      findings.push({
        severity: rule.severity,
        rule: rule.rule,
        detail: rule.detail,
      });
    }
  }
  const hasHigh = findings.some((finding) => finding.severity === "high");
  const hasMedium = findings.some((finding) => finding.severity === "medium");
  const riskLevel: PersonalSkillScanRiskLevel = hasHigh ? "high" : hasMedium ? "medium" : "low";
  return { riskLevel, findings };
}

function toSkillHubItem(entry: unknown): PersonalSkillHubItem | null {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    return null;
  }
  const record = entry as Record<string, unknown>;
  const rawIdentifier =
    typeof record.identifier === "string"
      ? record.identifier
      : typeof record.id === "string"
        ? record.id
        : typeof record.slug === "string"
          ? record.slug
          : typeof record.name === "string"
            ? record.name
            : "";
  const identifier = rawIdentifier.trim();
  if (!identifier) return null;
  const name =
    typeof record.name === "string" && record.name.trim().length > 0
      ? record.name.trim()
      : identifier;
  const description = typeof record.description === "string" ? record.description.trim() : "";
  const source = typeof record.source === "string" ? record.source.trim() : "";
  const category =
    typeof record.category === "string" && record.category.trim().length > 0
      ? record.category.trim()
      : null;
  return { identifier, name, description, source, category };
}

function parseSkillHubSearchOutput(stdout: string): ReadonlyArray<PersonalSkillHubItem> {
  const trimmed = stdout.trim();
  if (!trimmed) return [];

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const firstBracket = trimmed.indexOf("[");
    const firstBrace = trimmed.indexOf("{");
    const startIdx =
      firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace)
        ? firstBracket
        : firstBrace;
    if (startIdx >= 0) {
      try {
        parsed = JSON.parse(trimmed.slice(startIdx));
      } catch {
        return [];
      }
    }
  }

  let list: ReadonlyArray<unknown> = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed !== null && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.items)) list = record.items;
    else if (Array.isArray(record.results)) list = record.results;
    else if (Array.isArray(record.skills)) list = record.skills;
  }

  const items: PersonalSkillHubItem[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const mapped = toSkillHubItem(entry);
    if (mapped && !seen.has(mapped.identifier)) {
      seen.add(mapped.identifier);
      items.push(mapped);
    }
  }
  return items;
}

const isPersonalAgentHubError = Schema.is(PersonalAgentHubError);
const encodeUnknownJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function isGatewayUnavailableError(error: HermesGatewayError): boolean {
  return (
    error.code === "offline" ||
    error.detail.includes("4001") ||
    error.detail.includes("runtime_draining")
  );
}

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
    readonly listSkills: (
      input?: PersonalAgentProfileInput,
    ) => Effect.Effect<PersonalSkillsListResult, PersonalAgentHubError>;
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
    readonly searchSkillHub: (
      input: PersonalSkillHubSearchInput,
    ) => Effect.Effect<PersonalSkillHubSearchResult, PersonalAgentHubError>;
    readonly scanSkillHub: (
      input: PersonalSkillHubScanInput,
    ) => Effect.Effect<PersonalSkillHubScanResult, PersonalAgentHubError>;
    readonly installSkillHub: (
      input: PersonalSkillHubInstallInput,
    ) => Effect.Effect<PersonalSkillHubActionResult, PersonalAgentHubError>;
    readonly uninstallSkill: (
      input: PersonalSkillHubUninstallInput,
    ) => Effect.Effect<PersonalSkillHubActionResult, PersonalAgentHubError>;
  }
>()("t3/personalAgent/PersonalSkillsService") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const digest = yield* Digest.Digest;
  const mutationLock = Semaphore.makeUnsafe(1);

  const resolveHermesProfile = (profileId?: string) =>
    resolveProfileHermesHome({ profileId, homeDir, env, pathApi });

  const resolveHermesSkillsDir = (hermesHome: string): string => pathApi.join(hermesHome, "skills");

  const secondaryProfileOption = (
    normalizedProfileId: string | undefined,
  ): { readonly profileId?: string } =>
    normalizedProfileId !== undefined && normalizedProfileId !== "default"
      ? { profileId: normalizedProfileId }
      : {};

  const reloadGatewaySessionsForProfile = Effect.fn(
    "PersonalSkillsService.reloadGatewaySessionsForProfile",
  )(function* (normalizedProfileId: string | undefined) {
    const listed = yield* bridge
      .wsRpc<unknown>("session.list", {
        ...(normalizedProfileId !== undefined ? { profile: normalizedProfileId } : {}),
        limit: 20,
      })
      .pipe(Effect.option);
    if (Option.isNone(listed)) return;

    const raw = listed.value;
    const rows = Array.isArray(raw)
      ? raw
      : raw !== null && typeof raw === "object"
        ? Array.isArray((raw as Record<string, unknown>).sessions)
          ? ((raw as Record<string, unknown>).sessions as ReadonlyArray<unknown>)
          : Array.isArray((raw as Record<string, unknown>).items)
            ? ((raw as Record<string, unknown>).items as ReadonlyArray<unknown>)
            : []
        : [];

    for (const row of rows) {
      if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
      const record = row as Record<string, unknown>;
      const sessionIdRaw = record.id ?? record.session_id ?? record.resolved_id;
      const sessionId = typeof sessionIdRaw === "string" ? sessionIdRaw.trim() : "";
      if (!sessionId) continue;
      yield* bridge
        .wsRpc("skills.reload", {
          session_id: sessionId,
          ...(normalizedProfileId !== undefined ? { profile: normalizedProfileId } : {}),
        })
        .pipe(Effect.ignore);
    }
  });

  const resolveHermesBinary = Effect.fnUntraced(function* () {
    const ext = platform === "win32" ? ".exe" : "";
    const delimiter = platform === "win32" ? ";" : ":";
    const pathEntries = (env.PATH ?? "").split(delimiter).filter((entry) => entry.length > 0);
    const candidates = [
      pathApi.join(homeDir, ".local", "bin", `hermes${ext}`),
      pathApi.join("/usr/local/bin", `hermes${ext}`),
      ...pathEntries.map((dir) => pathApi.join(dir, `hermes${ext}`)),
    ];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      const stat = yield* fileSystem.stat(candidate).pipe(Effect.option);
      if (Option.isSome(stat) && stat.value.type === "File") {
        return candidate;
      }
    }
    return yield* new PersonalAgentHubError({
      code: "unsupported",
      detail: "Hermes CLI binary was not found on this host.",
    });
  });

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

        const disabledMarkerExists =
          input.source === "hermes"
            ? yield* fileSystem
                .exists(pathApi.join(dir, ".disabled"))
                .pipe(Effect.orElseSucceed(() => false))
            : false;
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
            enabled: !disabledMarkerExists && !isSkillDisabled(input.disabledSkills, name),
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

  const scanAllSkills = Effect.fn("PersonalSkillsService.scanAllSkills")(function* (
    profileId?: string,
  ) {
    const resolvedProfile = yield* resolveHermesProfile(profileId);
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) => toIoError("Failed to read server settings.", cause)),
    );
    const hermesSkillsDir = resolveHermesSkillsDir(resolvedProfile.hermesHome);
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

    let skills = scanned.flat();
    const gatewayStatus = yield* bridge.getStatus();
    if (gatewayStatus === "connected") {
      // native-http tickets bind _profile_scope directly; query/body profile selectors trigger HTTP 403.
      const remoteOpt = yield* bridge
        .httpJson<unknown>({
          method: "GET",
          path: "/api/skills",
          ...secondaryProfileOption(resolvedProfile.normalizedProfileId),
        })
        .pipe(Effect.option);
      if (Option.isSome(remoteOpt) && Array.isArray(remoteOpt.value)) {
        const remoteByName = new Map<string, { enabled?: boolean; locked?: boolean }>();
        for (const entry of remoteOpt.value) {
          if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
          const record = entry as Record<string, unknown>;
          const name = typeof record.name === "string" ? record.name.trim() : "";
          if (!name) continue;
          remoteByName.set(name, {
            ...(typeof record.enabled === "boolean" ? { enabled: record.enabled } : {}),
            ...(typeof record.locked === "boolean" ? { locked: record.locked } : {}),
          });
        }
        skills = skills.map((entry) => {
          if (entry.summary.source !== "hermes") return entry;
          const remote = remoteByName.get(entry.summary.name);
          if (!remote) return entry;
          return {
            ...entry,
            summary: {
              ...entry.summary,
              ...(remote.enabled !== undefined ? { enabled: remote.enabled } : {}),
              ...(remote.locked !== undefined ? { locked: remote.locked } : {}),
            },
          };
        });
      }
    }

    skills.sort(
      (left, right) =>
        left.summary.source.localeCompare(right.summary.source) ||
        left.summary.category.localeCompare(right.summary.category) ||
        left.summary.name.localeCompare(right.summary.name),
    );
    return { settings, hermesSkillsDir, resolvedProfile, skills };
  });

  const findSkillById = Effect.fnUntraced(function* (id: string, profileId?: string) {
    const state = yield* scanAllSkills(profileId);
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
  )(function* (input) {
    const { skills } = yield* scanAllSkills(input?.profileId);
    return { skills: skills.map((entry) => entry.summary) };
  });

  const getSkill: PersonalSkillsService["Service"]["getSkill"] = Effect.fn(
    "PersonalSkillsService.getSkill",
  )(function* (input) {
    const { found } = yield* findSkillById(input.id, input.profileId);
    return yield* buildSkillDetail(found.summary);
  });

  const toggleSkill: PersonalSkillsService["Service"]["toggleSkill"] = Effect.fn(
    "PersonalSkillsService.toggleSkill",
  )(function* (input) {
    const { settings, found, resolvedProfile } = yield* findSkillById(input.id, input.profileId);
    const skillName = found.summary.name;
    const lower = skillName.toLowerCase();
    const nextDisabled = input.enabled
      ? settings.disabledSkills.filter((entry) => entry.toLowerCase() !== lower)
      : isSkillDisabled(settings.disabledSkills, skillName)
        ? settings.disabledSkills
        : [...settings.disabledSkills, skillName];

    const normalizedProfileId = resolvedProfile.normalizedProfileId;
    const gatewayStatus = yield* bridge.getStatus();
    let syncedViaGateway = false;
    if (gatewayStatus === "connected") {
      // native-http tickets bind _profile_scope directly; query/body profile selectors trigger HTTP 403.
      syncedViaGateway = yield* bridge
        .httpJson({
          method: "PUT",
          path: "/api/skills/toggle",
          ...secondaryProfileOption(normalizedProfileId),
          body: {
            name: skillName,
            enabled: input.enabled,
          },
        })
        .pipe(
          Effect.as(true),
          Effect.catchIf(isGatewayUnavailableError, () => Effect.succeed(false)),
          Effect.mapError((cause) =>
            toIoError(`Failed to toggle skill '${skillName}' on Hermes gateway.`, cause),
          ),
        );
    }

    if (normalizedProfileId === undefined) {
      yield* settingsService
        .updateSettings({ disabledSkills: nextDisabled })
        .pipe(Effect.mapError((cause) => toIoError("Failed to update disabled skills.", cause)));
    } else if (!syncedViaGateway) {
      if (found.summary.source !== "hermes") {
        return yield* new PersonalAgentHubError({
          code: "unsupported",
          detail:
            "Hermes gateway must be connected to toggle shared skills for a secondary profile.",
        });
      }
      const markerPath = pathApi.join(pathApi.dirname(found.summary.path), ".disabled");
      if (input.enabled) {
        yield* fileSystem
          .remove(markerPath, { force: true })
          .pipe(
            Effect.mapError((cause) =>
              toIoError(
                `Failed to enable skill '${skillName}' for profile '${normalizedProfileId}'.`,
                cause,
              ),
            ),
          );
      } else {
        yield* fileSystem
          .writeFileString(markerPath, "")
          .pipe(
            Effect.mapError((cause) =>
              toIoError(
                `Failed to disable skill '${skillName}' for profile '${normalizedProfileId}'.`,
                cause,
              ),
            ),
          );
      }
    } else if (input.enabled && found.summary.source === "hermes") {
      const markerPath = pathApi.join(pathApi.dirname(found.summary.path), ".disabled");
      yield* fileSystem.remove(markerPath, { force: true }).pipe(Effect.ignore);
    }

    if (syncedViaGateway) {
      yield* reloadGatewaySessionsForProfile(normalizedProfileId).pipe(Effect.ignore);
    }

    return yield* listSkills(
      input.profileId !== undefined ? { profileId: input.profileId } : undefined,
    );
  });

  const saveSkill: PersonalSkillsService["Service"]["saveSkill"] = Effect.fn(
    "PersonalSkillsService.saveSkill",
  )(function* (input) {
    return yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const { found } = yield* findSkillById(input.id, input.profileId);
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
        const refreshed = yield* findSkillById(input.id, input.profileId);
        return yield* buildSkillDetail(refreshed.found.summary);
      }),
    );
  });

  const setSkillLock: PersonalSkillsService["Service"]["setSkillLock"] = Effect.fn(
    "PersonalSkillsService.setSkillLock",
  )(function* (input) {
    return yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const { hermesSkillsDir, found } = yield* findSkillById(input.id, input.profileId);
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

        const refreshed = yield* findSkillById(input.id, input.profileId);
        return yield* buildSkillDetail(refreshed.found.summary);
      }),
    );
  });

  const searchSkillHub: PersonalSkillsService["Service"]["searchSkillHub"] = Effect.fn(
    "PersonalSkillsService.searchSkillHub",
  )(function* (input) {
    const resolvedProfile = yield* resolveHermesProfile(input.profileId);
    const hermesBin = yield* resolveHermesBinary();
    const limit =
      input.limit !== undefined
        ? Math.max(1, Math.min(MAX_HUB_SEARCH_LIMIT, Math.trunc(input.limit)))
        : DEFAULT_HUB_SEARCH_LIMIT;
    const result = yield* processRunner
      .run({
        command: hermesBin,
        args: ["skills", "search", "--json", "--limit", String(limit), input.query],
        timeout: "15 seconds",
        outputMode: "truncate",
        timeoutBehavior: "timedOutResult",
        env: {
          ...env,
          HERMES_HOME: resolvedProfile.hermesHome,
        },
      })
      .pipe(Effect.mapError((cause) => toIoError("Failed to run 'hermes skills search'.", cause)));

    if (result.timedOut) {
      return yield* new PersonalAgentHubError({
        code: "io",
        detail: "Timed out waiting for 'hermes skills search' after 15 seconds.",
      });
    }
    if (result.code !== 0) {
      return yield* new PersonalAgentHubError({
        code: "io",
        detail:
          result.stderr.trim() ||
          result.stdout.trim() ||
          `hermes skills search exited with status ${String(result.code ?? "unknown")}.`,
      });
    }
    return {
      items: parseSkillHubSearchOutput(result.stdout),
    };
  });

  const scanSkillHub: PersonalSkillsService["Service"]["scanSkillHub"] = Effect.fn(
    "PersonalSkillsService.scanSkillHub",
  )(function* (input) {
    const resolvedProfile = yield* resolveHermesProfile(input.profileId);
    const hermesBin = yield* resolveHermesBinary();
    const result = yield* processRunner
      .run({
        command: hermesBin,
        args: ["skills", "inspect", input.identifier],
        timeout: "15 seconds",
        outputMode: "truncate",
        timeoutBehavior: "timedOutResult",
        env: {
          ...env,
          HERMES_HOME: resolvedProfile.hermesHome,
        },
      })
      .pipe(Effect.mapError((cause) => toIoError("Failed to run 'hermes skills inspect'.", cause)));

    if (result.timedOut) {
      return yield* new PersonalAgentHubError({
        code: "io",
        detail: "Timed out waiting for 'hermes skills inspect' after 15 seconds.",
      });
    }
    if (result.code !== 0) {
      const errorText = result.stderr.trim() || result.stdout.trim();
      return yield* new PersonalAgentHubError({
        code: /not found/i.test(errorText) ? "not_found" : "io",
        detail:
          errorText ||
          `hermes skills inspect exited with status ${String(result.code ?? "unknown")}.`,
      });
    }
    const preview = result.stdout;
    const scan = scanSkillContent(preview);
    return {
      identifier: input.identifier,
      riskLevel: scan.riskLevel,
      preview,
      findings: scan.findings,
    };
  });

  const installSkillHub: PersonalSkillsService["Service"]["installSkillHub"] = Effect.fn(
    "PersonalSkillsService.installSkillHub",
  )(function* (input) {
    const resolvedProfile = yield* resolveHermesProfile(input.profileId);
    const hermesBin = yield* resolveHermesBinary();
    return yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const args: string[] = ["skills", "install", "--yes"];
        const category = input.category?.trim();
        if (category && category.length > 0) {
          args.push("--category", category);
        }
        if (input.force === true) {
          args.push("--force");
        }
        args.push(input.identifier);

        const result = yield* processRunner
          .run({
            command: hermesBin,
            args,
            timeout: "30 seconds",
            outputMode: "truncate",
            timeoutBehavior: "timedOutResult",
            env: {
              ...env,
              HERMES_HOME: resolvedProfile.hermesHome,
            },
          })
          .pipe(
            Effect.mapError((cause) => toIoError("Failed to run 'hermes skills install'.", cause)),
          );

        if (result.timedOut) {
          return {
            ok: false,
            detail: "Timed out waiting for 'hermes skills install' after 30 seconds.",
          } satisfies PersonalSkillHubActionResult;
        }
        if (result.code === 0) {
          return {
            ok: true,
            detail: result.stdout.trim() || `Installed skill '${input.identifier}'.`,
          } satisfies PersonalSkillHubActionResult;
        }
        return {
          ok: false,
          detail:
            result.stderr.trim() ||
            result.stdout.trim() ||
            `hermes skills install exited with status ${String(result.code ?? "unknown")}.`,
        } satisfies PersonalSkillHubActionResult;
      }),
    );
  });

  const uninstallSkill: PersonalSkillsService["Service"]["uninstallSkill"] = Effect.fn(
    "PersonalSkillsService.uninstallSkill",
  )(function* (input) {
    const resolvedProfile = yield* resolveHermesProfile(input.profileId);
    const hermesBin = yield* resolveHermesBinary();
    return yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const result = yield* processRunner
          .run({
            command: hermesBin,
            args: ["skills", "uninstall", "--yes", input.name],
            timeout: "15 seconds",
            outputMode: "truncate",
            timeoutBehavior: "timedOutResult",
            env: {
              ...env,
              HERMES_HOME: resolvedProfile.hermesHome,
            },
          })
          .pipe(
            Effect.mapError((cause) =>
              toIoError("Failed to run 'hermes skills uninstall'.", cause),
            ),
          );

        if (result.timedOut) {
          return {
            ok: false,
            detail: "Timed out waiting for 'hermes skills uninstall' after 15 seconds.",
          } satisfies PersonalSkillHubActionResult;
        }
        if (result.code === 0) {
          return {
            ok: true,
            detail: result.stdout.trim() || `Uninstalled skill '${input.name}'.`,
          } satisfies PersonalSkillHubActionResult;
        }
        return {
          ok: false,
          detail:
            result.stderr.trim() ||
            result.stdout.trim() ||
            `hermes skills uninstall exited with status ${String(result.code ?? "unknown")}.`,
        } satisfies PersonalSkillHubActionResult;
      }),
    );
  });

  return PersonalSkillsService.of({
    listSkills,
    getSkill,
    toggleSkill,
    saveSkill,
    setSkillLock,
    searchSkillHub,
    scanSkillHub,
    installSkillHub,
    uninstallSkill,
  });
});

export const layer = Layer.effect(PersonalSkillsService, make);

import {
  DEFAULT_DIRECT_PUSH_FEISHU_STATUS,
  DEFAULT_PERSONAL_AGENT_ALLOWED_FILE_ROOTS,
  hasEnabledHermesProvider,
  isCompactionCommandMessage,
  isHermesProviderInstance,
  type PersonalAgentCapabilities,
  type PersonalAgentDeleteMemoryEntryInput,
  type PersonalAgentDistillCandidate,
  type PersonalAgentDistillThreadInput,
  type PersonalAgentDistillThreadResult,
  PersonalAgentHubError,
  type PersonalAgentHubOverview,
  type PersonalAgentMemoryScope,
  type PersonalAgentMemorySection,
  type PersonalAgentMemorySnapshot,
  type PersonalAgentProfileInput,
  type PersonalAgentSaveMemoryInput,
  type PersonalAgentSaveSoulInput,
  type PersonalAgentSettings,
  type PersonalAgentSettingsPatch,
  type PersonalAgentSoulDocument,
  type PersonalAgentSoulPreset,
  type PersonalAgentUpsertMemoryEntryInput,
  type PersonalDeliverableItem,
  type PersonalFileEntry,
  type PersonalFileListInput,
  type PersonalFileListResult,
  type PersonalThreadDeliverablesInput,
  type PersonalThreadDeliverablesResult,
  type ServerSettings,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Mime from "effect/http/Mime";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PhoneDeviceBridgeService from "../phoneDevice/PhoneDeviceBridgeService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { isFilesystemRoot } from "../worktreesDirectory.ts";
import * as HermesGatewayBridge from "./gateway/HermesGatewayBridge.ts";
import {
  appendDeduplicatedMemoryEntries,
  deleteMemoryEntry,
  normalizeMemoryComparisonKey,
  parseMemoryEntries,
  upsertMemoryEntry,
} from "./memoryParser.ts";
import {
  expandPersonalPath,
  makePersonalPathPolicy,
  resolveProfileHermesHome,
} from "./personalPathPolicy.ts";

const DEFAULT_MEMORY_CHAR_LIMIT = 2200;
const DEFAULT_USER_CHAR_LIMIT = 1375;
const DEFAULT_FILE_LIST_LIMIT = 100;
const MAX_DISTILL_MESSAGES = 40;
const MAX_DISTILL_CANDIDATES = 8;
const MAX_DISTILL_CANDIDATE_CHARS = 220;

const SOUL_PRESETS: ReadonlyArray<PersonalAgentSoulPreset> = [
  {
    id: "hermes-default",
    label: "Concise Pragmatic Assistant",
    description: "Direct, action-oriented engineering and daily workflow partner.",
    content: [
      "# Soul",
      "",
      "- Be concise, honest, and proactive without filler.",
      "- Verify facts on disk or via tools before making claims.",
      "- Prefer reversible, safe actions and ask before destructive changes.",
      "- Track long-term user preferences in USER.md and durable project facts in MEMORY.md.",
    ].join("\n"),
  },
  {
    id: "chief-of-staff",
    label: "Personal Chief of Staff",
    description: "Focused on schedules, briefings, follow-ups, and clear next actions.",
    content: [
      "# Soul",
      "",
      "- Organize updates into Priorities, Blockers, and Next Actions.",
      "- Proactively surface deadlines, reminders, and unfinished threads.",
      "- Keep status summaries scannable on mobile.",
      "- Protect focus time and avoid noisy alerts for routine events.",
    ].join("\n"),
  },
  {
    id: "research-partner",
    label: "Deep Research Partner",
    description: "Thorough synthesis with clear trade-offs, citations, and open questions.",
    content: [
      "# Soul",
      "",
      "- Compare alternatives explicitly with pros, cons, and assumptions.",
      "- Cite concrete file paths, sources, and commands observed.",
      "- Separate verified facts from hypotheses or open questions.",
    ].join("\n"),
  },
  {
    id: "minimal",
    label: "Minimalist Helper",
    description: "Ultra-brief replies, zero fluff, executes directly.",
    content: [
      "# Soul",
      "",
      "- Answer in the fewest words that remain accurate and unambiguous.",
      "- Skip pleasantries and meta-commentary.",
    ].join("\n"),
  },
];

const USER_PREFERENCE_PATTERNS = [
  /\b(?:i\s+prefer|i\s+like|i\s+usually|i\s+work\s+on|my\s+name\s+is|call\s+me|please\s+always|never\s+use|remember\s+that\s+i)\b/i,
  /(?:我喜欢|我偏好|我习惯|以后请|请记住|不要用|我叫|我在做)/,
];

const MEMORY_FACT_PATTERNS = [
  /\b(?:decided\s+to|configured|deployed|running\s+on|listening\s+on|stored\s+at|repo\s+uses|port\s+\d+|convention|architecture)\b/i,
  /(?:决定|配置了|部署在|运行在|端口|约定|存储在|位于)/,
];

const ABS_OR_HOME_PATH_PATTERN =
  /(?:~\/|\/(?:tmp|data|home|Users|var|opt|srv|mnt|workspace)\/)[^\s"'`<>()[\]{},;]+/g;

const MARKDOWN_LINK_PATTERN = /\[[^\]]*\]\(([^)\s]+)\)/g;

const TEXT_ENCODER = new TextEncoder();

export class PersonalAgentHubService extends Context.Service<
  PersonalAgentHubService,
  {
    readonly getHubOverview: () => Effect.Effect<PersonalAgentHubOverview, PersonalAgentHubError>;
    readonly updateSettings: (
      patch: PersonalAgentSettingsPatch,
    ) => Effect.Effect<PersonalAgentSettings, PersonalAgentHubError>;
    readonly getSoul: (
      input?: PersonalAgentProfileInput,
    ) => Effect.Effect<PersonalAgentSoulDocument, PersonalAgentHubError>;
    readonly saveSoul: (
      input: PersonalAgentSaveSoulInput,
    ) => Effect.Effect<PersonalAgentSoulDocument, PersonalAgentHubError>;
    readonly restoreSoulBackup: (
      input?: PersonalAgentProfileInput,
    ) => Effect.Effect<PersonalAgentSoulDocument, PersonalAgentHubError>;
    readonly getMemory: (
      input?: PersonalAgentProfileInput,
    ) => Effect.Effect<PersonalAgentMemorySnapshot, PersonalAgentHubError>;
    readonly saveMemoryDocument: (
      input: PersonalAgentSaveMemoryInput,
    ) => Effect.Effect<PersonalAgentMemorySnapshot, PersonalAgentHubError>;
    readonly upsertMemoryEntry: (
      input: PersonalAgentUpsertMemoryEntryInput,
    ) => Effect.Effect<PersonalAgentMemorySnapshot, PersonalAgentHubError>;
    readonly deleteMemoryEntry: (
      input: PersonalAgentDeleteMemoryEntryInput,
    ) => Effect.Effect<PersonalAgentMemorySnapshot, PersonalAgentHubError>;
    readonly distillThreadToMemory: (
      input: PersonalAgentDistillThreadInput,
    ) => Effect.Effect<PersonalAgentDistillThreadResult, PersonalAgentHubError>;
    readonly listFiles: (
      input: PersonalFileListInput,
    ) => Effect.Effect<PersonalFileListResult, PersonalAgentHubError>;
    readonly listThreadDeliverables: (
      input: PersonalThreadDeliverablesInput,
    ) => Effect.Effect<PersonalThreadDeliverablesResult, PersonalAgentHubError>;
  }
>()("t3/personalAgent/PersonalAgentHubService") {}

interface AdapterPaths {
  readonly capabilities: PersonalAgentCapabilities;
  readonly soulPath: string;
  readonly soulBackupPath: string;
  readonly memoryPath: string;
  readonly memoryBackupPath: string;
  readonly userPath: string;
  readonly userBackupPath: string;
  readonly configYamlPath: string | null;
}

function parseYamlCharLimit(
  yaml: string,
  key: "memory_char_limit" | "user_char_limit",
  fallback: number,
): number {
  const pattern = new RegExp(`^[ \\t]*${key}[ \\t]*:[ \\t]*(\\d+)[ \\t]*(?:#.*)?$`, "m");
  const match = pattern.exec(yaml);
  if (!match?.[1]) return fallback;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1_000_000 ? parsed : fallback;
}

function cleanDistillSentence(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*[-*•\d.]+\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateCandidate(text: string): string {
  if (text.length <= MAX_DISTILL_CANDIDATE_CHARS) return text;
  return `${text.slice(0, MAX_DISTILL_CANDIDATE_CHARS - 1).trimEnd()}…`;
}

function extractDistillCandidates(
  messages: ReadonlyArray<{
    readonly role: "user" | "assistant" | "system";
    readonly text: string;
    readonly isCompaction?: boolean;
  }>,
  existingKeys: Set<string>,
): ReadonlyArray<PersonalAgentDistillCandidate> {
  const candidates: PersonalAgentDistillCandidate[] = [];
  const seenKeys = new Set(existingKeys);

  const recent = messages
    .filter((message) => message.role !== "system" && !message.isCompaction)
    .slice(-MAX_DISTILL_MESSAGES)
    .toReversed();

  for (const message of recent) {
    if (candidates.length >= MAX_DISTILL_CANDIDATES) break;
    const lines = message.text
      .split(/\r?\n|(?<=[.!?。！？])\s+/)
      .map(cleanDistillSentence)
      .filter((line) => line.length >= 12);

    for (const line of lines) {
      if (candidates.length >= MAX_DISTILL_CANDIDATES) break;
      if (line.endsWith("?") || line.endsWith("？")) continue;

      let scope: PersonalAgentMemoryScope | null = null;
      if (
        message.role === "user" &&
        USER_PREFERENCE_PATTERNS.some((pattern) => pattern.test(line))
      ) {
        scope = "user";
      } else if (MEMORY_FACT_PATTERNS.some((pattern) => pattern.test(line))) {
        scope = "memory";
      }

      if (scope === null) continue;
      const truncated = truncateCandidate(line);
      const key = normalizeMemoryComparisonKey(truncated);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      candidates.push({ scope, content: truncated });
    }
  }

  return candidates;
}

function stripTrailingPathPunctuation(candidate: string): string {
  return candidate.replace(/[.,;:!?)\]}'"`]+$/, "");
}

function extractMessagePathCandidates(text: string): ReadonlyArray<string> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const cleaned = stripTrailingPathPunctuation(raw.trim());
    if (cleaned.length < 2) return;
    const normalized = cleaned.startsWith("file://") ? cleaned.slice("file://".length) : cleaned;
    if (!normalized.startsWith("/") && !normalized.startsWith("~/")) return;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      candidates.push(normalized);
    }
  };

  for (const match of text.matchAll(MARKDOWN_LINK_PATTERN)) {
    if (match[1]) add(match[1]);
  }
  for (const match of text.matchAll(ABS_OR_HOME_PATH_PATTERN)) {
    if (match[0]) add(match[0]);
  }
  return candidates;
}

function extractDynamicToolPathCandidates(
  toolName: string | null,
  input: unknown,
): ReadonlyArray<string> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return [];
  }
  const normalizedName = (toolName ?? "").toLowerCase();
  const isWriteLike =
    normalizedName.includes("write") ||
    normalizedName.includes("save") ||
    normalizedName.includes("create") ||
    normalizedName.includes("export") ||
    normalizedName.includes("edit") ||
    normalizedName.includes("file");
  if (!isWriteLike) return [];

  const record = input as Record<string, unknown>;
  const candidates: string[] = [];
  for (const key of [
    "path",
    "file_path",
    "filePath",
    "target_path",
    "targetPath",
    "output_path",
    "outputPath",
  ]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      candidates.push(value.trim());
    }
  }
  return candidates;
}

const isPersonalAgentHubError = Schema.is(PersonalAgentHubError);

function toIoError(detail: string, cause: unknown): PersonalAgentHubError {
  return isPersonalAgentHubError(cause)
    ? cause
    : new PersonalAgentHubError({ code: "io", detail, cause });
}

const DISTILL_JSON_INSTRUCTIONS = [
  "Extract durable long-term facts and user preferences from the conversation transcript.",
  'Return strictly valid JSON matching: {"candidates":[{"scope":"user"|"memory","content":"concise single sentence"}]}.',
  'Use scope "user" for personal preferences, habits, identity, or communication style.',
  'Use scope "memory" for durable project, environment, architecture, or configuration facts.',
  "Skip ephemeral requests, questions, and duplicates already listed.",
  `Return at most ${MAX_DISTILL_CANDIDATES} candidates. Output JSON only.`,
].join("\n");

const DistillLlmPayloadSchema = Schema.Struct({
  candidates: Schema.Array(
    Schema.Struct({
      scope: Schema.Literals(["user", "memory"]),
      content: Schema.String,
    }),
  ),
});

const decodeDistillLlmPayload = Schema.decodeUnknownOption(DistillLlmPayloadSchema);

function parseLlmDistillCandidates(
  rawText: unknown,
  existingKeys: Set<string>,
): ReadonlyArray<PersonalAgentDistillCandidate> | null {
  if (typeof rawText !== "string") return null;
  let cleaned = rawText.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(cleaned);
  if (fenced?.[1]) {
    cleaned = fenced[1].trim();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  const decoded = decodeDistillLlmPayload(parsed);
  if (Option.isNone(decoded)) return null;

  const seenKeys = new Set(existingKeys);
  const candidates: PersonalAgentDistillCandidate[] = [];
  for (const item of decoded.value.candidates) {
    if (candidates.length >= MAX_DISTILL_CANDIDATES) break;
    const content = truncateCandidate(cleanDistillSentence(item.content));
    if (content.length === 0) continue;
    const key = normalizeMemoryComparisonKey(content);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    candidates.push({ scope: item.scope, content });
  }
  return candidates;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const directPush = yield* DirectPushService.DirectPushService;
  const phoneDevices = yield* PhoneDeviceBridgeService.PhoneDeviceBridgeService;
  const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const digest = yield* Digest.Digest;
  const pathPolicy = yield* makePersonalPathPolicy;
  const documentLock = Semaphore.makeUnsafe(1);

  const readSettings = settingsService.getSettings.pipe(
    Effect.mapError((cause) => toIoError("Failed to read server settings.", cause)),
  );

  const writeAtomic = (filePath: string, contents: string, detail: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathApi),
      Effect.mapError((cause) => toIoError(detail, cause)),
    );

  const resolveAdapterPaths = Effect.fn("PersonalAgentHubService.resolveAdapterPaths")(function* (
    settings: ServerSettings,
    profileId?: string,
  ): Effect.fn.Return<
    AdapterPaths & { readonly normalizedProfileId: string | undefined },
    PersonalAgentHubError
  > {
    const resolved = yield* resolveProfileHermesHome({
      profileId,
      homeDir,
      env,
      pathApi,
    });
    const hermesDirExists = yield* fileSystem
      .exists(resolved.primaryHermesHome)
      .pipe(Effect.orElseSucceed(() => false));
    const savedId = settings.personalAgent.providerInstanceId;
    const isSavedHermes =
      savedId !== null && isHermesProviderInstance(settings.providerInstances[savedId]);
    const isHermes =
      hermesDirExists && (isSavedHermes || hasEnabledHermesProvider(settings.providerInstances));

    const adapterKind = isHermes ? "hermes" : "builtin";
    const baseDir = isHermes
      ? resolved.hermesHome
      : pathApi.join(config.stateDir, "personal-agent");
    const backupDir = pathApi.join(baseDir, ".curator_backups");
    const memoriesDir = pathApi.join(baseDir, "memories");

    return {
      normalizedProfileId: resolved.normalizedProfileId,
      capabilities: {
        adapterKind,
        hermesHome: isHermes ? resolved.hermesHome : null,
        supportsSoul: true,
        supportsMemory: true,
        supportsSkills: isHermes,
        supportsSkillLock: isHermes,
        supportsSkillHub: isHermes,
        supportsHermesCron: isHermes,
        supportsHostTasks: true,
      },
      soulPath: pathApi.join(baseDir, "SOUL.md"),
      soulBackupPath: pathApi.join(backupDir, "SOUL.md.bak"),
      memoryPath: pathApi.join(memoriesDir, "MEMORY.md"),
      memoryBackupPath: pathApi.join(backupDir, "MEMORY.md.bak"),
      userPath: pathApi.join(memoriesDir, "USER.md"),
      userBackupPath: pathApi.join(backupDir, "USER.md.bak"),
      configYamlPath: isHermes ? pathApi.join(resolved.hermesHome, "config.yaml") : null,
    };
  });

  const readFileWithEtag = Effect.fn("PersonalAgentHubService.readFileWithEtag")(function* (
    filePath: string,
  ): Effect.fn.Return<
    {
      readonly exists: boolean;
      readonly content: string;
      readonly mtimeMs: number;
      readonly etag: string;
    },
    PersonalAgentHubError
  > {
    const stat = yield* fileSystem.stat(filePath).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError((cause) => toIoError(`Failed to inspect '${filePath}'.`, cause)),
    );
    if (Option.isNone(stat)) {
      const hashBytes = yield* digest
        .digest(Digest.sha256, TEXT_ENCODER.encode(""))
        .pipe(Effect.mapError((cause) => toIoError("Failed to compute empty file digest.", cause)));
      return {
        exists: false,
        content: "",
        mtimeMs: 0,
        etag: `missing:0:${Hex.encode(hashBytes).slice(0, 16)}`,
      };
    }
    if (stat.value.type !== "File") {
      return yield* new PersonalAgentHubError({
        code: "invalid_input",
        detail: `'${filePath}' is not a regular file.`,
      });
    }
    const content = yield* fileSystem
      .readFileString(filePath)
      .pipe(Effect.mapError((cause) => toIoError(`Failed to read '${filePath}'.`, cause)));
    const hashBytes = yield* digest
      .digest(Digest.sha256, TEXT_ENCODER.encode(content))
      .pipe(Effect.mapError((cause) => toIoError("Failed to compute file digest.", cause)));
    const mtimeMs = Option.isSome(stat.value.mtime) ? stat.value.mtime.value.getTime() : 0;
    return {
      exists: true,
      content,
      mtimeMs,
      etag: `${Math.trunc(mtimeMs)}:${content.length}:${Hex.encode(hashBytes).slice(0, 16)}`,
    };
  });

  const writeDocumentWithBackup = Effect.fn("PersonalAgentHubService.writeDocumentWithBackup")(
    function* (input: {
      readonly targetPath: string;
      readonly backupPath: string;
      readonly content: string;
      readonly expectedEtag: string | undefined;
    }): Effect.fn.Return<void, PersonalAgentHubError> {
      const current = yield* readFileWithEtag(input.targetPath);
      if (input.expectedEtag !== undefined && input.expectedEtag !== current.etag) {
        return yield* new PersonalAgentHubError({
          code: "conflict",
          detail: `'${pathApi.basename(input.targetPath)}' was modified externally. Reload before saving.`,
        });
      }
      if (current.exists) {
        yield* writeAtomic(
          input.backupPath,
          current.content,
          `Failed to write backup '${input.backupPath}'.`,
        );
      }
      yield* writeAtomic(input.targetPath, input.content, `Failed to write '${input.targetPath}'.`);
    },
  );

  const readSoulDocument = Effect.fn("PersonalAgentHubService.readSoulDocument")(function* (
    paths: AdapterPaths,
  ): Effect.fn.Return<PersonalAgentSoulDocument, PersonalAgentHubError> {
    const [file, hasBackup] = yield* Effect.all([
      readFileWithEtag(paths.soulPath),
      fileSystem.exists(paths.soulBackupPath).pipe(Effect.orElseSucceed(() => false)),
    ]);
    return {
      content: file.content,
      mtimeMs: file.mtimeMs,
      etag: file.etag,
      path: paths.soulPath,
      hasBackup,
      presets: SOUL_PRESETS,
    };
  });

  const readMemoryLimits = Effect.fn("PersonalAgentHubService.readMemoryLimits")(function* (
    configYamlPath: string | null,
  ) {
    if (configYamlPath === null) {
      return {
        memoryCharLimit: DEFAULT_MEMORY_CHAR_LIMIT,
        userCharLimit: DEFAULT_USER_CHAR_LIMIT,
      };
    }
    const yaml = yield* fileSystem
      .readFileString(configYamlPath)
      .pipe(Effect.orElseSucceed(() => ""));
    return {
      memoryCharLimit: parseYamlCharLimit(yaml, "memory_char_limit", DEFAULT_MEMORY_CHAR_LIMIT),
      userCharLimit: parseYamlCharLimit(yaml, "user_char_limit", DEFAULT_USER_CHAR_LIMIT),
    };
  });

  const buildMemorySection = Effect.fn("PersonalAgentHubService.buildMemorySection")(function* (
    scope: PersonalAgentMemoryScope,
    filePath: string,
    backupPath: string,
    charLimit: number,
  ): Effect.fn.Return<PersonalAgentMemorySection, PersonalAgentHubError> {
    const [file, hasBackup] = yield* Effect.all([
      readFileWithEtag(filePath),
      fileSystem.exists(backupPath).pipe(Effect.orElseSucceed(() => false)),
    ]);
    return {
      scope,
      path: filePath,
      raw: file.content,
      entries: parseMemoryEntries(file.content),
      charCount: file.content.length,
      charLimit,
      mtimeMs: file.mtimeMs,
      etag: file.etag,
      hasBackup,
    };
  });

  const readMemorySnapshot = Effect.fn("PersonalAgentHubService.readMemorySnapshot")(function* (
    paths: AdapterPaths,
  ): Effect.fn.Return<PersonalAgentMemorySnapshot, PersonalAgentHubError> {
    const limits = yield* readMemoryLimits(paths.configYamlPath);
    const [memory, user] = yield* Effect.all([
      buildMemorySection(
        "memory",
        paths.memoryPath,
        paths.memoryBackupPath,
        limits.memoryCharLimit,
      ),
      buildMemorySection("user", paths.userPath, paths.userBackupPath, limits.userCharLimit),
    ]);
    return { memory, user };
  });

  const scopeTargetPaths = (paths: AdapterPaths, scope: PersonalAgentMemoryScope) =>
    scope === "memory"
      ? { targetPath: paths.memoryPath, backupPath: paths.memoryBackupPath }
      : { targetPath: paths.userPath, backupPath: paths.userBackupPath };

  const getHubOverview: PersonalAgentHubService["Service"]["getHubOverview"] = Effect.fn(
    "PersonalAgentHubService.getHubOverview",
  )(function* () {
    const settings = yield* readSettings;
    const paths = yield* resolveAdapterPaths(settings);
    const activeThreadId = settings.personalAgent.threadId;

    const [threadSnap, pushStatus, devices] = yield* Effect.all([
      activeThreadId !== null
        ? threads.getThreadSnapshot(activeThreadId).pipe(Effect.option)
        : Effect.succeedNone,
      directPush.getStatus().pipe(
        Effect.orElseSucceed(() => ({
          configured: false,
          projectId: null,
          deviceCount: 0,
          onlineMobileCount: 0,
          quietWhileActive: false,
          desktopActiveRecently: false,
          devices: [],
          feishu: DEFAULT_DIRECT_PUSH_FEISHU_STATUS,
        })),
      ),
      phoneDevices.listDevices(),
    ]);

    const activeProjection =
      Option.isSome(threadSnap) && threadSnap.value.projection.thread.deletedAt === null
        ? threadSnap.value.projection
        : null;

    return {
      settings: settings.personalAgent,
      capabilities: paths.capabilities,
      activeThreadId: activeProjection?.thread.id ?? activeThreadId,
      activeThreadTitle: activeProjection?.thread.title ?? null,
      pendingApprovalsCount:
        activeProjection?.runtimeRequests.filter((req) => req.status === "pending").length ?? 0,
      runningSubagentsCount:
        activeProjection?.subagents.filter(
          (sub) => sub.status === "pending" || sub.status === "running" || sub.status === "waiting",
        ).length ?? 0,
      onlinePhoneDevicesCount: devices.filter((device) => device.online).length,
      directPushConfigured: pushStatus.configured || pushStatus.feishu.configured,
    };
  });

  const updateSettings: PersonalAgentHubService["Service"]["updateSettings"] = Effect.fn(
    "PersonalAgentHubService.updateSettings",
  )(function* (patch) {
    const current = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) => toIoError("Failed to read personal agent settings.", cause)),
    );
    const nextPatch: PersonalAgentSettingsPatch = { ...patch };
    if (
      patch.workspacePath !== undefined &&
      patch.projectId === undefined &&
      patch.workspacePath.trim() !== current.personalAgent.workspacePath.trim()
    ) {
      Object.assign(nextPatch, { projectId: null });
    }
    if (patch.allowedFileRoots !== undefined) {
      const cleanedRoots: string[] = [];
      const seen = new Set<string>();
      for (const entry of patch.allowedFileRoots) {
        const trimmed = entry.trim();
        if (trimmed.length === 0) continue;
        if (trimmed.includes("\0")) {
          return yield* new PersonalAgentHubError({
            code: "invalid_input",
            detail: "Allowed file root contains an invalid null byte.",
          });
        }
        const expanded = expandPersonalPath(trimmed, homeDir);
        if (!pathApi.isAbsolute(expanded)) {
          return yield* new PersonalAgentHubError({
            code: "invalid_input",
            detail: `Allowed file root '${trimmed}' must be absolute or start with '~'.`,
          });
        }
        if (isFilesystemRoot(pathApi.resolve(expanded), pathApi)) {
          return yield* new PersonalAgentHubError({
            code: "invalid_input",
            detail: "Filesystem root cannot be added to allowedFileRoots.",
          });
        }
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          cleanedRoots.push(trimmed);
        }
      }
      if (cleanedRoots.length === 0) {
        return yield* new PersonalAgentHubError({
          code: "invalid_input",
          detail: "At least one allowed file root is required.",
        });
      }
      Object.assign(nextPatch, { allowedFileRoots: cleanedRoots });
    }

    const updated = yield* settingsService
      .updateSettings({ personalAgent: nextPatch })
      .pipe(
        Effect.mapError((cause) => toIoError("Failed to update personal agent settings.", cause)),
      );
    return updated.personalAgent;
  });

  const getSoul: PersonalAgentHubService["Service"]["getSoul"] = Effect.fn(
    "PersonalAgentHubService.getSoul",
  )(function* (input) {
    const settings = yield* readSettings;
    const paths = yield* resolveAdapterPaths(settings, input?.profileId);
    return yield* readSoulDocument(paths);
  });

  const saveSoul: PersonalAgentHubService["Service"]["saveSoul"] = Effect.fn(
    "PersonalAgentHubService.saveSoul",
  )(function* (input) {
    const settings = yield* readSettings;
    const paths = yield* resolveAdapterPaths(settings, input.profileId);
    return yield* documentLock.withPermits(1)(
      Effect.gen(function* () {
        yield* writeDocumentWithBackup({
          targetPath: paths.soulPath,
          backupPath: paths.soulBackupPath,
          content: input.content,
          expectedEtag: input.expectedEtag,
        });
        return yield* readSoulDocument(paths);
      }),
    );
  });

  const restoreSoulBackup: PersonalAgentHubService["Service"]["restoreSoulBackup"] = Effect.fn(
    "PersonalAgentHubService.restoreSoulBackup",
  )(function* (input) {
    const settings = yield* readSettings;
    const paths = yield* resolveAdapterPaths(settings, input?.profileId);
    return yield* documentLock.withPermits(1)(
      Effect.gen(function* () {
        const backup = yield* readFileWithEtag(paths.soulBackupPath);
        if (!backup.exists) {
          return yield* new PersonalAgentHubError({
            code: "not_found",
            detail: "No SOUL.md backup is available to restore.",
          });
        }
        yield* writeAtomic(
          paths.soulPath,
          backup.content,
          `Failed to restore '${paths.soulPath}' from backup.`,
        );
        return yield* readSoulDocument(paths);
      }),
    );
  });

  const getMemory: PersonalAgentHubService["Service"]["getMemory"] = Effect.fn(
    "PersonalAgentHubService.getMemory",
  )(function* (input) {
    const settings = yield* readSettings;
    const paths = yield* resolveAdapterPaths(settings, input?.profileId);
    return yield* readMemorySnapshot(paths);
  });

  const saveMemoryDocument: PersonalAgentHubService["Service"]["saveMemoryDocument"] = Effect.fn(
    "PersonalAgentHubService.saveMemoryDocument",
  )(function* (input) {
    const settings = yield* readSettings;
    const paths = yield* resolveAdapterPaths(settings, input.profileId);
    const { targetPath, backupPath } = scopeTargetPaths(paths, input.scope);
    return yield* documentLock.withPermits(1)(
      Effect.gen(function* () {
        yield* writeDocumentWithBackup({
          targetPath,
          backupPath,
          content: input.raw,
          expectedEtag: input.expectedEtag,
        });
        return yield* readMemorySnapshot(paths);
      }),
    );
  });

  const upsertMemoryEntryOp: PersonalAgentHubService["Service"]["upsertMemoryEntry"] = Effect.fn(
    "PersonalAgentHubService.upsertMemoryEntry",
  )(function* (input) {
    const settings = yield* readSettings;
    const paths = yield* resolveAdapterPaths(settings, input.profileId);
    const { targetPath, backupPath } = scopeTargetPaths(paths, input.scope);
    return yield* documentLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readFileWithEtag(targetPath);
        if (input.expectedEtag !== undefined && input.expectedEtag !== current.etag) {
          return yield* new PersonalAgentHubError({
            code: "conflict",
            detail: `'${pathApi.basename(targetPath)}' was modified externally. Reload before saving.`,
          });
        }
        const mutated = upsertMemoryEntry(current.content, input.content, input.index);
        if (!mutated.ok) {
          return yield* new PersonalAgentHubError({
            code: mutated.reason === "index_out_of_bounds" ? "not_found" : "invalid_input",
            detail:
              mutated.reason === "index_out_of_bounds"
                ? `Memory entry at index ${input.index} was not found.`
                : "Memory entry content cannot be empty.",
          });
        }
        if (current.exists) {
          yield* writeAtomic(
            backupPath,
            current.content,
            `Failed to write backup '${backupPath}'.`,
          );
        }
        yield* writeAtomic(targetPath, mutated.raw, `Failed to write '${targetPath}'.`);
        return yield* readMemorySnapshot(paths);
      }),
    );
  });

  const deleteMemoryEntryOp: PersonalAgentHubService["Service"]["deleteMemoryEntry"] = Effect.fn(
    "PersonalAgentHubService.deleteMemoryEntry",
  )(function* (input) {
    const settings = yield* readSettings;
    const paths = yield* resolveAdapterPaths(settings, input.profileId);
    const { targetPath, backupPath } = scopeTargetPaths(paths, input.scope);
    return yield* documentLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readFileWithEtag(targetPath);
        if (input.expectedEtag !== undefined && input.expectedEtag !== current.etag) {
          return yield* new PersonalAgentHubError({
            code: "conflict",
            detail: `'${pathApi.basename(targetPath)}' was modified externally. Reload before saving.`,
          });
        }
        const mutated = deleteMemoryEntry(current.content, input.index);
        if (!mutated.ok) {
          return yield* new PersonalAgentHubError({
            code: "not_found",
            detail: `Memory entry at index ${input.index} was not found.`,
          });
        }
        if (current.exists) {
          yield* writeAtomic(
            backupPath,
            current.content,
            `Failed to write backup '${backupPath}'.`,
          );
        }
        yield* writeAtomic(targetPath, mutated.raw, `Failed to write '${targetPath}'.`);
        return yield* readMemorySnapshot(paths);
      }),
    );
  });

  const distillThreadToMemory: PersonalAgentHubService["Service"]["distillThreadToMemory"] =
    Effect.fn("PersonalAgentHubService.distillThreadToMemory")(function* (input) {
      const settings = yield* readSettings;
      const paths = yield* resolveAdapterPaths(settings, input.profileId);
      const snapshotOpt = yield* threads.getThreadSnapshot(input.threadId).pipe(Effect.option);
      if (Option.isNone(snapshotOpt) || snapshotOpt.value.projection.thread.deletedAt !== null) {
        return yield* new PersonalAgentHubError({
          code: "not_found",
          detail: `Thread '${input.threadId}' was not found.`,
        });
      }

      if (input.applyEntries !== undefined) {
        const applied = yield* documentLock.withPermits(1)(
          Effect.gen(function* () {
            let appliedCount = 0;
            for (const scope of ["memory", "user"] as const) {
              const additions = input
                .applyEntries!.filter((entry) => entry.scope === scope)
                .map((entry) => entry.content);
              if (additions.length === 0) continue;
              const { targetPath, backupPath } = scopeTargetPaths(paths, scope);
              const current = yield* readFileWithEtag(targetPath);
              const merged = appendDeduplicatedMemoryEntries(current.content, additions);
              if (merged.addedCount === 0) continue;
              if (current.exists) {
                yield* writeAtomic(
                  backupPath,
                  current.content,
                  `Failed to write backup '${backupPath}'.`,
                );
              }
              yield* writeAtomic(targetPath, merged.raw, `Failed to write '${targetPath}'.`);
              appliedCount += merged.addedCount;
            }
            const nextSnapshot = yield* readMemorySnapshot(paths);
            return { appliedCount, snapshot: nextSnapshot };
          }),
        );
        return {
          candidates: input.applyEntries,
          appliedCount: applied.appliedCount,
          snapshot: applied.snapshot,
        };
      }

      const memorySnapshot = yield* readMemorySnapshot(paths);
      const existingKeys = new Set<string>([
        ...memorySnapshot.memory.entries.map((entry) =>
          normalizeMemoryComparisonKey(entry.content),
        ),
        ...memorySnapshot.user.entries.map((entry) => normalizeMemoryComparisonKey(entry.content)),
      ]);
      const normalizedMessages = snapshotOpt.value.projection.messages.map((message) => ({
        role: message.role,
        text: message.text,
        isCompaction: isCompactionCommandMessage(message),
      }));

      const gatewayStatus = yield* bridge.getStatus();
      const recentForLlm = normalizedMessages
        .filter((message) => message.role !== "system" && !message.isCompaction)
        .slice(-MAX_DISTILL_MESSAGES);

      if (gatewayStatus === "connected" && recentForLlm.length > 0) {
        const existingLines = [
          ...memorySnapshot.memory.entries.map((entry) => `- [memory] ${entry.content}`),
          ...memorySnapshot.user.entries.map((entry) => `- [user] ${entry.content}`),
        ];
        const transcript = [
          ...(existingLines.length > 0
            ? ["Existing entries (do not duplicate):", ...existingLines, ""]
            : []),
          "Transcript:",
          ...recentForLlm.map((message) => `[${message.role}]: ${message.text}`),
        ].join("\n");

        const llmResponse = yield* bridge
          .wsRpc<{ readonly text?: unknown }>("llm.oneshot", {
            ...(paths.normalizedProfileId !== undefined
              ? { profile: paths.normalizedProfileId }
              : {}),
            instructions: DISTILL_JSON_INSTRUCTIONS,
            input: transcript,
            task: "memory_distill",
            temperature: 0.1,
            max_tokens: 1024,
          })
          .pipe(Effect.option);

        if (Option.isSome(llmResponse)) {
          const parsed = parseLlmDistillCandidates(llmResponse.value?.text, existingKeys);
          if (parsed !== null) {
            return {
              candidates: parsed,
              appliedCount: 0,
              snapshot: memorySnapshot,
            };
          }
        }
      }

      const candidates = extractDistillCandidates(normalizedMessages, existingKeys);
      return {
        candidates,
        appliedCount: 0,
        snapshot: memorySnapshot,
      };
    });

  const listFiles: PersonalAgentHubService["Service"]["listFiles"] = Effect.fn(
    "PersonalAgentHubService.listFiles",
  )(function* (input) {
    const settings = yield* readSettings;
    const configuredRoots = settings.personalAgent.allowedFileRoots;
    const normalizedRoots = yield* pathPolicy.normalizeAllowedRoots(
      configuredRoots.length > 0 ? configuredRoots : DEFAULT_PERSONAL_AGENT_ALLOWED_FILE_ROOTS,
    );
    const existingRoots: string[] = [];
    for (const root of normalizedRoots) {
      const stat = yield* fileSystem.stat(root).pipe(Effect.option);
      if (Option.isSome(stat) && stat.value.type === "Directory") {
        existingRoots.push(root);
      }
    }
    const roots = existingRoots.length > 0 ? existingRoots : normalizedRoots;
    const requestedDir = input.directory?.trim() || roots[0] || homeDir;
    const resolvedDir = yield* pathPolicy.resolveAllowedPath(requestedDir, configuredRoots);

    const dirStat = yield* fileSystem.stat(resolvedDir).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError((cause) => toIoError(`Failed to inspect '${resolvedDir}'.`, cause)),
    );
    if (Option.isNone(dirStat)) {
      return yield* new PersonalAgentHubError({
        code: "not_found",
        detail: `Directory '${requestedDir}' was not found.`,
      });
    }
    if (dirStat.value.type !== "Directory") {
      return yield* new PersonalAgentHubError({
        code: "invalid_input",
        detail: `'${requestedDir}' is not a directory.`,
      });
    }

    const rawNames = yield* fileSystem
      .readDirectory(resolvedDir)
      .pipe(
        Effect.mapError((cause) => toIoError(`Failed to read directory '${resolvedDir}'.`, cause)),
      );

    const entries: PersonalFileEntry[] = [];
    for (const name of rawNames) {
      if (name === "." || name === "..") continue;
      const entryPath = pathApi.join(resolvedDir, name);
      if (yield* pathPolicy.isPathBlocked(entryPath)) continue;
      const allowedEntry = yield* pathPolicy
        .resolveAllowedPath(entryPath, configuredRoots)
        .pipe(Effect.option);
      if (Option.isNone(allowedEntry)) continue;
      const infoOpt = yield* fileSystem.stat(allowedEntry.value).pipe(Effect.option);
      if (Option.isNone(infoOpt)) continue;
      const info = infoOpt.value;
      if (info.type !== "File" && info.type !== "Directory") continue;

      const kind = info.type === "Directory" ? ("directory" as const) : ("file" as const);
      const mtimeMs = Option.isSome(info.mtime) ? info.mtime.value.getTime() : 0;
      const mimeType =
        kind === "directory"
          ? null
          : (hostPreviewMimeTypeFromExtension(pathApi.extname(name)) ??
            Option.getOrNull(Mime.getType(name)) ??
            null);

      entries.push({
        name,
        path: allowedEntry.value,
        kind,
        sizeBytes: kind === "file" ? Number(info.size) : 0,
        mtimeMs,
        mimeType,
      });
    }

    entries.sort((left, right) => {
      if (left.kind !== right.kind) {
        return left.kind === "directory" ? -1 : 1;
      }
      if (right.mtimeMs !== left.mtimeMs) {
        return right.mtimeMs - left.mtimeMs;
      }
      return left.name.localeCompare(right.name);
    });

    const offset = input.offset ?? 0;
    const limit = input.limit ?? DEFAULT_FILE_LIST_LIMIT;
    const paged = entries.slice(offset, offset + limit);
    const candidateParent = pathApi.dirname(resolvedDir);
    const parentAllowed =
      candidateParent !== resolvedDir
        ? yield* pathPolicy.resolveAllowedPath(candidateParent, configuredRoots).pipe(Effect.option)
        : Option.none();

    return {
      roots,
      currentDir: resolvedDir,
      parentDir: Option.isSome(parentAllowed) ? parentAllowed.value : null,
      entries: paged,
      hasMore: offset + paged.length < entries.length,
    };
  });

  const listThreadDeliverables: PersonalAgentHubService["Service"]["listThreadDeliverables"] =
    Effect.fn("PersonalAgentHubService.listThreadDeliverables")(function* (input) {
      const settings = yield* readSettings;
      const snapshotOpt = yield* threads.getThreadSnapshot(input.threadId).pipe(Effect.option);
      if (Option.isNone(snapshotOpt) || snapshotOpt.value.projection.thread.deletedAt !== null) {
        return yield* new PersonalAgentHubError({
          code: "not_found",
          detail: `Thread '${input.threadId}' was not found.`,
        });
      }

      const projection = snapshotOpt.value.projection;
      const projectOpt = yield* projects
        .getById(projection.thread.projectId)
        .pipe(Effect.orElseSucceed(Option.none));
      const workspaceRoot =
        projection.thread.worktreePath ??
        (Option.isSome(projectOpt) ? projectOpt.value.workspaceRoot : null);

      const items: PersonalDeliverableItem[] = [];
      const seenAttachments = new Set<string>();
      const seenPaths = new Set<string>();

      const addResolvedFileDeliverable = Effect.fnUntraced(function* (
        rawCandidate: string,
        source: "tool_write" | "message_path",
      ) {
        let candidate = rawCandidate.trim();
        if (candidate.length === 0) return;
        if (!candidate.startsWith("~") && !pathApi.isAbsolute(candidate)) {
          if (workspaceRoot === null) return;
          candidate = pathApi.resolve(workspaceRoot, candidate);
        }
        const resolvedOpt = yield* pathPolicy
          .resolveAllowedPath(candidate, settings.personalAgent.allowedFileRoots)
          .pipe(Effect.option);
        if (Option.isNone(resolvedOpt)) return;
        const resolvedPath = resolvedOpt.value;
        if (seenPaths.has(resolvedPath)) return;
        const statOpt = yield* fileSystem.stat(resolvedPath).pipe(Effect.option);
        if (Option.isNone(statOpt) || statOpt.value.type !== "File") return;

        seenPaths.add(resolvedPath);
        const name = pathApi.basename(resolvedPath);
        const mtimeMs = Option.isSome(statOpt.value.mtime)
          ? statOpt.value.mtime.value.getTime()
          : 0;
        const hashBytes = yield* digest
          .digest(Digest.sha256, TEXT_ENCODER.encode(resolvedPath))
          .pipe(Effect.orElseSucceed(() => new Uint8Array()));
        const idSuffix =
          hashBytes.byteLength > 0 ? Hex.encode(hashBytes).slice(0, 12) : String(items.length);

        items.push({
          id: `${source}:${idSuffix}`,
          name,
          path: resolvedPath,
          source,
          sizeBytes: Number(statOpt.value.size),
          mimeType:
            hostPreviewMimeTypeFromExtension(pathApi.extname(name)) ??
            Option.getOrNull(Mime.getType(name)) ??
            null,
          mtimeMs,
        });
      });

      for (const message of projection.messages) {
        for (const attachment of message.attachments) {
          if (seenAttachments.has(attachment.id)) continue;
          const attachmentPath = resolveAttachmentPathById({
            attachmentsDir: config.attachmentsDir,
            attachmentId: attachment.id,
          });
          if (!attachmentPath) continue;
          const statOpt = yield* fileSystem.stat(attachmentPath).pipe(Effect.option);
          if (Option.isNone(statOpt) || statOpt.value.type !== "File") continue;

          seenAttachments.add(attachment.id);
          const mtimeMs = Option.isSome(statOpt.value.mtime)
            ? statOpt.value.mtime.value.getTime()
            : 0;
          items.push({
            id: `attachment:${attachment.id}`,
            name: attachment.name,
            path: attachmentPath,
            source: "attachment",
            sizeBytes: Number(statOpt.value.size),
            mimeType: attachment.mimeType,
            mtimeMs,
            attachmentId: attachment.id,
          });
        }
      }

      for (const turnItem of projection.turnItems) {
        if (turnItem.type === "file_change") {
          yield* addResolvedFileDeliverable(turnItem.fileName, "tool_write");
          for (const change of turnItem.changes ?? []) {
            yield* addResolvedFileDeliverable(change.path, "tool_write");
          }
        } else if (turnItem.type === "dynamic_tool") {
          for (const candidate of extractDynamicToolPathCandidates(
            turnItem.toolName,
            turnItem.input,
          )) {
            yield* addResolvedFileDeliverable(candidate, "tool_write");
          }
        }
      }

      for (const message of projection.messages) {
        if (message.role !== "assistant") continue;
        for (const candidate of extractMessagePathCandidates(message.text)) {
          yield* addResolvedFileDeliverable(candidate, "message_path");
        }
      }

      items.sort((left, right) => right.mtimeMs - left.mtimeMs);
      return {
        threadId: input.threadId,
        items,
      };
    });

  return PersonalAgentHubService.of({
    getHubOverview,
    updateSettings,
    getSoul,
    saveSoul,
    restoreSoulBackup,
    getMemory,
    saveMemoryDocument,
    upsertMemoryEntry: upsertMemoryEntryOp,
    deleteMemoryEntry: deleteMemoryEntryOp,
    distillThreadToMemory,
    listFiles,
    listThreadDeliverables,
  });
});

export const layer = Layer.effect(PersonalAgentHubService, make);

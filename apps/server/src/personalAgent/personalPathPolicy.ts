import {
  DEFAULT_PERSONAL_AGENT_ALLOWED_FILE_ROOTS,
  PersonalAgentHubError,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { isFilesystemRoot } from "../worktreesDirectory.ts";

const HERMES_SENSITIVE_FILES = new Set(["auth.json", "auth.lock", "log_hash_salt", "gateway.sock"]);

const HOME_SENSITIVE_SUBDIRS = [[".ssh"], [".gnupg"], [".aws"], [".config", "gh"]] as const;

export const HERMES_PROFILE_SLUG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,52}$/;

export function expandPersonalPath(rawPath: string, homeDir: string): string {
  return expandHomePath(rawPath.trim(), homeDir);
}

export function normalizeHermesProfileId(
  raw?: string | undefined,
): Effect.Effect<string | undefined, PersonalAgentHubError> {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0 || trimmed === "default" || trimmed === "main") {
    return Effect.undefined;
  }
  if (!HERMES_PROFILE_SLUG_PATTERN.test(trimmed)) {
    return Effect.fail(
      new PersonalAgentHubError({
        code: "invalid_input",
        detail: `Invalid Hermes profile id '${raw}'.`,
      }),
    );
  }
  return Effect.succeed(trimmed);
}

function resolvePrimaryHermesHome(input: {
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly pathApi: Path.Path;
}): string {
  const raw = input.env.HERMES_HOME?.trim();
  return raw
    ? input.pathApi.resolve(expandPersonalPath(raw, input.homeDir))
    : input.pathApi.join(input.homeDir, ".hermes");
}

export function resolveProfileHermesHome(input: {
  readonly profileId?: string | undefined;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly pathApi: Path.Path;
}): Effect.Effect<
  {
    readonly hermesHome: string;
    readonly primaryHermesHome: string;
    readonly normalizedProfileId: string | undefined;
  },
  PersonalAgentHubError
> {
  return normalizeHermesProfileId(input.profileId).pipe(
    Effect.map((normalizedProfileId) => {
      const primaryHermesHome = resolvePrimaryHermesHome(input);
      const hermesHome =
        normalizedProfileId === undefined
          ? primaryHermesHome
          : input.pathApi.join(primaryHermesHome, "profiles", normalizedProfileId);
      return {
        hermesHome,
        primaryHermesHome,
        normalizedProfileId,
      };
    }),
  );
}

function isBlockedInHermesHome(candidate: string, hermesHome: string, pathApi: Path.Path): boolean {
  if (!isWithinRoot(pathApi, candidate, hermesHome)) {
    return false;
  }
  const relative = pathApi.relative(hermesHome, candidate);
  if (relative === "") {
    return false;
  }
  const segments = relative.split(/[\\/]/).filter((segment) => segment.length > 0);
  const first = segments[0] ?? "";
  const base = pathApi.basename(candidate);
  if (first.startsWith(".env") || base.startsWith(".env")) {
    return true;
  }
  if (HERMES_SENSITIVE_FILES.has(first) || HERMES_SENSITIVE_FILES.has(base)) {
    return true;
  }
  if (first.startsWith("state.db")) {
    return true;
  }
  return false;
}

function isSensitivePersonalPath(
  resolvedPath: string,
  resolvedHomeDir: string,
  pathApi: Path.Path,
  resolvedHermesHome?: string | null,
): boolean {
  for (const segments of HOME_SENSITIVE_SUBDIRS) {
    const blockedRoot = pathApi.join(resolvedHomeDir, ...segments);
    if (isWithinRoot(pathApi, resolvedPath, blockedRoot)) {
      return true;
    }
  }
  const defaultHermesHome = pathApi.join(resolvedHomeDir, ".hermes");
  if (isBlockedInHermesHome(resolvedPath, defaultHermesHome, pathApi)) {
    return true;
  }
  if (
    resolvedHermesHome !== undefined &&
    resolvedHermesHome !== null &&
    resolvedHermesHome !== defaultHermesHome &&
    isBlockedInHermesHome(resolvedPath, resolvedHermesHome, pathApi)
  ) {
    return true;
  }
  return false;
}

const resolveRealPathWithFallback = Effect.fn("PersonalPathPolicy.resolveRealPathWithFallback")(
  function* (
    rawTarget: string,
    depth = 0,
  ): Effect.fn.Return<string, PersonalAgentHubError, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathApi = yield* Path.Path;
    if (depth > 32) {
      return yield* new PersonalAgentHubError({
        code: "forbidden_path",
        detail: "Path contains too many levels of symbolic links.",
      });
    }
    const resolved = pathApi.resolve(rawTarget);
    const direct = yield* fileSystem.realPath(resolved).pipe(Effect.option);
    if (Option.isSome(direct)) {
      return direct.value;
    }
    const linkTarget = yield* fileSystem.readLink(resolved).pipe(Effect.option);
    if (Option.isSome(linkTarget)) {
      const nextTarget = pathApi.resolve(pathApi.dirname(resolved), linkTarget.value);
      return yield* resolveRealPathWithFallback(nextTarget, depth + 1);
    }
    const parent = pathApi.dirname(resolved);
    if (parent === resolved) {
      return resolved;
    }
    const resolvedParent = yield* resolveRealPathWithFallback(parent, depth);
    return pathApi.join(resolvedParent, pathApi.basename(resolved));
  },
);

export interface PersonalPathPolicy {
  readonly normalizeAllowedRoots: (
    roots?: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, PersonalAgentHubError>;
  readonly resolveAllowedPath: (
    rawPath: string,
    roots?: ReadonlyArray<string>,
  ) => Effect.Effect<string, PersonalAgentHubError>;
  readonly isPathBlocked: (rawPath: string) => Effect.Effect<boolean, PersonalAgentHubError>;
}

export const makePersonalPathPolicy = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const isServerInternalPath = yield* makeIsServerInternalPath;

  const resolvedHomeDir = yield* resolveRealPathWithFallback(homeDir).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, pathApi),
  );
  const rawHermesHome = env.HERMES_HOME?.trim();
  const resolvedHermesHome = rawHermesHome
    ? yield* resolveRealPathWithFallback(expandPersonalPath(rawHermesHome, homeDir)).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathApi),
      )
    : null;

  const normalizeAllowedRoots: PersonalPathPolicy["normalizeAllowedRoots"] = Effect.fn(
    "PersonalPathPolicy.normalizeAllowedRoots",
  )(function* (roots) {
    const source = roots ?? DEFAULT_PERSONAL_AGENT_ALLOWED_FILE_ROOTS;
    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const root of source) {
      const trimmed = root.trim();
      if (trimmed.length === 0 || trimmed.includes("\0")) continue;
      const expanded = expandPersonalPath(trimmed, homeDir);
      if (!pathApi.isAbsolute(expanded)) continue;
      const resolvedRoot = yield* resolveRealPathWithFallback(expanded).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathApi),
      );
      if (isFilesystemRoot(resolvedRoot, pathApi)) continue;
      if (!seen.has(resolvedRoot)) {
        seen.add(resolvedRoot);
        normalized.push(resolvedRoot);
      }
    }
    return normalized;
  });

  const isResolvedPathBlocked = Effect.fn("PersonalPathPolicy.isResolvedPathBlocked")(function* (
    resolvedPath: string,
  ) {
    if (isSensitivePersonalPath(resolvedPath, resolvedHomeDir, pathApi, resolvedHermesHome)) {
      return true;
    }
    return yield* isServerInternalPath(resolvedPath);
  });

  const isPathBlocked: PersonalPathPolicy["isPathBlocked"] = Effect.fn(
    "PersonalPathPolicy.isPathBlocked",
  )(function* (rawPath) {
    const trimmed = rawPath.trim();
    if (trimmed.length === 0 || trimmed.includes("\0")) {
      return true;
    }
    const expanded = expandPersonalPath(trimmed, homeDir);
    if (!pathApi.isAbsolute(expanded)) {
      return true;
    }
    const resolvedPath = yield* resolveRealPathWithFallback(expanded).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathApi),
    );
    return yield* isResolvedPathBlocked(resolvedPath);
  });

  const resolveAllowedPath: PersonalPathPolicy["resolveAllowedPath"] = Effect.fn(
    "PersonalPathPolicy.resolveAllowedPath",
  )(function* (rawPath, roots) {
    const trimmed = rawPath.trim();
    if (trimmed.length === 0 || trimmed.includes("\0")) {
      return yield* new PersonalAgentHubError({
        code: "forbidden_path",
        detail: "Path is empty or invalid.",
      });
    }
    const expanded = expandPersonalPath(trimmed, homeDir);
    if (!pathApi.isAbsolute(expanded)) {
      return yield* new PersonalAgentHubError({
        code: "forbidden_path",
        detail: `Path '${rawPath}' must be absolute or start with '~'.`,
      });
    }
    const resolvedPath = yield* resolveRealPathWithFallback(expanded).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathApi),
    );
    if (yield* isResolvedPathBlocked(resolvedPath)) {
      return yield* new PersonalAgentHubError({
        code: "forbidden_path",
        detail: "Access to sensitive or internal paths is blocked.",
      });
    }
    const allowedRoots = yield* normalizeAllowedRoots(roots);
    if (!allowedRoots.some((root) => isWithinRoot(pathApi, resolvedPath, root))) {
      return yield* new PersonalAgentHubError({
        code: "forbidden_path",
        detail: "Path is outside the allowed personal file roots.",
      });
    }
    return resolvedPath;
  });

  return {
    normalizeAllowedRoots,
    resolveAllowedPath,
    isPathBlocked,
  } satisfies PersonalPathPolicy;
});

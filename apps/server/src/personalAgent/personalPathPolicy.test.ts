import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { makePersonalPathPolicy } from "./personalPathPolicy.ts";

const makeTestLayer = (baseDir: string) =>
  ServerConfig.ServerConfig.layerTest(baseDir, {
    prefix: "t3-personal-path-policy-",
  }).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

describe("personalPathPolicy", () => {
  it.effect("expands '~' and resolves existing and non-existent paths within allowed roots", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-home-" });
      const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-work-" });

      yield* Effect.gen(function* () {
        const policy = yield* makePersonalPathPolicy;
        const notesDir = path.join(home, "notes");
        yield* fs.makeDirectory(notesDir, { recursive: true });
        const existingFile = path.join(notesDir, "todo.md");
        yield* fs.writeFileString(existingFile, "hello");

        const resolvedExisting = yield* policy.resolveAllowedPath("~/notes/todo.md");
        expect(resolvedExisting).toBe(yield* fs.realPath(existingFile));

        const resolvedFuture = yield* policy.resolveAllowedPath("~/notes/subdir/future.txt");
        expect(resolvedFuture).toBe(
          path.join(yield* fs.realPath(notesDir), "subdir", "future.txt"),
        );

        const outsideError = yield* policy
          .resolveAllowedPath("/etc/passwd", ["~"])
          .pipe(Effect.flip);
        expect(outsideError.code).toBe("forbidden_path");

        const relativeError = yield* policy
          .resolveAllowedPath("notes/todo.md", ["~"])
          .pipe(Effect.flip);
        expect(relativeError.code).toBe("forbidden_path");
      }).pipe(
        Effect.provide(makeTestLayer(workDir)),
        Effect.provideService(HostProcess.HomeDirectory, home),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "blocks hardcoded sensitive paths even inside '~' while allowing safe Hermes files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-home-sensitive-" });
        const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-work-sensitive-" });

        yield* Effect.gen(function* () {
          const policy = yield* makePersonalPathPolicy;
          const hermesDir = path.join(home, ".hermes");
          const memoriesDir = path.join(hermesDir, "memories");
          yield* fs.makeDirectory(memoriesDir, { recursive: true });
          yield* fs.writeFileString(path.join(hermesDir, "SOUL.md"), "# Soul");
          yield* fs.writeFileString(path.join(memoriesDir, "MEMORY.md"), "fact");
          yield* fs.writeFileString(path.join(hermesDir, ".env"), "SECRET=1");
          yield* fs.writeFileString(path.join(hermesDir, ".env.prod"), "SECRET=2");
          yield* fs.writeFileString(path.join(hermesDir, "auth.json"), "{}");
          yield* fs.writeFileString(path.join(hermesDir, "state.db-wal"), "");

          expect(yield* policy.resolveAllowedPath("~/.hermes/SOUL.md", ["~"])).toBe(
            yield* fs.realPath(path.join(hermesDir, "SOUL.md")),
          );
          expect(yield* policy.resolveAllowedPath("~/.hermes/memories/MEMORY.md", ["~"])).toBe(
            yield* fs.realPath(path.join(memoriesDir, "MEMORY.md")),
          );

          for (const blocked of [
            "~/.hermes/.env",
            "~/.hermes/.env.prod",
            "~/.hermes/auth.json",
            "~/.hermes/auth.lock",
            "~/.hermes/state.db",
            "~/.hermes/state.db-wal",
            "~/.hermes/log_hash_salt",
            "~/.hermes/gateway.sock",
            "~/.ssh/id_ed25519",
            "~/.gnupg/secring.gpg",
            "~/.aws/credentials",
            "~/.config/gh/hosts.yml",
          ]) {
            const error = yield* policy.resolveAllowedPath(blocked, ["~"]).pipe(Effect.flip);
            expect(error.code).toBe("forbidden_path");
            expect(yield* policy.isPathBlocked(blocked)).toBe(true);
          }
        }).pipe(
          Effect.provide(makeTestLayer(workDir)),
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("blocks server internal paths and filesystem root entries in allowedFileRoots", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-home-internal-" });
      const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-work-internal-" });

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const policy = yield* makePersonalPathPolicy;
        yield* fs.makeDirectory(config.secretsDir, { recursive: true });
        yield* fs.makeDirectory(config.stateDir, { recursive: true });
        const secretFile = path.join(config.secretsDir, "token.json");
        const dbFile = path.join(config.stateDir, "statev2.sqlite");
        yield* fs.writeFileString(secretFile, "secret");
        yield* fs.writeFileString(dbFile, "sqlite");

        expect(
          (yield* policy.resolveAllowedPath(secretFile, [config.baseDir]).pipe(Effect.flip)).code,
        ).toBe("forbidden_path");
        expect(
          (yield* policy.resolveAllowedPath(dbFile, [config.baseDir]).pipe(Effect.flip)).code,
        ).toBe("forbidden_path");

        const roots = yield* policy.normalizeAllowedRoots(["/", "~"]);
        expect(roots).toEqual([yield* fs.realPath(home)]);
      }).pipe(
        Effect.provide(makeTestLayer(workDir)),
        Effect.provideService(HostProcess.HomeDirectory, home),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.skipIf(!symlinksSupported)(
    "blocks symlinks that escape allowed roots or point to sensitive files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-home-symlink-" });
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3-outside-symlink-" });
        const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-work-symlink-" });

        yield* Effect.gen(function* () {
          const policy = yield* makePersonalPathPolicy;
          const outsideFile = path.join(outside, "secret.txt");
          yield* fs.writeFileString(outsideFile, "nope");
          yield* fs.makeDirectory(path.join(home, ".ssh"), { recursive: true });
          const sshKey = path.join(home, ".ssh", "id_rsa");
          yield* fs.writeFileString(sshKey, "key");

          const escapeLink = path.join(home, "escape.txt");
          const sshLink = path.join(home, "key-link.txt");
          yield* fs.symlink(outsideFile, escapeLink);
          yield* fs.symlink(sshKey, sshLink);

          expect((yield* policy.resolveAllowedPath(escapeLink, ["~"]).pipe(Effect.flip)).code).toBe(
            "forbidden_path",
          );
          expect((yield* policy.resolveAllowedPath(sshLink, ["~"]).pipe(Effect.flip)).code).toBe(
            "forbidden_path",
          );
        }).pipe(
          Effect.provide(makeTestLayer(workDir)),
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

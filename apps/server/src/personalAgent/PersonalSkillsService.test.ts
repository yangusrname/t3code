import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PersonalSkillsService from "./PersonalSkillsService.ts";

function makeSkillsTestLayer(options: {
  readonly baseDir: string;
  readonly homeDir: string;
  readonly workspaceRoot?: string;
  readonly disabledSkills?: ReadonlyArray<string>;
}) {
  const projectId = ProjectId.make("personal-project-1");
  const configLayer = ServerConfig.ServerConfig.layerTest(options.baseDir, {
    prefix: "t3-skills-test-",
  });
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
    disabledSkills: [...(options.disabledSkills ?? [])],
    personalAgent: options.workspaceRoot
      ? {
          projectId,
          workspacePath: options.workspaceRoot,
        }
      : {},
  });
  const projectsLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) =>
      id === projectId && options.workspaceRoot
        ? Effect.succeedSome({ id: projectId, workspaceRoot: options.workspaceRoot } as never)
        : Effect.succeedNone,
  } as unknown as ProjectService.ProjectService["Service"]);

  const deps = Layer.mergeAll(
    configLayer,
    settingsLayer,
    projectsLayer,
    Layer.succeed(HostProcess.HomeDirectory, options.homeDir),
    Layer.succeed(HostProcess.Environment, {}),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

  return PersonalSkillsService.layer.pipe(Layer.provideMerge(deps));
}

describe("PersonalSkillsService", () => {
  it.effect(
    "scans hermes, user, and project skills with frontmatter, usage counts, and lock states",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skills-base-" });
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skills-home-" });
        const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skills-ws-" });

        // Hermes skills + .usage.json + .locks directory (Hermes advisory lock dir)
        const devopsSkillDir = path.join(homeDir, ".hermes", "skills", "devops", "deploy-check");
        const archivedDir = path.join(homeDir, ".hermes", "skills", ".archive", "old-skill");
        yield* fs.makeDirectory(devopsSkillDir, { recursive: true });
        yield* fs.makeDirectory(archivedDir, { recursive: true });
        yield* fs.makeDirectory(path.join(homeDir, ".hermes", "skills", ".locks", "targets"), {
          recursive: true,
        });

        yield* fs.writeFileString(
          path.join(devopsSkillDir, "SKILL.md"),
          [
            "---",
            "name: deploy-check",
            "description: Verify production deploy health.",
            "---",
            "# Deploy Check",
          ].join("\n"),
        );
        yield* fs.writeFileString(
          path.join(archivedDir, "SKILL.md"),
          "---\nname: old-skill\n---\n# Archived",
        );
        yield* fs.writeFileString(
          path.join(homeDir, ".hermes", "skills", ".usage.json"),
          JSON.stringify({
            "deploy-check": { use_count: 7, locked: true, state: "active" },
          }),
        );

        const userSkillDir = path.join(homeDir, ".agents", "skills", "my-notes");
        yield* fs.makeDirectory(userSkillDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(userSkillDir, "SKILL.md"),
          "---\nname: my-notes\ndescription: Personal notes helper.\n---\n# My Notes",
        );

        const projectSkillDir = path.join(workspaceDir, ".agents", "skills", "repo-lint");
        yield* fs.makeDirectory(projectSkillDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(projectSkillDir, "SKILL.md"),
          "---\nname: repo-lint\ndescription: Run repo lint checks.\n---\n# Repo Lint",
        );

        const result = yield* Effect.gen(function* () {
          const service = yield* PersonalSkillsService.PersonalSkillsService;
          return yield* service.listSkills();
        }).pipe(
          Effect.provide(
            makeSkillsTestLayer({
              baseDir,
              homeDir,
              workspaceRoot: workspaceDir,
              disabledSkills: ["my-notes"],
            }),
          ),
        );

        expect(result.skills).toHaveLength(3);
        const deploy = result.skills.find((s) => s.name === "deploy-check");
        expect(deploy).toMatchObject({
          id: "hermes:devops/deploy-check",
          category: "devops",
          description: "Verify production deploy health.",
          source: "hermes",
          enabled: true,
          locked: true,
          usageCount: 7,
        });

        const userSkill = result.skills.find((s) => s.name === "my-notes");
        expect(userSkill).toMatchObject({
          id: "user:my-notes",
          source: "user",
          enabled: false,
          locked: false,
        });

        const projectSkill = result.skills.find((s) => s.name === "repo-lint");
        expect(projectSkill).toMatchObject({
          id: "project:repo-lint",
          source: "project",
          enabled: true,
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "toggles, locks/unlocks, checks etag conflicts, and saves skill content atomically",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skills-edit-base-" });
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skills-edit-home-" });

        const skillDir = path.join(homeDir, ".hermes", "skills", "research", "paper-digest");
        yield* fs.makeDirectory(skillDir, { recursive: true });
        yield* fs.makeDirectory(path.join(homeDir, ".hermes", "skills", ".locks"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(skillDir, "SKILL.md"),
          "---\nname: paper-digest\ndescription: Summarize papers.\n---\n# Initial\n",
        );

        yield* Effect.gen(function* () {
          const service = yield* PersonalSkillsService.PersonalSkillsService;
          const settings = yield* ServerSettings.ServerSettingsService;

          // Toggle off and back on
          const afterDisable = yield* service.toggleSkill({
            id: "hermes:research/paper-digest",
            enabled: false,
          });
          expect(afterDisable.skills[0]?.enabled).toBe(false);
          expect((yield* settings.getSettings).disabledSkills).toContain("paper-digest");

          const afterEnable = yield* service.toggleSkill({
            id: "hermes:research/paper-digest",
            enabled: true,
          });
          expect(afterEnable.skills[0]?.enabled).toBe(true);
          expect((yield* settings.getSettings).disabledSkills).not.toContain("paper-digest");

          // Lock and ensure save fails while locked
          const lockedDetail = yield* service.setSkillLock({
            id: "hermes:research/paper-digest",
            locked: true,
          });
          expect(lockedDetail.locked).toBe(true);

          const lockedSaveErr = yield* service
            .saveSkill({
              id: "hermes:research/paper-digest",
              content: "# Blocked",
              expectedEtag: lockedDetail.etag,
            })
            .pipe(Effect.flip);
          expect(lockedSaveErr.code).toBe("forbidden_path");

          // Unlock, reject stale etag, then save with valid etag
          const unlockedDetail = yield* service.setSkillLock({
            id: "hermes:research/paper-digest",
            locked: false,
          });
          expect(unlockedDetail.locked).toBe(false);

          const conflictErr = yield* service
            .saveSkill({
              id: "hermes:research/paper-digest",
              content: "# Stale",
              expectedEtag: "stale-etag",
            })
            .pipe(Effect.flip);
          expect(conflictErr.code).toBe("conflict");

          const saved = yield* service.saveSkill({
            id: "hermes:research/paper-digest",
            content: "---\nname: paper-digest\ndescription: Updated.\n---\n# Updated\n",
            expectedEtag: unlockedDetail.etag,
          });
          expect(saved.description).toBe("Updated.");
          expect(saved.content).toContain("# Updated");
          expect(saved.etag).not.toBe(unlockedDetail.etag);
        }).pipe(Effect.provide(makeSkillsTestLayer({ baseDir, homeDir })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

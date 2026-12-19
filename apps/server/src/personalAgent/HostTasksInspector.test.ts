import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HostTasksInspector from "./HostTasksInspector.ts";

function buildThreadShell(input: {
  readonly id: ThreadId;
  readonly title: string;
  readonly status: OrchestrationV2ThreadShell["status"];
  readonly activityRunStatus?: OrchestrationV2ThreadShell["activityRunStatus"];
  readonly hasPendingApproval?: boolean;
  readonly archivedAt?: DateTime.Utc | null;
  readonly updatedAtIso: string;
}): OrchestrationV2ThreadShell {
  const updatedAt = DateTime.makeUnsafe(input.updatedAtIso);
  return {
    id: input.id,
    projectId: ProjectId.make("project-1"),
    title: input.title,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      relationshipToParent: null,
      parentThreadId: null,
      rootThreadId: input.id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    activityRunStatus: input.activityRunStatus ?? null,
    status: input.status,
    pendingRuntimeRequest: input.hasPendingApproval
      ? {
          id: RuntimeRequestId.make("req-1"),
          kind: "command_execution_approval",
          createdAt: updatedAt,
        }
      : null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: updatedAt,
    updatedAt,
    archivedAt: input.archivedAt ?? null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    createdBy: "user",
    creationSource: "user",
  } as unknown as OrchestrationV2ThreadShell;
}

function makeInspectorLayer(options: {
  readonly homeDir: string;
  readonly personalThreadId?: ThreadId;
  readonly shells?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly tmuxRunner: ProcessRunner.ProcessRunner["Service"]["run"];
}) {
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
    personalAgent: options.personalThreadId ? { threadId: options.personalThreadId } : {},
  });
  const threadsLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
    getShellSnapshot: () =>
      Effect.succeed({
        snapshotSequence: 1,
        threads: options.shells ?? [],
      }),
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);
  const processRunnerLayer = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: options.tmuxRunner,
  });

  const deps = Layer.mergeAll(
    settingsLayer,
    threadsLayer,
    processRunnerLayer,
    Layer.succeed(HostProcess.HomeDirectory, options.homeDir),
    Layer.succeed(HostProcess.Environment, {}),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

  return HostTasksInspector.layer.pipe(Layer.provideMerge(deps));
}

describe("HostTasksInspector", () => {
  it("parses tmux session lines defensively", () => {
    const parsed = HostTasksInspector.parseTmuxSessionsOutput(
      ["dev-server\t3\t1\t1766073600", "worker\t1\t0\tinvalid-ts", "\t2\t0\t1766073600", ""].join(
        "\n",
      ),
    );
    expect(parsed).toEqual([
      {
        name: "dev-server",
        windows: 3,
        attached: true,
        createdAt: DateTime.formatIso(DateTime.makeUnsafe(1766073600 * 1000)),
      },
      {
        name: "worker",
        windows: 1,
        attached: false,
        createdAt: "invalid-ts",
      },
    ]);
  });

  it.effect(
    "aggregates tmux, orca-sessions (skipping dotfiles/malformed json), and active/attention threads",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-host-tasks-home-" });
        const orcaDir = path.join(homeDir, ".hermes", "orca-sessions");
        yield* fs.makeDirectory(orcaDir, { recursive: true });
        yield* fs.writeFileString(path.join(orcaDir, ".loaded-12345"), "12345");
        yield* fs.writeFileString(path.join(orcaDir, "broken.json"), "{not-json");
        yield* fs.writeFileString(
          path.join(orcaDir, "orca-1.json"),
          JSON.stringify({
            id: "orca-1",
            title: "Nightly Indexing",
            status: "running",
            updated_at: "2026-12-18T15:00:00.000Z",
          }),
        );

        const personalId = ThreadId.make("thread-personal");
        const runningId = ThreadId.make("thread-running");
        const approvalId = ThreadId.make("thread-approval");
        const idleId = ThreadId.make("thread-idle");
        const archivedId = ThreadId.make("thread-archived");

        const shells = [
          buildThreadShell({
            id: personalId,
            title: "Personal Hermes",
            status: "running",
            updatedAtIso: "2026-12-18T15:10:00.000Z",
          }),
          buildThreadShell({
            id: runningId,
            title: "Build Migration",
            status: "running",
            activityRunStatus: "running",
            updatedAtIso: "2026-12-18T15:05:00.000Z",
          }),
          buildThreadShell({
            id: approvalId,
            title: "Deploy Prod",
            status: "waiting",
            hasPendingApproval: true,
            updatedAtIso: "2026-12-18T15:01:00.000Z",
          }),
          buildThreadShell({
            id: idleId,
            title: "Completed Chat",
            status: "completed",
            updatedAtIso: "2026-12-18T14:00:00.000Z",
          }),
          buildThreadShell({
            id: archivedId,
            title: "Archived Task",
            status: "running",
            archivedAt: DateTime.makeUnsafe("2026-12-18T13:00:00.000Z"),
            updatedAtIso: "2026-12-18T13:00:00.000Z",
          }),
        ];

        const snapshot = yield* Effect.gen(function* () {
          const inspector = yield* HostTasksInspector.HostTasksInspector;
          return yield* inspector.getSnapshot();
        }).pipe(
          Effect.provide(
            makeInspectorLayer({
              homeDir,
              personalThreadId: personalId,
              shells,
              tmuxRunner: (input) => {
                expect(input.command).toBe("tmux");
                expect(input.args[0]).toBe("list-sessions");
                return Effect.succeed({
                  stdout: "build\t2\t1\t1766070000\n",
                  stderr: "",
                  code: ChildProcessSpawner.ExitCode(0),
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                });
              },
            }),
          ),
        );

        expect(snapshot.tmuxSessions).toHaveLength(1);
        expect(snapshot.tmuxSessions[0]).toMatchObject({
          name: "build",
          windows: 2,
          attached: true,
        });
        expect(snapshot.orcaSessions).toEqual([
          {
            id: "orca-1",
            title: "Nightly Indexing",
            status: "running",
            updatedAt: "2026-12-18T15:00:00.000Z",
          },
        ]);
        expect(snapshot.subagentThreads.map((t) => t.threadId)).toEqual([approvalId, runningId]);
        expect(snapshot.subagentThreads[0]).toMatchObject({
          threadId: approvalId,
          status: "waiting_approval",
          needsAttention: true,
          provider: "codex",
        });
        expect(snapshot.subagentThreads[1]).toMatchObject({
          threadId: runningId,
          status: "running",
          needsAttention: false,
        });
        expect(snapshot.capturedAt.length).toBeGreaterThan(0);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("degrades gracefully when tmux is unavailable or times out", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-host-tasks-notmux-" });

      const snapshot = yield* Effect.gen(function* () {
        const inspector = yield* HostTasksInspector.HostTasksInspector;
        return yield* inspector.getSnapshot();
      }).pipe(
        Effect.provide(
          makeInspectorLayer({
            homeDir,
            tmuxRunner: () =>
              Effect.fail(
                new ProcessRunner.ProcessSpawnError({
                  command: "tmux",
                  argumentCount: 3,
                  cause: new Error("ENOENT"),
                }),
              ),
          }),
        ),
      );

      expect(snapshot.tmuxSessions).toEqual([]);
      expect(snapshot.orcaSessions).toEqual([]);
      expect(snapshot.subagentThreads).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

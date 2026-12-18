import {
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  isHermesProviderInstance,
  type ModelSelection,
  type PersonalAgentEnsureInput,
  type PersonalAgentEnsureResult,
  PersonalAgentError,
  type PersonalAgentRolloverInput,
  type PersonalAgentRolloverResult,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettingsService from "../serverSettings.ts";

const HERMES_ACP_INSTANCE_ID = ProviderInstanceId.make("acp-hermes");
const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");
const DEFAULT_PERSONAL_AGENT_NAME = "Hermes";

export class PersonalAgentService extends Context.Service<
  PersonalAgentService,
  {
    readonly bootstrapLocalHermes: Effect.Effect<boolean, never>;
    readonly ensure: (
      input: PersonalAgentEnsureInput,
    ) => Effect.Effect<PersonalAgentEnsureResult, PersonalAgentError>;
    readonly rollover: (
      input: PersonalAgentRolloverInput,
    ) => Effect.Effect<PersonalAgentRolloverResult, PersonalAgentError>;
  }
>()("t3/personalAgent/PersonalAgentService") {}

function defaultModelForInstance(
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
): ModelSelection {
  const configured = settings.providerInstances[instanceId];
  const driver = configured?.driver;
  if (driver === ACP_REGISTRY_DRIVER) {
    return { instanceId, model: "Default" };
  }
  if (driver !== undefined) {
    const fallbackModel = DEFAULT_MODEL_BY_PROVIDER[driver];
    if (fallbackModel !== undefined) {
      return { instanceId, model: fallbackModel };
    }
  }
  const codexDriver = ProviderDriverKind.make("codex");
  const claudeDriver = ProviderDriverKind.make("claudeAgent");
  if (instanceId === ProviderInstanceId.make("claudeAgent")) {
    return { instanceId, model: DEFAULT_MODEL_BY_PROVIDER[claudeDriver] ?? "Default" };
  }
  if (instanceId === ProviderInstanceId.make("codex")) {
    return { instanceId, model: DEFAULT_MODEL_BY_PROVIDER[codexDriver] ?? "Default" };
  }
  return { instanceId, model: "Default" };
}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const random = yield* SecureRandom.SecureRandom;

  const findHermesExecutable = Effect.fn("PersonalAgentService.findHermesExecutable")(function* () {
    const ext = platform === "win32" ? ".exe" : "";
    const delimiter = platform === "win32" ? ";" : ":";
    const pathEntries = (env.PATH ?? "").split(delimiter).filter((entry) => entry.length > 0);
    const candidates = [
      path.join(homeDir, ".local", "bin", `hermes${ext}`),
      path.join("/usr/local/bin", `hermes${ext}`),
      ...pathEntries.map((dir) => path.join(dir, `hermes${ext}`)),
    ];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
      if (exists) return Option.some(candidate);
    }
    return Option.none<string>();
  });

  const resolveProvider = Effect.fn("PersonalAgentService.resolveProvider")(function* (
    settings: ServerSettings,
    requestedInstanceId: ProviderInstanceId | undefined,
    autoConfigureHermes: boolean,
  ) {
    const isEnabled = (instanceId: ProviderInstanceId): boolean => {
      const configured = settings.providerInstances[instanceId];
      if (configured !== undefined) return resolveProviderInstanceEnabled(configured);
      return (
        instanceId === ProviderInstanceId.make("codex") ||
        instanceId === ProviderInstanceId.make("claudeAgent")
      );
    };

    if (requestedInstanceId !== undefined) {
      if (isEnabled(requestedInstanceId)) {
        return {
          providerInstanceId: requestedInstanceId,
          configuredHermesProvider: false,
          settings,
        };
      }
      return yield* new PersonalAgentError({
        operation: "resolve_provider",
        detail: `Requested provider instance '${requestedInstanceId}' is disabled or unavailable.`,
      });
    }

    const savedId = settings.personalAgent.providerInstanceId;
    if (savedId !== null && isEnabled(savedId)) {
      return {
        providerInstanceId: savedId,
        configuredHermesProvider: false,
        settings,
      };
    }

    for (const [id, instance] of Object.entries(settings.providerInstances)) {
      if (isHermesProviderInstance(instance) && resolveProviderInstanceEnabled(instance)) {
        return {
          providerInstanceId: ProviderInstanceId.make(id),
          configuredHermesProvider: false,
          settings,
        };
      }
    }

    if (autoConfigureHermes) {
      const hermesBin = yield* findHermesExecutable();
      if (Option.isSome(hermesBin)) {
        const nextSettings = yield* settingsService
          .updateSettings({
            providerInstances: {
              ...settings.providerInstances,
              [HERMES_ACP_INSTANCE_ID]: {
                driver: ACP_REGISTRY_DRIVER,
                displayName: DEFAULT_PERSONAL_AGENT_NAME,
                enabled: true,
                config: {
                  source: "local",
                  enabled: true,
                  agentId: "",
                  commandPath: hermesBin.value,
                  commandArgs: ["acp"],
                  authMethodId: "",
                  distribution: "auto",
                  customModels: [],
                },
              },
            },
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new PersonalAgentError({
                  operation: "resolve_provider",
                  detail: "Failed to register local Hermes ACP provider instance.",
                  cause,
                }),
            ),
          );
        return {
          providerInstanceId: HERMES_ACP_INSTANCE_ID,
          configuredHermesProvider: true,
          settings: nextSettings,
        };
      }
    }

    for (const [id, instance] of Object.entries(settings.providerInstances)) {
      if (resolveProviderInstanceEnabled(instance)) {
        return {
          providerInstanceId: ProviderInstanceId.make(id),
          configuredHermesProvider: false,
          settings,
        };
      }
    }

    return {
      providerInstanceId: ProviderInstanceId.make("codex"),
      configuredHermesProvider: false,
      settings,
    };
  });

  const resolveProject = Effect.fn("PersonalAgentService.resolveProject")(function* (
    settings: ServerSettings,
    requestedWorkspacePath: string | undefined,
    displayName: string,
  ) {
    const savedProjectId = settings.personalAgent.projectId;
    if (savedProjectId !== null) {
      const existing = yield* projects
        .getById(savedProjectId)
        .pipe(Effect.orElseSucceed(Option.none));
      if (Option.isSome(existing)) {
        return existing.value.id;
      }
    }

    const candidatePath =
      requestedWorkspacePath?.trim() || settings.personalAgent.workspacePath.trim() || homeDir;
    const resolvedPath = path.resolve(candidatePath);

    const byWorkspace = yield* projects
      .getByWorkspaceRoot(resolvedPath)
      .pipe(Effect.orElseSucceed(Option.none));
    if (Option.isSome(byWorkspace)) {
      return byWorkspace.value.id;
    }

    const uuid = yield* random.uuidV4();
    const projectId = ProjectId.make(`personal-agent-${uuid}`);
    const created = yield* projects
      .create({
        commandId: CommandId.make(`personal-agent:project:create:${uuid}`),
        projectId,
        title: displayName,
        workspaceRoot: resolvedPath,
        createWorkspaceRootIfMissing: true,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentError({
              operation: "resolve_project",
              detail: "Failed to create workspace project for the personal agent.",
              cause,
            }),
        ),
      );
    return created.id;
  });

  const createPersonalThread = Effect.fn("PersonalAgentService.createPersonalThread")(
    function* (input: {
      readonly settings: ServerSettings;
      readonly projectId: ProjectId;
      readonly providerInstanceId: ProviderInstanceId;
      readonly displayName: string;
    }) {
      const uuid = yield* random.uuidV4();
      const threadId = ThreadId.make(`personal-${uuid}`);
      const modelSelection = defaultModelForInstance(input.settings, input.providerInstanceId);

      yield* threads
        .dispatch({
          type: "thread.create",
          commandId: CommandId.make(`personal-agent:thread:create:${uuid}`),
          threadId,
          projectId: input.projectId,
          title: input.displayName,
          titleRenamed: true,
          modelSelection,
          runtimeMode: input.settings.defaultRuntimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersonalAgentError({
                operation: "create_thread",
                detail: "Failed to create personal agent thread.",
                cause,
              }),
          ),
        );

      const autoSettleUuid = yield* random.uuidV4();
      yield* threads
        .dispatch({
          type: "thread.auto-settle.set",
          commandId: CommandId.make(`personal-agent:auto-settle:${autoSettleUuid}`),
          threadId,
          enabled: false,
        })
        .pipe(Effect.ignore);

      return threadId;
    },
  );

  const readSettings = settingsService.getSettings.pipe(
    Effect.mapError(
      (cause) =>
        new PersonalAgentError({
          operation: "save_settings",
          detail: "Failed to read personal agent settings.",
          cause,
        }),
    ),
  );

  const ensure: PersonalAgentService["Service"]["ensure"] = Effect.fn(
    "PersonalAgentService.ensure",
  )(function* (input) {
    const initialSettings = yield* readSettings;
    const displayName =
      input.displayName?.trim() ||
      initialSettings.personalAgent.displayName.trim() ||
      DEFAULT_PERSONAL_AGENT_NAME;
    const subtitle = input.subtitle ?? initialSettings.personalAgent.subtitle;
    const resolvedProvider = yield* resolveProvider(
      initialSettings,
      input.providerInstanceId,
      input.autoConfigureHermes ?? true,
    );
    const projectId = yield* resolveProject(
      resolvedProvider.settings,
      input.workspacePath,
      displayName,
    );

    const existingThreadId = resolvedProvider.settings.personalAgent.threadId;
    if (existingThreadId !== null) {
      const existingSnapshot = yield* threads
        .getThreadSnapshot(existingThreadId)
        .pipe(Effect.option);
      const existingThread = Option.isSome(existingSnapshot)
        ? existingSnapshot.value.projection.thread
        : null;
      if (existingThread !== null && existingThread.archivedAt === null) {
        if (existingThread.autoSettleDisabledAt == null) {
          const uuid = yield* random.uuidV4();
          yield* threads
            .dispatch({
              type: "thread.auto-settle.set",
              commandId: CommandId.make(`personal-agent:auto-settle:${uuid}`),
              threadId: existingThreadId,
              enabled: false,
            })
            .pipe(Effect.ignore);
        }
        yield* settingsService
          .updateSettings({
            personalAgent: {
              enabled: true,
              displayName,
              subtitle,
              providerInstanceId: resolvedProvider.providerInstanceId,
              projectId: existingThread.projectId,
              threadId: existingThreadId,
            },
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new PersonalAgentError({
                  operation: "save_settings",
                  detail: "Failed to save personal agent configuration.",
                  cause,
                }),
            ),
          );
        return {
          threadId: existingThreadId,
          projectId: existingThread.projectId,
          providerInstanceId: resolvedProvider.providerInstanceId,
          displayName,
          created: false,
          configuredHermesProvider: resolvedProvider.configuredHermesProvider,
        };
      }
    }

    const threadId = yield* createPersonalThread({
      settings: resolvedProvider.settings,
      projectId,
      providerInstanceId: resolvedProvider.providerInstanceId,
      displayName,
    });

    yield* settingsService
      .updateSettings({
        personalAgent: {
          enabled: true,
          displayName,
          subtitle,
          providerInstanceId: resolvedProvider.providerInstanceId,
          projectId,
          threadId,
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentError({
              operation: "save_settings",
              detail: "Failed to save personal agent configuration.",
              cause,
            }),
        ),
      );

    return {
      threadId,
      projectId,
      providerInstanceId: resolvedProvider.providerInstanceId,
      displayName,
      created: true,
      configuredHermesProvider: resolvedProvider.configuredHermesProvider,
    };
  });

  const rollover: PersonalAgentService["Service"]["rollover"] = Effect.fn(
    "PersonalAgentService.rollover",
  )(function* (input) {
    const settings = yield* readSettings;
    const previousThreadId = settings.personalAgent.threadId;
    const displayName = settings.personalAgent.displayName.trim() || DEFAULT_PERSONAL_AGENT_NAME;
    const resolvedProvider = yield* resolveProvider(settings, undefined, true);
    const projectId = yield* resolveProject(resolvedProvider.settings, undefined, displayName);

    const newThreadId = yield* createPersonalThread({
      settings: resolvedProvider.settings,
      projectId,
      providerInstanceId: resolvedProvider.providerInstanceId,
      displayName,
    });

    yield* settingsService
      .updateSettings({
        personalAgent: {
          enabled: true,
          displayName,
          providerInstanceId: resolvedProvider.providerInstanceId,
          projectId,
          threadId: newThreadId,
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentError({
              operation: "save_settings",
              detail: "Failed to update personal agent thread binding.",
              cause,
            }),
        ),
      );

    if (previousThreadId !== null && input.archivePrevious !== false) {
      const uuid = yield* random.uuidV4();
      yield* threads
        .dispatch({
          type: "thread.archive",
          commandId: CommandId.make(`personal-agent:thread:archive:${uuid}`),
          threadId: previousThreadId,
        })
        .pipe(Effect.ignore);
    }

    return {
      threadId: newThreadId,
      previousThreadId,
      projectId,
      providerInstanceId: resolvedProvider.providerInstanceId,
    };
  });

  const bootstrapLocalHermes: PersonalAgentService["Service"]["bootstrapLocalHermes"] = Effect.gen(
    function* () {
      const settings = yield* settingsService.getSettings;
      if (
        settings.providerInstances[HERMES_ACP_INSTANCE_ID] !== undefined ||
        Object.values(settings.providerInstances).some((instance) =>
          isHermesProviderInstance(instance),
        )
      ) {
        return false;
      }
      const hermesBin = yield* findHermesExecutable();
      if (Option.isNone(hermesBin)) {
        return false;
      }
      yield* settingsService.updateSettings({
        providerInstances: {
          ...settings.providerInstances,
          [HERMES_ACP_INSTANCE_ID]: {
            driver: ACP_REGISTRY_DRIVER,
            displayName: DEFAULT_PERSONAL_AGENT_NAME,
            enabled: true,
            config: {
              source: "local",
              enabled: true,
              agentId: "",
              commandPath: hermesBin.value,
              commandArgs: ["acp"],
              authMethodId: "",
              distribution: "auto",
              customModels: [],
            },
          },
        },
      });
      yield* Effect.logInfo("Auto-registered local Hermes ACP provider", {
        instanceId: HERMES_ACP_INSTANCE_ID,
        commandPath: hermesBin.value,
      });
      return true;
    },
  ).pipe(
    Effect.catch((cause) =>
      Effect.logDebug("Skipped local Hermes ACP provider bootstrap", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );

  return PersonalAgentService.of({ bootstrapLocalHermes, ensure, rollover });
});

export const layer = Layer.effect(PersonalAgentService, make);

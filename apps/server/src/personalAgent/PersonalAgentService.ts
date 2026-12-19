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
  type PersonalAgentSelectThreadInput,
  type PersonalAgentSelectThreadResult,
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
import { expandPersonalPath } from "./personalPathPolicy.ts";

const HERMES_ACP_INSTANCE_ID = ProviderInstanceId.make("acp-hermes");
const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");
const DEFAULT_PERSONAL_AGENT_NAME = "Hermes";
const PROFILE_SLUG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,52}$/;

function normalizeProfileId(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0 || trimmed === "default" || trimmed === "main") {
    return "main";
  }
  return trimmed;
}

function hermesInstanceIdForProfile(profileId: string): ProviderInstanceId {
  return profileId === "main"
    ? HERMES_ACP_INSTANCE_ID
    : ProviderInstanceId.make(`acp-hermes-${profileId}`);
}

export class PersonalAgentService extends Context.Service<
  PersonalAgentService,
  {
    readonly bootstrapLocalHermes: Effect.Effect<boolean, never>;
    readonly ensure: (
      input: PersonalAgentEnsureInput,
    ) => Effect.Effect<PersonalAgentEnsureResult, PersonalAgentError>;
    readonly ensureWorkspaceAndProvider: (input?: {
      readonly profileId?: string;
      readonly autoConfigureHermes?: boolean;
    }) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly providerInstanceId: ProviderInstanceId;
        readonly displayName: string;
      },
      PersonalAgentError
    >;
    readonly createPersonalThread: (input: {
      readonly profileId?: string;
      readonly displayName?: string;
      readonly workspacePath?: string;
      readonly providerInstanceId?: ProviderInstanceId;
      readonly autoConfigureHermes?: boolean;
    }) => Effect.Effect<PersonalAgentEnsureResult, PersonalAgentError>;
    readonly rollover: (
      input: PersonalAgentRolloverInput,
    ) => Effect.Effect<PersonalAgentRolloverResult, PersonalAgentError>;
    readonly selectThread: (
      input: PersonalAgentSelectThreadInput,
    ) => Effect.Effect<PersonalAgentSelectThreadResult, PersonalAgentError>;
  }
>()("t3/personalAgent/PersonalAgentService") {}

function defaultModelForInstance(
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
): ModelSelection {
  const configured = settings.providerInstances[instanceId];
  const driver = configured?.driver;
  if (driver === ACP_REGISTRY_DRIVER) {
    return { instanceId, model: "default" };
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
    return { instanceId, model: DEFAULT_MODEL_BY_PROVIDER[claudeDriver] ?? "default" };
  }
  if (instanceId === ProviderInstanceId.make("codex")) {
    return { instanceId, model: DEFAULT_MODEL_BY_PROVIDER[codexDriver] ?? "default" };
  }
  return { instanceId, model: "default" };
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

  const resolveProfileId = Effect.fn("PersonalAgentService.resolveProfileId")(function* (
    raw: string | undefined,
  ) {
    const profileId = normalizeProfileId(raw);
    if (profileId !== "main" && !PROFILE_SLUG_PATTERN.test(profileId)) {
      return yield* new PersonalAgentError({
        operation: "resolve_provider",
        detail: `Invalid Hermes profile id '${profileId}'.`,
      });
    }
    return profileId;
  });

  const resolveHermesProfileHome = (profileId: string): string => {
    const rawHermesHome = env.HERMES_HOME?.trim();
    const hermesRoot = rawHermesHome
      ? path.resolve(expandPersonalPath(rawHermesHome, homeDir))
      : path.join(homeDir, ".hermes");
    return profileId === "main" ? hermesRoot : path.join(hermesRoot, "profiles", profileId);
  };

  const resolveProvider = Effect.fn("PersonalAgentService.resolveProvider")(function* (
    settings: ServerSettings,
    requestedInstanceId: ProviderInstanceId | undefined,
    autoConfigureHermes: boolean,
    profileId = "main",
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

    if (profileId !== "main") {
      const profileInstanceId = hermesInstanceIdForProfile(profileId);
      if (isEnabled(profileInstanceId)) {
        return {
          providerInstanceId: profileInstanceId,
          configuredHermesProvider: false,
          settings,
        };
      }
      if (autoConfigureHermes) {
        const hermesBin = yield* findHermesExecutable();
        if (Option.isSome(hermesBin)) {
          const profileHome = resolveHermesProfileHome(profileId);
          const nextSettings = yield* settingsService
            .updateSettings({
              providerInstances: {
                ...settings.providerInstances,
                [profileInstanceId]: {
                  driver: ACP_REGISTRY_DRIVER,
                  displayName: `${DEFAULT_PERSONAL_AGENT_NAME} (${profileId})`,
                  enabled: true,
                  environment: [
                    {
                      name: "HERMES_HOME",
                      value: profileHome,
                      sensitive: false,
                    },
                  ],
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
                    detail: `Failed to register Hermes ACP provider instance for profile '${profileId}'.`,
                    cause,
                  }),
              ),
            );
          return {
            providerInstanceId: profileInstanceId,
            configuredHermesProvider: true,
            settings: nextSettings,
          };
        }
      }
      return yield* new PersonalAgentError({
        operation: "resolve_provider",
        detail: `Hermes executable was not found to configure profile '${profileId}'.`,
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
    const defaultWorkspacePath = path.join(homeDir, "work");
    const rawCandidate =
      requestedWorkspacePath?.trim() || settings.personalAgent.workspacePath.trim();
    const resolvedPath =
      rawCandidate.length > 0
        ? path.resolve(expandPersonalPath(rawCandidate, homeDir))
        : defaultWorkspacePath;

    const savedProjectId = settings.personalAgent.projectId;
    if (savedProjectId !== null) {
      const existing = yield* projects
        .getById(savedProjectId)
        .pipe(Effect.orElseSucceed(Option.none));
      if (Option.isSome(existing) && path.resolve(existing.value.workspaceRoot) === resolvedPath) {
        return existing.value.id;
      }
    }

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
          titleRenamed: false,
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

  const repairThreadModelIfNeeded = Effect.fn("PersonalAgentService.repairThreadModelIfNeeded")(
    function* (settings: ServerSettings, threadId: ThreadId, currentSelection: ModelSelection) {
      const configured = settings.providerInstances[currentSelection.instanceId];
      const isAcpRegistry =
        configured?.driver === ACP_REGISTRY_DRIVER ||
        currentSelection.instanceId === HERMES_ACP_INSTANCE_ID;
      if (!isAcpRegistry || currentSelection.model !== "Default") {
        return;
      }
      const uuid = yield* random.uuidV4();
      yield* threads
        .dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`personal-agent:model-repair:${uuid}`),
          threadId,
          modelSelection: {
            ...currentSelection,
            model: "default",
          },
        })
        .pipe(Effect.ignore);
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

  const ensureWorkspaceAndProvider: PersonalAgentService["Service"]["ensureWorkspaceAndProvider"] =
    Effect.fn("PersonalAgentService.ensureWorkspaceAndProvider")(function* (input) {
      const initialSettings = yield* readSettings;
      const profileId = yield* resolveProfileId(input?.profileId);
      const isSecondaryProfile = profileId !== "main";
      const displayName = isSecondaryProfile
        ? `${DEFAULT_PERSONAL_AGENT_NAME} (${profileId})`
        : initialSettings.personalAgent.displayName.trim() || DEFAULT_PERSONAL_AGENT_NAME;
      const resolvedProvider = yield* resolveProvider(
        initialSettings,
        undefined,
        input?.autoConfigureHermes ?? true,
        profileId,
      );
      const projectId = yield* resolveProject(resolvedProvider.settings, undefined, displayName);
      if (resolvedProvider.settings.personalAgent.projectId === null) {
        yield* settingsService
          .updateSettings({
            personalAgent: {
              projectId,
              ...(isSecondaryProfile
                ? {}
                : { providerInstanceId: resolvedProvider.providerInstanceId }),
            },
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new PersonalAgentError({
                  operation: "save_settings",
                  detail: "Failed to persist personal agent workspace project.",
                  cause,
                }),
            ),
          );
      }
      return {
        projectId,
        providerInstanceId: resolvedProvider.providerInstanceId,
        displayName,
      };
    });

  const ensure: PersonalAgentService["Service"]["ensure"] = Effect.fn(
    "PersonalAgentService.ensure",
  )(function* (input) {
    const initialSettings = yield* readSettings;
    const profileId = yield* resolveProfileId(input.profileId);
    const isSecondaryProfile = profileId !== "main";
    const createFresh = input.createNew === true || isSecondaryProfile;
    const displayName =
      input.displayName?.trim() ||
      (isSecondaryProfile
        ? `${DEFAULT_PERSONAL_AGENT_NAME} (${profileId})`
        : initialSettings.personalAgent.displayName.trim() || DEFAULT_PERSONAL_AGENT_NAME);
    const subtitle = input.subtitle ?? initialSettings.personalAgent.subtitle;
    const resolvedProvider = yield* resolveProvider(
      initialSettings,
      input.providerInstanceId,
      input.autoConfigureHermes ?? true,
      profileId,
    );
    const projectId = yield* resolveProject(
      resolvedProvider.settings,
      input.workspacePath,
      displayName,
    );

    const existingThreadId = resolvedProvider.settings.personalAgent.threadId;
    if (!createFresh && existingThreadId !== null) {
      const existingSnapshot = yield* threads
        .getThreadSnapshot(existingThreadId)
        .pipe(Effect.option);
      const existingThread = Option.isSome(existingSnapshot)
        ? existingSnapshot.value.projection.thread
        : null;
      const existingThreadProjectExists =
        existingThread !== null
          ? Option.isSome(
              yield* projects
                .getById(existingThread.projectId)
                .pipe(Effect.orElseSucceed(Option.none)),
            )
          : false;
      if (
        existingThread !== null &&
        existingThread.archivedAt === null &&
        existingThread.deletedAt === null &&
        existingThreadProjectExists
      ) {
        yield* repairThreadModelIfNeeded(
          resolvedProvider.settings,
          existingThreadId,
          existingThread.modelSelection,
        );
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

    const shouldPersistPrimaryBinding =
      !isSecondaryProfile && (input.createNew !== true || existingThreadId === null);
    if (shouldPersistPrimaryBinding) {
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
    }

    return {
      threadId,
      projectId,
      providerInstanceId: resolvedProvider.providerInstanceId,
      displayName,
      created: true,
      configuredHermesProvider: resolvedProvider.configuredHermesProvider,
    };
  });

  const createProfiledPersonalThread: PersonalAgentService["Service"]["createPersonalThread"] =
    Effect.fn("PersonalAgentService.createProfiledPersonalThread")(function* (input) {
      return yield* ensure({
        ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
        ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        ...(input.workspacePath !== undefined ? { workspacePath: input.workspacePath } : {}),
        ...(input.providerInstanceId !== undefined
          ? { providerInstanceId: input.providerInstanceId }
          : {}),
        ...(input.autoConfigureHermes !== undefined
          ? { autoConfigureHermes: input.autoConfigureHermes }
          : {}),
        createNew: true,
      });
    });

  const rollover: PersonalAgentService["Service"]["rollover"] = Effect.fn(
    "PersonalAgentService.rollover",
  )(function* (input) {
    const settings = yield* readSettings;
    const previousThreadId = settings.personalAgent.threadId;
    const displayName = settings.personalAgent.displayName.trim() || DEFAULT_PERSONAL_AGENT_NAME;
    const resolvedProvider = yield* resolveProvider(settings, undefined, true);
    const projectId = yield* resolveProject(resolvedProvider.settings, undefined, displayName);

    if (previousThreadId !== null && input.archivePrevious !== true) {
      const existingSnapshot = yield* threads
        .getThreadSnapshot(previousThreadId)
        .pipe(Effect.option);
      if (
        Option.isSome(existingSnapshot) &&
        existingSnapshot.value.projection.thread.archivedAt === null &&
        existingSnapshot.value.projection.thread.deletedAt === null &&
        existingSnapshot.value.projection.thread.projectId === projectId &&
        existingSnapshot.value.projection.runs.length === 0
      ) {
        yield* repairThreadModelIfNeeded(
          resolvedProvider.settings,
          previousThreadId,
          existingSnapshot.value.projection.thread.modelSelection,
        );
        return {
          threadId: previousThreadId,
          previousThreadId,
          projectId: existingSnapshot.value.projection.thread.projectId,
          providerInstanceId: resolvedProvider.providerInstanceId,
        };
      }
    }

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

    if (previousThreadId !== null && input.archivePrevious === true) {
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

  const selectThread: PersonalAgentService["Service"]["selectThread"] = Effect.fn(
    "PersonalAgentService.selectThread",
  )(function* (input) {
    const settings = yield* readSettings;
    const snapshot = yield* threads.getThreadSnapshot(input.threadId).pipe(Effect.option);
    if (Option.isNone(snapshot) || snapshot.value.projection.thread.deletedAt !== null) {
      return yield* new PersonalAgentError({
        operation: "select_thread",
        detail: `Personal agent thread '${input.threadId}' was not found.`,
      });
    }
    const thread = snapshot.value.projection.thread;
    if (thread.archivedAt !== null) {
      const uuid = yield* random.uuidV4();
      yield* threads
        .dispatch({
          type: "thread.unarchive",
          commandId: CommandId.make(`personal-agent:thread:unarchive:${uuid}`),
          threadId: input.threadId,
        })
        .pipe(Effect.ignore);
    }
    if (thread.autoSettleDisabledAt == null) {
      const uuid = yield* random.uuidV4();
      yield* threads
        .dispatch({
          type: "thread.auto-settle.set",
          commandId: CommandId.make(`personal-agent:auto-settle:${uuid}`),
          threadId: input.threadId,
          enabled: false,
        })
        .pipe(Effect.ignore);
    }
    yield* repairThreadModelIfNeeded(settings, input.threadId, thread.modelSelection);

    const resolvedProvider = yield* resolveProvider(
      settings,
      settings.personalAgent.providerInstanceId ?? undefined,
      true,
    );
    yield* settingsService
      .updateSettings({
        personalAgent: {
          enabled: true,
          providerInstanceId: resolvedProvider.providerInstanceId,
          projectId: thread.projectId,
          threadId: input.threadId,
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonalAgentError({
              operation: "save_settings",
              detail: "Failed to switch active personal agent thread.",
              cause,
            }),
        ),
      );

    return {
      threadId: input.threadId,
      projectId: thread.projectId,
      providerInstanceId: resolvedProvider.providerInstanceId,
    };
  });

  const bootstrapLocalHermes: PersonalAgentService["Service"]["bootstrapLocalHermes"] = Effect.gen(
    function* () {
      const settings = yield* settingsService.getSettings;
      if (settings.personalAgent.threadId !== null) {
        const snapshot = yield* threads
          .getThreadSnapshot(settings.personalAgent.threadId)
          .pipe(Effect.option);
        if (Option.isSome(snapshot)) {
          yield* repairThreadModelIfNeeded(
            settings,
            settings.personalAgent.threadId,
            snapshot.value.projection.thread.modelSelection,
          );
        }
      }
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

  return PersonalAgentService.of({
    bootstrapLocalHermes,
    ensure,
    ensureWorkspaceAndProvider,
    createPersonalThread: createProfiledPersonalThread,
    rollover,
    selectThread,
  });
});

export const layer = Layer.effect(PersonalAgentService, make);

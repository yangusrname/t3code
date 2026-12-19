import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ProjectId, ThreadId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "./providerInstance.ts";

const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");

export function isHermesProviderInstance(instance: ProviderInstanceConfig | undefined): boolean {
  if (!instance || instance.driver !== ACP_REGISTRY_DRIVER_KIND) return false;
  const displayName = (instance.displayName ?? "").toLowerCase();
  if (displayName.includes("hermes")) return true;
  const config = instance.config;
  if (config !== null && typeof config === "object" && !Array.isArray(config)) {
    const record = config as { readonly commandPath?: unknown; readonly agentId?: unknown };
    const commandPath =
      typeof record.commandPath === "string" ? record.commandPath.toLowerCase() : "";
    const agentId = typeof record.agentId === "string" ? record.agentId.toLowerCase() : "";
    if (commandPath.includes("hermes") || agentId.includes("hermes")) return true;
  }
  return false;
}

export function hasEnabledHermesProvider(
  providerInstances: Readonly<Record<string, ProviderInstanceConfig>>,
): boolean {
  for (const instance of Object.values(providerInstances)) {
    if (!isHermesProviderInstance(instance)) continue;
    const configEnabled =
      instance.config !== null &&
      typeof instance.config === "object" &&
      !Array.isArray(instance.config) &&
      typeof (instance.config as { readonly enabled?: unknown }).enabled === "boolean"
        ? (instance.config as { readonly enabled: boolean }).enabled
        : undefined;
    if (instance.enabled !== false && configEnabled !== false) {
      return true;
    }
  }
  return false;
}

export const DEFAULT_PERSONAL_AGENT_WORKSPACE_PATH = "~/work";

export const DEFAULT_PERSONAL_AGENT_ALLOWED_FILE_ROOTS = ["~", "/tmp", "/data"] as const;

export const PersonalAgentCronBackend = Schema.Literals(["hermes", "t3"]);
export type PersonalAgentCronBackend = typeof PersonalAgentCronBackend.Type;

export const PersonalQuickPrompt = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
});
export type PersonalQuickPrompt = typeof PersonalQuickPrompt.Type;

export const PersonalAgentSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  displayName: TrimmedString.check(Schema.isMaxLength(64)).pipe(
    Schema.withDecodingDefault(Effect.succeed("Hermes")),
  ),
  subtitle: TrimmedString.check(Schema.isMaxLength(120)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  providerInstanceId: Schema.NullOr(ProviderInstanceId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  projectId: Schema.NullOr(ProjectId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  threadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  workspacePath: TrimmedString.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PERSONAL_AGENT_WORKSPACE_PATH)),
  ),
  keepAlive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  allowedFileRoots: Schema.Array(TrimmedString).pipe(
    Schema.withDecodingDefault(Effect.succeed([...DEFAULT_PERSONAL_AGENT_ALLOWED_FILE_ROOTS])),
  ),
  quietPushWhileActive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  defaultCronBackend: PersonalAgentCronBackend.pipe(
    Schema.withDecodingDefault(Effect.succeed("hermes")),
  ),
  quickPrompts: Schema.Array(PersonalQuickPrompt).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type PersonalAgentSettings = typeof PersonalAgentSettings.Type;

export const PersonalAgentSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  displayName: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(64))),
  subtitle: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(120))),
  providerInstanceId: Schema.optionalKey(Schema.NullOr(ProviderInstanceId)),
  projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  threadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  workspacePath: Schema.optionalKey(TrimmedString),
  keepAlive: Schema.optionalKey(Schema.Boolean),
  allowedFileRoots: Schema.optionalKey(Schema.Array(TrimmedString)),
  quietPushWhileActive: Schema.optionalKey(Schema.Boolean),
  defaultCronBackend: Schema.optionalKey(PersonalAgentCronBackend),
  quickPrompts: Schema.optionalKey(Schema.Array(PersonalQuickPrompt)),
});
export type PersonalAgentSettingsPatch = typeof PersonalAgentSettingsPatch.Type;

export const PersonalAgentEnsureInput = Schema.Struct({
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  createNew: Schema.optionalKey(Schema.Boolean),
  displayName: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(64))),
  subtitle: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(120))),
  workspacePath: Schema.optionalKey(TrimmedString),
  autoConfigureHermes: Schema.optionalKey(Schema.Boolean),
});
export type PersonalAgentEnsureInput = typeof PersonalAgentEnsureInput.Type;

export const PersonalAgentEnsureResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  displayName: TrimmedString,
  created: Schema.Boolean,
  configuredHermesProvider: Schema.Boolean,
});
export type PersonalAgentEnsureResult = typeof PersonalAgentEnsureResult.Type;

export const PersonalAgentEnsureWorkspaceInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  autoConfigureHermes: Schema.optionalKey(Schema.Boolean),
});
export type PersonalAgentEnsureWorkspaceInput = typeof PersonalAgentEnsureWorkspaceInput.Type;

export const PersonalAgentEnsureWorkspaceResult = Schema.Struct({
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  displayName: TrimmedString,
});
export type PersonalAgentEnsureWorkspaceResult = typeof PersonalAgentEnsureWorkspaceResult.Type;

export const PersonalAgentRolloverInput = Schema.Struct({
  archivePrevious: Schema.optionalKey(Schema.Boolean),
});
export type PersonalAgentRolloverInput = typeof PersonalAgentRolloverInput.Type;

export const PersonalAgentRolloverResult = Schema.Struct({
  threadId: ThreadId,
  previousThreadId: Schema.NullOr(ThreadId),
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
});
export type PersonalAgentRolloverResult = typeof PersonalAgentRolloverResult.Type;

export const PersonalAgentSelectThreadInput = Schema.Struct({
  threadId: ThreadId,
});
export type PersonalAgentSelectThreadInput = typeof PersonalAgentSelectThreadInput.Type;

export const PersonalAgentSelectThreadResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
});
export type PersonalAgentSelectThreadResult = typeof PersonalAgentSelectThreadResult.Type;

export class PersonalAgentError extends Schema.TaggedError<PersonalAgentError>()(
  "PersonalAgentError",
  {
    operation: Schema.Literals([
      "resolve_provider",
      "resolve_project",
      "create_thread",
      "select_thread",
      "archive_thread",
      "save_settings",
    ]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

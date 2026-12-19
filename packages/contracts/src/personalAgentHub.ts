import * as Schema from "effect/Schema";
import { NonNegativeInt, ThreadId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { PersonalAgentSettings, PersonalAgentSettingsPatch } from "./personalAgent.ts";

export const PersonalAgentAdapterKind = Schema.Literals(["hermes", "builtin"]);
export type PersonalAgentAdapterKind = typeof PersonalAgentAdapterKind.Type;

export const PersonalAgentCapabilities = Schema.Struct({
  adapterKind: PersonalAgentAdapterKind,
  hermesHome: Schema.NullOr(TrimmedString),
  supportsSoul: Schema.Boolean,
  supportsMemory: Schema.Boolean,
  supportsSkills: Schema.Boolean,
  supportsSkillLock: Schema.Boolean,
  supportsSkillHub: Schema.Boolean,
  supportsHermesCron: Schema.Boolean,
  supportsHostTasks: Schema.Boolean,
});
export type PersonalAgentCapabilities = typeof PersonalAgentCapabilities.Type;

export const PersonalAgentHubOverview = Schema.Struct({
  settings: PersonalAgentSettings,
  capabilities: PersonalAgentCapabilities,
  activeThreadId: Schema.NullOr(ThreadId),
  activeThreadTitle: Schema.NullOr(Schema.String),
  pendingApprovalsCount: NonNegativeInt,
  runningSubagentsCount: NonNegativeInt,
  onlinePhoneDevicesCount: NonNegativeInt,
  directPushConfigured: Schema.Boolean,
});
export type PersonalAgentHubOverview = typeof PersonalAgentHubOverview.Type;

export const PersonalAgentUpdateSettingsInput = Schema.Struct({
  patch: PersonalAgentSettingsPatch,
});
export type PersonalAgentUpdateSettingsInput = typeof PersonalAgentUpdateSettingsInput.Type;

export const PersonalAgentSoulPreset = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.String,
  description: Schema.String,
  content: Schema.String,
});
export type PersonalAgentSoulPreset = typeof PersonalAgentSoulPreset.Type;

export const PersonalAgentSoulDocument = Schema.Struct({
  content: Schema.String,
  mtimeMs: Schema.Number,
  etag: Schema.String,
  path: Schema.String,
  hasBackup: Schema.Boolean,
  presets: Schema.Array(PersonalAgentSoulPreset),
});
export type PersonalAgentSoulDocument = typeof PersonalAgentSoulDocument.Type;

export const PersonalAgentProfileInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PersonalAgentProfileInput = typeof PersonalAgentProfileInput.Type;

export const PersonalAgentSaveSoulInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  content: Schema.String,
  expectedEtag: Schema.optionalKey(Schema.String),
});
export type PersonalAgentSaveSoulInput = typeof PersonalAgentSaveSoulInput.Type;

export const PersonalAgentMemoryScope = Schema.Literals(["memory", "user"]);
export type PersonalAgentMemoryScope = typeof PersonalAgentMemoryScope.Type;

export const PersonalAgentMemoryEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  content: Schema.String,
  charCount: NonNegativeInt,
});
export type PersonalAgentMemoryEntry = typeof PersonalAgentMemoryEntry.Type;

export const PersonalAgentMemorySection = Schema.Struct({
  scope: PersonalAgentMemoryScope,
  path: Schema.String,
  raw: Schema.String,
  entries: Schema.Array(PersonalAgentMemoryEntry),
  charCount: NonNegativeInt,
  charLimit: NonNegativeInt,
  mtimeMs: Schema.Number,
  etag: Schema.String,
  hasBackup: Schema.Boolean,
});
export type PersonalAgentMemorySection = typeof PersonalAgentMemorySection.Type;

export const PersonalAgentMemorySnapshot = Schema.Struct({
  memory: PersonalAgentMemorySection,
  user: PersonalAgentMemorySection,
});
export type PersonalAgentMemorySnapshot = typeof PersonalAgentMemorySnapshot.Type;

export const PersonalAgentSaveMemoryInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  scope: PersonalAgentMemoryScope,
  raw: Schema.String,
  expectedEtag: Schema.optionalKey(Schema.String),
});
export type PersonalAgentSaveMemoryInput = typeof PersonalAgentSaveMemoryInput.Type;

export const PersonalAgentUpsertMemoryEntryInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  scope: PersonalAgentMemoryScope,
  index: Schema.optionalKey(NonNegativeInt),
  content: TrimmedNonEmptyString,
  expectedEtag: Schema.optionalKey(Schema.String),
});
export type PersonalAgentUpsertMemoryEntryInput = typeof PersonalAgentUpsertMemoryEntryInput.Type;

export const PersonalAgentDeleteMemoryEntryInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  scope: PersonalAgentMemoryScope,
  index: NonNegativeInt,
  expectedEtag: Schema.optionalKey(Schema.String),
});
export type PersonalAgentDeleteMemoryEntryInput = typeof PersonalAgentDeleteMemoryEntryInput.Type;

export const PersonalAgentDistillCandidate = Schema.Struct({
  scope: PersonalAgentMemoryScope,
  content: TrimmedNonEmptyString,
});
export type PersonalAgentDistillCandidate = typeof PersonalAgentDistillCandidate.Type;

export const PersonalAgentDistillThreadInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  threadId: ThreadId,
  applyEntries: Schema.optionalKey(Schema.Array(PersonalAgentDistillCandidate)),
});
export type PersonalAgentDistillThreadInput = typeof PersonalAgentDistillThreadInput.Type;

export const PersonalAgentDistillThreadResult = Schema.Struct({
  candidates: Schema.Array(PersonalAgentDistillCandidate),
  appliedCount: NonNegativeInt,
  snapshot: PersonalAgentMemorySnapshot,
});
export type PersonalAgentDistillThreadResult = typeof PersonalAgentDistillThreadResult.Type;

export const PersonalFileEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  kind: Schema.Literals(["file", "directory"]),
  sizeBytes: NonNegativeInt,
  mtimeMs: Schema.Number,
  mimeType: Schema.NullOr(Schema.String),
});
export type PersonalFileEntry = typeof PersonalFileEntry.Type;

export const PersonalFileListInput = Schema.Struct({
  directory: Schema.optionalKey(TrimmedString),
  limit: Schema.optionalKey(
    NonNegativeInt.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(500)),
  ),
  offset: Schema.optionalKey(NonNegativeInt),
});
export type PersonalFileListInput = typeof PersonalFileListInput.Type;

export const PersonalFileListResult = Schema.Struct({
  roots: Schema.Array(Schema.String),
  currentDir: Schema.String,
  parentDir: Schema.NullOr(Schema.String),
  entries: Schema.Array(PersonalFileEntry),
  hasMore: Schema.Boolean,
});
export type PersonalFileListResult = typeof PersonalFileListResult.Type;

export const PersonalDeliverableItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  path: Schema.String,
  source: Schema.Literals(["attachment", "tool_write", "message_path"]),
  sizeBytes: NonNegativeInt,
  mimeType: Schema.NullOr(Schema.String),
  mtimeMs: Schema.Number,
  attachmentId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PersonalDeliverableItem = typeof PersonalDeliverableItem.Type;

export const PersonalThreadDeliverablesInput = Schema.Struct({
  threadId: ThreadId,
});
export type PersonalThreadDeliverablesInput = typeof PersonalThreadDeliverablesInput.Type;

export const PersonalThreadDeliverablesResult = Schema.Struct({
  threadId: ThreadId,
  items: Schema.Array(PersonalDeliverableItem),
});
export type PersonalThreadDeliverablesResult = typeof PersonalThreadDeliverablesResult.Type;

export const PersonalSkillSource = Schema.Literals(["hermes", "project", "user"]);
export type PersonalSkillSource = typeof PersonalSkillSource.Type;

export const PersonalSkillSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  category: Schema.String,
  description: Schema.String,
  source: PersonalSkillSource,
  path: Schema.String,
  enabled: Schema.Boolean,
  locked: Schema.Boolean,
  usageCount: NonNegativeInt,
});
export type PersonalSkillSummary = typeof PersonalSkillSummary.Type;

export const PersonalSkillDetail = Schema.Struct({
  ...PersonalSkillSummary.fields,
  content: Schema.String,
  etag: Schema.String,
  mtimeMs: Schema.Number,
});
export type PersonalSkillDetail = typeof PersonalSkillDetail.Type;

export const PersonalSkillsListResult = Schema.Struct({
  skills: Schema.Array(PersonalSkillSummary),
});
export type PersonalSkillsListResult = typeof PersonalSkillsListResult.Type;

export const PersonalSkillGetInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  id: TrimmedNonEmptyString,
});
export type PersonalSkillGetInput = typeof PersonalSkillGetInput.Type;

export const PersonalSkillToggleInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  id: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
});
export type PersonalSkillToggleInput = typeof PersonalSkillToggleInput.Type;

export const PersonalSkillSaveInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  id: TrimmedNonEmptyString,
  content: Schema.String,
  expectedEtag: Schema.optionalKey(Schema.String),
});
export type PersonalSkillSaveInput = typeof PersonalSkillSaveInput.Type;

export const PersonalSkillLockInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  id: TrimmedNonEmptyString,
  locked: Schema.Boolean,
});
export type PersonalSkillLockInput = typeof PersonalSkillLockInput.Type;

export const PersonalAutomationSource = Schema.Literals(["hermes", "t3"]);
export type PersonalAutomationSource = typeof PersonalAutomationSource.Type;

export const PersonalAutomationItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  source: PersonalAutomationSource,
  name: Schema.String,
  schedule: Schema.String,
  prompt: Schema.String,
  enabled: Schema.Boolean,
  nextRunAt: Schema.NullOr(Schema.String),
  lastRunAt: Schema.NullOr(Schema.String),
  lastStatus: Schema.NullOr(Schema.String),
});
export type PersonalAutomationItem = typeof PersonalAutomationItem.Type;

export const PersonalAutomationsListResult = Schema.Struct({
  items: Schema.Array(PersonalAutomationItem),
  defaultBackend: PersonalAutomationSource,
});
export type PersonalAutomationsListResult = typeof PersonalAutomationsListResult.Type;

export const PersonalHermesCronUpsertInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  id: Schema.optionalKey(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  schedule: TrimmedNonEmptyString,
  prompt: TrimmedNonEmptyString,
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type PersonalHermesCronUpsertInput = typeof PersonalHermesCronUpsertInput.Type;

export const PersonalHermesCronToggleInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  id: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
});
export type PersonalHermesCronToggleInput = typeof PersonalHermesCronToggleInput.Type;

export const PersonalHermesCronIdInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  id: TrimmedNonEmptyString,
});
export type PersonalHermesCronIdInput = typeof PersonalHermesCronIdInput.Type;

export const PersonalHermesCronRunResult = Schema.Struct({
  id: TrimmedNonEmptyString,
  dispatched: Schema.Boolean,
  detail: Schema.String,
});
export type PersonalHermesCronRunResult = typeof PersonalHermesCronRunResult.Type;

export const PersonalBriefingItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  title: Schema.String,
  summary: Schema.String,
  createdAt: Schema.String,
  source: PersonalAutomationSource,
  deliverableCount: NonNegativeInt,
});
export type PersonalBriefingItem = typeof PersonalBriefingItem.Type;

export const PersonalBriefingsListResult = Schema.Struct({
  items: Schema.Array(PersonalBriefingItem),
});
export type PersonalBriefingsListResult = typeof PersonalBriefingsListResult.Type;

export const PersonalTmuxSession = Schema.Struct({
  name: Schema.String,
  windows: NonNegativeInt,
  attached: Schema.Boolean,
  createdAt: Schema.NullOr(Schema.String),
});
export type PersonalTmuxSession = typeof PersonalTmuxSession.Type;

export const PersonalOrcaSession = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.String,
  status: Schema.String,
  updatedAt: Schema.NullOr(Schema.String),
});
export type PersonalOrcaSession = typeof PersonalOrcaSession.Type;

export const PersonalSubagentThreadSummary = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  provider: Schema.NullOr(Schema.String),
  status: Schema.String,
  needsAttention: Schema.Boolean,
  updatedAt: Schema.String,
});
export type PersonalSubagentThreadSummary = typeof PersonalSubagentThreadSummary.Type;

export const PersonalHostTasksSnapshot = Schema.Struct({
  tmuxSessions: Schema.Array(PersonalTmuxSession),
  orcaSessions: Schema.Array(PersonalOrcaSession),
  subagentThreads: Schema.Array(PersonalSubagentThreadSummary),
  capturedAt: Schema.String,
});
export type PersonalHostTasksSnapshot = typeof PersonalHostTasksSnapshot.Type;

export const PersonalInboxItem = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  jobId: Schema.String,
  jobName: Schema.String,
  deliveredAt: Schema.Number,
  preview: Schema.String,
  unread: Schema.Boolean,
  running: Schema.Boolean,
});
export type PersonalInboxItem = typeof PersonalInboxItem.Type;

export const PersonalInboxListInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  limit: Schema.optionalKey(
    NonNegativeInt.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(200)),
  ),
});
export type PersonalInboxListInput = typeof PersonalInboxListInput.Type;

export const PersonalInboxListResult = Schema.Struct({
  items: Schema.Array(PersonalInboxItem),
  unreadCount: NonNegativeInt,
});
export type PersonalInboxListResult = typeof PersonalInboxListResult.Type;

export const PersonalInboxMarkReadInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  sessionId: TrimmedNonEmptyString,
  read: Schema.optionalKey(Schema.Boolean),
});
export type PersonalInboxMarkReadInput = typeof PersonalInboxMarkReadInput.Type;

export const PersonalInboxMarkReadResult = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  unread: Schema.Boolean,
});
export type PersonalInboxMarkReadResult = typeof PersonalInboxMarkReadResult.Type;

export const PersonalInboxContinueInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  sessionId: TrimmedNonEmptyString,
  replyText: TrimmedNonEmptyString,
});
export type PersonalInboxContinueInput = typeof PersonalInboxContinueInput.Type;

export const PersonalInboxContinueResult = Schema.Struct({
  threadId: ThreadId,
});
export type PersonalInboxContinueResult = typeof PersonalInboxContinueResult.Type;

export const PersonalSkillHubSearchInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  limit: Schema.optionalKey(NonNegativeInt),
});
export type PersonalSkillHubSearchInput = typeof PersonalSkillHubSearchInput.Type;

export const PersonalSkillHubItem = Schema.Struct({
  identifier: TrimmedNonEmptyString,
  name: Schema.String,
  description: Schema.String,
  source: Schema.String,
  category: Schema.NullOr(Schema.String),
});
export type PersonalSkillHubItem = typeof PersonalSkillHubItem.Type;

export const PersonalSkillHubSearchResult = Schema.Struct({
  items: Schema.Array(PersonalSkillHubItem),
});
export type PersonalSkillHubSearchResult = typeof PersonalSkillHubSearchResult.Type;

export const PersonalSkillHubScanInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  identifier: TrimmedNonEmptyString,
});
export type PersonalSkillHubScanInput = typeof PersonalSkillHubScanInput.Type;

export const PersonalSkillScanRiskLevel = Schema.Literals(["low", "medium", "high"]);
export type PersonalSkillScanRiskLevel = typeof PersonalSkillScanRiskLevel.Type;

export const PersonalSkillScanFinding = Schema.Struct({
  severity: PersonalSkillScanRiskLevel,
  rule: Schema.String,
  detail: Schema.String,
});
export type PersonalSkillScanFinding = typeof PersonalSkillScanFinding.Type;

export const PersonalSkillHubScanResult = Schema.Struct({
  identifier: TrimmedNonEmptyString,
  riskLevel: PersonalSkillScanRiskLevel,
  preview: Schema.String,
  findings: Schema.Array(PersonalSkillScanFinding),
});
export type PersonalSkillHubScanResult = typeof PersonalSkillHubScanResult.Type;

export const PersonalSkillHubInstallInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  identifier: TrimmedNonEmptyString,
  category: Schema.optionalKey(TrimmedString),
  force: Schema.optionalKey(Schema.Boolean),
});
export type PersonalSkillHubInstallInput = typeof PersonalSkillHubInstallInput.Type;

export const PersonalSkillHubUninstallInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
});
export type PersonalSkillHubUninstallInput = typeof PersonalSkillHubUninstallInput.Type;

export const PersonalSkillHubActionResult = Schema.Struct({
  ok: Schema.Boolean,
  detail: Schema.String,
});
export type PersonalSkillHubActionResult = typeof PersonalSkillHubActionResult.Type;

export class PersonalAgentHubError extends Schema.TaggedError<PersonalAgentHubError>()(
  "PersonalAgentHubError",
  {
    code: Schema.Literals([
      "forbidden_path",
      "not_found",
      "conflict",
      "invalid_input",
      "io",
      "unsupported",
    ]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

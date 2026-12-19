import * as Schema from "effect/Schema";
import {
  NonNegativeInt,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { HermesApproveRoomInput } from "./hermesGateway.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderApprovalDecision, ProviderUserInputAnswers } from "./providerPolicy.ts";
import { SecretRequestAnswerInput } from "./secretRequest.ts";

export const ControlTowerNeedsYouKind = Schema.Literals([
  "hermes_approval",
  "hermes_clarify",
  "hermes_room_approval",
  "t3_runtime_request",
  "t3_secret_request",
]);
export type ControlTowerNeedsYouKind = typeof ControlTowerNeedsYouKind.Type;

export const ControlTowerNeedsYouItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ControlTowerNeedsYouKind,
  urgent: Schema.Boolean,
  title: Schema.String,
  summary: Schema.String,
  profileId: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  roomId: Schema.NullOr(Schema.String),
  promptId: Schema.NullOr(Schema.String),
  executionGeneration: Schema.NullOr(Schema.Number),
  choices: Schema.Array(Schema.String),
  allowPermanent: Schema.Boolean,
  multiSelect: Schema.optionalKey(Schema.Boolean),
  command: Schema.optionalKey(Schema.String),
  memberId: Schema.optionalKey(Schema.String),
  taskId: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
});
export type ControlTowerNeedsYouItem = typeof ControlTowerNeedsYouItem.Type;

export const ControlTowerSubagentSource = Schema.Literals([
  "t3_thread",
  "hermes_subagent",
  "hermes_process",
]);
export type ControlTowerSubagentSource = typeof ControlTowerSubagentSource.Type;

export const ControlTowerSubagentNode = Schema.Struct({
  id: TrimmedNonEmptyString,
  source: ControlTowerSubagentSource,
  parentId: Schema.NullOr(Schema.String),
  profileId: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(Schema.String),
  subagentId: Schema.NullOr(Schema.String),
  processId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  childSessionId: Schema.NullOr(Schema.String),
  title: Schema.String,
  status: Schema.String,
  model: Schema.NullOr(Schema.String),
  depth: NonNegativeInt,
  toolCount: NonNegativeInt,
  lastTool: Schema.NullOr(Schema.String),
  acceptingSteer: Schema.Boolean,
  needsAttention: Schema.Boolean,
  startedAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type ControlTowerSubagentNode = typeof ControlTowerSubagentNode.Type;

export const ControlTowerAgentSession = Schema.Struct({
  id: TrimmedNonEmptyString,
  source: Schema.Literals(["t3", "hermes"]),
  profileId: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  title: Schema.String,
  status: Schema.String,
  model: Schema.NullOr(Schema.String),
  provider: Schema.NullOr(Schema.String),
  needsAttention: Schema.Boolean,
  runningSubagentsCount: NonNegativeInt,
  runningProcessesCount: NonNegativeInt,
  updatedAt: Schema.String,
  subagents: Schema.Array(ControlTowerSubagentNode),
  processes: Schema.Array(ControlTowerSubagentNode),
});
export type ControlTowerAgentSession = typeof ControlTowerAgentSession.Type;

export const ControlTowerExternalSessionSource = Schema.Literals([
  "claudeAgent",
  "codex",
  "pi",
  "hermes",
]);
export type ControlTowerExternalSessionSource = typeof ControlTowerExternalSessionSource.Type;

export const ControlTowerExternalLivenessBadge = Schema.Struct({
  kind: Schema.Literals(["tmux", "orca"]),
  id: TrimmedNonEmptyString,
  label: Schema.String,
  status: Schema.String,
});
export type ControlTowerExternalLivenessBadge = typeof ControlTowerExternalLivenessBadge.Type;

export const ControlTowerExternalSessionItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  source: ControlTowerExternalSessionSource,
  profileId: Schema.NullOr(Schema.String),
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  sessionId: TrimmedNonEmptyString,
  title: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  gitRoot: Schema.NullOr(Schema.String),
  gitBranch: Schema.NullOr(Schema.String),
  domain: Schema.Literals(["personal", "coding"]),
  running: Schema.Boolean,
  readOnlyWhileRunning: Schema.Boolean,
  livenessBadges: Schema.Array(ControlTowerExternalLivenessBadge),
  updatedAt: Schema.String,
  adoptedThreadId: Schema.NullOr(ThreadId),
});
export type ControlTowerExternalSessionItem = typeof ControlTowerExternalSessionItem.Type;

export const ControlTowerExternalSessionSummary = ControlTowerExternalSessionItem;
export type ControlTowerExternalSessionSummary = ControlTowerExternalSessionItem;

export const ControlTowerAdoptSessionInput = Schema.Struct({
  id: Schema.optionalKey(TrimmedNonEmptyString),
  source: ControlTowerExternalSessionSource,
  sessionId: TrimmedNonEmptyString,
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
  cwd: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.String),
  updatedAt: Schema.optionalKey(Schema.String),
  running: Schema.optionalKey(Schema.Boolean),
  takeover: Schema.optionalKey(Schema.Boolean),
});
export type ControlTowerAdoptSessionInput = typeof ControlTowerAdoptSessionInput.Type;

export const ControlTowerAdoptSessionResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  domain: Schema.Literals(["personal", "coding"]),
  readOnlyWhileRunning: Schema.Boolean,
});
export type ControlTowerAdoptSessionResult = typeof ControlTowerAdoptSessionResult.Type;

export const ControlTowerSnapshotInput = Schema.Struct({
  includeExternal: Schema.optionalKey(Schema.Boolean),
});
export type ControlTowerSnapshotInput = typeof ControlTowerSnapshotInput.Type;

export const ControlTowerSnapshot = Schema.Struct({
  needsYou: Schema.Array(ControlTowerNeedsYouItem),
  sessions: Schema.Array(ControlTowerAgentSession),
  externalSessions: Schema.Array(ControlTowerExternalSessionItem),
  gatewayStatus: Schema.Literals(["connected", "offline", "draining"]),
  servedProfiles: Schema.Array(Schema.String),
  capturedAt: Schema.String,
});
export type ControlTowerSnapshot = typeof ControlTowerSnapshot.Type;

export const ControlTowerRespondInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("hermes_approval"),
    profileId: Schema.optionalKey(TrimmedNonEmptyString),
    sessionId: TrimmedNonEmptyString,
    executionGeneration: NonNegativeInt,
    promptId: TrimmedNonEmptyString,
    choice: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("hermes_clarify"),
    profileId: Schema.optionalKey(TrimmedNonEmptyString),
    sessionId: TrimmedNonEmptyString,
    executionGeneration: NonNegativeInt,
    promptId: TrimmedNonEmptyString,
    answer: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("hermes_room_approval"),
    roomId: TrimmedNonEmptyString,
    memberId: TrimmedNonEmptyString,
    taskId: TrimmedNonEmptyString,
    executionGeneration: NonNegativeInt,
    choice: HermesApproveRoomInput.fields.choice,
    requestId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("t3_runtime_request"),
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: Schema.optionalKey(ProviderApprovalDecision),
    feedback: Schema.optionalKey(Schema.String),
    answers: Schema.optionalKey(ProviderUserInputAnswers),
  }),
  Schema.Struct({
    kind: Schema.Literal("t3_secret_request"),
    threadId: ThreadId,
    turnItemId: TurnItemId,
    answer: SecretRequestAnswerInput.fields.answer,
  }),
]);
export type ControlTowerRespondInput = typeof ControlTowerRespondInput.Type;

export const ControlTowerRespondResult = Schema.Struct({
  resolved: Schema.Boolean,
});
export type ControlTowerRespondResult = typeof ControlTowerRespondResult.Type;

export const ControlTowerSubagentTailInput = Schema.Struct({
  profileId: Schema.optionalKey(TrimmedNonEmptyString),
  sessionId: TrimmedNonEmptyString,
  subagentId: TrimmedNonEmptyString,
});
export type ControlTowerSubagentTailInput = typeof ControlTowerSubagentTailInput.Type;

export const ControlTowerSubagentTailResult = Schema.Struct({
  subagentId: Schema.String,
  available: Schema.Boolean,
  text: Schema.String,
  truncated: Schema.Boolean,
});
export type ControlTowerSubagentTailResult = typeof ControlTowerSubagentTailResult.Type;

export const ControlTowerSteerInput = Schema.Union([
  Schema.Struct({
    target: Schema.Literal("t3_thread"),
    threadId: ThreadId,
    text: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    target: Schema.Literal("hermes_subagent"),
    profileId: Schema.optionalKey(TrimmedNonEmptyString),
    sessionId: TrimmedNonEmptyString,
    subagentId: TrimmedNonEmptyString,
    text: TrimmedNonEmptyString,
  }),
]);
export type ControlTowerSteerInput = typeof ControlTowerSteerInput.Type;

export const ControlTowerSteerResult = Schema.Struct({
  accepted: Schema.Boolean,
});
export type ControlTowerSteerResult = typeof ControlTowerSteerResult.Type;

export const ControlTowerInterruptInput = Schema.Union([
  Schema.Struct({
    target: Schema.Literal("t3_thread"),
    threadId: ThreadId,
    reason: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    target: Schema.Literal("hermes_subagent"),
    profileId: Schema.optionalKey(TrimmedNonEmptyString),
    sessionId: TrimmedNonEmptyString,
    subagentId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    target: Schema.Literal("hermes_process"),
    profileId: Schema.optionalKey(TrimmedNonEmptyString),
    sessionId: TrimmedNonEmptyString,
    processId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
export type ControlTowerInterruptInput = typeof ControlTowerInterruptInput.Type;

export const ControlTowerInterruptResult = Schema.Struct({
  stopped: Schema.Boolean,
});
export type ControlTowerInterruptResult = typeof ControlTowerInterruptResult.Type;

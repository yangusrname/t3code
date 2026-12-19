import {
  threadFollowsConnection,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

export type LocalNotificationKind = "approval" | "input" | "failed" | "completion";

export interface LocalNotificationEvent {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly kind: LocalNotificationKind;
  readonly deepLink: string;
  readonly bodyJson: string;
  readonly tag: string;
}

interface ThreadObservation {
  readonly environmentId: string;
  readonly approvalKey: string | null;
  readonly inputKey: string | null;
  readonly runId: string | null;
  readonly runStatus: string | null;
  readonly isActive: boolean;
  readonly notifiedFailedRunId: string | null;
  readonly notifiedCompletedRunId: string | null;
  readonly notifiedCompletedAtMs: number | null;
}

export interface ReconcileLocalNotificationsInput {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly connectedEnvironmentIds: ReadonlySet<string>;
  readonly notificationsOnlyWhenNeeded: boolean;
  readonly nowMs?: number;
}

export function threadNotificationKey(environmentId: string, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

export function threadNotificationDeepLink(environmentId: string, threadId: string): string {
  return `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

export function buildLocalNotificationBodyJson(environmentId: string, threadId: string): string {
  return JSON.stringify({
    environmentId,
    threadId,
    deepLink: threadNotificationDeepLink(environmentId, threadId),
  });
}

export function shouldSuppressLocalNotification(input: {
  readonly appState: string;
  readonly activeThreadDeepLink: string | undefined;
  readonly threadDeepLink: string;
}): boolean {
  return (
    input.appState === "active" &&
    input.activeThreadDeepLink !== undefined &&
    input.activeThreadDeepLink === input.threadDeepLink
  );
}

/**
 * Whether completion notifications are suppressed by snooze. A completion that landed
 * during the snooze stays suppressed even when its update is processed after the wake.
 */
export function isSnoozedForNotification(
  thread: ThreadSnoozeShell,
  completedAtMs: number | null,
  nowMs: number,
): boolean {
  if (effectiveSnoozed(thread, { now: new Date(nowMs).toISOString() })) return true;
  if (completedAtMs === null) return false;
  if (thread.snoozedAt != null && completedAtMs < Date.parse(thread.snoozedAt)) return false;
  return effectiveSnoozed(thread, { now: new Date(completedAtMs).toISOString() });
}

export function countWorkingThreads(
  shells: ReadonlyArray<
    Pick<
      EnvironmentThreadShell,
      "archivedAt" | "deletedAt" | "runtime" | "remoteWorking" | "pendingBackgroundTasks"
    >
  >,
): number {
  let count = 0;
  for (const shell of shells) {
    if (shell.archivedAt !== null || shell.deletedAt !== null) continue;
    if (threadFollowsConnection(shell) || shell.remoteWorking === true) {
      count += 1;
    }
  }
  return count;
}

function parseTimestampMs(iso: string | null | undefined): number | null {
  if (iso == null) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function readApprovalKey(shell: EnvironmentThreadShell): string | null {
  if (!shell.hasPendingApprovals && shell.pendingSubagentRequest !== "approval") return null;
  const requestId = shell.source.pendingRuntimeRequest?.id;
  if (typeof requestId === "string" && requestId.length > 0 && shell.hasPendingApprovals) {
    return `req:${requestId}`;
  }
  return shell.hasPendingApprovals ? "approval" : "subagent-approval";
}

function readInputKey(shell: EnvironmentThreadShell): string | null {
  if (!shell.hasPendingUserInput && shell.pendingSubagentRequest !== "user_input") return null;
  const pendingRequest = shell.source.pendingRuntimeRequest;
  if (
    pendingRequest?.kind === "user_input" &&
    typeof pendingRequest.id === "string" &&
    pendingRequest.id.length > 0
  ) {
    return `req:${pendingRequest.id}`;
  }
  if (shell.pendingUserInputAt != null && shell.pendingUserInputAt.length > 0) {
    return `at:${shell.pendingUserInputAt}`;
  }
  return shell.hasPendingUserInput ? "input" : "subagent-input";
}

function maxTimestamp(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return b > a ? b : a;
}

function makeEvent(
  shell: EnvironmentThreadShell,
  kind: LocalNotificationKind,
): LocalNotificationEvent {
  const key = threadNotificationKey(shell.environmentId, shell.id);
  const deepLink = threadNotificationDeepLink(shell.environmentId, shell.id);
  return {
    key,
    environmentId: shell.environmentId,
    threadId: shell.id,
    threadTitle: shell.title,
    kind,
    deepLink,
    bodyJson: buildLocalNotificationBodyJson(shell.environmentId, shell.id),
    tag: `t3-local:${key}`,
  };
}

export function createLocalNotificationTracker() {
  const observations = new Map<string, ThreadObservation>();

  return {
    reconcile(input: ReconcileLocalNotificationsInput): ReadonlyArray<LocalNotificationEvent> {
      const { shells, connectedEnvironmentIds, notificationsOnlyWhenNeeded } = input;
      const nowMs = input.nowMs ?? Date.now();

      for (const [key, obs] of observations) {
        if (!connectedEnvironmentIds.has(obs.environmentId)) {
          observations.delete(key);
        }
      }

      const activeKeys = new Set<string>();
      const events: LocalNotificationEvent[] = [];

      for (const shell of shells) {
        if (!connectedEnvironmentIds.has(shell.environmentId)) continue;
        const key = threadNotificationKey(shell.environmentId, shell.id);
        activeKeys.add(key);

        const prior = observations.get(key);
        const approvalKey = readApprovalKey(shell);
        const inputKey = readInputKey(shell);
        const runId = shell.latestRun?.runId ?? null;
        const runStatus = shell.latestRun?.status ?? null;
        const completedAtMs = parseTimestampMs(shell.latestRun?.completedAt);
        const isActive = threadRuntimeIsActive(shell.runtime);
        const archivedOrDeleted = shell.archivedAt !== null || shell.deletedAt !== null;

        if (prior === undefined) {
          observations.set(key, {
            environmentId: shell.environmentId,
            approvalKey,
            inputKey,
            runId,
            runStatus,
            isActive,
            notifiedFailedRunId: runStatus === "failed" ? runId : null,
            notifiedCompletedRunId: runStatus === "completed" && !isActive ? runId : null,
            notifiedCompletedAtMs: runStatus === "completed" && !isActive ? completedAtMs : null,
          });
          continue;
        }

        let notifiedFailedRunId = prior.notifiedFailedRunId;
        let notifiedCompletedRunId = prior.notifiedCompletedRunId;
        let notifiedCompletedAtMs = prior.notifiedCompletedAtMs;

        const snoozed = isSnoozedForNotification(shell, completedAtMs, nowMs);
        const completionSilenced = archivedOrDeleted || notificationsOnlyWhenNeeded || snoozed;
        const settledCompleted = !isActive && runStatus === "completed";

        if (completionSilenced && settledCompleted) {
          notifiedCompletedAtMs = maxTimestamp(notifiedCompletedAtMs, completedAtMs);
          if (runId !== null) notifiedCompletedRunId = runId;
        }

        if (archivedOrDeleted) {
          if (runStatus === "failed" && runId !== null) notifiedFailedRunId = runId;
        } else if (approvalKey !== null && approvalKey !== prior.approvalKey) {
          events.push(makeEvent(shell, "approval"));
        } else if (inputKey !== null && inputKey !== prior.inputKey) {
          events.push(makeEvent(shell, "input"));
        } else if (runStatus === "failed" && runId !== null && runId !== notifiedFailedRunId) {
          notifiedFailedRunId = runId;
          events.push(makeEvent(shell, "failed"));
        } else if (settledCompleted && !completionSilenced) {
          const advancedCompletedAt =
            completedAtMs !== null && completedAtMs > (notifiedCompletedAtMs ?? -Infinity);
          const finishedFromActive =
            prior.isActive && runId !== null && runId !== notifiedCompletedRunId;
          if (advancedCompletedAt || finishedFromActive) {
            notifiedCompletedAtMs = maxTimestamp(notifiedCompletedAtMs, completedAtMs);
            if (runId !== null) notifiedCompletedRunId = runId;
            events.push(makeEvent(shell, "completion"));
          }
        }

        observations.set(key, {
          environmentId: shell.environmentId,
          approvalKey,
          inputKey,
          runId,
          runStatus,
          isActive,
          notifiedFailedRunId,
          notifiedCompletedRunId,
          notifiedCompletedAtMs,
        });
      }

      for (const key of observations.keys()) {
        if (!activeKeys.has(key)) {
          observations.delete(key);
        }
      }

      return events;
    },

    clear(): void {
      observations.clear();
    },
  };
}

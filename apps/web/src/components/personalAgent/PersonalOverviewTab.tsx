import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type PersonalAgentCronBackend,
  type PersonalAgentHubOverview,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BellIcon,
  BotIcon,
  CpuIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useState } from "react";

import type { EnvironmentQueryView } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { type PersonalAgentHubTab, parseAllowedFileRootsInput } from "./personalAgentHub.logic";
import { PersonalControlTowerCard } from "./PersonalControlTowerCard";
import { PersonalQuickPromptsCard } from "./PersonalQuickPromptsCard";

interface SettingsDraft {
  readonly displayName: string;
  readonly subtitle: string;
  readonly workspacePath: string;
  readonly keepAlive: boolean;
  readonly allowedFileRootsText: string;
  readonly quietPushWhileActive: boolean;
  readonly defaultCronBackend: PersonalAgentCronBackend;
}

function draftFromSettings(overview: PersonalAgentHubOverview): SettingsDraft {
  return {
    displayName: overview.settings.displayName,
    subtitle: overview.settings.subtitle,
    workspacePath: overview.settings.workspacePath,
    keepAlive: overview.settings.keepAlive,
    allowedFileRootsText: overview.settings.allowedFileRoots.join("\n"),
    quietPushWhileActive: overview.settings.quietPushWhileActive,
    defaultCronBackend: overview.settings.defaultCronBackend,
  };
}

export function PersonalOverviewTab({
  environmentId,
  overviewQuery,
  onNavigateTab,
}: {
  readonly environmentId: EnvironmentId;
  readonly overviewQuery: EnvironmentQueryView<PersonalAgentHubOverview, unknown>;
  readonly onNavigateTab: (tab: PersonalAgentHubTab) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const updateSettings = useAtomCommand(serverEnvironment.updatePersonalAgentSettings, {
    reportFailure: false,
  });
  const ensurePersonalAgent = useAtomCommand(serverEnvironment.ensurePersonalAgent, {
    reportFailure: false,
  });

  const overview = overviewQuery.data;
  const serverSettingsKey = overview
    ? JSON.stringify({
        displayName: overview.settings.displayName,
        subtitle: overview.settings.subtitle,
        workspacePath: overview.settings.workspacePath,
        keepAlive: overview.settings.keepAlive,
        allowedFileRoots: overview.settings.allowedFileRoots,
        quietPushWhileActive: overview.settings.quietPushWhileActive,
        defaultCronBackend: overview.settings.defaultCronBackend,
      })
    : null;

  const [syncedKey, setSyncedKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [ensuringThread, setEnsuringThread] = useState(false);

  if (overview !== null && serverSettingsKey !== syncedKey) {
    setSyncedKey(serverSettingsKey);
    setDraft(draftFromSettings(overview));
  }

  if (overviewQuery.error !== null && overview === null) {
    return (
      <div className="p-6">
        <Alert variant="error">
          <AlertTitle>{gt`Could not load personal agent overview`}</AlertTitle>
          <AlertDescription>
            <span>{overviewQuery.error}</span>
            <div>
              <Button size="xs" variant="outline" onClick={() => overviewQuery.refresh()}>
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (overview === null || draft === null) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground" role="status">
        <Spinner className="size-4" />
        <span>{gt`Loading personal agent overview…`}</span>
      </div>
    );
  }

  const parsedRoots = parseAllowedFileRootsInput(draft.allowedFileRootsText);
  const isDirty =
    draft.displayName.trim() !== overview.settings.displayName ||
    draft.subtitle.trim() !== overview.settings.subtitle ||
    draft.workspacePath.trim() !== overview.settings.workspacePath ||
    draft.keepAlive !== overview.settings.keepAlive ||
    draft.quietPushWhileActive !== overview.settings.quietPushWhileActive ||
    draft.defaultCronBackend !== overview.settings.defaultCronBackend ||
    JSON.stringify(parsedRoots) !== JSON.stringify(overview.settings.allowedFileRoots);

  const handleReset = () => {
    setDraft(draftFromSettings(overview));
  };

  const handleSave = async () => {
    if (!canOperate || saving || !isDirty) return;
    if (parsedRoots.length === 0) {
      toastManager.add({
        type: "warning",
        title: gt`Allowed file roots required`,
        description: gt`Enter at least one directory root such as ~ or /tmp.`,
      });
      return;
    }
    setSaving(true);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          displayName: draft.displayName.trim() || "Hermes",
          subtitle: draft.subtitle.trim(),
          workspacePath: draft.workspacePath.trim(),
          keepAlive: draft.keepAlive,
          allowedFileRoots: [...parsedRoots],
          quietPushWhileActive: draft.quietPushWhileActive,
          defaultCronBackend: draft.defaultCronBackend,
        },
      },
    });
    setSaving(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update personal agent settings`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    overviewQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Personal agent settings saved`,
    });
  };

  const handleOpenOrEnsureThread = async () => {
    if (overview.activeThreadId !== null) {
      void navigate({
        to: "/threads/$environmentId/$threadId",
        params: { environmentId, threadId: overview.activeThreadId },
      });
      return;
    }
    if (!canOperate || ensuringThread) return;
    setEnsuringThread(true);
    const result = await ensurePersonalAgent({
      environmentId,
      input: { autoConfigureHermes: true },
    });
    setEnsuringThread(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not start personal agent`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    overviewQuery.refresh();
    void navigate({
      to: "/threads/$environmentId/$threadId",
      params: { environmentId, threadId: result.value.threadId },
    });
  };

  const isHermes = overview.capabilities.adapterKind === "hermes";

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border bg-card p-5">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-foreground">
              {overview.settings.displayName.trim() || gt`Hermes`}
            </h2>
            <Badge variant={isHermes ? "info" : "secondary"}>
              {isHermes ? gt`Hermes adapter` : gt`Built-in adapter`}
            </Badge>
            <Badge variant={overview.settings.enabled ? "success" : "outline"}>
              {overview.settings.enabled ? gt`Active` : gt`Not started`}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {overview.settings.subtitle.trim() ||
              gt`Manage identity, long-term memory, allowed file access, and automation defaults.`}
          </p>
          {overview.capabilities.hermesHome ? (
            <p className="truncate font-mono text-xs text-muted-foreground">
              {overview.capabilities.hermesHome}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => overviewQuery.refresh()}
            disabled={overviewQuery.isPending}
          >
            <RefreshCwIcon />
            <span>{gt`Refresh`}</span>
          </Button>
          <Button
            size="sm"
            disabled={ensuringThread || (overview.activeThreadId === null && !canOperate)}
            onClick={() => void handleOpenOrEnsureThread()}
          >
            <MessageSquareIcon />
            <span>
              {overview.activeThreadId !== null
                ? gt`Open thread`
                : ensuringThread
                  ? gt`Starting…`
                  : gt`Start personal agent`}
            </span>
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col justify-between gap-2 rounded-xl border bg-card p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{gt`Active thread`}</span>
            <MessageSquareIcon className="size-3.5" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">
              {overview.activeThreadTitle?.trim() ||
                (overview.activeThreadId !== null ? overview.activeThreadId : gt`None yet`)}
            </p>
          </div>
          {overview.activeThreadId !== null ? (
            <button
              type="button"
              onClick={() => void handleOpenOrEnsureThread()}
              className="inline-flex w-fit cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              <span>{gt`Jump to chat`}</span>
              <ExternalLinkIcon className="size-3" />
            </button>
          ) : (
            <span className="text-xs text-muted-foreground">{gt`Start a session to chat`}</span>
          )}
        </div>

        <div className="flex flex-col justify-between gap-2 rounded-xl border bg-card p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{gt`Pending approvals`}</span>
            <ShieldAlertIcon className="size-3.5" />
          </div>
          <p className="text-2xl font-semibold tabular-nums text-foreground">
            {overview.pendingApprovalsCount}
          </p>
          <span className="text-xs text-muted-foreground">
            {overview.pendingApprovalsCount > 0 ? gt`Waiting for review` : gt`All clear`}
          </span>
        </div>

        <div className="flex flex-col justify-between gap-2 rounded-xl border bg-card p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{gt`Running subagents`}</span>
            <CpuIcon className="size-3.5" />
          </div>
          <p className="text-2xl font-semibold tabular-nums text-foreground">
            {overview.runningSubagentsCount}
          </p>
          <span className="text-xs text-muted-foreground">{gt`Active background workers`}</span>
        </div>

        <div className="flex flex-col justify-between gap-2 rounded-xl border bg-card p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{gt`Phone & push`}</span>
            <SmartphoneIcon className="size-3.5" />
          </div>
          <div className="flex items-baseline gap-2">
            <p className="text-2xl font-semibold tabular-nums text-foreground">
              {overview.onlinePhoneDevicesCount}
            </p>
            <span className="text-xs text-muted-foreground">{gt`online`}</span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <BellIcon className="size-3" />
            <span>
              {overview.directPushConfigured
                ? gt`Direct push configured`
                : gt`Direct push not configured`}
            </span>
          </div>
        </div>
      </div>

      <PersonalQuickPromptsCard
        environmentId={environmentId}
        quickPrompts={overview.settings.quickPrompts}
        activeThreadId={overview.activeThreadId}
        canOperate={canOperate}
        onSettingsUpdated={() => overviewQuery.refresh()}
      />

      <PersonalControlTowerCard
        environmentId={environmentId}
        supportsHostTasks={overview.capabilities.supportsHostTasks}
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <button
          type="button"
          onClick={() => onNavigateTab("soul")}
          className="flex cursor-pointer flex-col gap-1 rounded-xl border bg-card p-4 text-left transition-colors hover:border-foreground/25 hover:bg-accent/30"
        >
          <span className="text-sm font-medium text-foreground">{gt`Soul & Persona`}</span>
          <span className="text-xs text-muted-foreground">
            <T>
              Edit <Var>SOUL.md</Var> behavior rules or apply a preset.
            </T>
          </span>
        </button>
        <button
          type="button"
          onClick={() => onNavigateTab("memory")}
          className="flex cursor-pointer flex-col gap-1 rounded-xl border bg-card p-4 text-left transition-colors hover:border-foreground/25 hover:bg-accent/30"
        >
          <span className="text-sm font-medium text-foreground">{gt`Memory & Profile`}</span>
          <span className="text-xs text-muted-foreground">
            <T>
              Manage <Var>MEMORY.md</Var> and <Var>USER.md</Var> character budgets.
            </T>
          </span>
        </button>
        <button
          type="button"
          onClick={() => onNavigateTab("files")}
          className="flex cursor-pointer flex-col gap-1 rounded-xl border bg-card p-4 text-left transition-colors hover:border-foreground/25 hover:bg-accent/30"
        >
          <span className="text-sm font-medium text-foreground">{gt`Files & Deliverables`}</span>
          <span className="text-xs text-muted-foreground">
            {gt`Browse allowed host roots and download files.`}
          </span>
        </button>
      </div>

      <section className="space-y-4 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          <div className="flex items-center gap-2">
            <BotIcon className="size-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">{gt`Agent Settings`}</h3>
          </div>
          {!canOperate ? <Badge variant="outline">{gt`Read-only`}</Badge> : null}
        </div>

        {!canOperate ? (
          <Alert variant="info" size="compact">
            <AlertDescription>
              {gt`You do not have orchestration permission to change settings on this environment.`}
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">{gt`Display name`}</span>
            <Input
              value={draft.displayName}
              maxLength={64}
              disabled={!canOperate || saving}
              placeholder={gt`Hermes`}
              onChange={(event) =>
                setDraft((current) =>
                  current ? { ...current, displayName: event.target.value } : current,
                )
              }
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">{gt`Subtitle`}</span>
            <Input
              value={draft.subtitle}
              maxLength={120}
              disabled={!canOperate || saving}
              placeholder={gt`Personal agent · Always on`}
              onChange={(event) =>
                setDraft((current) =>
                  current ? { ...current, subtitle: event.target.value } : current,
                )
              }
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">{gt`Workspace path`}</span>
            <Input
              font="mono"
              value={draft.workspacePath}
              disabled={!canOperate || saving}
              placeholder="~/work"
              onChange={(event) =>
                setDraft((current) =>
                  current ? { ...current, workspacePath: event.target.value } : current,
                )
              }
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">{gt`Default cron backend`}</span>
            <Select
              value={draft.defaultCronBackend}
              disabled={!canOperate || saving}
              onValueChange={(value) => {
                if (value === "hermes" || value === "t3") {
                  setDraft((current) =>
                    current ? { ...current, defaultCronBackend: value } : current,
                  );
                }
              }}
            >
              <SelectTrigger aria-label={gt`Default cron backend`}>
                <SelectValue>
                  {draft.defaultCronBackend === "hermes" ? gt`Hermes cron` : gt`T3 scheduler`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="hermes">{gt`Hermes cron`}</SelectItem>
                <SelectItem value="t3">{gt`T3 scheduler`}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-foreground">
            {gt`Allowed file roots (one per line or comma-separated)`}
          </span>
          <Textarea
            rows={3}
            disabled={!canOperate || saving}
            value={draft.allowedFileRootsText}
            placeholder="~/&#10;/tmp&#10;/data"
            onChange={(event) =>
              setDraft((current) =>
                current ? { ...current, allowedFileRootsText: event.target.value } : current,
              )
            }
          />
          <span className="text-xs text-muted-foreground">
            {gt`Sensitive credential folders such as ~/.ssh, ~/.gnupg, and ~/.hermes/.env* are always blocked.`}
          </span>
        </label>

        <div className="grid gap-3 pt-1 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{gt`Keep agent alive`}</p>
              <p className="text-xs text-muted-foreground">
                {gt`Keep the personal agent session warm across restarts.`}
              </p>
            </div>
            <Switch
              checked={draft.keepAlive}
              disabled={!canOperate || saving}
              aria-label={gt`Keep agent alive`}
              onCheckedChange={(checked) =>
                setDraft((current) => (current ? { ...current, keepAlive: checked } : current))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{gt`Quiet push while active`}</p>
              <p className="text-xs text-muted-foreground">
                {gt`Suppress mobile push notifications when desktop or web is active.`}
              </p>
            </div>
            <Switch
              checked={draft.quietPushWhileActive}
              disabled={!canOperate || saving}
              aria-label={gt`Quiet push while active`}
              onCheckedChange={(checked) =>
                setDraft((current) =>
                  current ? { ...current, quietPushWhileActive: checked } : current,
                )
              }
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t pt-4">
          <Button size="sm" variant="outline" disabled={!isDirty || saving} onClick={handleReset}>
            {gt`Discard changes`}
          </Button>
          <Button
            size="sm"
            disabled={!canOperate || !isDirty || saving}
            onClick={() => void handleSave()}
          >
            {saving ? gt`Saving…` : gt`Save settings`}
          </Button>
        </div>
      </section>
    </div>
  );
}

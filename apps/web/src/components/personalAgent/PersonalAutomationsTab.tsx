import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type PersonalAutomationItem,
  type PersonalInboxItem,
  ScheduledTaskId,
} from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  CalendarClockIcon,
  CheckCheckIcon,
  ExternalLinkIcon,
  InboxIcon,
  MailOpenIcon,
  PackageIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { normalizeRoomTimestampMs, sortInboxItems } from "./hermesRoom.logic";
import { formatPersonalIsoTimestamp, formatPersonalTimestamp } from "./personalAgentHub.logic";

interface CronFormState {
  readonly id: string | null;
  readonly name: string;
  readonly schedule: string;
  readonly prompt: string;
  readonly enabled: boolean;
}

const EMPTY_CRON_FORM: CronFormState = {
  id: null,
  name: "",
  schedule: "0 9 * * *",
  prompt: "",
  enabled: true,
};

function statusBadgeVariant(
  status: string | null,
): "success" | "error" | "warning" | "secondary" | "outline" {
  if (!status) return "outline";
  const lower = status.toLowerCase();
  if (lower.includes("ok") || lower.includes("success") || lower.includes("completed")) {
    return "success";
  }
  if (lower.includes("fail") || lower.includes("error")) {
    return "error";
  }
  if (lower.includes("running") || lower.includes("pending")) {
    return "warning";
  }
  return "secondary";
}

export function PersonalAutomationsTab({
  environmentId,
  profileId,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const automationsQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentAutomations({
      environmentId,
      input: profileId ? { profileId } : {},
    }),
  );
  const briefingsQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentBriefings({ environmentId, input: {} }),
  );
  const inboxQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentInbox({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), limit: 50 },
    }),
  );

  const upsertCron = useAtomCommand(serverEnvironment.upsertPersonalAgentHermesCron, {
    reportFailure: false,
  });
  const toggleCron = useAtomCommand(serverEnvironment.togglePersonalAgentHermesCron, {
    reportFailure: false,
  });
  const runCronNow = useAtomCommand(serverEnvironment.runPersonalAgentHermesCronNow, {
    reportFailure: false,
  });
  const deleteCron = useAtomCommand(serverEnvironment.deletePersonalAgentHermesCron, {
    reportFailure: false,
  });
  const markInboxRead = useAtomCommand(serverEnvironment.markPersonalAgentInboxRead, {
    reportFailure: false,
  });
  const continueInboxItem = useAtomCommand(serverEnvironment.continuePersonalAgentInboxItem, {
    reportFailure: false,
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [formState, setFormState] = useState<CronFormState>(EMPTY_CRON_FORM);
  const [savingForm, setSavingForm] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [runningJobId, setRunningJobId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [busyInboxId, setBusyInboxId] = useState<string | null>(null);
  const [continuingInboxId, setContinuingInboxId] = useState<string | null>(null);

  const openCreateDialog = () => {
    setFormState(EMPTY_CRON_FORM);
    setDialogOpen(true);
  };

  const openEditDialog = (item: PersonalAutomationItem) => {
    setFormState({
      id: item.id,
      name: item.name,
      schedule: item.schedule,
      prompt: item.prompt,
      enabled: item.enabled,
    });
    setDialogOpen(true);
  };

  const handleSaveCron = async () => {
    if (!canOperate || savingForm) return;
    const name = formState.name.trim();
    const schedule = formState.schedule.trim();
    const prompt = formState.prompt.trim();
    if (!name || !schedule || !prompt) {
      toastManager.add({
        type: "warning",
        title: gt`All fields are required`,
        description: gt`Provide a name, schedule expression, and prompt.`,
      });
      return;
    }

    setSavingForm(true);
    const result = await upsertCron({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        ...(formState.id !== null ? { id: formState.id } : {}),
        name,
        schedule,
        prompt,
        enabled: formState.enabled,
      },
    });
    setSavingForm(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to save Hermes cron`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    setDialogOpen(false);
    automationsQuery.refresh();
    toastManager.add({
      type: "success",
      title: formState.id !== null ? gt`Hermes cron updated` : gt`Hermes cron created`,
    });
  };

  const handleToggleCron = async (item: PersonalAutomationItem, enabled: boolean) => {
    if (!canOperate || busyJobId !== null) return;
    setBusyJobId(item.id);
    const result = await toggleCron({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), id: item.id, enabled },
    });
    setBusyJobId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to toggle Hermes cron`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    automationsQuery.refresh();
    toastManager.add({
      type: "success",
      title: enabled ? gt`Enabled ${{ name: item.name }}` : gt`Paused ${{ name: item.name }}`,
    });
  };

  const handleRunNow = async (item: PersonalAutomationItem) => {
    if (!canOperate || runningJobId !== null) return;
    setRunningJobId(item.id);
    const result = await runCronNow({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), id: item.id },
    });
    setRunningJobId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to run Hermes cron`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    automationsQuery.refresh();
    briefingsQuery.refresh();
    toastManager.add({
      type: result.value.dispatched ? "success" : "warning",
      title: result.value.dispatched ? gt`Automation dispatched` : gt`Could not dispatch run`,
      description: result.value.detail,
    });
  };

  const handleDeleteCron = async (item: PersonalAutomationItem) => {
    if (!canOperate || busyJobId !== null) return;
    setBusyJobId(item.id);
    const result = await deleteCron({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), id: item.id },
    });
    setBusyJobId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to delete Hermes cron`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    automationsQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Deleted ${{ name: item.name }}`,
    });
  };

  const handleToggleInboxRead = async (item: PersonalInboxItem) => {
    if (!canOperate || busyInboxId !== null) return;
    setBusyInboxId(item.sessionId);
    const result = await markInboxRead({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        sessionId: item.sessionId,
        read: item.unread,
      },
    });
    setBusyInboxId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update inbox item`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    inboxQuery.refresh();
  };

  const handleContinueInbox = async (item: PersonalInboxItem) => {
    const replyText = (replyDrafts[item.sessionId] ?? "").trim();
    if (!canOperate || continuingInboxId !== null || !replyText) return;
    setContinuingInboxId(item.sessionId);
    const result = await continueInboxItem({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        sessionId: item.sessionId,
        replyText,
      },
    });
    setContinuingInboxId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to continue inbox session`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    setReplyDrafts((current) => ({ ...current, [item.sessionId]: "" }));
    inboxQuery.refresh();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: result.value.threadId },
    });
  };

  const automations = automationsQuery.data?.items ?? [];
  const briefings = briefingsQuery.data?.items ?? [];
  const inboxItems = sortInboxItems(inboxQuery.data?.items ?? []);
  const unreadInboxCount = inboxQuery.data?.unreadCount ?? 0;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-foreground">{gt`Scheduled Automations`}</h2>
              {automationsQuery.data !== null ? (
                <Badge variant="outline">{automations.length}</Badge>
              ) : null}
              {!canOperate ? <Badge variant="outline">{gt`Read-only`}</Badge> : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Recurring Hermes cron jobs and T3 scheduled tasks running on this environment.`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => automationsQuery.refresh()}
              disabled={automationsQuery.isPending}
            >
              <RefreshCwIcon />
              <span>{gt`Refresh`}</span>
            </Button>
            <Button size="sm" disabled={!canOperate} onClick={openCreateDialog}>
              <PlusIcon />
              <span>{gt`New Hermes Cron`}</span>
            </Button>
          </div>
        </div>

        {automationsQuery.error !== null && automationsQuery.data === null ? (
          <Alert variant="error">
            <AlertTitle>{gt`Could not load automations`}</AlertTitle>
            <AlertDescription>
              <span>{automationsQuery.error}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => automationsQuery.refresh()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : automationsQuery.data === null ? (
          <div
            className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
            role="status"
          >
            <Spinner className="size-4" />
            <span>{gt`Loading automations…`}</span>
          </div>
        ) : automations.length === 0 ? (
          <div className="rounded-xl border bg-card p-6">
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CalendarClockIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`No scheduled automations`}</EmptyTitle>
                <EmptyDescription>
                  {gt`Create a Hermes cron job for daily digests or manage host-level T3 scheduled tasks.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card">
            <ul className="divide-y divide-border/70">
              {automations.map((item) => {
                const isHermes = item.source === "hermes";
                const isBusy = busyJobId === item.id;
                const isRunning = runningJobId === item.id;
                const nextRunLabel = formatPersonalIsoTimestamp(item.nextRunAt);
                const lastRunLabel = formatPersonalIsoTimestamp(item.lastRunAt);

                return (
                  <li
                    key={`${item.source}:${item.id}`}
                    className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {item.name}
                        </span>
                        <Badge size="sm" variant={isHermes ? "info" : "secondary"}>
                          {isHermes ? gt`Hermes Cron` : gt`T3`}
                        </Badge>
                        <Badge size="sm" variant={item.enabled ? "success" : "outline"}>
                          {item.enabled ? gt`Enabled` : gt`Paused`}
                        </Badge>
                        {item.schedule ? (
                          <Badge size="sm" variant="outline">
                            <span className="font-mono">{item.schedule}</span>
                          </Badge>
                        ) : null}
                        {item.lastStatus ? (
                          <Badge size="sm" variant={statusBadgeVariant(item.lastStatus)}>
                            {item.lastStatus}
                          </Badge>
                        ) : null}
                      </div>

                      {item.prompt ? (
                        <p className="line-clamp-2 text-xs text-muted-foreground">{item.prompt}</p>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        {nextRunLabel ? (
                          <span>{gt`Next run: ${{ time: nextRunLabel }}`}</span>
                        ) : null}
                        {lastRunLabel ? (
                          <span>{gt`Last run: ${{ time: lastRunLabel }}`}</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {isHermes ? (
                        <>
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  size="icon-xs"
                                  variant="outline"
                                  aria-label={gt`Run ${{ name: item.name }} now`}
                                  disabled={!canOperate || runningJobId !== null}
                                  onClick={() => void handleRunNow(item)}
                                />
                              }
                            >
                              {isRunning ? <Spinner className="size-3.5" /> : <PlayIcon />}
                            </TooltipTrigger>
                            <TooltipPopup>{gt`Run now`}</TooltipPopup>
                          </Tooltip>

                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label={gt`Edit ${{ name: item.name }}`}
                                  disabled={!canOperate || isBusy}
                                  onClick={() => openEditDialog(item)}
                                />
                              }
                            >
                              <PencilIcon />
                            </TooltipTrigger>
                            <TooltipPopup>{gt`Edit cron`}</TooltipPopup>
                          </Tooltip>

                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  size="icon-xs"
                                  variant="ghost-destructive"
                                  aria-label={gt`Delete ${{ name: item.name }}`}
                                  disabled={!canOperate || busyJobId !== null}
                                  onClick={() => void handleDeleteCron(item)}
                                />
                              }
                            >
                              <Trash2Icon />
                            </TooltipTrigger>
                            <TooltipPopup>{gt`Delete cron`}</TooltipPopup>
                          </Tooltip>

                          <Switch
                            size="sm"
                            checked={item.enabled}
                            disabled={!canOperate || busyJobId !== null}
                            aria-label={gt`Toggle ${{ name: item.name }}`}
                            onCheckedChange={(checked) => void handleToggleCron(item, checked)}
                          />
                        </>
                      ) : (
                        <Button
                          size="xs"
                          variant="outline"
                          render={
                            <Link
                              to="/settings/scheduled-tasks"
                              search={{ environmentId, taskId: ScheduledTaskId.make(item.id) }}
                            />
                          }
                        >
                          <span>{gt`Manage in Settings`}</span>
                          <ExternalLinkIcon />
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-foreground">{gt`Inbox`}</h2>
              {inboxQuery.data !== null ? (
                <Badge variant={unreadInboxCount > 0 ? "info" : "outline"}>
                  {unreadInboxCount > 0
                    ? gt`${{ count: unreadInboxCount }} unread`
                    : inboxItems.length}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Cron and proactive deliveries from Hermes. Reply inline to continue in a live thread.`}
            </p>
          </div>

          <Button
            size="sm"
            variant="outline"
            onClick={() => inboxQuery.refresh()}
            disabled={inboxQuery.isPending}
          >
            <RefreshCwIcon />
            <span>{gt`Refresh`}</span>
          </Button>
        </div>

        {inboxQuery.error !== null && inboxQuery.data === null ? (
          <Alert variant="error">
            <AlertTitle>{gt`Could not load inbox`}</AlertTitle>
            <AlertDescription>
              <span>{inboxQuery.error}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => inboxQuery.refresh()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : inboxQuery.data === null ? (
          <div
            className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
            role="status"
          >
            <Spinner className="size-4" />
            <span>{gt`Loading inbox…`}</span>
          </div>
        ) : inboxItems.length === 0 ? (
          <div className="rounded-xl border bg-card p-6">
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <InboxIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`Inbox is empty`}</EmptyTitle>
                <EmptyDescription>
                  {gt`Scheduled cron deliveries waiting for your follow-up will appear here.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="space-y-3">
            {inboxItems.map((item) => {
              const deliveredMs = normalizeRoomTimestampMs(item.deliveredAt);
              const deliveredLabel =
                deliveredMs !== null ? formatPersonalTimestamp(deliveredMs) : "";
              const draft = replyDrafts[item.sessionId] ?? "";
              const isMarking = busyInboxId === item.sessionId;
              const isContinuing = continuingInboxId === item.sessionId;
              return (
                <div
                  key={item.sessionId}
                  className="flex flex-col gap-3 rounded-xl border bg-card p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {item.jobName || item.jobId || gt`Inbox delivery`}
                        </span>
                        {item.unread ? (
                          <Badge size="sm" variant="info">
                            {gt`Unread`}
                          </Badge>
                        ) : null}
                        {item.running ? (
                          <Badge size="sm" variant="warning">
                            {gt`Running`}
                          </Badge>
                        ) : null}
                      </div>
                      {deliveredLabel ? (
                        <p className="text-xs text-muted-foreground tabular-nums">
                          {deliveredLabel}
                        </p>
                      ) : null}
                    </div>

                    {canOperate ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={isMarking}
                        onClick={() => void handleToggleInboxRead(item)}
                      >
                        {item.unread ? <CheckCheckIcon /> : <MailOpenIcon />}
                        <span>{item.unread ? gt`Mark read` : gt`Mark unread`}</span>
                      </Button>
                    ) : null}
                  </div>

                  {item.preview ? (
                    <p className="whitespace-pre-wrap text-sm text-foreground/90">{item.preview}</p>
                  ) : null}

                  {canOperate ? (
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <Input
                        value={draft}
                        disabled={isContinuing}
                        placeholder={gt`Reply to continue in a thread…`}
                        onChange={(event) =>
                          setReplyDrafts((current) => ({
                            ...current,
                            [item.sessionId]: event.target.value,
                          }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            void handleContinueInbox(item);
                          }
                        }}
                        className="flex-1"
                      />
                      <Button
                        size="sm"
                        disabled={isContinuing || !draft.trim()}
                        onClick={() => void handleContinueInbox(item)}
                      >
                        {isContinuing ? <Spinner className="size-3.5" /> : <SendIcon />}
                        <span>{isContinuing ? gt`Opening…` : gt`Reply & open`}</span>
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-foreground">{gt`Proactive Briefings Inbox`}</h2>
              {briefingsQuery.data !== null ? (
                <Badge variant="outline">{briefings.length}</Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Recent summaries and deliverables produced by your personal agent and scheduled runs.`}
            </p>
          </div>

          <Button
            size="sm"
            variant="outline"
            onClick={() => briefingsQuery.refresh()}
            disabled={briefingsQuery.isPending}
          >
            <RefreshCwIcon />
            <span>{gt`Refresh`}</span>
          </Button>
        </div>

        {briefingsQuery.error !== null && briefingsQuery.data === null ? (
          <Alert variant="error">
            <AlertTitle>{gt`Could not load briefings`}</AlertTitle>
            <AlertDescription>
              <span>{briefingsQuery.error}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => briefingsQuery.refresh()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : briefingsQuery.data === null ? (
          <div
            className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
            role="status"
          >
            <Spinner className="size-4" />
            <span>{gt`Loading briefings…`}</span>
          </div>
        ) : briefings.length === 0 ? (
          <div className="rounded-xl border bg-card p-6">
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <InboxIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`No briefings yet`}</EmptyTitle>
                <EmptyDescription>
                  {gt`Completed personal agent digests and scheduled task outputs will show up here.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card">
            <ul className="divide-y divide-border/70">
              {briefings.map((briefing) => {
                const timestampLabel = formatPersonalIsoTimestamp(briefing.createdAt);
                return (
                  <li key={briefing.id}>
                    <Link
                      to="/$environmentId/$threadId"
                      params={{ environmentId, threadId: briefing.threadId }}
                      className="flex flex-col gap-2 px-4 py-3.5 transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-foreground">
                            {briefing.title}
                          </span>
                          <Badge
                            size="sm"
                            variant={briefing.source === "hermes" ? "info" : "secondary"}
                          >
                            {briefing.source === "hermes" ? gt`Hermes` : gt`T3`}
                          </Badge>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <Badge
                            size="sm"
                            variant={briefing.deliverableCount > 0 ? "success" : "outline"}
                          >
                            <PackageIcon />
                            <span>{gt`${{ count: briefing.deliverableCount }} deliverables`}</span>
                          </Badge>
                          {timestampLabel ? (
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {timestampLabel}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {briefing.summary}
                      </p>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {formState.id !== null ? gt`Edit Hermes Cron` : gt`New Hermes Cron`}
            </DialogTitle>
            <DialogDescription>
              {gt`Schedule a recurring prompt in ~/.hermes/cron/jobs.json.`}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Name`}</span>
              <Input
                value={formState.name}
                disabled={savingForm}
                placeholder={gt`Morning briefing`}
                onChange={(event) =>
                  setFormState((current) => ({ ...current, name: event.target.value }))
                }
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Schedule`}</span>
              <Input
                font="mono"
                value={formState.schedule}
                disabled={savingForm}
                placeholder="0 9 * * *"
                onChange={(event) =>
                  setFormState((current) => ({ ...current, schedule: event.target.value }))
                }
              />
              <span className="text-xs text-muted-foreground">
                {gt`Use a 5-field cron expression (e.g. 0 9 * * *), an interval (e.g. every 30m), or an ISO timestamp.`}
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Prompt`}</span>
              <Textarea
                rows={4}
                value={formState.prompt}
                disabled={savingForm}
                placeholder={gt`Summarize today's calendar, open approvals, and priority follow-ups.`}
                onChange={(event) =>
                  setFormState((current) => ({ ...current, prompt: event.target.value }))
                }
              />
            </label>

            <div className="flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">{gt`Enabled`}</p>
                <p className="text-xs text-muted-foreground">
                  {gt`Run automatically according to the schedule.`}
                </p>
              </div>
              <Switch
                checked={formState.enabled}
                disabled={savingForm}
                aria-label={gt`Enable Hermes cron`}
                onCheckedChange={(checked) =>
                  setFormState((current) => ({ ...current, enabled: checked }))
                }
              />
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              disabled={savingForm}
              onClick={() => setDialogOpen(false)}
            >
              {gt`Cancel`}
            </Button>
            <Button size="sm" disabled={savingForm} onClick={() => void handleSaveCron()}>
              {savingForm
                ? gt`Saving…`
                : formState.id !== null
                  ? gt`Save changes`
                  : gt`Create cron`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

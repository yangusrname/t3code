import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type HermesRoomMember,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  CheckIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldAlertIcon,
  SquareIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  insertProfileMention,
  normalizeRoomTimelineEvent,
  type RoomApprovalTimelineEvent,
} from "./hermesRoom.logic";
import { formatPersonalTimestamp } from "./personalAgentHub.logic";

export function HermesRoomView({
  environmentId,
  roomId,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const roomsQuery = useEnvironmentQuery(
    serverEnvironment.hermesRooms({
      environmentId,
      input: { includeDisbanded: true },
    }),
  );
  const logQuery = useEnvironmentQuery(
    serverEnvironment.hermesRoomLog({
      environmentId,
      input: { roomId, includeDisbanded: true, limit: 200 },
    }),
  );

  const sendMessage = useAtomCommand(serverEnvironment.sendHermesRoomMessage, {
    reportFailure: false,
  });
  const stopRoom = useAtomCommand(serverEnvironment.stopHermesRoom, {
    reportFailure: false,
  });
  const approveRoom = useAtomCommand(serverEnvironment.approveHermesRoom, {
    reportFailure: false,
  });

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [resolvedApprovals, setResolvedApprovals] = useState<
    Readonly<Record<string, "once" | "deny">>
  >({});

  const room = roomsQuery.data?.rooms.find((entry) => entry.roomId === roomId) ?? null;
  const members: ReadonlyArray<HermesRoomMember> = room?.members ?? [];
  const events = (logQuery.data?.events ?? []).map((raw, index) =>
    normalizeRoomTimelineEvent(raw, index, members),
  );
  const roomTitle = room?.name.trim() || roomId;
  const isLeadRouting = room?.routing === "lead";

  const handleRefresh = () => {
    roomsQuery.refresh();
    logQuery.refresh();
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!canOperate || sending || !text) return;
    setSending(true);
    const result = await sendMessage({
      environmentId,
      input: { roomId, text },
    });
    setSending(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to send room message`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    setDraft("");
    logQuery.refresh();
  };

  const handleStop = async () => {
    if (!canOperate || stopping) return;
    setStopping(true);
    const result = await stopRoom({
      environmentId,
      input: { roomId },
    });
    setStopping(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to stop room`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    logQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Room execution stopped`,
    });
  };

  const handleApprove = async (event: RoomApprovalTimelineEvent, choice: "once" | "deny") => {
    if (!canOperate || busyApprovalId !== null) return;
    setBusyApprovalId(event.requestId);
    const result = await approveRoom({
      environmentId,
      input: {
        roomId,
        memberId: event.memberId,
        taskId: event.taskId,
        executionGeneration: event.executionGeneration,
        choice,
        requestId: event.requestId,
      },
    });
    setBusyApprovalId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to submit approval`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    setResolvedApprovals((current) => ({ ...current, [event.requestId]: choice }));
    logQuery.refresh();
    toastManager.add({
      type: "success",
      title: choice === "once" ? gt`Approved once` : gt`Request denied`,
    });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("hermes-room", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Agent room breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbText>
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <UsersIcon aria-hidden className="size-4" />
                  <span>{gt`Agent Rooms`}</span>
                </span>
              </WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <WorkspaceBreadcrumbText>{roomTitle}</WorkspaceBreadcrumbText>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          {room ? (
            <Badge variant={isLeadRouting ? "info" : "secondary"} size="sm">
              {isLeadRouting ? gt`Lead routing` : gt`Everyone`}
            </Badge>
          ) : null}

          <Button size="sm" variant="outline" disabled={logQuery.isPending} onClick={handleRefresh}>
            <RefreshCwIcon />
            <span className="hidden sm:inline">{gt`Refresh`}</span>
          </Button>

          {canOperate ? (
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={stopping}
              onClick={() => void handleStop()}
            >
              {stopping ? <Spinner className="size-3.5" /> : <SquareIcon />}
              <span>{stopping ? gt`Stopping…` : gt`Stop`}</span>
            </Button>
          ) : null}
        </WorkspacePageHeader>

        {members.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 border-b bg-muted/20 px-4 py-2">
            <span className="mr-1 text-xs font-medium text-muted-foreground">{gt`Members:`}</span>
            {members.map((member) => {
              const isLead = room?.leadMemberId === member.memberId;
              return (
                <Badge key={member.memberId} size="sm" variant={isLead ? "info" : "outline"}>
                  <span>@{member.handle}</span>
                  {isLead ? <span className="ml-1 opacity-80">· {gt`Lead`}</span> : null}
                </Badge>
              );
            })}
          </div>
        ) : null}

        <main className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-5">
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
            {logQuery.error !== null && logQuery.data === null ? (
              <Alert variant="error">
                <AlertTitle>{gt`Could not load room log`}</AlertTitle>
                <AlertDescription>
                  <span>{logQuery.error}</span>
                  <div>
                    <Button size="xs" variant="outline" onClick={() => logQuery.refresh()}>
                      <RefreshCwIcon />
                      {gt`Retry`}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : logQuery.data === null ? (
              <div
                className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
                role="status"
              >
                <Spinner className="size-4" />
                <span>{gt`Loading room timeline…`}</span>
              </div>
            ) : events.length === 0 ? (
              <div className="rounded-xl border bg-card p-6">
                <Empty size="compact">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <UsersIcon />
                    </EmptyMedia>
                    <EmptyTitle>{gt`No messages in this room yet`}</EmptyTitle>
                    <EmptyDescription>
                      {gt`Send a prompt or mention a @profile below to start collaborating.`}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            ) : (
              events.map((event) => {
                const timeLabel =
                  event.timestampMs !== null ? formatPersonalTimestamp(event.timestampMs) : "";

                if (event.kind === "assignment") {
                  return (
                    <div
                      key={event.id}
                      className="flex flex-wrap items-center gap-2 rounded-xl border border-info/30 bg-info/10 px-4 py-2.5 text-xs"
                    >
                      <ArrowRightIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-info-foreground"
                      />
                      <span className="font-medium text-foreground">
                        {event.fromHandle
                          ? gt`${{ lead: `@${event.fromHandle}` }} assigned`
                          : gt`Lead assigned`}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {event.assigned.map((name) => (
                          <Badge key={name} size="sm" variant="info">
                            @{name}
                          </Badge>
                        ))}
                      </div>
                      {timeLabel ? (
                        <span className="ml-auto text-muted-foreground tabular-nums">
                          {timeLabel}
                        </span>
                      ) : null}
                    </div>
                  );
                }

                if (event.kind === "approval") {
                  const resolved = resolvedApprovals[event.requestId];
                  const isBusy = busyApprovalId === event.requestId;
                  return (
                    <div
                      key={event.id}
                      className="flex flex-col gap-2.5 rounded-xl border border-warning/40 bg-warning/10 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ShieldAlertIcon aria-hidden className="size-4 text-warning-foreground" />
                          <span className="text-sm font-semibold text-foreground">
                            {gt`Approval required`}
                          </span>
                          {event.toolName ? (
                            <Badge size="sm" variant="outline">
                              <span className="font-mono">{event.toolName}</span>
                            </Badge>
                          ) : null}
                        </div>
                        {timeLabel ? (
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {timeLabel}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-sm text-foreground/90 whitespace-pre-wrap">
                        {event.prompt}
                      </p>
                      <div className="flex items-center gap-2">
                        {resolved ? (
                          <Badge size="sm" variant={resolved === "once" ? "success" : "secondary"}>
                            {resolved === "once" ? gt`Approved once` : gt`Denied`}
                          </Badge>
                        ) : canOperate ? (
                          <>
                            <Button
                              size="xs"
                              disabled={busyApprovalId !== null}
                              onClick={() => void handleApprove(event, "once")}
                            >
                              {isBusy ? <Spinner className="size-3" /> : <CheckIcon />}
                              <span>{gt`Approve once`}</span>
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={busyApprovalId !== null}
                              onClick={() => void handleApprove(event, "deny")}
                            >
                              <XIcon />
                              <span>{gt`Deny`}</span>
                            </Button>
                          </>
                        ) : (
                          <Badge size="sm" variant="outline">
                            {gt`Read-only`}
                          </Badge>
                        )}
                      </div>
                    </div>
                  );
                }

                if (event.kind === "message") {
                  const isUser = event.role === "user";
                  const isSystem = event.role === "system";
                  return (
                    <div
                      key={event.id}
                      className={cn(
                        "flex flex-col gap-1.5 rounded-xl border px-4 py-3",
                        isUser
                          ? "ml-auto max-w-[85%] border-primary/25 bg-accent/60"
                          : isSystem
                            ? "border-border/60 bg-muted/40 text-muted-foreground"
                            : "max-w-[90%] border-border bg-card",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            {event.sender ?? (isUser ? gt`You` : isSystem ? gt`System` : gt`Agent`)}
                          </span>
                          {event.handle && !isUser ? (
                            <span className="font-mono text-2xs text-muted-foreground">
                              @{event.handle}
                            </span>
                          ) : null}
                        </div>
                        {timeLabel ? (
                          <span className="text-2xs text-muted-foreground tabular-nums">
                            {timeLabel}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground">
                        {event.text}
                      </p>
                    </div>
                  );
                }

                return (
                  <div
                    key={event.id}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-1.5 text-xs text-muted-foreground"
                  >
                    <Badge size="sm" variant="outline">
                      {event.eventType}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate font-mono text-2xs">{event.text}</span>
                    {timeLabel ? <span className="tabular-nums">{timeLabel}</span> : null}
                  </div>
                );
              })
            )}
          </div>
        </main>

        <footer className="border-t bg-background px-4 py-3">
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-2">
            {members.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {members.map((member) => (
                  <Button
                    key={member.memberId}
                    size="xs"
                    variant="outline"
                    disabled={!canOperate || sending}
                    onClick={() =>
                      setDraft((current) => insertProfileMention(current, member.handle))
                    }
                  >
                    @{member.handle}
                  </Button>
                ))}
              </div>
            ) : null}

            <div className="flex items-end gap-2">
              <Textarea
                rows={2}
                value={draft}
                disabled={!canOperate || sending}
                placeholder={
                  isLeadRouting
                    ? gt`Message the lead agent or @mention a member…`
                    : gt`Message all members or @mention a profile…`
                }
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void handleSend();
                  }
                }}
                className="min-h-14 flex-1"
              />
              <Button
                disabled={!canOperate || sending || !draft.trim()}
                onClick={() => void handleSend()}
              >
                {sending ? <Spinner className="size-4" /> : <SendIcon />}
                <span>{sending ? gt`Sending…` : gt`Send`}</span>
              </Button>
            </div>
          </div>
        </footer>
      </div>
    </SidebarInset>
  );
}

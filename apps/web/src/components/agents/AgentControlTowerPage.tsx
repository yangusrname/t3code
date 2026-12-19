import { useAtomRefresh } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  type ControlTowerExternalSessionItem,
  type ControlTowerInterruptInput,
  type ControlTowerRespondInput,
  type ControlTowerSteerInput,
  type ControlTowerSubagentNode,
  type ControlTowerSubagentTailResult,
  type PersonalInboxItem,
} from "@t3tools/contracts";
import { sortInboxItems } from "@t3tools/shared/hermesRoom";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  BotIcon,
  InboxIcon,
  RefreshCwIcon,
  SendIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ActiveAgentsTreeSection } from "./ActiveAgentsTreeSection";
import {
  buildAdoptSessionInput,
  countControlTowerTotals,
  isExternalSessionReadOnly,
  normalizeControlTowerTimestampMs,
} from "./controlTower.logic";
import { ExternalSessionsSection } from "./ExternalSessionsSection";
import { NeedsYouBadge } from "./NeedsYouBadge";
import { NeedsYouQueueSection } from "./NeedsYouQueueSection";
import { SubagentTailDrawer } from "./SubagentTailDrawer";

function formatTimestamp(raw: string | number | null | undefined): string {
  const ms = normalizeControlTowerTimestampMs(raw);
  if (ms === null) return "";
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function gatewayBadgeVariant(status: "connected" | "offline" | "draining") {
  if (status === "connected") return "success" as const;
  if (status === "draining") return "warning" as const;
  return "outline" as const;
}

function ControlTowerInboxSection({
  environmentId,
  canOperate,
  onRefreshed,
}: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
  readonly onRefreshed?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();

  const inboxQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentInbox({
      environmentId,
      input: { limit: 20 },
    }),
  );
  const markInboxRead = useAtomCommand(serverEnvironment.markPersonalAgentInboxRead, {
    reportFailure: false,
  });
  const continueInboxItem = useAtomCommand(serverEnvironment.continuePersonalAgentInboxItem, {
    reportFailure: false,
  });

  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [busyInboxId, setBusyInboxId] = useState<string | null>(null);
  const [continuingInboxId, setContinuingInboxId] = useState<string | null>(null);

  const inboxItems = sortInboxItems(inboxQuery.data?.items ?? []);
  const unreadCount = inboxQuery.data?.unreadCount ?? 0;

  const handleToggleRead = async (item: PersonalInboxItem) => {
    if (!canOperate || busyInboxId !== null) return;
    setBusyInboxId(item.sessionId);
    const result = await markInboxRead({
      environmentId,
      input: { sessionId: item.sessionId, read: item.unread },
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

  const handleContinue = async (item: PersonalInboxItem) => {
    const replyText = (replyDrafts[item.sessionId] ?? "").trim();
    if (!canOperate || continuingInboxId !== null || !replyText) return;
    setContinuingInboxId(item.sessionId);
    const result = await continueInboxItem({
      environmentId,
      input: { sessionId: item.sessionId, replyText },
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
    onRefreshed?.();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: result.value.threadId },
    });
  };

  return (
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex items-center gap-2">
          <InboxIcon className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold text-foreground">
            <T>Inbox</T>
          </h2>
          {unreadCount > 0 ? (
            <Badge size="sm" variant="info">
              {gt`${{ count: unreadCount }} unread`}
            </Badge>
          ) : (
            <Badge size="sm" variant="outline">
              {inboxItems.length}
            </Badge>
          )}
        </div>
        <Button
          size="xs"
          variant="ghost"
          disabled={inboxQuery.isPending}
          onClick={() => inboxQuery.refresh()}
        >
          <RefreshCwIcon />
          <span>{gt`Refresh`}</span>
        </Button>
      </div>

      {inboxQuery.data === null && inboxQuery.isPending ? (
        <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground" role="status">
          <Spinner className="size-3.5" />
          <span>{gt`Loading inbox deliveries…`}</span>
        </div>
      ) : inboxItems.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">
          {gt`No scheduled deliveries or inbox items yet.`}
        </p>
      ) : (
        <ul className="space-y-3">
          {inboxItems.map((item) => {
            const draft = replyDrafts[item.sessionId] ?? "";
            const isMarking = busyInboxId === item.sessionId;
            const isContinuing = continuingInboxId === item.sessionId;
            return (
              <li
                key={item.sessionId}
                className={
                  item.unread
                    ? "space-y-2.5 rounded-lg border border-info/40 bg-info/5 p-3.5"
                    : "space-y-2.5 rounded-lg border bg-background/60 p-3.5"
                }
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-foreground">
                        {item.jobName.trim() || item.jobId || gt`Inbox delivery`}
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
                    {item.preview.trim() ? (
                      <p className="line-clamp-3 text-xs text-muted-foreground">{item.preview}</p>
                    ) : null}
                    {item.deliveredAt ? (
                      <p className="text-2xs text-muted-foreground">
                        {formatTimestamp(item.deliveredAt)}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canOperate || isMarking}
                    onClick={() => void handleToggleRead(item)}
                  >
                    <span>{item.unread ? gt`Mark read` : gt`Mark unread`}</span>
                  </Button>
                </div>

                <div className="flex items-center gap-2">
                  <Input
                    value={draft}
                    disabled={!canOperate || isContinuing}
                    placeholder={gt`Reply to continue in a thread…`}
                    aria-label={gt`Reply to inbox delivery`}
                    onChange={(event) =>
                      setReplyDrafts((current) => ({
                        ...current,
                        [item.sessionId]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && draft.trim()) {
                        event.preventDefault();
                        void handleContinue(item);
                      }
                    }}
                  />
                  <Button
                    size="xs"
                    disabled={!canOperate || isContinuing || !draft.trim()}
                    onClick={() => void handleContinue(item)}
                  >
                    <SendIcon />
                    <span>{isContinuing ? gt`Opening…` : gt`Reply`}</span>
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function EnvironmentControlTowerContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const snapshotQuery = useEnvironmentQuery(
    serverEnvironment.controlTowerSnapshot({
      environmentId,
      input: { includeExternal: true },
    }),
  );
  const refreshBadgeSnapshot = useAtomRefresh(
    serverEnvironment.controlTowerSnapshot({
      environmentId,
      input: { includeExternal: false },
    }),
  );
  const refreshSnapshots = () => {
    snapshotQuery.refresh();
    refreshBadgeSnapshot();
  };

  const respondNeedsYou = useAtomCommand(serverEnvironment.respondControlTowerNeedsYou, {
    reportFailure: false,
  });
  const fetchSubagentTail = useAtomCommand(serverEnvironment.getControlTowerSubagentTail, {
    reportFailure: false,
  });
  const steerAgent = useAtomCommand(serverEnvironment.steerControlTowerAgent, {
    reportFailure: false,
  });
  const interruptAgent = useAtomCommand(serverEnvironment.interruptControlTowerAgent, {
    reportFailure: false,
  });
  const adoptSession = useAtomCommand(serverEnvironment.adoptControlTowerSession, {
    reportFailure: false,
  });

  const [busyNeedsYouId, setBusyNeedsYouId] = useState<string | null>(null);
  const [interruptingKey, setInterruptingKey] = useState<string | null>(null);
  const [adoptingId, setAdoptingId] = useState<string | null>(null);

  const [inspectedNode, setInspectedNode] = useState<ControlTowerSubagentNode | null>(null);
  const [tailResult, setTailResult] = useState<ControlTowerSubagentTailResult | null>(null);
  const [tailLoading, setTailLoading] = useState(false);
  const [tailError, setTailError] = useState<string | null>(null);
  const [steering, setSteering] = useState(false);
  const tailRequestSeqRef = useRef(0);

  const snapshot = snapshotQuery.data;
  const totals = countControlTowerTotals(snapshot);

  const loadSubagentTail = async (node: ControlTowerSubagentNode) => {
    const seq = ++tailRequestSeqRef.current;
    if (node.source !== "hermes_subagent" || !node.sessionId || !node.subagentId) {
      setTailResult(null);
      setTailError(null);
      setTailLoading(false);
      return;
    }
    setTailLoading(true);
    setTailError(null);
    const result = await fetchSubagentTail({
      environmentId,
      input: {
        ...(node.profileId ? { profileId: node.profileId } : {}),
        sessionId: node.sessionId,
        subagentId: node.subagentId,
      },
    });
    if (seq !== tailRequestSeqRef.current) return;
    setTailLoading(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setTailError(thrownErrorMessage(error, m) ?? gt`Could not fetch subagent output.`);
      }
      return;
    }
    setTailResult(result.value);
  };

  const closeTailDrawer = () => {
    tailRequestSeqRef.current += 1;
    setInspectedNode(null);
    setTailResult(null);
    setTailError(null);
    setTailLoading(false);
  };

  const handleInspectNode = (node: ControlTowerSubagentNode) => {
    tailRequestSeqRef.current += 1;
    setInspectedNode(node);
    setTailResult(null);
    setTailError(null);
    setTailLoading(false);
    if (node.source === "hermes_subagent" && node.sessionId && node.subagentId) {
      void loadSubagentTail(node);
    }
  };

  const handleRespond = async (itemId: string, input: ControlTowerRespondInput) => {
    setBusyNeedsYouId(itemId);
    const result = await respondNeedsYou({ environmentId, input });
    setBusyNeedsYouId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Action failed`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return false;
    }
    refreshSnapshots();
    toastManager.add({
      type: "success",
      title: result.value.resolved ? gt`Response sent` : gt`Request already resolved`,
    });
    return true;
  };

  const handleSteer = async (input: ControlTowerSteerInput) => {
    setSteering(true);
    const result = await steerAgent({ environmentId, input });
    setSteering(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not steer agent`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return false;
    }
    toastManager.add({
      type: result.value.accepted ? "success" : "warning",
      title: result.value.accepted ? gt`Steering instruction sent` : gt`Agent did not accept steer`,
    });
    refreshSnapshots();
    return result.value.accepted;
  };

  const handleInterrupt = async (key: string, input: ControlTowerInterruptInput) => {
    setInterruptingKey(key);
    const result = await interruptAgent({ environmentId, input });
    setInterruptingKey(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not stop agent`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return false;
    }
    toastManager.add({
      type: "success",
      title: result.value.stopped ? gt`Stop signal sent` : gt`Agent already stopped`,
    });
    refreshSnapshots();
    if (inspectedNode !== null && inspectedNode.id === key) {
      closeTailDrawer();
    }
    return true;
  };

  const handleAdopt = async (session: ControlTowerExternalSessionItem) => {
    if (session.adoptedThreadId !== null) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: session.adoptedThreadId },
        ...(isExternalSessionReadOnly(session) ? { search: { externalReadOnly: true } } : {}),
      });
      return;
    }
    if (!canOperate || adoptingId !== null) return;
    setAdoptingId(session.id);
    const result = await adoptSession({
      environmentId,
      input: buildAdoptSessionInput(session),
    });
    setAdoptingId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not open session in T3`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    refreshSnapshots();
    if (result.value.readOnlyWhileRunning) {
      toastManager.add({
        type: "info",
        title: gt`Opened in read-only mode`,
        description: gt`This external CLI session is still running live.`,
      });
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: result.value.threadId },
      ...(result.value.readOnlyWhileRunning ? { search: { externalReadOnly: true } } : {}),
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {snapshot !== null ? (
            <>
              <Badge size="sm" variant={gatewayBadgeVariant(snapshot.gatewayStatus)}>
                {gt`Gateway: ${{ status: snapshot.gatewayStatus }}`}
              </Badge>
              {snapshot.servedProfiles.length > 0 ? (
                <Badge size="sm" variant="secondary">
                  {gt`${{ count: snapshot.servedProfiles.length }} profiles`}
                </Badge>
              ) : null}
              <Badge size="sm" variant="outline">
                {gt`Captured ${{ time: formatTimestamp(snapshot.capturedAt) }}`}
              </Badge>
            </>
          ) : null}
          {!canOperate ? (
            <Badge size="sm" variant="outline">
              {gt`Read-only`}
            </Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="ghost"
            render={<Link to="/personal-agent" search={{ env: environmentId }} />}
          >
            <SlidersHorizontalIcon />
            <span>{gt`Agent Hub`}</span>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={snapshotQuery.isPending}
            onClick={refreshSnapshots}
          >
            <RefreshCwIcon />
            <span>{snapshotQuery.isPending ? gt`Refreshing…` : gt`Refresh`}</span>
          </Button>
        </div>
      </div>

      {snapshotQuery.error !== null && snapshot === null ? (
        <Alert variant="error" size="compact">
          <AlertTitle>{gt`Could not load Control Tower snapshot`}</AlertTitle>
          <AlertDescription>
            <span>{snapshotQuery.error}</span>
            <div>
              <Button size="xs" variant="outline" onClick={refreshSnapshots}>
                <RefreshCwIcon />
                <span>{gt`Retry`}</span>
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : snapshot === null ? (
        <div
          className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
          role="status"
        >
          <Spinner className="size-4" />
          <span>{gt`Loading Control Tower across active agents and external sessions…`}</span>
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border bg-card p-4">
              <p className="text-xs text-muted-foreground">{gt`Needs You`}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                {totals.needsYou}
              </p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-xs text-muted-foreground">{gt`Active Sessions`}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                {totals.sessions}
              </p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-xs text-muted-foreground">{gt`Subagents & Processes`}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                {totals.subagents + totals.processes}
              </p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-xs text-muted-foreground">{gt`External Sessions`}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                {totals.external}
              </p>
            </div>
          </div>

          <NeedsYouQueueSection
            environmentId={environmentId}
            items={snapshot.needsYou}
            canOperate={canOperate}
            busyId={busyNeedsYouId}
            onRespond={handleRespond}
          />

          <ActiveAgentsTreeSection
            environmentId={environmentId}
            sessions={snapshot.sessions}
            canOperate={canOperate}
            interruptingKey={interruptingKey}
            onInspectNode={handleInspectNode}
            onInterrupt={handleInterrupt}
          />

          <ControlTowerInboxSection
            environmentId={environmentId}
            canOperate={canOperate}
            onRefreshed={refreshSnapshots}
          />

          <ExternalSessionsSection
            environmentId={environmentId}
            sessions={snapshot.externalSessions}
            canOperate={canOperate}
            adoptingId={adoptingId}
            onAdopt={handleAdopt}
          />

          <SubagentTailDrawer
            key={inspectedNode?.id ?? "closed"}
            environmentId={environmentId}
            node={inspectedNode}
            tail={tailResult}
            tailLoading={tailLoading}
            tailError={tailError}
            canOperate={canOperate}
            steering={steering}
            interrupting={inspectedNode !== null && interruptingKey === inspectedNode.id}
            onClose={closeTailDrawer}
            onRefreshTail={(node) => void loadSubagentTail(node)}
            onSteer={handleSteer}
            onInterrupt={(input) =>
              inspectedNode !== null
                ? handleInterrupt(inspectedNode.id, input)
                : Promise.resolve(false)
            }
          />
        </>
      )}
    </div>
  );
}

export function AgentControlTowerPage() {
  const search = useSearch({ from: "/_chat/agents" });
  const navigate = useNavigate();
  const gt = useGT();

  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();

  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const asked = search.env === undefined ? null : EnvironmentId.make(search.env);

  const preferredConnectedId =
    primaryEnvironmentId !== null &&
    connected.some((environment) => environment.environmentId === primaryEnvironmentId)
      ? primaryEnvironmentId
      : (connected[0]?.environmentId ?? null);

  const environmentId =
    asked !== null
      ? (connected.find((environment) => environment.environmentId === asked)?.environmentId ??
        null)
      : preferredConnectedId;

  const selectEnvironment = (nextId: string) => {
    void navigate({
      to: "/agents",
      search: { env: nextId },
      replace: true,
    });
  };

  return (
    <SidebarInset {...workspaceAreaProps} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="shrink-0 border-b px-4">
        <WorkspaceBreadcrumb ariaLabel={gt`Breadcrumb`}>
          <WorkspaceBreadcrumbItem>
            <ActivityIcon className="size-4 text-muted-foreground" />
            <WorkspaceBreadcrumbText>
              <T>Agent Control Tower</T>
            </WorkspaceBreadcrumbText>
          </WorkspaceBreadcrumbItem>
          {environmentId !== null ? (
            <>
              <WorkspaceBreadcrumbSeparator />
              <WorkspaceBreadcrumbItem>
                <WorkspaceBreadcrumbText>
                  {environments.find((env) => env.environmentId === environmentId)?.label ??
                    environmentId}
                </WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
            </>
          ) : null}
        </WorkspaceBreadcrumb>
        <div className="ms-auto flex items-center gap-2">
          <NeedsYouBadge />
          {connected.length > 1 ? (
            <Select
              value={environmentId ?? ""}
              onValueChange={(value) => {
                if (typeof value === "string" && value.trim()) {
                  selectEnvironment(value);
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Select environment`}>
                <SelectValue placeholder={gt`Environment`} />
              </SelectTrigger>
              <SelectPopup>
                {connected.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both p-5">
        <div className="mx-auto max-w-5xl">
          {environmentId === null ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia>
                  <BotIcon className="size-6" />
                </EmptyMedia>
                <EmptyTitle>
                  <T>No connected environment</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Connect a T3 Code environment to monitor active agents, approvals, and external
                    CLI sessions.
                  </T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <EnvironmentControlTowerContent key={environmentId} environmentId={environmentId} />
          )}
        </div>
      </div>
    </SidebarInset>
  );
}

import { type EnvironmentId, type PersonalSubagentThreadSummary } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { part, plural, useGT } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BotIcon,
  ExternalLinkIcon,
  LayersIcon,
  RefreshCwIcon,
  TerminalIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { formatPersonalIsoTimestamp } from "./personalAgentHub.logic";

function subagentStatusBadgeVariant(
  thread: PersonalSubagentThreadSummary,
): "error" | "warning" | "info" | "secondary" | "outline" {
  const normalized = thread.status.toLowerCase();
  if (normalized === "failed" || normalized === "error") return "error";
  if (thread.needsAttention || normalized.includes("waiting")) return "warning";
  if (
    normalized === "running" ||
    normalized === "starting" ||
    normalized === "preparing" ||
    normalized === "queued"
  ) {
    return "info";
  }
  return "secondary";
}

function sessionStatusBadgeVariant(
  status: string,
): "success" | "error" | "warning" | "info" | "secondary" | "outline" {
  const normalized = status.trim().toLowerCase();
  if (normalized === "running" || normalized === "active" || normalized === "online") {
    return "info";
  }
  if (normalized === "completed" || normalized === "done" || normalized === "ok") {
    return "success";
  }
  if (normalized === "failed" || normalized === "error") {
    return "error";
  }
  if (normalized === "waiting" || normalized === "paused" || normalized === "pending") {
    return "warning";
  }
  return "outline";
}

export function PersonalControlTowerCard({
  environmentId,
  supportsHostTasks,
}: {
  readonly environmentId: EnvironmentId;
  readonly supportsHostTasks: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  const hostTasksQuery = useEnvironmentQuery(
    supportsHostTasks
      ? serverEnvironment.personalAgentHostTasks({ environmentId, input: {} })
      : null,
  );
  const controlTowerQuery = useEnvironmentQuery(
    serverEnvironment.controlTowerSnapshot({
      environmentId,
      input: { includeExternal: false },
    }),
  );

  const snapshot = hostTasksQuery.data;
  const controlTower = controlTowerQuery.data;

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <ActivityIcon className="size-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">
              {gt`Multi-Agent & Host Tasks`}
            </h3>
            {controlTower !== null && controlTower.needsYou.length > 0 ? (
              <Badge size="sm" variant="warning">
                {gt`${{ count: controlTower.needsYou.length }} needs you`}
              </Badge>
            ) : null}
            {controlTower !== null ? (
              <Badge size="sm" variant="outline">
                {gt`${{ count: controlTower.sessions.length }} active`}
              </Badge>
            ) : null}
            {snapshot !== null ? (
              <Badge size="sm" variant="outline">
                {gt`Captured ${{ time: formatPersonalIsoTimestamp(snapshot.capturedAt) }}`}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {gt`Inspect active subagent threads and read-only host tmux or orca sessions on demand.`}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            render={<Link to="/agents" search={{ env: environmentId }} />}
          >
            <ExternalLinkIcon />
            <span>{gt`Open Control Tower`}</span>
          </Button>
          {supportsHostTasks ? (
            <Button
              size="xs"
              variant="outline"
              disabled={hostTasksQuery.isPending}
              onClick={() => hostTasksQuery.refresh()}
            >
              <RefreshCwIcon />
              <span>{hostTasksQuery.isPending ? gt`Refreshing…` : gt`Refresh`}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {!supportsHostTasks ? (
        <Alert variant="info" size="compact">
          <AlertDescription>
            {gt`Host task inspection is not available on this environment.`}
          </AlertDescription>
        </Alert>
      ) : hostTasksQuery.error !== null && snapshot === null ? (
        <Alert variant="error" size="compact">
          <AlertTitle>{gt`Could not inspect host tasks`}</AlertTitle>
          <AlertDescription>
            <span>{hostTasksQuery.error}</span>
            <div>
              <Button size="xs" variant="outline" onClick={() => hostTasksQuery.refresh()}>
                <RefreshCwIcon />
                <span>{gt`Retry`}</span>
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : snapshot === null ? (
        <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground" role="status">
          <Spinner className="size-3.5" />
          <span>{gt`Inspecting subagents and host sessions…`}</span>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="flex flex-col gap-2.5 rounded-lg border bg-background/50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <BotIcon className="size-3.5 text-muted-foreground" />
                <span>{gt`Subagent Threads`}</span>
              </div>
              <Badge size="sm" variant="outline">
                {snapshot.subagentThreads.length}
              </Badge>
            </div>

            {snapshot.subagentThreads.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {gt`No running or attention-needing threads.`}
              </p>
            ) : (
              <ul className="space-y-2">
                {snapshot.subagentThreads.map((thread) => (
                  <li key={thread.threadId}>
                    <button
                      type="button"
                      onClick={() =>
                        void navigate({
                          to: "/threads/$environmentId/$threadId",
                          params: { environmentId, threadId: thread.threadId },
                        })
                      }
                      className={cn(
                        "flex w-full cursor-pointer items-start justify-between gap-2 rounded-lg border p-2.5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        thread.needsAttention
                          ? "border-warning/50 bg-warning/5"
                          : "border-border/80 bg-card",
                      )}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5">
                          {thread.needsAttention ? (
                            <AlertTriangleIcon className="size-3.5 shrink-0 text-warning-foreground" />
                          ) : null}
                          <span className="truncate text-xs font-medium text-foreground">
                            {thread.title.trim() || thread.threadId}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge size="sm" variant={subagentStatusBadgeVariant(thread)}>
                            {thread.status}
                          </Badge>
                          {thread.provider ? (
                            <Badge size="sm" variant="outline">
                              {thread.provider}
                            </Badge>
                          ) : null}
                          {thread.needsAttention ? (
                            <Badge size="sm" variant="warning">
                              {gt`Needs attention`}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-2xs text-muted-foreground">
                          {formatPersonalIsoTimestamp(thread.updatedAt)}
                        </p>
                      </div>
                      <ExternalLinkIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-2.5 rounded-lg border bg-background/50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <TerminalIcon className="size-3.5 text-muted-foreground" />
                <span>{gt`Host tmux Sessions`}</span>
              </div>
              <Badge size="sm" variant="outline">
                {snapshot.tmuxSessions.length}
              </Badge>
            </div>

            {snapshot.tmuxSessions.length === 0 ? (
              <p className="text-xs text-muted-foreground">{gt`No active tmux sessions.`}</p>
            ) : (
              <ul className="space-y-2">
                {snapshot.tmuxSessions.map((session) => (
                  <li
                    key={session.name}
                    className="space-y-1 rounded-lg border border-border/80 bg-card p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs font-medium text-foreground">
                        {session.name}
                      </span>
                      <Badge size="sm" variant={session.attached ? "success" : "outline"}>
                        {session.attached ? gt`Attached` : gt`Detached`}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                      <span className="tabular-nums">
                        {gt`${plural(
                          { count: session.windows },
                          {
                            one: part`${{ count: session.windows }} window`,
                            other: part`${{ count: session.windows }} windows`,
                          },
                        )}`}
                      </span>
                      {session.createdAt ? (
                        <span>{formatPersonalIsoTimestamp(session.createdAt)}</span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-2.5 rounded-lg border bg-background/50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <LayersIcon className="size-3.5 text-muted-foreground" />
                <span>{gt`Host orca Sessions`}</span>
              </div>
              <Badge size="sm" variant="outline">
                {snapshot.orcaSessions.length}
              </Badge>
            </div>

            {snapshot.orcaSessions.length === 0 ? (
              <p className="text-xs text-muted-foreground">{gt`No active orca sessions.`}</p>
            ) : (
              <ul className="space-y-2">
                {snapshot.orcaSessions.map((session) => (
                  <li
                    key={session.id}
                    className="space-y-1 rounded-lg border border-border/80 bg-card p-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-xs font-medium text-foreground">
                        {session.title}
                      </span>
                      <Badge size="sm" variant={sessionStatusBadgeVariant(session.status)}>
                        {session.status}
                      </Badge>
                    </div>
                    {session.title !== session.id ? (
                      <p className="truncate font-mono text-2xs text-muted-foreground">
                        {session.id}
                      </p>
                    ) : null}
                    {session.updatedAt ? (
                      <p className="text-2xs text-muted-foreground">
                        {formatPersonalIsoTimestamp(session.updatedAt)}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

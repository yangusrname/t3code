import type {
  ControlTowerAgentSession,
  ControlTowerInterruptInput,
  ControlTowerSubagentNode,
  EnvironmentId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ActivityIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  OctagonXIcon,
  TerminalIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  buildSessionInterruptInput,
  buildSubagentInterruptInput,
  type ControlTowerSubagentTreeNode,
  groupControlTowerSessions,
  isControlTowerFailedStatus,
  isControlTowerRunningStatus,
  isControlTowerWaitingStatus,
  normalizeControlTowerTimestampMs,
} from "./controlTower.logic";

function statusBadgeVariant(
  status: string,
  needsAttention: boolean,
): "error" | "warning" | "info" | "secondary" | "outline" {
  if (isControlTowerFailedStatus(status)) return "error";
  if (needsAttention || isControlTowerWaitingStatus(status)) return "warning";
  if (isControlTowerRunningStatus(status)) return "info";
  return "secondary";
}

function formatUpdated(raw: string): string {
  const ms = normalizeControlTowerTimestampMs(raw);
  if (ms === null) return raw;
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function SubagentBranch({
  branches,
  depth,
  canOperate,
  interruptingKey,
  onInspectNode,
  onInterrupt,
}: {
  readonly branches: ReadonlyArray<ControlTowerSubagentTreeNode>;
  readonly depth: number;
  readonly canOperate: boolean;
  readonly interruptingKey: string | null;
  readonly onInspectNode: (node: ControlTowerSubagentNode) => void;
  readonly onInterrupt: (key: string, input: ControlTowerInterruptInput) => Promise<boolean>;
}) {
  const gt = useGT();
  if (branches.length === 0) return null;

  return (
    <ul
      className={depth > 0 ? "mt-1.5 space-y-1.5 border-s ps-3" : "mt-2 space-y-1.5 border-s ps-3"}
    >
      {branches.map((branch) => {
        const { node } = branch;
        const interruptInput = buildSubagentInterruptInput(node);
        const isInterrupting = interruptingKey === node.id;
        return (
          <li key={node.id} className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
              <button
                type="button"
                onClick={() => onInspectNode(node)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
              >
                <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {node.title.trim() || node.subagentId || node.id}
                    </span>
                    <Badge size="sm" variant={statusBadgeVariant(node.status, node.needsAttention)}>
                      {node.status}
                    </Badge>
                    {node.needsAttention ? (
                      <Badge size="sm" variant="warning">
                        {gt`Needs attention`}
                      </Badge>
                    ) : null}
                    {node.model ? (
                      <Badge size="sm" variant="outline">
                        {node.model}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                    <span>{gt`${{ count: node.toolCount }} tools`}</span>
                    {node.lastTool ? <span className="font-mono">{node.lastTool}</span> : null}
                    <span>{formatUpdated(node.updatedAt)}</span>
                  </div>
                </div>
              </button>
              <div className="flex items-center gap-1">
                <Button size="xs" variant="ghost" onClick={() => onInspectNode(node)}>
                  <span>{node.source === "hermes_subagent" ? gt`Tail & steer` : gt`Inspect`}</span>
                </Button>
                {interruptInput !== null && isControlTowerRunningStatus(node.status) ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={!canOperate || interruptingKey !== null}
                    onClick={() => void onInterrupt(node.id, interruptInput)}
                  >
                    <OctagonXIcon />
                    <span>{isInterrupting ? gt`Stopping…` : gt`Stop`}</span>
                  </Button>
                ) : null}
              </div>
            </div>
            <SubagentBranch
              branches={branch.children}
              depth={depth + 1}
              canOperate={canOperate}
              interruptingKey={interruptingKey}
              onInspectNode={onInspectNode}
              onInterrupt={onInterrupt}
            />
          </li>
        );
      })}
    </ul>
  );
}

export function ActiveAgentsTreeSection({
  environmentId,
  sessions,
  canOperate,
  interruptingKey,
  onInspectNode,
  onInterrupt,
}: {
  readonly environmentId: EnvironmentId;
  readonly sessions: ReadonlyArray<ControlTowerAgentSession>;
  readonly canOperate: boolean;
  readonly interruptingKey: string | null;
  readonly onInspectNode: (node: ControlTowerSubagentNode) => void;
  readonly onInterrupt: (key: string, input: ControlTowerInterruptInput) => Promise<boolean>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());

  const grouped = groupControlTowerSessions(sessions);

  const toggleExpanded = (id: string) => {
    setCollapsedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  return (
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex items-center gap-2">
          <ActivityIcon className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold text-foreground">
            <T>Active Agents & Tree</T>
          </h2>
          <Badge size="sm" variant="outline">
            {grouped.length}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {gt`Parent T3 threads, Hermes sessions, nested subagents, and background processes.`}
        </p>
      </div>

      {grouped.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">
          {gt`No active agents or subagents are running right now.`}
        </p>
      ) : (
        <ul className="space-y-3">
          {grouped.map(({ session, subagentTree, processes, activeCount }) => {
            const hasChildren = subagentTree.length > 0 || processes.length > 0;
            const expanded = !collapsedIds.has(session.id);
            const sessionInterrupt = buildSessionInterruptInput(session);
            const isInterrupting = interruptingKey === session.id;

            return (
              <li
                key={session.id}
                className={
                  session.needsAttention
                    ? "rounded-lg border border-warning/50 bg-warning/5 p-3.5"
                    : "rounded-lg border bg-background/60 p-3.5"
                }
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    {hasChildren ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={expanded ? gt`Collapse children` : gt`Expand children`}
                        onClick={() => toggleExpanded(session.id)}
                      >
                        {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                      </Button>
                    ) : (
                      <BotIcon className="mt-1 size-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {session.title.trim() || session.sessionId || session.id}
                        </span>
                        <Badge
                          size="sm"
                          variant={statusBadgeVariant(session.status, session.needsAttention)}
                        >
                          {session.status}
                        </Badge>
                        <Badge size="sm" variant="outline">
                          {session.source === "hermes" ? gt`Hermes` : gt`T3`}
                        </Badge>
                        {session.profileId ? (
                          <Badge size="sm" variant="secondary">
                            {session.profileId}
                          </Badge>
                        ) : null}
                        {activeCount > 0 ? (
                          <Badge size="sm" variant="info">
                            {gt`${{ count: activeCount }} active`}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                        {session.provider ? <span>{session.provider}</span> : null}
                        {session.model ? <span className="font-mono">{session.model}</span> : null}
                        <span>{formatUpdated(session.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {session.threadId !== null ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void navigate({
                            to: "/$environmentId/$threadId",
                            params: { environmentId, threadId: session.threadId! },
                          })
                        }
                      >
                        <ExternalLinkIcon />
                        <span>{gt`Open thread`}</span>
                      </Button>
                    ) : null}
                    {sessionInterrupt !== null && isControlTowerRunningStatus(session.status) ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canOperate || interruptingKey !== null}
                        onClick={() => void onInterrupt(session.id, sessionInterrupt)}
                      >
                        <OctagonXIcon />
                        <span>{isInterrupting ? gt`Stopping…` : gt`Interrupt`}</span>
                      </Button>
                    ) : null}
                  </div>
                </div>

                {hasChildren && expanded ? (
                  <div className="mt-2 space-y-2 ps-2">
                    <SubagentBranch
                      branches={subagentTree}
                      depth={0}
                      canOperate={canOperate}
                      interruptingKey={interruptingKey}
                      onInspectNode={onInspectNode}
                      onInterrupt={onInterrupt}
                    />
                    {processes.length > 0 ? (
                      <ul className="space-y-1.5 border-s ps-3">
                        {processes.map((proc) => {
                          const procInterrupt = buildSubagentInterruptInput(proc);
                          const isProcStopping = interruptingKey === proc.id;
                          return (
                            <li
                              key={proc.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2"
                            >
                              <button
                                type="button"
                                onClick={() => onInspectNode(proc)}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                              >
                                <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate font-mono text-xs font-medium text-foreground">
                                      {proc.title.trim() || proc.processId || proc.id}
                                    </span>
                                    <Badge
                                      size="sm"
                                      variant={statusBadgeVariant(proc.status, proc.needsAttention)}
                                    >
                                      {proc.status}
                                    </Badge>
                                    <Badge size="sm" variant="outline">
                                      {gt`Process`}
                                    </Badge>
                                  </div>
                                  <p className="text-2xs text-muted-foreground">
                                    {formatUpdated(proc.updatedAt)}
                                  </p>
                                </div>
                              </button>
                              {procInterrupt !== null ? (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={!canOperate || interruptingKey !== null}
                                  onClick={() => void onInterrupt(proc.id, procInterrupt)}
                                >
                                  <OctagonXIcon />
                                  <span>{isProcStopping ? gt`Killing…` : gt`Kill`}</span>
                                </Button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

import type {
  ControlTowerInterruptInput,
  ControlTowerSteerInput,
  ControlTowerSubagentNode,
  ControlTowerSubagentTailResult,
  EnvironmentId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ExternalLinkIcon,
  OctagonXIcon,
  RefreshCwIcon,
  SendIcon,
  TerminalIcon,
} from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import {
  buildSubagentInterruptInput,
  buildSubagentSteerInput,
  isControlTowerFailedStatus,
  isControlTowerRunningStatus,
  isControlTowerWaitingStatus,
  normalizeControlTowerTimestampMs,
} from "./controlTower.logic";

function statusVariant(node: ControlTowerSubagentNode): "error" | "warning" | "info" | "secondary" {
  if (isControlTowerFailedStatus(node.status)) return "error";
  if (node.needsAttention || isControlTowerWaitingStatus(node.status)) return "warning";
  if (isControlTowerRunningStatus(node.status)) return "info";
  return "secondary";
}

function formatUpdatedAt(raw: string): string {
  const ms = normalizeControlTowerTimestampMs(raw);
  if (ms === null) return raw;
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SubagentTailDrawer({
  environmentId,
  node,
  tail,
  tailLoading,
  tailError,
  canOperate,
  steering,
  interrupting,
  onClose,
  onRefreshTail,
  onSteer,
  onInterrupt,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: ControlTowerSubagentNode | null;
  readonly tail: ControlTowerSubagentTailResult | null;
  readonly tailLoading: boolean;
  readonly tailError: string | null;
  readonly canOperate: boolean;
  readonly steering: boolean;
  readonly interrupting: boolean;
  readonly onClose: () => void;
  readonly onRefreshTail: (node: ControlTowerSubagentNode) => void;
  readonly onSteer: (input: ControlTowerSteerInput) => Promise<boolean>;
  readonly onInterrupt: (input: ControlTowerInterruptInput) => Promise<boolean>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [steerText, setSteerText] = useState("");

  const isHermesTailSupported =
    node !== null && node.source === "hermes_subagent" && !!node.sessionId && !!node.subagentId;
  const steerInput = node !== null ? buildSubagentSteerInput(node, steerText) : null;
  const canSteer =
    node !== null &&
    canOperate &&
    node.acceptingSteer &&
    ((node.source === "t3_thread" && node.threadId !== null) || isHermesTailSupported);
  const interruptInput = node !== null ? buildSubagentInterruptInput(node) : null;

  const handleSendSteer = async () => {
    if (!canSteer || steering || steerInput === null) return;
    const ok = await onSteer(steerInput);
    if (ok) {
      setSteerText("");
    }
  };

  const handleInterrupt = async () => {
    if (!canOperate || interrupting || interruptInput === null) return;
    await onInterrupt(interruptInput);
  };

  return (
    <Sheet open={node !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <SheetPopup side="right">
        {node !== null ? (
          <>
            <SheetHeader>
              <div className="flex items-center gap-2 min-w-0">
                <TerminalIcon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1 truncate">
                  <SheetTitle>
                    {node.title.trim() || node.subagentId || node.processId || node.id}
                  </SheetTitle>
                </div>
              </div>
              <SheetDescription>
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant={statusVariant(node)}>
                    {node.status}
                  </Badge>
                  {node.model ? (
                    <Badge size="sm" variant="outline">
                      {node.model}
                    </Badge>
                  ) : null}
                  {node.profileId ? (
                    <Badge size="sm" variant="secondary">
                      {node.profileId}
                    </Badge>
                  ) : null}
                  <Badge size="sm" variant="outline">
                    {gt`${{ count: node.toolCount }} tools`}
                  </Badge>
                </span>
              </SheetDescription>
            </SheetHeader>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <div className="space-y-0.5">
                  {node.lastTool ? (
                    <p className="font-mono text-2xs">{gt`Last tool: ${{ tool: node.lastTool }}`}</p>
                  ) : null}
                  <p className="text-2xs">{gt`Updated ${{ time: formatUpdatedAt(node.updatedAt) }}`}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  {isHermesTailSupported ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={tailLoading}
                      onClick={() => onRefreshTail(node)}
                    >
                      <RefreshCwIcon />
                      <span>{tailLoading ? gt`Loading…` : gt`Refresh tail`}</span>
                    </Button>
                  ) : null}
                  {node.threadId !== null ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        onClose();
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: { environmentId, threadId: node.threadId! },
                        });
                      }}
                    >
                      <ExternalLinkIcon />
                      <span>{gt`Open thread`}</span>
                    </Button>
                  ) : null}
                </div>
              </div>

              {isHermesTailSupported ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      {gt`Live output tail`}
                    </span>
                    {tail?.truncated ? (
                      <Badge size="sm" variant="outline">
                        {gt`Truncated`}
                      </Badge>
                    ) : null}
                  </div>
                  {tailError !== null ? (
                    <Alert variant="error" size="compact">
                      <AlertTitle>{gt`Could not load tail`}</AlertTitle>
                      <AlertDescription>{tailError}</AlertDescription>
                    </Alert>
                  ) : tailLoading && tail === null ? (
                    <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
                      <Spinner className="size-3.5" />
                      <span>{gt`Fetching output on demand…`}</span>
                    </div>
                  ) : tail !== null && !tail.available ? (
                    <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
                      {gt`Output tail is not currently available for this subagent.`}
                    </p>
                  ) : (
                    <pre className="max-h-[420px] overflow-auto rounded-lg border bg-muted/50 p-3 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-foreground">
                      {tail?.text || gt`No output captured yet.`}
                    </pre>
                  )}
                </div>
              ) : (
                <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
                  {node.source === "hermes_process"
                    ? gt`Background process node. Use Kill process to terminate it.`
                    : gt`Open the linked thread to inspect its full timeline.`}
                </p>
              )}

              {canSteer ? (
                <div className="space-y-2 border-t pt-3">
                  <label className="text-xs font-medium text-foreground">{gt`Steer agent`}</label>
                  <div className="flex items-center gap-2">
                    <Input
                      value={steerText}
                      disabled={steering}
                      placeholder={gt`Send a steering instruction…`}
                      aria-label={gt`Steer instruction`}
                      onChange={(event) => setSteerText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && steerText.trim()) {
                          event.preventDefault();
                          void handleSendSteer();
                        }
                      }}
                    />
                    <Button
                      size="xs"
                      disabled={steering || !steerText.trim()}
                      onClick={() => void handleSendSteer()}
                    >
                      <SendIcon />
                      <span>{steering ? gt`Sending…` : gt`Steer`}</span>
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2 border-t px-6 py-4">
              <Button size="sm" variant="outline" onClick={onClose}>
                {gt`Close`}
              </Button>
              {interruptInput !== null ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={!canOperate || interrupting}
                  onClick={() => void handleInterrupt()}
                >
                  <OctagonXIcon />
                  <span>
                    {interrupting
                      ? gt`Stopping…`
                      : node.source === "hermes_process"
                        ? gt`Kill process`
                        : gt`Interrupt`}
                  </span>
                </Button>
              ) : null}
            </div>
          </>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}

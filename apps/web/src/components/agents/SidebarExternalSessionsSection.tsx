import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ControlTowerExternalSessionItem,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, EyeIcon, TerminalIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  buildAdoptSessionInput,
  externalSessionAdoptionState,
  formatExternalSessionSourceLabel,
  isExternalSessionReadOnly,
  sortExternalSessions,
} from "./controlTower.logic";

export function SidebarExternalSessionsSection({
  environmentId,
  onNavigate,
}: {
  readonly environmentId: EnvironmentId;
  readonly onNavigate?: () => void;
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
  const adoptSession = useAtomCommand(serverEnvironment.adoptControlTowerSession, {
    reportFailure: false,
  });
  const [adoptingId, setAdoptingId] = useState<string | null>(null);

  const sessions = sortExternalSessions(snapshotQuery.data?.externalSessions ?? []);

  const handleOpen = async (session: ControlTowerExternalSessionItem) => {
    if (session.adoptedThreadId !== null) {
      onNavigate?.();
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
    snapshotQuery.refresh();
    if (result.value.readOnlyWhileRunning) {
      toastManager.add({
        type: "info",
        title: gt`Opened in read-only mode`,
        description: gt`This external CLI session is still running live.`,
      });
    }
    onNavigate?.();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: result.value.threadId },
      ...(result.value.readOnlyWhileRunning ? { search: { externalReadOnly: true } } : {}),
    });
  };

  return (
    <div className="mt-2 space-y-1.5 px-1">
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1.5 text-2xs font-medium text-sidebar-muted-foreground">
          <TerminalIcon className="size-3" />
          <span>{gt`Discovered CLI sessions`}</span>
        </div>
        {snapshotQuery.data !== null ? (
          <Badge size="sm" variant="outline">
            {sessions.length}
          </Badge>
        ) : null}
      </div>

      {snapshotQuery.data === null && snapshotQuery.isPending ? (
        <div className="flex items-center gap-1.5 px-2 py-2 text-2xs text-sidebar-muted-foreground">
          <Spinner className="size-3" />
          <span>{gt`Scanning external sessions…`}</span>
        </div>
      ) : sessions.length === 0 ? (
        <p className="px-2 py-1 text-2xs text-sidebar-muted-foreground">
          {gt`No external CLI sessions discovered.`}
        </p>
      ) : (
        <ul className="space-y-1">
          {sessions.slice(0, 12).map((session) => {
            const state = externalSessionAdoptionState(session);
            const isAdopting = adoptingId === session.id;
            return (
              <li
                key={session.id}
                className="flex items-center justify-between gap-2 rounded-md border border-sidebar-border/80 bg-accent/30 px-2 py-1.5"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="truncate text-xs font-medium text-sidebar-foreground">
                    {session.title.trim() || session.sessionId}
                  </p>
                  <div className="flex flex-wrap items-center gap-1">
                    <Badge size="sm" variant="outline">
                      {formatExternalSessionSourceLabel(session.source)}
                    </Badge>
                    {isExternalSessionReadOnly(session) ? (
                      <Badge size="sm" variant="warning">
                        {gt`Read-only`}
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <Button
                  size="xs"
                  variant={state === "adopted" ? "ghost" : "outline"}
                  disabled={state !== "adopted" && (!canOperate || adoptingId !== null)}
                  onClick={() => void handleOpen(session)}
                >
                  {state === "read_only_live" ? <EyeIcon /> : <ExternalLinkIcon />}
                  <span>
                    {isAdopting
                      ? gt`Opening…`
                      : state === "adopted"
                        ? gt`Open`
                        : state === "read_only_live"
                          ? gt`Open read-only`
                          : gt`Open in T3`}
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

import type { ControlTowerExternalSessionItem, EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, FolderGit2Icon, EyeIcon, TerminalIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  externalSessionAdoptionState,
  formatExternalSessionSourceLabel,
  isExternalSessionReadOnly,
  normalizeControlTowerTimestampMs,
  sortExternalSessions,
} from "./controlTower.logic";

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

export function ExternalSessionsSection({
  environmentId,
  sessions,
  canOperate,
  adoptingId,
  onAdopt,
}: {
  readonly environmentId: EnvironmentId;
  readonly sessions: ReadonlyArray<ControlTowerExternalSessionItem>;
  readonly canOperate: boolean;
  readonly adoptingId: string | null;
  readonly onAdopt: (session: ControlTowerExternalSessionItem) => Promise<void>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const sorted = sortExternalSessions(sessions);

  return (
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex items-center gap-2">
          <TerminalIcon className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold text-foreground">
            <T>External CLI Sessions</T>
          </h2>
          <Badge size="sm" variant="outline">
            {sorted.length}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {gt`Discovered Claude Code, Codex, Pi, and Hermes sessions across this host.`}
        </p>
      </div>

      {sorted.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">
          {gt`No external CLI sessions discovered on this host.`}
        </p>
      ) : (
        <ul className="space-y-2.5">
          {sorted.map((session) => {
            const state = externalSessionAdoptionState(session);
            const isAdopting = adoptingId === session.id;

            return (
              <li
                key={session.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-background/60 p-3.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">
                      {session.title.trim() || session.sessionId}
                    </span>
                    <Badge size="sm" variant="outline">
                      {formatExternalSessionSourceLabel(session.source)}
                    </Badge>
                    {session.running ? (
                      <Badge size="sm" variant="info">
                        {gt`Running`}
                      </Badge>
                    ) : null}
                    {isExternalSessionReadOnly(session) ? (
                      <Badge size="sm" variant="warning">
                        {gt`Read-only while running`}
                      </Badge>
                    ) : null}
                    {session.livenessBadges.map((badge) => (
                      <Badge key={`${badge.kind}:${badge.id}`} size="sm" variant="secondary">
                        {badge.kind}: {badge.label}
                      </Badge>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                    {session.cwd ? <span className="truncate font-mono">{session.cwd}</span> : null}
                    {session.gitBranch ? (
                      <span className="inline-flex items-center gap-1">
                        <FolderGit2Icon className="size-3" />
                        {session.gitBranch}
                      </span>
                    ) : null}
                    <span>{formatUpdated(session.updatedAt)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {state === "adopted" && session.adoptedThreadId !== null ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: { environmentId, threadId: session.adoptedThreadId! },
                        })
                      }
                    >
                      <ExternalLinkIcon />
                      <span>{gt`Open thread`}</span>
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant={state === "read_only_live" ? "outline" : "default"}
                      disabled={!canOperate || adoptingId !== null}
                      onClick={() => void onAdopt(session)}
                    >
                      {state === "read_only_live" ? <EyeIcon /> : <ExternalLinkIcon />}
                      <span>
                        {isAdopting
                          ? gt`Opening…`
                          : state === "read_only_live"
                            ? gt`Open read-only`
                            : gt`Open in T3`}
                      </span>
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

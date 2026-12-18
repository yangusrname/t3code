import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { threadHasUnseenCompletion } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId, PersonalAgentSettings } from "@t3tools/contracts";
import {
  ArchiveIcon,
  ChevronDownIcon,
  HistoryIcon,
  PlusIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useState } from "react";
import { useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import hermesLogo from "../mcp/logos/hermes.png";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

interface SidebarPersonalAgentCardProps {
  readonly environmentId: EnvironmentId;
  readonly settings: PersonalAgentSettings;
  readonly thread: EnvironmentThreadShell | null;
  readonly historyThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeRouteThreadKey: string | null;
  readonly isActive: boolean;
  readonly isBusy: boolean;
  readonly canOperate: boolean;
  readonly environmentLabel: string | null;
  readonly onOpen: () => void;
  readonly onOpenHub?: () => void;
  readonly onNewConversation: () => void;
  readonly onSelectHistoryThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveHistoryThread: (thread: EnvironmentThreadShell) => void;
}

function formatCompactSessionTime(iso: string): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "";
  const diffSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSeconds < 60) return "now";
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function SidebarPersonalAgentCard({
  settings,
  thread,
  historyThreads,
  activeRouteThreadKey,
  isActive,
  isBusy,
  canOperate,
  environmentLabel,
  onOpen,
  onOpenHub,
  onNewConversation,
  onSelectHistoryThread,
  onArchiveHistoryThread,
}: SidebarPersonalAgentCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const [historyOpen, setHistoryOpen] = useState(false);

  const displayName = settings.displayName.trim() || "Hermes";
  const statusPill = thread ? resolveThreadStatusPill({ thread }) : null;
  const unread = thread !== null && threadHasUnseenCompletion(thread);
  const isConfigured = settings.enabled && (thread !== null || historyThreads.length > 0);
  const activeThreadTitle = thread?.title.trim() ?? "";
  const hasDistinctSessionTitle =
    activeThreadTitle.length > 0 && activeThreadTitle.toLowerCase() !== displayName.toLowerCase();

  const badgeLabel = isBusy
    ? gt`Connecting…`
    : statusPill
      ? messages(statusPill.label)
      : unread
        ? gt`Unread`
        : isConfigured
          ? gt`Online`
          : gt`Set up`;

  const dotClass = isBusy
    ? "bg-info"
    : statusPill
      ? statusPill.dotClass
      : unread
        ? "bg-success"
        : isConfigured
          ? "bg-success"
          : "bg-sidebar-muted-foreground/60";

  const pillClass = isBusy
    ? "text-info-foreground"
    : statusPill
      ? statusPill.colorClass
      : unread
        ? "text-success-foreground"
        : isConfigured
          ? "text-success-foreground"
          : "text-sidebar-muted-foreground";

  const subtitleText = hasDistinctSessionTitle
    ? activeThreadTitle
    : settings.subtitle.trim() ||
      (isConfigured
        ? environmentLabel
          ? gt`Personal agent · ${{ env: environmentLabel }}`
          : gt`Personal agent · Always on`
        : environmentLabel
          ? `${gt`Click to attach your personal Hermes agent`} · ${environmentLabel}`
          : gt`Click to attach your personal Hermes agent`);

  return (
    <div
      data-testid="sidebar-personal-agent-card"
      className={cn(
        "group/personal relative mt-2 overflow-hidden rounded-2xl border transition-all",
        isActive
          ? "border-sidebar-foreground/30 bg-gradient-to-br from-sidebar-row-active via-sidebar-control-surface to-sidebar-row-active/80 shadow-sm ring-1 ring-sidebar-foreground/10"
          : "border-sidebar-border bg-gradient-to-br from-sidebar-control-surface via-sidebar-control-surface to-sidebar-row-hover/65 shadow-xs hover:border-sidebar-foreground/20",
      )}
    >
      <button
        type="button"
        disabled={isBusy || (!isConfigured && !canOperate)}
        onClick={onOpen}
        className="flex w-full cursor-pointer items-center gap-3 px-3 py-3.5 text-left outline-none transition-colors hover:bg-sidebar-row-hover/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
      >
        <div
          className={cn(
            "relative flex size-11 shrink-0 items-center justify-center rounded-xl border bg-background/90 p-0.5 shadow-xs transition-colors",
            isActive ? "border-sidebar-foreground/25" : "border-sidebar-border/90",
          )}
        >
          <img
            src={hermesLogo}
            alt={displayName}
            draggable={false}
            className="size-full rounded-lg object-cover"
          />
          <span
            aria-hidden
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-sidebar",
              dotClass,
            )}
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-base font-semibold tracking-tight leading-tight text-sidebar-foreground">
              {displayName}
            </span>
            <span
              className={cn(
                "shrink-0 rounded-full bg-sidebar/80 px-2 py-0.5 text-2xs font-medium leading-none",
                pillClass,
              )}
            >
              {badgeLabel}
            </span>
          </div>
          <p className="mt-1.5 truncate text-xs leading-snug text-sidebar-muted-foreground">
            {subtitleText}
          </p>
        </div>
      </button>

      {isConfigured ? (
        <div className="flex items-center justify-between gap-1 border-t border-sidebar-border/60 bg-sidebar/35 px-2 py-1.5">
          <button
            type="button"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((open) => !open)}
            className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <HistoryIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{gt`Sessions`}</span>
            <span className="rounded-full bg-sidebar-border/70 px-1.5 py-0.5 text-2xs leading-none text-sidebar-foreground/80">
              {historyThreads.length}
            </span>
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5 shrink-0 transition-transform", historyOpen && "rotate-180")}
            />
          </button>

          <div className="flex shrink-0 items-center gap-0.5">
            {onOpenHub ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={gt`Open Personal Agent Hub`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenHub();
                      }}
                      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                    />
                  }
                >
                  <SlidersHorizontalIcon aria-hidden className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup side="right">{gt`Open Personal Agent Hub`}</TooltipPopup>
              </Tooltip>
            ) : null}

            {canOperate ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={gt`Start a fresh personal agent round`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onNewConversation();
                      }}
                      className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                    />
                  }
                >
                  <PlusIcon aria-hidden className="size-3.5" />
                  <span>{gt`New`}</span>
                </TooltipTrigger>
                <TooltipPopup side="right">{gt`Start a fresh personal agent round`}</TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        </div>
      ) : null}

      {isConfigured && historyOpen ? (
        <div
          data-testid="sidebar-personal-agent-history"
          className="max-h-56 overflow-y-auto border-t border-sidebar-border/60 bg-sidebar/25 px-1.5 py-1.5"
        >
          {historyThreads.length === 0 ? (
            <p className="px-2 py-2 text-xs text-sidebar-muted-foreground">
              {gt`No saved conversations yet`}
            </p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {historyThreads.map((session) => {
                const sessionKey = `${session.environmentId}:${session.id}`;
                const sessionStatus = resolveThreadStatusPill({ thread: session });
                const sessionUnread = threadHasUnseenCompletion(session);
                const isSelectedRoute = activeRouteThreadKey === sessionKey;
                const isCurrentActive = thread?.id === session.id;
                const sessionDotClass = sessionStatus
                  ? sessionStatus.dotClass
                  : sessionUnread
                    ? "bg-success"
                    : isCurrentActive
                      ? "bg-sidebar-foreground/70"
                      : "bg-sidebar-muted-foreground/35";
                const sessionTitle = session.title.trim() || displayName;
                const timeLabel = formatCompactSessionTime(session.updatedAt);
                const canArchiveSession = canOperate && threadRuntimeCanArchive(session.runtime);

                return (
                  <li key={sessionKey} className="group/session relative flex items-center">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onSelectHistoryThread(session)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-lg py-1.5 pr-2 pl-2 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50",
                        canArchiveSession &&
                          "group-hover/session:pr-8 group-focus-within/session:pr-8",
                        isSelectedRoute
                          ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
                          : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn("size-1.5 shrink-0 rounded-full", sessionDotClass)}
                      />
                      <span className="min-w-0 flex-1 truncate">{sessionTitle}</span>
                      {timeLabel ? (
                        <span
                          className={cn(
                            "shrink-0 text-2xs text-sidebar-muted-foreground",
                            canArchiveSession &&
                              "group-hover/session:hidden group-focus-within/session:hidden",
                          )}
                        >
                          {timeLabel}
                        </span>
                      ) : null}
                    </button>
                    {canArchiveSession ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              disabled={isBusy}
                              aria-label={gt`Archive thread`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onArchiveHistoryThread(session);
                              }}
                              className="absolute right-1 flex size-6 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 transition-opacity group-hover/session:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                            />
                          }
                        >
                          <ArchiveIcon aria-hidden className="size-3.5" />
                        </TooltipTrigger>
                        <TooltipPopup side="right">{gt`Archive thread`}</TooltipPopup>
                      </Tooltip>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadHasUnseenCompletion } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId, PersonalAgentSettings } from "@t3tools/contracts";
import { BotIcon, RotateCcwIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

interface SidebarPersonalAgentCardProps {
  readonly environmentId: EnvironmentId;
  readonly settings: PersonalAgentSettings;
  readonly thread: EnvironmentThreadShell | null;
  readonly isActive: boolean;
  readonly isBusy: boolean;
  readonly canOperate: boolean;
  readonly environmentLabel: string | null;
  readonly onOpen: () => void;
  readonly onRollover: () => void;
}

export function SidebarPersonalAgentCard({
  settings,
  thread,
  isActive,
  isBusy,
  canOperate,
  environmentLabel,
  onOpen,
  onRollover,
}: SidebarPersonalAgentCardProps) {
  const gt = useGT();
  const messages = useMessages();

  const displayName = settings.displayName.trim() || "Hermes";
  const statusPill = thread ? resolveThreadStatusPill({ thread }) : null;
  const unread = thread !== null && threadHasUnseenCompletion(thread);
  const isConfigured = settings.enabled && thread !== null;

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

  const subtitleText =
    settings.subtitle.trim() ||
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
        "group/personal relative mt-1.5 rounded-xl border transition-colors",
        isActive
          ? "border-sidebar-foreground/25 bg-sidebar-row-active shadow-xs"
          : "border-sidebar-border/80 bg-sidebar-control-surface hover:border-sidebar-border hover:bg-sidebar-row-hover",
      )}
    >
      <button
        type="button"
        disabled={isBusy || (!isConfigured && !canOperate)}
        onClick={onOpen}
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
      >
        <div
          className={cn(
            "relative flex size-9 shrink-0 items-center justify-center rounded-lg border transition-colors",
            isActive
              ? "border-sidebar-foreground/20 bg-sidebar text-sidebar-foreground"
              : "border-sidebar-border/80 bg-sidebar/80 text-sidebar-foreground/90",
          )}
        >
          <BotIcon aria-hidden className="size-4" />
          <span
            aria-hidden
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-sidebar",
              dotClass,
            )}
          />
        </div>

        <div className="min-w-0 flex-1 pr-6">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-semibold leading-tight text-sidebar-foreground">
              {displayName}
            </span>
            <span
              className={cn(
                "shrink-0 rounded-full bg-sidebar/75 px-1.5 py-0.5 text-2xs font-medium leading-none",
                pillClass,
              )}
            >
              {badgeLabel}
            </span>
          </div>
          <p className="mt-1 truncate text-xs leading-snug text-sidebar-muted-foreground">
            {subtitleText}
          </p>
        </div>
      </button>

      {isConfigured && canOperate ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                disabled={isBusy}
                aria-label={gt`Start a fresh personal agent round`}
                onClick={(event) => {
                  event.stopPropagation();
                  onRollover();
                }}
                className="absolute top-2 right-2 flex size-6 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground opacity-70 transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
              />
            }
          >
            <RotateCcwIcon aria-hidden className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="right">{gt`Start fresh round`}</TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}

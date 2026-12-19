import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type PersonalSkillSource,
  type PersonalSkillSummary,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  LockIcon,
  RefreshCwIcon,
  SaveIcon,
  SearchIcon,
  Trash2Icon,
  Undo2Icon,
  UnlockIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatPersonalTimestamp, isPersonalAgentHubError } from "./personalAgentHub.logic";
import { PersonalSkillsHubPanel } from "./PersonalSkillsHubPanel";

type SkillSourceFilter = "all" | PersonalSkillSource;
type SkillsSubTab = "installed" | "hub";

function sourceBadgeVariant(source: PersonalSkillSource): "info" | "secondary" | "outline" {
  if (source === "hermes") return "info";
  if (source === "project") return "secondary";
  return "outline";
}

function SkillDetailPane({
  environmentId,
  profileId,
  skillId,
  canOperate,
  onSkillsChanged,
  onRequestUninstall,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly skillId: string;
  readonly canOperate: boolean;
  readonly onSkillsChanged: () => void;
  readonly onRequestUninstall: (skill: PersonalSkillSummary) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const detailQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentSkillDetail({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), id: skillId },
    }),
  );
  const saveSkill = useAtomCommand(serverEnvironment.savePersonalAgentSkill, {
    reportFailure: false,
  });
  const setSkillLock = useAtomCommand(serverEnvironment.setPersonalAgentSkillLock, {
    reportFailure: false,
  });

  const [loadedEtag, setLoadedEtag] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [togglingLock, setTogglingLock] = useState(false);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [pendingReload, setPendingReload] = useState(false);

  const detail = detailQuery.data;

  if (detail !== null && loadedEtag === null) {
    setLoadedEtag(detail.etag);
    setDraftContent(detail.content);
  } else if (detail !== null && detail.etag !== loadedEtag) {
    const isLocallyDirty = draftContent !== detail.content;
    if (pendingReload || !isLocallyDirty) {
      setLoadedEtag(detail.etag);
      setDraftContent(detail.content);
      setConflictMessage(null);
      setPendingReload(false);
    }
  }

  if (detailQuery.error !== null && detail === null) {
    return (
      <div className="rounded-xl border bg-card p-5">
        <Alert variant="error">
          <AlertTitle>{gt`Could not load skill`}</AlertTitle>
          <AlertDescription>
            <span>{detailQuery.error}</span>
            <div>
              <Button size="xs" variant="outline" onClick={() => detailQuery.refresh()}>
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (detail === null) {
    return (
      <div
        className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
        role="status"
      >
        <Spinner className="size-4" />
        <span>
          <T>
            Loading <Var>SKILL.md</Var>…
          </T>
        </span>
      </div>
    );
  }

  const isDirty = draftContent !== detail.content;
  const staleOnServer = detail.etag !== loadedEtag;
  const isReadOnly = detail.locked || !canOperate;
  const lineCount = draftContent.length === 0 ? 0 : draftContent.split("\n").length;
  const sourceLabel =
    detail.source === "hermes" ? gt`Hermes` : detail.source === "project" ? gt`Project` : gt`User`;

  const handleReload = () => {
    setConflictMessage(null);
    setLoadedEtag(detail.etag);
    setDraftContent(detail.content);
    setPendingReload(true);
    detailQuery.refresh();
  };

  const handleToggleLock = async () => {
    if (!canOperate || saving || togglingLock) return;
    const nextLocked = !detail.locked;
    setTogglingLock(true);
    const result = await setSkillLock({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        id: detail.id,
        locked: nextLocked,
      },
    });
    setTogglingLock(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update skill lock`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    detailQuery.refresh();
    onSkillsChanged();
    toastManager.add({
      type: "success",
      title: nextLocked ? gt`Skill locked` : gt`Skill unlocked`,
    });
  };

  const handleSave = async () => {
    if (isReadOnly || saving || togglingLock) return;
    setSaving(true);
    setConflictMessage(null);
    const result = await saveSkill({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        id: detail.id,
        content: draftContent,
        expectedEtag: loadedEtag ?? detail.etag,
      },
    });
    setSaving(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const message = thrownErrorMessage(error, m) ?? gt`Could not save SKILL.md.`;
        if (isPersonalAgentHubError(error) && error.code === "conflict") {
          setConflictMessage(message);
        } else {
          toastManager.add({
            type: "error",
            title: gt`Failed to save SKILL.md`,
            description: message,
          });
        }
      }
      return;
    }
    setLoadedEtag(result.value.etag);
    setDraftContent(result.value.content);
    detailQuery.refresh();
    onSkillsChanged();
    toastManager.add({
      type: "success",
      title: gt`Skill saved`,
    });
  };

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-base font-semibold text-foreground">{detail.name}</h3>
            <Badge size="sm" variant={sourceBadgeVariant(detail.source)}>
              {sourceLabel}
            </Badge>
            {detail.category ? (
              <Badge size="sm" variant="outline">
                {detail.category}
              </Badge>
            ) : null}
            {detail.locked ? (
              <Badge size="sm" variant="warning">
                {gt`Locked`}
              </Badge>
            ) : null}
            {isDirty ? (
              <Badge size="sm" variant="warning">
                {gt`Unsaved changes`}
              </Badge>
            ) : null}
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground">{detail.path}</p>
          {detail.mtimeMs > 0 ? (
            <p className="text-xs text-muted-foreground">
              {gt`Updated ${{ time: formatPersonalTimestamp(detail.mtimeMs) }}`}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={detailQuery.isPending || saving || togglingLock}
            onClick={handleReload}
          >
            <RefreshCwIcon />
            <span>{gt`Reload`}</span>
          </Button>
          <Button
            size="xs"
            variant={detail.locked ? "secondary" : "outline"}
            disabled={!canOperate || saving || togglingLock}
            onClick={() => void handleToggleLock()}
          >
            {detail.locked ? <UnlockIcon /> : <LockIcon />}
            <span>{detail.locked ? gt`Unlock` : gt`Lock`}</span>
          </Button>
          {detail.source === "hermes" && !detail.locked ? (
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={!canOperate || saving || togglingLock}
              onClick={() => onRequestUninstall(detail)}
            >
              <Trash2Icon />
              <span>{gt`Uninstall`}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {conflictMessage !== null || staleOnServer ? (
        <Alert variant="warning" size="compact">
          <AlertTitle>{gt`SKILL.md changed on disk`}</AlertTitle>
          <AlertDescription>
            {conflictMessage ??
              gt`A newer version was saved outside this editor. Reload to sync before saving.`}
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="warning-outline" onClick={handleReload}>
              <RefreshCwIcon />
              {gt`Reload`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {detail.locked ? (
        <Alert variant="info" size="compact">
          <AlertDescription>
            {gt`This skill is locked to prevent edits. Unlock it above to modify SKILL.md.`}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            <T>
              <Var>SKILL.md</Var> definition
            </T>
          </span>
          <span className="tabular-nums">
            {gt`${{ chars: draftContent.length }} chars · ${{ lines: lineCount }} lines`}
          </span>
        </div>

        <textarea
          aria-label={gt`SKILL.md editor`}
          rows={18}
          readOnly={isReadOnly}
          disabled={saving}
          value={draftContent}
          onChange={(event) => setDraftContent(event.target.value)}
          placeholder={gt`Write YAML frontmatter and markdown skill instructions…`}
          className="min-h-80 w-full resize-y rounded-lg border border-input bg-background p-3.5 font-mono text-sm leading-relaxed text-foreground outline-none transition-shadow placeholder:text-placeholder read-only:bg-muted/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-64 dark:bg-input/32"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <span className="text-xs text-muted-foreground">
          {!canOperate
            ? gt`Read-only permission`
            : detail.locked
              ? gt`Locked skills are read-only`
              : gt`Saves atomically with conflict detection.`}
        </span>
        <div className="flex items-center gap-2">
          {!isReadOnly && isDirty ? (
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setConflictMessage(null);
                setDraftContent(detail.content);
              }}
            >
              <Undo2Icon />
              <span>{gt`Discard`}</span>
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={isReadOnly || !isDirty || saving}
            onClick={() => void handleSave()}
          >
            <SaveIcon />
            <span>{saving ? gt`Saving…` : gt`Save SKILL.md`}</span>
          </Button>
        </div>
      </div>
    </section>
  );
}

export function PersonalSkillsTab({
  environmentId,
  profileId,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const overviewQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentHubOverview({ environmentId, input: {} }),
  );
  const skillsQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentSkills({
      environmentId,
      input: profileId ? { profileId } : {},
    }),
  );
  const toggleSkill = useAtomCommand(serverEnvironment.togglePersonalAgentSkill, {
    reportFailure: false,
  });
  const setSkillLock = useAtomCommand(serverEnvironment.setPersonalAgentSkillLock, {
    reportFailure: false,
  });
  const uninstallSkill = useAtomCommand(serverEnvironment.uninstallPersonalAgentSkill, {
    reportFailure: false,
  });

  const [subTab, setSubTab] = useState<SkillsSubTab>("installed");
  const [searchQuery, setSearchQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SkillSourceFilter>("all");
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [busySkillId, setBusySkillId] = useState<string | null>(null);
  const [pendingUninstall, setPendingUninstall] = useState<PersonalSkillSummary | null>(null);
  const [uninstalling, setUninstalling] = useState(false);

  const supportsSkillHub = overviewQuery.data?.capabilities.supportsSkillHub ?? false;
  const overviewLoading = overviewQuery.data === null && overviewQuery.isPending;

  const handleConfirmUninstall = async () => {
    if (!canOperate || uninstalling || pendingUninstall === null) return;
    if (pendingUninstall.source !== "hermes" || pendingUninstall.locked) return;

    const target = pendingUninstall;
    setUninstalling(true);
    const result = await uninstallSkill({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), name: target.name },
    });
    setUninstalling(false);

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to uninstall ${{ name: target.name }}`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }

    if (!result.value.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not uninstall ${{ name: target.name }}`,
        description: result.value.detail,
      });
      return;
    }

    setPendingUninstall(null);
    if (selectedSkillId === target.id) {
      setSelectedSkillId(null);
    }
    skillsQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Uninstalled ${{ name: target.name }}`,
      description: result.value.detail,
    });
  };

  const allSkills = skillsQuery.data?.skills ?? [];
  const trimmedSearch = searchQuery.trim().toLowerCase();
  const filteredSkills = allSkills.filter((skill) => {
    if (sourceFilter !== "all" && skill.source !== sourceFilter) return false;
    if (!trimmedSearch) return true;
    return (
      skill.name.toLowerCase().includes(trimmedSearch) ||
      skill.description.toLowerCase().includes(trimmedSearch) ||
      skill.category.toLowerCase().includes(trimmedSearch)
    );
  });

  const sourceFilters: ReadonlyArray<{
    readonly id: SkillSourceFilter;
    readonly label: string;
    readonly count: number;
  }> = [
    { id: "all", label: gt`All`, count: allSkills.length },
    {
      id: "hermes",
      label: gt`Hermes`,
      count: allSkills.filter((skill) => skill.source === "hermes").length,
    },
    {
      id: "user",
      label: gt`User`,
      count: allSkills.filter((skill) => skill.source === "user").length,
    },
    {
      id: "project",
      label: gt`Project`,
      count: allSkills.filter((skill) => skill.source === "project").length,
    },
  ];

  const handleToggleEnabled = async (skill: PersonalSkillSummary, enabled: boolean) => {
    if (!canOperate || busySkillId !== null || uninstalling) return;
    setBusySkillId(skill.id);
    const result = await toggleSkill({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), id: skill.id, enabled },
    });
    setBusySkillId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update skill`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    skillsQuery.refresh();
    toastManager.add({
      type: "success",
      title: enabled ? gt`Enabled ${{ name: skill.name }}` : gt`Disabled ${{ name: skill.name }}`,
    });
  };

  const handleToggleLock = async (skill: PersonalSkillSummary) => {
    if (!canOperate || busySkillId !== null || uninstalling) return;
    const nextLocked = !skill.locked;
    setBusySkillId(skill.id);
    const result = await setSkillLock({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), id: skill.id, locked: nextLocked },
    });
    setBusySkillId(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update skill lock`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    skillsQuery.refresh();
    toastManager.add({
      type: "success",
      title: nextLocked ? gt`Locked ${{ name: skill.name }}` : gt`Unlocked ${{ name: skill.name }}`,
    });
  };

  const activeSkillExists =
    selectedSkillId !== null && allSkills.some((skill) => skill.id === selectedSkillId);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-foreground">{gt`Skills Studio`}</h2>
            {skillsQuery.data !== null ? <Badge variant="outline">{allSkills.length}</Badge> : null}
            {!canOperate ? <Badge variant="outline">{gt`Read-only`}</Badge> : null}
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Inspect, toggle, lock, and edit <Var>SKILL.md</Var> workflows or browse Skills Hub
              packages.
            </T>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            aria-label={gt`Skills view`}
            size="xs"
            value={[subTab]}
            onValueChange={(next) => {
              if (next[0] === "installed" || next[0] === "hub") {
                setSubTab(next[0]);
              }
            }}
          >
            <Toggle value="installed">{gt`Installed`}</Toggle>
            <Toggle value="hub">{gt`Hub Market`}</Toggle>
          </ToggleGroup>

          {subTab === "installed" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => skillsQuery.refresh()}
              disabled={skillsQuery.isPending}
            >
              <RefreshCwIcon />
              <span>{gt`Refresh`}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {subTab === "hub" ? (
        <PersonalSkillsHubPanel
          environmentId={environmentId}
          profileId={profileId}
          canOperate={canOperate}
          supportsSkillHub={supportsSkillHub}
          overviewLoading={overviewLoading}
          onInstalled={() => skillsQuery.refresh()}
        />
      ) : skillsQuery.error !== null && skillsQuery.data === null ? (
        <Alert variant="error">
          <AlertTitle>{gt`Could not load skills`}</AlertTitle>
          <AlertDescription>
            <span>{skillsQuery.error}</span>
            <div>
              <Button size="xs" variant="outline" onClick={() => skillsQuery.refresh()}>
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : skillsQuery.data === null ? (
        <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground" role="status">
          <Spinner className="size-4" />
          <span>{gt`Loading skills…`}</span>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-3">
            <div className="relative flex min-w-52 flex-1 items-center sm:max-w-72">
              <Input
                size="sm"
                type="search"
                value={searchQuery}
                placeholder={gt`Search skills…`}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>

            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label={gt`Source filter`}
            >
              {sourceFilters.map((filter) => (
                <Button
                  key={filter.id}
                  size="xs"
                  variant={sourceFilter === filter.id ? "secondary" : "outline"}
                  onClick={() => setSourceFilter(filter.id)}
                >
                  <span>{filter.label}</span>
                  <span className="text-muted-foreground tabular-nums">{filter.count}</span>
                </Button>
              ))}
            </div>
          </div>

          <div className="grid items-start gap-5 lg:grid-cols-12">
            <div className="overflow-hidden rounded-xl border bg-card lg:col-span-5">
              {filteredSkills.length === 0 ? (
                <div className="p-6">
                  <Empty size="compact">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <WrenchIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        {allSkills.length === 0 ? gt`No skills found` : gt`No matching skills`}
                      </EmptyTitle>
                      <EmptyDescription>
                        {allSkills.length === 0
                          ? gt`Skills from ~/.hermes/skills, ~/.agents/skills, and workspace .agents/skills will appear here.`
                          : gt`Try clearing your search or switching the source filter.`}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </div>
              ) : (
                <ul className="divide-y divide-border/70">
                  {filteredSkills.map((skill) => {
                    const isSelected = selectedSkillId === skill.id;
                    const isBusy = busySkillId === skill.id;
                    const sourceLabel =
                      skill.source === "hermes"
                        ? gt`Hermes`
                        : skill.source === "project"
                          ? gt`Project`
                          : gt`User`;
                    const canUninstall = skill.source === "hermes" && !skill.locked;

                    return (
                      <li
                        key={skill.id}
                        className={cn(
                          "flex items-start justify-between gap-3 px-4 py-3 transition-colors",
                          isSelected ? "bg-accent/55" : "hover:bg-accent/30",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedSkillId(skill.id)}
                          className="min-w-0 flex-1 cursor-pointer space-y-1 text-left outline-none focus-visible:underline"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {skill.name}
                            </span>
                            <Badge size="sm" variant={sourceBadgeVariant(skill.source)}>
                              {sourceLabel}
                            </Badge>
                            {skill.category ? (
                              <Badge size="sm" variant="outline">
                                {skill.category}
                              </Badge>
                            ) : null}
                          </div>
                          {skill.description ? (
                            <p className="line-clamp-2 text-xs text-muted-foreground">
                              {skill.description}
                            </p>
                          ) : null}
                          <div className="flex items-center gap-3 text-xs text-muted-foreground">
                            <span className="tabular-nums">
                              {gt`${{ count: skill.usageCount }} uses`}
                            </span>
                            {skill.locked ? (
                              <span className="inline-flex items-center gap-1 text-warning-foreground">
                                <LockIcon className="size-3" />
                                <span>{gt`Locked`}</span>
                              </span>
                            ) : null}
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                          {canUninstall ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost-destructive"
                                    aria-label={gt`Uninstall ${{ name: skill.name }}`}
                                    disabled={!canOperate || busySkillId !== null || uninstalling}
                                    onClick={() => setPendingUninstall(skill)}
                                  />
                                }
                              >
                                <Trash2Icon />
                              </TooltipTrigger>
                              <TooltipPopup>{gt`Uninstall skill`}</TooltipPopup>
                            </Tooltip>
                          ) : null}

                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  size="icon-xs"
                                  variant={skill.locked ? "secondary" : "ghost"}
                                  aria-label={
                                    skill.locked
                                      ? gt`Unlock ${{ name: skill.name }}`
                                      : gt`Lock ${{ name: skill.name }}`
                                  }
                                  disabled={!canOperate || busySkillId !== null || uninstalling}
                                  onClick={() => void handleToggleLock(skill)}
                                />
                              }
                            >
                              {isBusy ? (
                                <Spinner className="size-3.5" />
                              ) : skill.locked ? (
                                <LockIcon />
                              ) : (
                                <UnlockIcon />
                              )}
                            </TooltipTrigger>
                            <TooltipPopup>
                              {skill.locked ? gt`Unlock SKILL.md` : gt`Lock SKILL.md`}
                            </TooltipPopup>
                          </Tooltip>

                          <Switch
                            size="sm"
                            checked={skill.enabled}
                            disabled={!canOperate || busySkillId !== null || uninstalling}
                            aria-label={gt`Toggle ${{ name: skill.name }}`}
                            onCheckedChange={(checked) => void handleToggleEnabled(skill, checked)}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="lg:col-span-7">
              {activeSkillExists && selectedSkillId !== null ? (
                <SkillDetailPane
                  key={selectedSkillId}
                  environmentId={environmentId}
                  profileId={profileId}
                  skillId={selectedSkillId}
                  canOperate={canOperate}
                  onSkillsChanged={() => skillsQuery.refresh()}
                  onRequestUninstall={(skill) => setPendingUninstall(skill)}
                />
              ) : (
                <div className="rounded-xl border bg-card p-6">
                  <Empty size="compact">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <SearchIcon />
                      </EmptyMedia>
                      <EmptyTitle>{gt`Select a skill`}</EmptyTitle>
                      <EmptyDescription>
                        <T>
                          Choose a skill from the list to inspect or edit its <Var>SKILL.md</Var>{" "}
                          instructions.
                        </T>
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      <AlertDialog
        open={pendingUninstall !== null}
        onOpenChange={(open) => {
          if (!open && !uninstalling) {
            setPendingUninstall(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingUninstall !== null
                ? gt`Uninstall ${{ name: pendingUninstall.name }}?`
                : gt`Uninstall skill?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingUninstall !== null ? (
                <T>
                  This runs <Var>hermes skills uninstall</Var> for{" "}
                  <Var>{pendingUninstall.name}</Var> and removes it from your Hermes skills
                  directory.
                </T>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={uninstalling} />}>
              {gt`Cancel`}
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={!canOperate || uninstalling || pendingUninstall === null}
              onClick={() => void handleConfirmUninstall()}
            >
              {uninstalling ? <Spinner className="size-3.5" /> : <Trash2Icon />}
              <span>{uninstalling ? gt`Uninstalling…` : gt`Uninstall`}</span>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

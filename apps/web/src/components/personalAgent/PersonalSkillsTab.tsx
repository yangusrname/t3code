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
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatPersonalTimestamp, isPersonalAgentHubError } from "./personalAgentHub.logic";

type SkillSourceFilter = "all" | PersonalSkillSource;

function sourceBadgeVariant(source: PersonalSkillSource): "info" | "secondary" | "outline" {
  if (source === "hermes") return "info";
  if (source === "project") return "secondary";
  return "outline";
}

function SkillDetailPane({
  environmentId,
  skillId,
  canOperate,
  onSkillsChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly skillId: string;
  readonly canOperate: boolean;
  readonly onSkillsChanged: () => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const detailQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentSkillDetail({
      environmentId,
      input: { id: skillId },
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

export function PersonalSkillsTab({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const skillsQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentSkills({ environmentId, input: {} }),
  );
  const toggleSkill = useAtomCommand(serverEnvironment.togglePersonalAgentSkill, {
    reportFailure: false,
  });
  const setSkillLock = useAtomCommand(serverEnvironment.setPersonalAgentSkillLock, {
    reportFailure: false,
  });

  const [searchQuery, setSearchQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SkillSourceFilter>("all");
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [busySkillId, setBusySkillId] = useState<string | null>(null);

  if (skillsQuery.error !== null && skillsQuery.data === null) {
    return (
      <div className="p-6">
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
      </div>
    );
  }

  if (skillsQuery.data === null) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground" role="status">
        <Spinner className="size-4" />
        <span>{gt`Loading skills…`}</span>
      </div>
    );
  }

  const allSkills = skillsQuery.data.skills;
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
    if (!canOperate || busySkillId !== null) return;
    setBusySkillId(skill.id);
    const result = await toggleSkill({
      environmentId,
      input: { id: skill.id, enabled },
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
    if (!canOperate || busySkillId !== null) return;
    const nextLocked = !skill.locked;
    setBusySkillId(skill.id);
    const result = await setSkillLock({
      environmentId,
      input: { id: skill.id, locked: nextLocked },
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
            <Badge variant="outline">{allSkills.length}</Badge>
            {!canOperate ? <Badge variant="outline">{gt`Read-only`}</Badge> : null}
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Inspect, toggle, lock, and edit <Var>SKILL.md</Var> workflows across Hermes, user, and
              project directories.
            </T>
          </p>
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={() => skillsQuery.refresh()}
          disabled={skillsQuery.isPending}
        >
          <RefreshCwIcon />
          <span>{gt`Refresh`}</span>
        </Button>
      </div>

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

                    <div className="flex shrink-0 items-center gap-2 pt-0.5">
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
                              disabled={!canOperate || busySkillId !== null}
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
                        disabled={!canOperate || busySkillId !== null}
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
              skillId={selectedSkillId}
              canOperate={canOperate}
              onSkillsChanged={() => skillsQuery.refresh()}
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
    </div>
  );
}

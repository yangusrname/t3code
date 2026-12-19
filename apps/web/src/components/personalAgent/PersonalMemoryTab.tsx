import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type PersonalAgentMemoryScope,
  type PersonalAgentMemorySection,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  SearchIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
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
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { isPersonalAgentHubError } from "./personalAgentHub.logic";

function MemorySectionCard({
  environmentId,
  profileId,
  section,
  canOperate,
  searchQuery,
  onRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly section: PersonalAgentMemorySection;
  readonly canOperate: boolean;
  readonly searchQuery: string;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const saveDocument = useAtomCommand(serverEnvironment.savePersonalAgentMemoryDocument, {
    reportFailure: false,
  });
  const upsertEntry = useAtomCommand(serverEnvironment.upsertPersonalAgentMemoryEntry, {
    reportFailure: false,
  });
  const deleteEntry = useAtomCommand(serverEnvironment.deletePersonalAgentMemoryEntry, {
    reportFailure: false,
  });

  const [mode, setMode] = useState<"cards" | "raw">("cards");
  const [newEntryText, setNewEntryText] = useState("");
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingText, setEditingText] = useState("");
  const [loadedEtag, setLoadedEtag] = useState<string>(section.etag);
  const [rawDraft, setRawDraft] = useState<string>(section.raw);
  const [busy, setBusy] = useState(false);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);

  if (section.etag !== loadedEtag) {
    const rawDirty = rawDraft !== section.raw;
    if (!rawDirty || mode === "cards") {
      setLoadedEtag(section.etag);
      setRawDraft(section.raw);
      setConflictMessage(null);
    }
  }

  const fileLabel = section.scope === "memory" ? "MEMORY.md" : "USER.md";
  const subtitleLabel =
    section.scope === "memory" ? gt`Agent memory & durable facts` : gt`User profile & preferences`;

  const ratio = section.charLimit > 0 ? section.charCount / section.charLimit : 0;
  const percent = Math.min(100, Math.round(ratio * 100));
  const isOverLimit = section.charLimit > 0 && section.charCount >= section.charLimit;
  const isNearLimit = !isOverLimit && ratio >= 0.85;

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const indexedEntries = section.entries.map((entry, index) => ({ entry, index }));
  const filteredEntries = trimmedSearch
    ? indexedEntries.filter(({ entry }) => entry.content.toLowerCase().includes(trimmedSearch))
    : indexedEntries;

  const isRawDirty = rawDraft !== section.raw;
  const staleRawOnServer = section.etag !== loadedEtag;

  const handleFailure = (cause: unknown, fallbackTitle: string) => {
    const message = thrownErrorMessage(cause, m) ?? gt`Please try again.`;
    if (isPersonalAgentHubError(cause) && cause.code === "conflict") {
      setConflictMessage(message);
      return;
    }
    toastManager.add({
      type: "error",
      title: fallbackTitle,
      description: message,
    });
  };

  const handleAddEntry = async () => {
    const content = newEntryText.trim();
    if (!canOperate || busy || !content) return;
    setBusy(true);
    setConflictMessage(null);
    const result = await upsertEntry({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        scope: section.scope,
        content,
        expectedEtag: section.etag,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        handleFailure(squashAtomCommandFailure(result), gt`Failed to add memory entry`);
      }
      return;
    }
    setNewEntryText("");
    onRefresh();
    toastManager.add({ type: "success", title: gt`Memory entry added` });
  };

  const handleSaveEdit = async (index: number) => {
    const content = editingText.trim();
    if (!canOperate || busy || !content) return;
    setBusy(true);
    setConflictMessage(null);
    const result = await upsertEntry({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        scope: section.scope,
        index,
        content,
        expectedEtag: section.etag,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        handleFailure(squashAtomCommandFailure(result), gt`Failed to update memory entry`);
      }
      return;
    }
    setEditingIndex(null);
    setEditingText("");
    onRefresh();
    toastManager.add({ type: "success", title: gt`Memory entry updated` });
  };

  const handleDeleteEntry = async (index: number) => {
    if (!canOperate || busy) return;
    setBusy(true);
    setConflictMessage(null);
    const result = await deleteEntry({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        scope: section.scope,
        index,
        expectedEtag: section.etag,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        handleFailure(squashAtomCommandFailure(result), gt`Failed to delete memory entry`);
      }
      return;
    }
    if (editingIndex === index) {
      setEditingIndex(null);
      setEditingText("");
    }
    onRefresh();
    toastManager.add({ type: "success", title: gt`Memory entry deleted` });
  };

  const handleSaveRaw = async () => {
    if (!canOperate || busy) return;
    setBusy(true);
    setConflictMessage(null);
    const result = await saveDocument({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        scope: section.scope,
        raw: rawDraft,
        expectedEtag: loadedEtag,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        handleFailure(squashAtomCommandFailure(result), gt`Failed to save ${{ file: fileLabel }}`);
      }
      return;
    }
    const nextSection = section.scope === "memory" ? result.value.memory : result.value.user;
    setLoadedEtag(nextSection.etag);
    setRawDraft(nextSection.raw);
    onRefresh();
    toastManager.add({
      type: "success",
      title: gt`${{ file: fileLabel }} saved`,
    });
  };

  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-foreground">{fileLabel}</h3>
            <Badge variant="outline">{section.entries.length}</Badge>
          </div>
          <p className="text-xs text-muted-foreground">{subtitleLabel}</p>
          <p className="truncate font-mono text-xs text-muted-foreground">{section.path}</p>
        </div>

        <ToggleGroup
          aria-label={gt`Memory view mode`}
          size="xs"
          value={[mode]}
          onValueChange={(next) => {
            if (next[0] === "cards" || next[0] === "raw") {
              setMode(next[0]);
            }
          }}
        >
          <Toggle value="cards">{gt`Cards`}</Toggle>
          <Toggle value="raw">{gt`Raw`}</Toggle>
        </ToggleGroup>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">{gt`Character budget`}</span>
          <span
            className={cn(
              "font-medium tabular-nums",
              isOverLimit
                ? "text-destructive-foreground"
                : isNearLimit
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
            )}
          >
            {section.charCount} / {section.charLimit}
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full transition-all",
              isOverLimit ? "bg-destructive" : isNearLimit ? "bg-warning" : "bg-primary",
            )}
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>

      {conflictMessage !== null || staleRawOnServer ? (
        <Alert variant="warning" size="compact">
          <AlertTitle>{gt`${{ file: fileLabel }} changed on disk`}</AlertTitle>
          <AlertDescription>
            {conflictMessage ?? gt`Reload to sync with the latest entries before saving.`}
          </AlertDescription>
          <AlertAction>
            <Button
              size="xs"
              variant="warning-outline"
              onClick={() => {
                setConflictMessage(null);
                setLoadedEtag(section.etag);
                setRawDraft(section.raw);
                onRefresh();
              }}
            >
              <RefreshCwIcon />
              {gt`Reload`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {mode === "raw" ? (
        <div className="flex flex-col gap-3">
          <textarea
            aria-label={gt`Raw Markdown for ${{ file: fileLabel }}`}
            rows={14}
            disabled={!canOperate || busy}
            value={rawDraft}
            onChange={(event) => setRawDraft(event.target.value)}
            className="min-h-64 w-full resize-y rounded-lg border border-input bg-background p-3 font-mono text-xs leading-relaxed text-foreground outline-none transition-shadow placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-64 dark:bg-input/32"
          />
          <div className="flex items-center justify-end gap-2">
            {isRawDirty ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setConflictMessage(null);
                  setRawDraft(section.raw);
                }}
              >
                <Undo2Icon />
                {gt`Discard`}
              </Button>
            ) : null}
            <Button
              size="xs"
              disabled={!canOperate || !isRawDirty || busy}
              onClick={() => void handleSaveRaw()}
            >
              <SaveIcon />
              {busy ? gt`Saving…` : gt`Save raw`}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {canOperate ? (
            <div className="flex flex-col gap-2 rounded-lg border bg-muted/25 p-3">
              <Textarea
                rows={2}
                disabled={busy}
                value={newEntryText}
                placeholder={
                  section.scope === "memory"
                    ? gt`Add a durable project or environment fact…`
                    : gt`Add a user preference, workflow, or bio detail…`
                }
                onChange={(event) => setNewEntryText(event.target.value)}
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {gt`${{ count: newEntryText.trim().length }} chars`}
                </span>
                <Button
                  size="xs"
                  disabled={busy || newEntryText.trim().length === 0}
                  onClick={() => void handleAddEntry()}
                >
                  <PlusIcon />
                  {gt`Add entry`}
                </Button>
              </div>
            </div>
          ) : null}

          {filteredEntries.length === 0 ? (
            <p className="rounded-lg border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
              {trimmedSearch ? gt`No entries match your filter.` : gt`No memory entries yet.`}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {filteredEntries.map(({ entry, index }) => {
                const isEditing = editingIndex === index;
                return (
                  <li
                    key={`${entry.id}-${index}`}
                    className="rounded-lg border bg-background/60 p-3"
                  >
                    {isEditing ? (
                      <div className="flex flex-col gap-2">
                        <Textarea
                          rows={3}
                          disabled={busy}
                          value={editingText}
                          onChange={(event) => setEditingText(event.target.value)}
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => {
                              setEditingIndex(null);
                              setEditingText("");
                            }}
                          >
                            <XIcon />
                            {gt`Cancel`}
                          </Button>
                          <Button
                            size="xs"
                            disabled={busy || editingText.trim().length === 0}
                            onClick={() => void handleSaveEdit(index)}
                          >
                            <CheckIcon />
                            {gt`Save`}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
                            {entry.content}
                          </p>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {gt`${{ count: entry.charCount }} chars`}
                          </span>
                        </div>
                        {canOperate ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              disabled={busy}
                              aria-label={gt`Edit memory entry`}
                              onClick={() => {
                                setEditingIndex(index);
                                setEditingText(entry.content);
                              }}
                            >
                              <PencilIcon />
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost-destructive"
                              disabled={busy}
                              aria-label={gt`Delete memory entry`}
                              onClick={() => void handleDeleteEntry(index)}
                            >
                              <Trash2Icon />
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export function PersonalMemoryTab({
  environmentId,
  profileId,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const memoryQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentMemory({
      environmentId,
      input: profileId ? { profileId } : {},
    }),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMobileScope, setActiveMobileScope] = useState<PersonalAgentMemoryScope>("memory");

  if (memoryQuery.error !== null && memoryQuery.data === null) {
    return (
      <div className="p-6">
        <Alert variant="error">
          <AlertTitle>{gt`Could not load personal memory`}</AlertTitle>
          <AlertDescription>
            <span>{memoryQuery.error}</span>
            <div>
              <Button size="xs" variant="outline" onClick={() => memoryQuery.refresh()}>
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (memoryQuery.data === null) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground" role="status">
        <Spinner className="size-4" />
        <span>{gt`Loading memory & profile…`}</span>
      </div>
    );
  }

  const snapshot = memoryQuery.data;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-foreground">{gt`Memory & Profile`}</h2>
            {!canOperate ? <Badge variant="outline">{gt`Read-only`}</Badge> : null}
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Curated entries persisted in <Var>MEMORY.md</Var> and <Var>USER.md</Var> with
              automatic backups.
            </T>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64 max-w-full">
            <Input
              size="sm"
              type="search"
              value={searchQuery}
              placeholder={gt`Filter entries…`}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => memoryQuery.refresh()}
            disabled={memoryQuery.isPending}
          >
            <RefreshCwIcon />
            <span>{gt`Refresh`}</span>
          </Button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 xl:hidden">
        <ToggleGroup
          aria-label={gt`Memory file`}
          size="sm"
          value={[activeMobileScope]}
          onValueChange={(next) => {
            if (next[0] === "memory" || next[0] === "user") {
              setActiveMobileScope(next[0]);
            }
          }}
        >
          <Toggle value="memory">{gt`MEMORY.md`}</Toggle>
          <Toggle value="user">{gt`USER.md`}</Toggle>
        </ToggleGroup>
        <SearchIcon aria-hidden className="size-4 text-muted-foreground" />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <div className={cn(activeMobileScope !== "memory" && "hidden xl:block")}>
          <MemorySectionCard
            environmentId={environmentId}
            profileId={profileId}
            section={snapshot.memory}
            canOperate={canOperate}
            searchQuery={searchQuery}
            onRefresh={memoryQuery.refresh}
          />
        </div>
        <div className={cn(activeMobileScope !== "user" && "hidden xl:block")}>
          <MemorySectionCard
            environmentId={environmentId}
            profileId={profileId}
            section={snapshot.user}
            canOperate={canOperate}
            searchQuery={searchQuery}
            onRefresh={memoryQuery.refresh}
          />
        </div>
      </div>
    </div>
  );
}

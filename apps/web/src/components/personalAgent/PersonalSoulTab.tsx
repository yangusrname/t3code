import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { BotIcon, HistoryIcon, RefreshCwIcon, SaveIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { isPersonalAgentHubError } from "./personalAgentHub.logic";

export function PersonalSoulTab({
  environmentId,
  profileId,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const soulQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentSoul({
      environmentId,
      input: profileId ? { profileId } : {},
    }),
  );
  const saveSoul = useAtomCommand(serverEnvironment.savePersonalAgentSoul, {
    reportFailure: false,
  });
  const restoreBackup = useAtomCommand(serverEnvironment.restorePersonalAgentSoulBackup, {
    reportFailure: false,
  });

  const [loadedEtag, setLoadedEtag] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [pendingReload, setPendingReload] = useState(false);

  const soul = soulQuery.data;

  if (soul !== null && loadedEtag === null) {
    setLoadedEtag(soul.etag);
    setDraftContent(soul.content);
  } else if (soul !== null && soul.etag !== loadedEtag) {
    const isLocallyDirty = draftContent !== (soul.content ?? "");
    if (pendingReload || !isLocallyDirty) {
      setLoadedEtag(soul.etag);
      setDraftContent(soul.content);
      setConflictMessage(null);
      setPendingReload(false);
    }
  }

  if (soulQuery.error !== null && soul === null) {
    return (
      <div className="p-6">
        <Alert variant="error">
          <AlertTitle>{gt`Could not load SOUL.md`}</AlertTitle>
          <AlertDescription>
            <span>{soulQuery.error}</span>
            <div>
              <Button size="xs" variant="outline" onClick={() => soulQuery.refresh()}>
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (soul === null) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground" role="status">
        <Spinner className="size-4" />
        <span>
          <T>
            Loading <Var>SOUL.md</Var>…
          </T>
        </span>
      </div>
    );
  }

  const isDirty = draftContent !== soul.content;
  const staleOnServer = soul.etag !== loadedEtag;
  const lineCount = draftContent.length === 0 ? 0 : draftContent.split("\n").length;

  const handleReload = () => {
    setConflictMessage(null);
    setLoadedEtag(soul.etag);
    setDraftContent(soul.content);
    setPendingReload(true);
    soulQuery.refresh();
  };

  const handleSave = async () => {
    if (!canOperate || saving || restoring) return;
    setSaving(true);
    setConflictMessage(null);
    const result = await saveSoul({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        content: draftContent,
        expectedEtag: loadedEtag ?? soul.etag,
      },
    });
    setSaving(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const message = thrownErrorMessage(error, m) ?? gt`Could not save SOUL.md.`;
        if (isPersonalAgentHubError(error) && error.code === "conflict") {
          setConflictMessage(message);
        } else {
          toastManager.add({
            type: "error",
            title: gt`Failed to save SOUL.md`,
            description: message,
          });
        }
      }
      return;
    }
    setLoadedEtag(result.value.etag);
    setDraftContent(result.value.content);
    soulQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Soul saved`,
    });
  };

  const handleRestoreBackup = async () => {
    if (!canOperate || saving || restoring || !soul.hasBackup) return;
    setRestoring(true);
    setConflictMessage(null);
    const result = await restoreBackup({
      environmentId,
      input: profileId ? { profileId } : {},
    });
    setRestoring(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to restore backup`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    setLoadedEtag(result.value.etag);
    setDraftContent(result.value.content);
    soulQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Previous SOUL.md backup restored`,
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-foreground">{gt`Soul & Persona`}</h2>
            {isDirty ? <Badge variant="warning">{gt`Unsaved changes`}</Badge> : null}
            {!canOperate ? <Badge variant="outline">{gt`Read-only`}</Badge> : null}
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground">{soul.path}</p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={handleReload}
            disabled={soulQuery.isPending || saving || restoring}
          >
            <RefreshCwIcon />
            <span>{gt`Reload`}</span>
          </Button>
          {soul.hasBackup ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!canOperate || saving || restoring}
              onClick={() => void handleRestoreBackup()}
            >
              <HistoryIcon />
              <span>{restoring ? gt`Restoring…` : gt`Restore backup`}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {conflictMessage !== null || staleOnServer ? (
        <Alert variant="warning">
          <AlertTitle>{gt`SOUL.md changed on disk`}</AlertTitle>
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

      {soul.presets.length > 0 ? (
        <section className="space-y-2.5 rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <BotIcon className="size-3.5" />
            <span>{gt`Persona presets`}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {soul.presets.map((preset) => {
              const isApplied = draftContent.trim() === preset.content.trim();
              return (
                <Tooltip key={preset.id}>
                  <TooltipTrigger
                    render={
                      <Button
                        size="xs"
                        variant={isApplied ? "secondary" : "outline"}
                        disabled={!canOperate || saving || restoring}
                        onClick={() => {
                          setConflictMessage(null);
                          setDraftContent(preset.content);
                        }}
                      />
                    }
                  >
                    {preset.label}
                  </TooltipTrigger>
                  <TooltipPopup>{preset.description}</TooltipPopup>
                </Tooltip>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{gt`Markdown instructions`}</span>
          <span className="tabular-nums">
            {gt`${{ chars: draftContent.length }} chars · ${{ lines: lineCount }} lines`}
          </span>
        </div>

        <textarea
          aria-label={gt`SOUL.md Markdown editor`}
          rows={18}
          disabled={!canOperate || saving || restoring}
          value={draftContent}
          onChange={(event) => {
            setDraftContent(event.target.value);
          }}
          placeholder={gt`Write instructions that shape your personal agent's voice, priorities, and guardrails…`}
          className="min-h-80 w-full resize-y rounded-lg border border-input bg-background p-3.5 font-mono text-sm leading-relaxed text-foreground outline-none transition-shadow placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-64 dark:bg-input/32"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-xs text-muted-foreground">
            {gt`Saving writes atomically and keeps a backup of the previous version.`}
          </p>
          <div className="flex items-center gap-2">
            {isDirty ? (
              <Button
                size="sm"
                variant="outline"
                disabled={saving || restoring}
                onClick={() => {
                  setConflictMessage(null);
                  setDraftContent(soul.content);
                }}
              >
                <Undo2Icon />
                <span>{gt`Discard`}</span>
              </Button>
            ) : null}
            <Button
              size="sm"
              disabled={!canOperate || !isDirty || saving || restoring}
              onClick={() => void handleSave()}
            >
              <SaveIcon />
              <span>{saving ? gt`Saving…` : gt`Save SOUL.md`}</span>
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}

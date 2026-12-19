import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type PersonalQuickPrompt, type ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { PencilIcon, PlayIcon, PlusIcon, Trash2Icon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

interface QuickPromptFormState {
  readonly id: string | null;
  readonly label: string;
  readonly prompt: string;
}

const EMPTY_FORM: QuickPromptFormState = {
  id: null,
  label: "",
  prompt: "",
};

export function PersonalQuickPromptsCard({
  environmentId,
  quickPrompts,
  activeThreadId,
  canOperate,
  onSettingsUpdated,
}: {
  readonly environmentId: EnvironmentId;
  readonly quickPrompts: ReadonlyArray<PersonalQuickPrompt>;
  readonly activeThreadId: ThreadId | null;
  readonly canOperate: boolean;
  readonly onSettingsUpdated: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();

  const updateSettings = useAtomCommand(serverEnvironment.updatePersonalAgentSettings, {
    reportFailure: false,
  });
  const ensurePersonalAgent = useAtomCommand(serverEnvironment.ensurePersonalAgent, {
    reportFailure: false,
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [formState, setFormState] = useState<QuickPromptFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [busyPromptId, setBusyPromptId] = useState<string | null>(null);
  const [launchingPromptId, setLaunchingPromptId] = useState<string | null>(null);

  const openCreateDialog = () => {
    setFormState(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEditDialog = (item: PersonalQuickPrompt) => {
    setFormState({
      id: item.id,
      label: item.label,
      prompt: item.prompt,
    });
    setDialogOpen(true);
  };

  const persistQuickPrompts = async (
    nextPrompts: ReadonlyArray<PersonalQuickPrompt>,
    successTitle: string,
  ): Promise<boolean> => {
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          quickPrompts: [...nextPrompts],
        },
      },
    });
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update quick prompts`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return false;
    }
    onSettingsUpdated();
    toastManager.add({
      type: "success",
      title: successTitle,
    });
    return true;
  };

  const handleSaveForm = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canOperate || saving) return;

    const label = formState.label.trim();
    const prompt = formState.prompt.trim();
    if (!label || !prompt) {
      toastManager.add({
        type: "warning",
        title: gt`Label and prompt required`,
        description: gt`Provide both a short button label and the prompt text.`,
      });
      return;
    }

    const nextItem: PersonalQuickPrompt = {
      id: formState.id ?? randomUUID(),
      label: label.slice(0, 64),
      prompt: prompt.slice(0, 2000),
    };

    const nextPrompts =
      formState.id === null
        ? [...quickPrompts, nextItem]
        : quickPrompts.map((existing) => (existing.id === formState.id ? nextItem : existing));

    setSaving(true);
    const saved = await persistQuickPrompts(
      nextPrompts,
      formState.id === null ? gt`Quick prompt added` : gt`Quick prompt updated`,
    );
    setSaving(false);
    if (saved) {
      setDialogOpen(false);
      setFormState(EMPTY_FORM);
    }
  };

  const handleDeletePrompt = async (item: PersonalQuickPrompt) => {
    if (!canOperate || saving || busyPromptId !== null) return;
    setBusyPromptId(item.id);
    const nextPrompts = quickPrompts.filter((existing) => existing.id !== item.id);
    await persistQuickPrompts(nextPrompts, gt`Quick prompt removed`);
    setBusyPromptId(null);
  };

  const handleLaunchQuickPrompt = async (item: PersonalQuickPrompt) => {
    if (launchingPromptId !== null) return;
    if (activeThreadId === null && !canOperate) return;

    let targetThreadId = activeThreadId;
    if (targetThreadId === null) {
      setLaunchingPromptId(item.id);
      const ensured = await ensurePersonalAgent({
        environmentId,
        input: { autoConfigureHermes: true },
      });
      setLaunchingPromptId(null);
      if (ensured._tag !== "Success") {
        if (!isAtomCommandInterrupted(ensured)) {
          const error = squashAtomCommandFailure(ensured);
          toastManager.add({
            type: "error",
            title: gt`Could not start personal agent`,
            description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
          });
        }
        return;
      }
      targetThreadId = ensured.value.threadId;
      onSettingsUpdated();
    }

    useComposerDraftStore
      .getState()
      .setPrompt(scopeThreadRef(environmentId, targetThreadId), item.prompt);

    void navigate({
      to: "/threads/$environmentId/$threadId",
      params: { environmentId, threadId: targetThreadId },
    });
  };

  return (
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <ZapIcon className="size-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">{gt`Quick Prompts`}</h3>
            <Badge size="sm" variant="outline">
              {quickPrompts.length}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {gt`Click a prompt chip to prefill your personal agent composer and jump to the chat.`}
          </p>
        </div>

        <Button
          size="xs"
          variant="outline"
          disabled={!canOperate || saving}
          onClick={openCreateDialog}
        >
          <PlusIcon />
          <span>{gt`Add prompt`}</span>
        </Button>
      </div>

      {quickPrompts.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {gt`No quick prompts saved yet. Add frequently used instructions for one-click access.`}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {quickPrompts.map((item) => {
            const isLaunching = launchingPromptId === item.id;
            const isDeleting = busyPromptId === item.id;
            const launchDisabled =
              launchingPromptId !== null || (activeThreadId === null && !canOperate);

            return (
              <div
                key={item.id}
                className="inline-flex max-w-full items-center gap-1 rounded-lg border bg-background/70 p-1"
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={launchDisabled}
                        onClick={() => void handleLaunchQuickPrompt(item)}
                      />
                    }
                  >
                    {isLaunching ? <Spinner className="size-3.5" /> : <PlayIcon />}
                    <span className="max-w-48 truncate">{item.label}</span>
                  </TooltipTrigger>
                  <TooltipPopup>{item.prompt}</TooltipPopup>
                </Tooltip>

                {canOperate ? (
                  <>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt`Edit ${{ label: item.label }}`}
                            disabled={saving || busyPromptId !== null}
                            onClick={() => openEditDialog(item)}
                          />
                        }
                      >
                        <PencilIcon />
                      </TooltipTrigger>
                      <TooltipPopup>{gt`Edit quick prompt`}</TooltipPopup>
                    </Tooltip>

                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-destructive"
                            aria-label={gt`Delete ${{ label: item.label }}`}
                            disabled={saving || busyPromptId !== null}
                            onClick={() => void handleDeletePrompt(item)}
                          />
                        }
                      >
                        {isDeleting ? <Spinner className="size-3.5" /> : <Trash2Icon />}
                      </TooltipTrigger>
                      <TooltipPopup>{gt`Delete quick prompt`}</TooltipPopup>
                    </Tooltip>
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!saving) setDialogOpen(open);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {formState.id === null ? gt`Add Quick Prompt` : gt`Edit Quick Prompt`}
            </DialogTitle>
            <DialogDescription>
              {gt`Save a reusable instruction chip that opens and prefills your personal agent thread.`}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void handleSaveForm(event)}>
            <DialogPanel>
              <div className="space-y-4">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-foreground">{gt`Label`}</span>
                  <Input
                    value={formState.label}
                    maxLength={64}
                    disabled={saving}
                    placeholder={gt`Daily standup digest`}
                    onChange={(event) =>
                      setFormState((current) => ({ ...current, label: event.target.value }))
                    }
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-foreground">{gt`Prompt`}</span>
                  <Textarea
                    rows={4}
                    value={formState.prompt}
                    maxLength={2000}
                    disabled={saving}
                    placeholder={gt`Summarize today's open tasks, pending reviews, and active tmux sessions.`}
                    onChange={(event) =>
                      setFormState((current) => ({ ...current, prompt: event.target.value }))
                    }
                  />
                </label>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setDialogOpen(false)}
              >
                {gt`Cancel`}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? gt`Saving…` : formState.id === null ? gt`Add prompt` : gt`Save changes`}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </section>
  );
}

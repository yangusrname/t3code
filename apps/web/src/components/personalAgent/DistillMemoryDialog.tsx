import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type PersonalAgentMemoryScope,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { BrainIcon, RefreshCwIcon } from "lucide-react";
import { type ReactElement, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

interface EditableDistillCandidate {
  readonly key: string;
  readonly selected: boolean;
  readonly scope: PersonalAgentMemoryScope;
  readonly content: string;
}

export function DistillMemoryDialog({
  environmentId,
  threadId,
  trigger,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly trigger?: ReactElement;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const distill = useAtomCommand(serverEnvironment.distillPersonalAgentThreadToMemory, {
    reportFailure: false,
  });

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rows, setRows] = useState<ReadonlyArray<EditableDistillCandidate>>([]);

  const loadCandidates = async () => {
    setLoading(true);
    setLoadError(null);
    const result = await distill({
      environmentId,
      input: { threadId },
    });
    setLoading(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setLoadError(thrownErrorMessage(error, m) ?? gt`Could not extract memory candidates.`);
      }
      return;
    }
    setRows(
      result.value.candidates.map((candidate, index) => ({
        key: `${index}-${candidate.scope}`,
        selected: true,
        scope: candidate.scope,
        content: candidate.content,
      })),
    );
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setRows([]);
      void loadCandidates();
    }
  };

  const selectedEntries = rows.filter((row) => row.selected && row.content.trim().length > 0);

  const handleSave = async () => {
    if (!canOperate || saving || selectedEntries.length === 0) return;
    setSaving(true);
    const result = await distill({
      environmentId,
      input: {
        threadId,
        applyEntries: selectedEntries.map((row) => ({
          scope: row.scope,
          content: row.content.trim(),
        })),
      },
    });
    setSaving(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to save memory entries`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    setOpen(false);
    toastManager.add({
      type: "success",
      title: gt`Saved ${{ count: result.value.appliedCount }} memory entries`,
    });
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          trigger ?? (
            <Button size="xs" variant="outline" aria-label={gt`Distill to memory`}>
              <BrainIcon />
              <span className="hidden md:inline">{gt`Distill`}</span>
            </Button>
          )
        }
      />
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <BrainIcon className="size-5 text-muted-foreground" />
            <DialogTitle>{gt`Distill thread to memory`}</DialogTitle>
          </div>
          <DialogDescription>
            {gt`Review extracted facts and user preferences before persisting them to MEMORY.md or USER.md.`}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {!canOperate ? (
            <Alert variant="info" size="compact">
              <AlertDescription>
                {gt`Read-only access: orchestration permission is required to save memory entries.`}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <Badge variant="outline">{gt`${{ count: selectedEntries.length }} selected`}</Badge>
            <Button
              size="xs"
              variant="outline"
              disabled={loading || saving}
              onClick={() => void loadCandidates()}
            >
              <RefreshCwIcon />
              <span>{gt`Re-scan thread`}</span>
            </Button>
          </div>

          {loadError !== null ? (
            <Alert variant="error" size="compact">
              <AlertDescription>{loadError}</AlertDescription>
            </Alert>
          ) : loading ? (
            <div
              className="flex items-center gap-2 py-8 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner className="size-4" />
              <span>{gt`Extracting memorable facts and preferences…`}</span>
            </div>
          ) : rows.length === 0 ? (
            <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
              {gt`No new memory candidates were detected in recent messages.`}
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {rows.map((row) => (
                <li
                  key={row.key}
                  className="flex items-start gap-3 rounded-xl border bg-background/60 p-3"
                >
                  <Checkbox
                    checked={row.selected}
                    disabled={!canOperate || saving}
                    aria-label={gt`Include candidate`}
                    onCheckedChange={(checked) =>
                      setRows((current) =>
                        current.map((item) =>
                          item.key === row.key ? { ...item, selected: checked === true } : item,
                        ),
                      )
                    }
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <Select
                        value={row.scope}
                        disabled={!canOperate || saving}
                        onValueChange={(value) => {
                          if (value === "memory" || value === "user") {
                            setRows((current) =>
                              current.map((item) =>
                                item.key === row.key ? { ...item, scope: value } : item,
                              ),
                            );
                          }
                        }}
                      >
                        <SelectTrigger size="xs" className="w-auto min-w-32">
                          <SelectValue>
                            {row.scope === "memory"
                              ? gt`Agent memory (MEMORY.md)`
                              : gt`User profile (USER.md)`}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="memory">{gt`Agent memory (MEMORY.md)`}</SelectItem>
                          <SelectItem value="user">{gt`User profile (USER.md)`}</SelectItem>
                        </SelectPopup>
                      </Select>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {gt`${{ count: row.content.trim().length }} chars`}
                      </span>
                    </div>
                    <Textarea
                      rows={2}
                      disabled={!canOperate || saving}
                      value={row.content}
                      onChange={(event) =>
                        setRows((current) =>
                          current.map((item) =>
                            item.key === row.key ? { ...item, content: event.target.value } : item,
                          ),
                        )
                      }
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>

        <DialogFooter>
          <Button size="sm" variant="outline" disabled={saving} onClick={() => setOpen(false)}>
            {gt`Cancel`}
          </Button>
          <Button
            size="sm"
            disabled={!canOperate || loading || saving || selectedEntries.length === 0}
            onClick={() => void handleSave()}
          >
            {saving ? gt`Saving…` : gt`Save selected (${{ count: selectedEntries.length }})`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

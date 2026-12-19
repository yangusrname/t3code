import type {
  ControlTowerNeedsYouItem,
  ControlTowerRespondInput,
  EnvironmentId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  SendIcon,
  ShieldAlertIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  buildNeedsYouRespondInput,
  isProviderApprovalDecision,
  normalizeControlTowerTimestampMs,
  sortNeedsYouItems,
} from "./controlTower.logic";

function formatTimestamp(raw: string): string {
  const ms = normalizeControlTowerTimestampMs(raw);
  if (ms === null) return raw;
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function kindLabel(kind: ControlTowerNeedsYouItem["kind"], gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "hermes_approval":
      return gt`Hermes approval`;
    case "hermes_clarify":
      return gt`Clarification`;
    case "hermes_room_approval":
      return gt`Room approval`;
    case "t3_runtime_request":
      return gt`Runtime request`;
    case "t3_secret_request":
      return gt`Secret request`;
  }
}

function choiceLabel(choice: string, gt: ReturnType<typeof useGT>): string {
  switch (choice) {
    case "once":
    case "accept":
      return gt`Approve`;
    case "session":
    case "acceptForSession":
      return gt`Allow for session`;
    case "always":
    case "acceptAlways":
      return gt`Always allow`;
    case "deny":
    case "decline":
      return gt`Deny`;
    case "cancel":
      return gt`Cancel`;
    default:
      return choice;
  }
}

function KindIcon({ kind }: { readonly kind: ControlTowerNeedsYouItem["kind"] }) {
  switch (kind) {
    case "hermes_approval":
      return <ShieldAlertIcon className="size-4 shrink-0 text-warning-foreground" />;
    case "hermes_clarify":
      return <MessageSquareIcon className="size-4 shrink-0 text-info-foreground" />;
    case "hermes_room_approval":
      return <UsersIcon className="size-4 shrink-0 text-warning-foreground" />;
    case "t3_runtime_request":
      return <AlertTriangleIcon className="size-4 shrink-0 text-warning-foreground" />;
    case "t3_secret_request":
      return <KeyRoundIcon className="size-4 shrink-0 text-warning-foreground" />;
  }
}

export function NeedsYouQueueSection({
  environmentId,
  items,
  canOperate,
  busyId,
  onRespond,
}: {
  readonly environmentId: EnvironmentId;
  readonly items: ReadonlyArray<ControlTowerNeedsYouItem>;
  readonly canOperate: boolean;
  readonly busyId: string | null;
  readonly onRespond: (itemId: string, input: ControlTowerRespondInput) => Promise<boolean>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [clarifyDrafts, setClarifyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [secretDrafts, setSecretDrafts] = useState<Readonly<Record<string, string>>>({});

  const sorted = sortNeedsYouItems(items);

  const handleAction = async (
    item: ControlTowerNeedsYouItem,
    input: ControlTowerRespondInput | null,
  ) => {
    if (!canOperate || busyId !== null || input === null) return;
    const ok = await onRespond(item.id, input);
    if (!ok) return;
    if (item.kind === "hermes_clarify") {
      setClarifyDrafts((current) => ({ ...current, [item.id]: "" }));
    } else if (item.kind === "t3_secret_request") {
      setSecretDrafts((current) => ({ ...current, [item.id]: "" }));
    }
  };

  return (
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex items-center gap-2">
          <AlertTriangleIcon className="size-4 text-warning-foreground" />
          <h2 className="text-sm font-semibold text-foreground">
            <T>Needs You</T>
          </h2>
          <Badge size="sm" variant={sorted.length > 0 ? "warning" : "outline"}>
            {sorted.length}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {gt`Approvals, clarifications, room requests, and secrets across this server.`}
        </p>
      </div>

      {sorted.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">
          {gt`All clear: no pending approvals, questions, or secret requests.`}
        </p>
      ) : (
        <ul className="space-y-3">
          {sorted.map((item) => {
            const isBusy = busyId === item.id;
            const disabled = !canOperate || busyId !== null;
            const clarifyDraft = clarifyDrafts[item.id] ?? "";
            const secretDraft = secretDrafts[item.id] ?? "";
            const rawChoices =
              item.kind === "hermes_approval"
                ? item.choices.length > 0
                  ? item.choices.filter(
                      (choice) =>
                        item.allowPermanent || (choice !== "always" && choice !== "permanent"),
                    )
                  : item.allowPermanent
                    ? ["once", "always", "deny"]
                    : ["once", "deny"]
                : item.choices;

            return (
              <li
                key={item.id}
                className={
                  item.urgent
                    ? "space-y-3 rounded-lg border border-warning/60 bg-warning/5 p-4"
                    : "space-y-3 rounded-lg border bg-background/60 p-4"
                }
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <KindIcon kind={item.kind} />
                      <span className="text-sm font-medium text-foreground">
                        {item.title.trim() || kindLabel(item.kind, gt)}
                      </span>
                      <Badge size="sm" variant={item.urgent ? "warning" : "outline"}>
                        {kindLabel(item.kind, gt)}
                      </Badge>
                      {item.urgent ? (
                        <Badge size="sm" variant="error">
                          {gt`Urgent`}
                        </Badge>
                      ) : null}
                      {item.profileId ? (
                        <Badge size="sm" variant="secondary">
                          {item.profileId}
                        </Badge>
                      ) : null}
                    </div>
                    {item.summary.trim() ? (
                      <p className="text-xs text-muted-foreground">{item.summary}</p>
                    ) : null}
                    {item.command ? (
                      <pre className="overflow-x-auto rounded-md border bg-muted/60 px-2.5 py-1.5 font-mono text-2xs text-foreground">
                        {item.command}
                      </pre>
                    ) : null}
                    <p className="text-2xs text-muted-foreground">
                      {formatTimestamp(item.createdAt)}
                    </p>
                  </div>
                  {item.threadId !== null ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: { environmentId, threadId: item.threadId! },
                        })
                      }
                    >
                      <ExternalLinkIcon />
                      <span>{gt`Open thread`}</span>
                    </Button>
                  ) : null}
                </div>

                {item.kind === "hermes_approval" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {rawChoices.map((choice) => {
                      const isDeny =
                        choice === "deny" || choice === "decline" || choice === "cancel";
                      return (
                        <Button
                          key={choice}
                          size="xs"
                          variant={isDeny ? "outline" : choice === "once" ? "default" : "secondary"}
                          disabled={disabled}
                          onClick={() =>
                            void handleAction(
                              item,
                              buildNeedsYouRespondInput(item, { type: "choice", choice }),
                            )
                          }
                        >
                          {isDeny ? <XIcon /> : <CheckIcon />}
                          <span>{isBusy ? gt`Sending…` : choiceLabel(choice, gt)}</span>
                        </Button>
                      );
                    })}
                  </div>
                ) : null}

                {item.kind === "hermes_room_approval" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="xs"
                      variant="default"
                      disabled={disabled}
                      onClick={() =>
                        void handleAction(
                          item,
                          buildNeedsYouRespondInput(item, { type: "choice", choice: "once" }),
                        )
                      }
                    >
                      <CheckIcon />
                      <span>{isBusy ? gt`Sending…` : gt`Approve once`}</span>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={disabled}
                      onClick={() =>
                        void handleAction(
                          item,
                          buildNeedsYouRespondInput(item, { type: "choice", choice: "deny" }),
                        )
                      }
                    >
                      <XIcon />
                      <span>{gt`Deny`}</span>
                    </Button>
                  </div>
                ) : null}

                {item.kind === "hermes_clarify" ? (
                  <div className="space-y-2">
                    {item.choices.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {item.choices.map((choice) => (
                          <Button
                            key={choice}
                            size="xs"
                            variant="outline"
                            disabled={disabled}
                            onClick={() =>
                              void handleAction(
                                item,
                                buildNeedsYouRespondInput(item, {
                                  type: "clarify",
                                  answer: choice,
                                }),
                              )
                            }
                          >
                            <span>{choice}</span>
                          </Button>
                        ))}
                      </div>
                    ) : null}
                    <div className="flex items-center gap-2">
                      <Input
                        value={clarifyDraft}
                        disabled={disabled}
                        placeholder={gt`Type your answer…`}
                        aria-label={gt`Clarification answer`}
                        onChange={(event) =>
                          setClarifyDrafts((current) => ({
                            ...current,
                            [item.id]: event.target.value,
                          }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && clarifyDraft.trim()) {
                            event.preventDefault();
                            void handleAction(
                              item,
                              buildNeedsYouRespondInput(item, {
                                type: "clarify",
                                answer: clarifyDraft.trim(),
                              }),
                            );
                          }
                        }}
                      />
                      <Button
                        size="xs"
                        disabled={disabled || !clarifyDraft.trim()}
                        onClick={() =>
                          void handleAction(
                            item,
                            buildNeedsYouRespondInput(item, {
                              type: "clarify",
                              answer: clarifyDraft.trim(),
                            }),
                          )
                        }
                      >
                        <SendIcon />
                        <span>{isBusy ? gt`Sending…` : gt`Answer`}</span>
                      </Button>
                    </div>
                  </div>
                ) : null}

                {item.kind === "t3_runtime_request" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {rawChoices.filter(isProviderApprovalDecision).map((decision) => {
                      const isDeny = decision === "decline" || decision === "cancel";
                      return (
                        <Button
                          key={decision}
                          size="xs"
                          variant={
                            isDeny ? "outline" : decision === "accept" ? "default" : "secondary"
                          }
                          disabled={disabled}
                          onClick={() =>
                            void handleAction(
                              item,
                              buildNeedsYouRespondInput(item, {
                                type: "runtime_decision",
                                decision,
                              }),
                            )
                          }
                        >
                          {isDeny ? <XIcon /> : <CheckIcon />}
                          <span>{isBusy ? gt`Sending…` : choiceLabel(decision, gt)}</span>
                        </Button>
                      );
                    })}
                    {rawChoices.filter(isProviderApprovalDecision).length === 0 &&
                    item.threadId !== null ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void navigate({
                            to: "/$environmentId/$threadId",
                            params: { environmentId, threadId: item.threadId! },
                          })
                        }
                      >
                        <ExternalLinkIcon />
                        <span>{gt`Answer in thread`}</span>
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {item.kind === "t3_secret_request" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-[200px] flex-1">
                      <Input
                        type="password"
                        value={secretDraft}
                        disabled={disabled}
                        placeholder={gt`Enter secret value…`}
                        aria-label={gt`Secret value`}
                        onChange={(event) =>
                          setSecretDrafts((current) => ({
                            ...current,
                            [item.id]: event.target.value,
                          }))
                        }
                      />
                    </div>
                    <Button
                      size="xs"
                      disabled={disabled || !secretDraft.trim()}
                      onClick={() =>
                        void handleAction(
                          item,
                          buildNeedsYouRespondInput(item, {
                            type: "secret_save",
                            secret: secretDraft,
                          }),
                        )
                      }
                    >
                      <CheckIcon />
                      <span>{isBusy ? gt`Saving…` : gt`Save secret`}</span>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={disabled}
                      onClick={() =>
                        void handleAction(
                          item,
                          buildNeedsYouRespondInput(item, { type: "secret_decline" }),
                        )
                      }
                    >
                      <XIcon />
                      <span>{gt`Decline`}</span>
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

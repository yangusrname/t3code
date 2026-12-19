import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ControlTowerExternalSessionItem,
  type ControlTowerInterruptInput,
  type ControlTowerNeedsYouItem,
  type ControlTowerRespondInput,
  type ControlTowerSubagentNode,
  type EnvironmentId,
  type PersonalInboxItem,
  type ThreadId,
} from "@t3tools/contracts";
import {
  buildAdoptSessionInput,
  buildNeedsYouRespondInput,
  buildSessionInterruptInput,
  buildSubagentInterruptInput,
  type ControlTowerSubagentTreeNode,
  externalSessionAdoptionState,
  formatExternalSessionSourceLabel,
  groupControlTowerSessions,
  isControlTowerFailedStatus,
  isControlTowerRunningStatus,
  isControlTowerWaitingStatus,
  isExternalSessionReadOnly,
  isProviderApprovalDecision,
  normalizeControlTowerTimestampMs,
  sortExternalSessions,
  sortNeedsYouItems,
} from "@t3tools/shared/controlTower";
import { sortInboxItems } from "@t3tools/shared/hermesRoom";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { selectSplitDetail, useSplitRole } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard, impactHaptic, promptSecret } from "../../ui/uikit.ts";
import { PersonalAgentAutomationsTab } from "../personalAgent/PersonalAgentAutomationsTab.tsx";
import {
  BadgePill,
  formatHubTimestamp,
  Hairline,
  HubErrorCard,
  HubLoadingCard,
} from "../personalAgent/PersonalAgentHubShared.tsx";

type AgentsSection = "overview" | "automations";

function formatCTTimestamp(raw: string | number | null | undefined): string | null {
  const ms = normalizeControlTowerTimestampMs(raw);
  if (ms === null) return null;
  return formatHubTimestamp(new Date(ms).toISOString());
}

function flattenSubagentTree(
  branches: ReadonlyArray<ControlTowerSubagentTreeNode>,
  depth = 0,
): Array<{ readonly node: ControlTowerSubagentNode; readonly depth: number }> {
  const flattened: Array<{ readonly node: ControlTowerSubagentNode; readonly depth: number }> = [];
  for (const branch of branches) {
    flattened.push({ node: branch.node, depth });
    if (branch.children.length > 0) {
      flattened.push(...flattenSubagentTree(branch.children, depth + 1));
    }
  }
  return flattened;
}

function EnvironmentControlTowerPane(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpenThread: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    title: string,
    subtitle: string,
    readOnlyWhileRunning?: boolean,
  ) => void;
  readonly onOpenTail: (environmentId: EnvironmentId, node: ControlTowerSubagentNode) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);

  const snapshotAtom = serverEnvironment.controlTowerSnapshot({
    environmentId: props.environmentId,
    input: { includeExternal: true },
  });
  const badgeSnapshotAtom = serverEnvironment.controlTowerSnapshot({
    environmentId: props.environmentId,
    input: { includeExternal: false },
  });
  const inboxAtom = serverEnvironment.personalAgentInbox({
    environmentId: props.environmentId,
    input: { limit: 20 },
  });

  const snapshotResult = useAtomValue(snapshotAtom);
  const inboxResult = useAtomValue(inboxAtom);
  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const inboxData = AsyncResult.getOrElse(inboxResult, () => null);

  const [busyNeedsYouId, setBusyNeedsYouId] = useState<string | null>(null);
  const [clarifyDrafts, setClarifyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [clarifyRevisions, setClarifyRevisions] = useState<Readonly<Record<string, number>>>({});
  const [collapsedSessionIds, setCollapsedSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [interruptingKey, setInterruptingKey] = useState<string | null>(null);
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [replyRevisions, setReplyRevisions] = useState<Readonly<Record<string, number>>>({});
  const [busyInboxId, setBusyInboxId] = useState<string | null>(null);
  const [continuingInboxId, setContinuingInboxId] = useState<string | null>(null);

  const refreshSnapshots = () => {
    appAtomRegistry.refresh(snapshotAtom);
    appAtomRegistry.refresh(badgeSnapshotAtom);
  };

  const handleRespond = (
    item: ControlTowerNeedsYouItem,
    input: ControlTowerRespondInput | null,
  ) => {
    if (!canOperate || busyNeedsYouId !== null || input === null) return;
    dismissKeyboard();
    setBusyNeedsYouId(item.id);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.respondControlTowerNeedsYou,
      { environmentId: props.environmentId, input },
      { reportFailure: false },
    ).then((result) => {
      setBusyNeedsYouId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Action failed")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      if (item.kind === "hermes_clarify") {
        setClarifyDrafts((current) => ({ ...current, [item.id]: "" }));
        setClarifyRevisions((current) => ({ ...current, [item.id]: (current[item.id] ?? 0) + 1 }));
      }
      refreshSnapshots();
    });
  };

  const handleInterrupt = (key: string, input: ControlTowerInterruptInput | null) => {
    if (!canOperate || interruptingKey !== null || input === null) return;
    setInterruptingKey(key);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.interruptControlTowerAgent,
      { environmentId: props.environmentId, input },
      { reportFailure: false },
    ).then((result) => {
      setInterruptingKey(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Could not stop agent")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      refreshSnapshots();
    });
  };

  const handleAdopt = (session: ControlTowerExternalSessionItem) => {
    const title = session.title.trim() || session.sessionId;
    if (session.adoptedThreadId !== null) {
      props.onOpenThread(
        props.environmentId,
        session.adoptedThreadId,
        title,
        "",
        isExternalSessionReadOnly(session),
      );
      return;
    }
    if (!canOperate || adoptingId !== null) return;
    setAdoptingId(session.id);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.adoptControlTowerSession,
      { environmentId: props.environmentId, input: buildAdoptSessionInput(session) },
      { reportFailure: false },
    ).then((result) => {
      setAdoptingId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Could not open session in T3")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      refreshSnapshots();
      props.onOpenThread(
        props.environmentId,
        result.value.threadId,
        title,
        "",
        result.value.readOnlyWhileRunning,
      );
    });
  };

  const handleToggleInboxRead = (item: PersonalInboxItem) => {
    if (!canOperate || busyInboxId !== null) return;
    setBusyInboxId(item.sessionId);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.markPersonalAgentInboxRead,
      {
        environmentId: props.environmentId,
        input: { sessionId: item.sessionId, read: item.unread },
      },
      { reportFailure: false },
    ).then((result) => {
      setBusyInboxId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Failed to update inbox item")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      appAtomRegistry.refresh(inboxAtom);
    });
  };

  const handleContinueInbox = (item: PersonalInboxItem) => {
    const replyText = (replyDrafts[item.sessionId] ?? "").trim();
    if (!canOperate || continuingInboxId !== null || !replyText) return;
    dismissKeyboard();
    setContinuingInboxId(item.sessionId);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.continuePersonalAgentInboxItem,
      {
        environmentId: props.environmentId,
        input: { sessionId: item.sessionId, replyText },
      },
      { reportFailure: false },
    ).then((result) => {
      setContinuingInboxId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Failed to continue inbox session")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      setReplyDrafts((current) => ({ ...current, [item.sessionId]: "" }));
      setReplyRevisions((current) => ({
        ...current,
        [item.sessionId]: (current[item.sessionId] ?? 0) + 1,
      }));
      appAtomRegistry.refresh(inboxAtom);
      props.onOpenThread(
        props.environmentId,
        result.value.threadId,
        item.jobName.trim() || m(msg("Inbox delivery")),
        "",
      );
    });
  };

  const needsYouKindLabel = (kind: ControlTowerNeedsYouItem["kind"]) => {
    switch (kind) {
      case "hermes_approval":
        return m(msg("Hermes approval"));
      case "hermes_clarify":
        return m(msg("Clarification"));
      case "hermes_room_approval":
        return m(msg("Room approval"));
      case "t3_runtime_request":
        return m(msg("Runtime request"));
      case "t3_secret_request":
        return m(msg("Secret request"));
    }
  };

  const choiceLabel = (choice: string) => {
    switch (choice) {
      case "once":
      case "accept":
        return m(msg("Approve"));
      case "session":
      case "acceptForSession":
        return m(msg("Session"));
      case "always":
      case "acceptAlways":
        return m(msg("Always"));
      case "deny":
      case "decline":
        return m(msg("Deny"));
      case "cancel":
        return m(msg("Cancel"));
      default:
        return choice;
    }
  };

  const toggleSessionCollapsed = (id: string) => {
    setCollapsedSessionIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const needsYouItems = sortNeedsYouItems(snapshot?.needsYou ?? []);
  const groupedSessions = groupControlTowerSessions(snapshot?.sessions ?? []);
  const externalSessions = sortExternalSessions(snapshot?.externalSessions ?? []);
  const inboxItems = sortInboxItems(inboxData?.items ?? []);
  const unreadInboxCount = inboxData?.unreadCount ?? 0;

  if (snapshotResult._tag === "Failure" && snapshot === null) {
    return (
      <HubErrorCard
        title={m(msg("Could not load Control Tower"))}
        detail={formatQueryError(snapshotResult.cause, m)}
        onRetry={refreshSnapshots}
      />
    );
  }

  if (snapshot === null) {
    return <HubLoadingCard label={m(msg("Loading Control Tower…"))} />;
  }

  const gatewayColor =
    snapshot.gatewayStatus === "connected"
      ? theme.done
      : snapshot.gatewayStatus === "draining"
        ? theme.warning
        : theme.muted;

  return (
    <View layout={{ gap: 20 }}>
      <GroupedSection title={m(msg("Server status"))}>
        <View
          layout={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: 14,
          }}
        >
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <BadgePill
              label={m(msg`Gateway: ${{ status: snapshot.gatewayStatus }}`)}
              color={gatewayColor}
            />
            {snapshot.servedProfiles.length > 0 ? (
              <BadgePill
                label={m(msg`${{ count: snapshot.servedProfiles.length }} profiles`)}
                color={theme.secondary}
              />
            ) : null}
            {!canOperate ? <BadgePill label={m(msg("Read-only"))} color={theme.muted} /> : null}
          </View>
          <Button
            label={snapshotResult.waiting ? m(msg("Refreshing…")) : m(msg("Refresh"))}
            tone="secondary"
            compact
            disabled={snapshotResult.waiting}
            onPress={refreshSnapshots}
          />
        </View>
      </GroupedSection>

      <GroupedSection title={`${m(msg("Needs you"))} (${needsYouItems.length})`}>
        {needsYouItems.length === 0 ? (
          <View layout={{ padding: 16 }}>
            <Text fontSize={13} color={theme.secondary}>
              {m(msg("No pending approvals, questions, or secret requests."))}
            </Text>
          </View>
        ) : (
          needsYouItems.map((item, index) => {
            const isBusy = busyNeedsYouId === item.id;
            const disabled = !canOperate || busyNeedsYouId !== null;
            const clarifyDraft = clarifyDrafts[item.id] ?? "";
            const approvalChoices =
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
            const timeLabel = formatCTTimestamp(item.createdAt);

            return (
              <View key={item.id}>
                {index > 0 ? <Hairline /> : null}
                <View layout={{ padding: 14, gap: 8 }}>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {item.urgent ? (
                      <BadgePill label={m(msg("Urgent"))} color={theme.danger} />
                    ) : null}
                    <BadgePill label={needsYouKindLabel(item.kind)} color={theme.warning} />
                    {item.profileId ? (
                      <BadgePill label={item.profileId} color={theme.secondary} />
                    ) : null}
                  </View>
                  <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
                    {item.title.trim() || needsYouKindLabel(item.kind)}
                  </Text>
                  {item.summary.trim() ? (
                    <Text fontSize={13} color={theme.secondary}>
                      {item.summary}
                    </Text>
                  ) : null}
                  {item.command ? (
                    <Text fontSize={12} color={theme.foreground}>
                      {item.command}
                    </Text>
                  ) : null}
                  {timeLabel !== null ? (
                    <Text fontSize={11} color={theme.muted}>
                      {timeLabel}
                    </Text>
                  ) : null}

                  {item.kind === "hermes_approval" ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {approvalChoices.map((choice) => {
                        const isDeny =
                          choice === "deny" || choice === "decline" || choice === "cancel";
                        return (
                          <Button
                            key={choice}
                            label={isBusy ? m(msg("Sending…")) : choiceLabel(choice)}
                            tone={isDeny ? "danger" : choice === "once" ? "primary" : "secondary"}
                            compact
                            disabled={disabled}
                            onPress={() =>
                              handleRespond(
                                item,
                                buildNeedsYouRespondInput(item, { type: "choice", choice }),
                              )
                            }
                          />
                        );
                      })}
                    </View>
                  ) : null}

                  {item.kind === "hermes_room_approval" ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <Button
                        label={isBusy ? m(msg("Sending…")) : m(msg("Approve once"))}
                        tone="primary"
                        compact
                        disabled={disabled}
                        onPress={() =>
                          handleRespond(
                            item,
                            buildNeedsYouRespondInput(item, { type: "choice", choice: "once" }),
                          )
                        }
                      />
                      <Button
                        label={m(msg("Deny"))}
                        tone="danger"
                        compact
                        disabled={disabled}
                        onPress={() =>
                          handleRespond(
                            item,
                            buildNeedsYouRespondInput(item, { type: "choice", choice: "deny" }),
                          )
                        }
                      />
                    </View>
                  ) : null}

                  {item.kind === "hermes_clarify" ? (
                    <View layout={{ gap: 8 }}>
                      {item.choices.length > 0 ? (
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                          {item.choices.map((choice) => (
                            <Button
                              key={choice}
                              label={choice}
                              tone="secondary"
                              compact
                              disabled={disabled}
                              onPress={() =>
                                handleRespond(
                                  item,
                                  buildNeedsYouRespondInput(item, {
                                    type: "clarify",
                                    answer: choice,
                                  }),
                                )
                              }
                            />
                          ))}
                        </View>
                      ) : null}
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View
                          layout={{
                            flex: 1,
                            paddingLeft: 12,
                            paddingRight: 12,
                            paddingTop: 6,
                            paddingBottom: 6,
                          }}
                          style={{ background: theme.inputBackground, cornerRadius: 10 }}
                        >
                          <TextInput
                            key={`clarify-${item.id}-${clarifyRevisions[item.id] ?? 0}`}
                            defaultValue={clarifyDraft}
                            placeholder={m(msg("Type your answer…"))}
                            onTextChanged={(event) =>
                              setClarifyDrafts((current) => ({
                                ...current,
                                [item.id]: event.text,
                              }))
                            }
                            layout={{ height: 32 }}
                          />
                        </View>
                        <Button
                          label={isBusy ? m(msg("Sending…")) : m(msg("Answer"))}
                          tone="primary"
                          compact
                          disabled={disabled || !clarifyDraft.trim()}
                          onPress={() =>
                            handleRespond(
                              item,
                              buildNeedsYouRespondInput(item, {
                                type: "clarify",
                                answer: clarifyDraft.trim(),
                              }),
                            )
                          }
                        />
                      </View>
                    </View>
                  ) : null}

                  {item.kind === "t3_runtime_request" ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {approvalChoices.filter(isProviderApprovalDecision).map((decision) => {
                        const isDeny = decision === "decline" || decision === "cancel";
                        return (
                          <Button
                            key={decision}
                            label={isBusy ? m(msg("Sending…")) : choiceLabel(decision)}
                            tone={
                              isDeny ? "danger" : decision === "accept" ? "primary" : "secondary"
                            }
                            compact
                            disabled={disabled}
                            onPress={() =>
                              handleRespond(
                                item,
                                buildNeedsYouRespondInput(item, {
                                  type: "runtime_decision",
                                  decision,
                                }),
                              )
                            }
                          />
                        );
                      })}
                      {item.threadId !== null ? (
                        <Button
                          label={m(msg("Open thread"))}
                          tone="secondary"
                          compact
                          onPress={() =>
                            props.onOpenThread(
                              props.environmentId,
                              item.threadId!,
                              item.title.trim() || m(msg("Thread")),
                              "",
                            )
                          }
                        />
                      ) : null}
                    </View>
                  ) : null}

                  {item.kind === "t3_secret_request" ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <Button
                        label={isBusy ? m(msg("Saving…")) : m(msg("Enter secret…"))}
                        tone="primary"
                        compact
                        disabled={disabled}
                        onPress={() => {
                          void promptSecret({
                            title: item.title.trim() || m(msg("Secret request")),
                            ...(item.summary.trim() ? { message: item.summary.trim() } : {}),
                            placeholder: m(msg("Enter secret value…")),
                            confirmText: m(msg("Save secret")),
                          })
                            .then((value) => {
                              if (value === undefined || value.trim().length === 0) return;
                              handleRespond(
                                item,
                                buildNeedsYouRespondInput(item, {
                                  type: "secret_save",
                                  secret: value,
                                }),
                              );
                            })
                            .catch(() => {});
                        }}
                      />
                      <Button
                        label={m(msg("Decline"))}
                        tone="danger"
                        compact
                        disabled={disabled}
                        onPress={() =>
                          handleRespond(
                            item,
                            buildNeedsYouRespondInput(item, { type: "secret_decline" }),
                          )
                        }
                      />
                      {item.threadId !== null ? (
                        <Button
                          label={m(msg("Open thread"))}
                          tone="secondary"
                          compact
                          onPress={() =>
                            props.onOpenThread(
                              props.environmentId,
                              item.threadId!,
                              item.title.trim() || m(msg("Thread")),
                              "",
                            )
                          }
                        />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </GroupedSection>

      <GroupedSection title={`${m(msg("Active agents & tree"))} (${groupedSessions.length})`}>
        {groupedSessions.length === 0 ? (
          <View layout={{ padding: 16 }}>
            <Text fontSize={13} color={theme.secondary}>
              {m(msg("No active agents or subagents are running right now."))}
            </Text>
          </View>
        ) : (
          groupedSessions.map(({ session, subagentTree, processes }, index) => {
            const collapsed = collapsedSessionIds.has(session.id);
            const flatSubagents = flattenSubagentTree(subagentTree);
            const hasChildren = flatSubagents.length > 0 || processes.length > 0;
            const sessionInterrupt = buildSessionInterruptInput(session);
            const sessionStatusColor = isControlTowerFailedStatus(session.status)
              ? theme.danger
              : session.needsAttention || isControlTowerWaitingStatus(session.status)
                ? theme.warning
                : isControlTowerRunningStatus(session.status)
                  ? theme.working
                  : theme.secondary;
            const title = session.title.trim() || session.sessionId || session.id;

            return (
              <View key={session.id}>
                {index > 0 ? <Hairline /> : null}
                <View layout={{ padding: 14, gap: 8 }}>
                  <Pressable
                    onPress={() => {
                      if (session.threadId !== null) {
                        props.onOpenThread(props.environmentId, session.threadId, title, "");
                      } else if (hasChildren) {
                        toggleSessionCollapsed(session.id);
                      }
                    }}
                    layout={{ gap: 4 }}
                  >
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <BadgePill label={session.status} color={sessionStatusColor} />
                      <BadgePill
                        label={session.source === "hermes" ? m(msg("Hermes")) : m(msg("T3"))}
                        color={theme.secondary}
                      />
                      {session.profileId ? (
                        <BadgePill label={session.profileId} color={theme.primaryText} />
                      ) : null}
                    </View>
                    <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
                      {title}
                    </Text>
                  </Pressable>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {hasChildren ? (
                      <Button
                        label={collapsed ? m(msg("Show children")) : m(msg("Hide children"))}
                        tone="secondary"
                        compact
                        onPress={() => toggleSessionCollapsed(session.id)}
                      />
                    ) : null}
                    {session.threadId !== null ? (
                      <Button
                        label={m(msg("Open thread"))}
                        tone="secondary"
                        compact
                        onPress={() =>
                          props.onOpenThread(props.environmentId, session.threadId!, title, "")
                        }
                      />
                    ) : null}
                    {sessionInterrupt !== null && isControlTowerRunningStatus(session.status) ? (
                      <Button
                        label={
                          interruptingKey === session.id ? m(msg("Stopping…")) : m(msg("Interrupt"))
                        }
                        tone="danger"
                        compact
                        disabled={!canOperate || interruptingKey !== null}
                        onPress={() => handleInterrupt(session.id, sessionInterrupt)}
                      />
                    ) : null}
                  </View>

                  {hasChildren && !collapsed ? (
                    <View layout={{ gap: 6, paddingTop: 4 }}>
                      {flatSubagents.map(({ node, depth }) => (
                        <View key={node.id} layout={{ paddingLeft: 12 + depth * 12 }}>
                          <GroupedRow
                            icon="chevron.left.forwardslash.chevron.right"
                            title={node.title.trim() || node.subagentId || node.id}
                            subtitle={m(msg`${{ count: node.toolCount }} tools`)}
                            accessory={
                              <BadgePill
                                label={node.status}
                                color={
                                  node.needsAttention
                                    ? theme.warning
                                    : isControlTowerRunningStatus(node.status)
                                      ? theme.working
                                      : theme.secondary
                                }
                              />
                            }
                            chevron
                            onPress={() => props.onOpenTail(props.environmentId, node)}
                          />
                        </View>
                      ))}
                      {processes.map((proc) => {
                        const procInterrupt = buildSubagentInterruptInput(proc);
                        return (
                          <View
                            key={proc.id}
                            layout={{
                              paddingLeft: 12,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <View layout={{ flex: 1 }}>
                              <GroupedRow
                                icon="terminal"
                                title={proc.title.trim() || proc.processId || proc.id}
                                subtitle={m(msg("Process"))}
                                accessory={
                                  <BadgePill label={proc.status} color={theme.secondary} />
                                }
                                chevron
                                onPress={() => props.onOpenTail(props.environmentId, proc)}
                              />
                            </View>
                            {procInterrupt !== null ? (
                              <Button
                                label={
                                  interruptingKey === proc.id ? m(msg("Killing…")) : m(msg("Kill"))
                                }
                                tone="danger"
                                compact
                                disabled={!canOperate || interruptingKey !== null}
                                onPress={() => handleInterrupt(proc.id, procInterrupt)}
                              />
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </GroupedSection>

      <GroupedSection
        title={
          unreadInboxCount > 0
            ? `${m(msg("Inbox"))} (${m(msg`${{ count: unreadInboxCount }} unread`)})`
            : `${m(msg("Inbox"))} (${inboxItems.length})`
        }
      >
        {inboxData === null ? (
          <HubLoadingCard label={m(msg("Loading inbox…"))} />
        ) : inboxItems.length === 0 ? (
          <View layout={{ padding: 16 }}>
            <Text fontSize={13} color={theme.secondary}>
              {m(msg("Inbox is empty."))}
            </Text>
          </View>
        ) : (
          inboxItems.map((item, index) => {
            const deliveredText = formatCTTimestamp(item.deliveredAt);
            const draft = replyDrafts[item.sessionId] ?? "";
            const isMarking = busyInboxId === item.sessionId;
            const isContinuing = continuingInboxId === item.sessionId;
            return (
              <View key={item.sessionId}>
                {index > 0 ? <Hairline /> : null}
                <View layout={{ padding: 14, gap: 8 }}>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {item.unread ? (
                      <BadgePill label={m(msg("Unread"))} color={theme.primaryText} />
                    ) : null}
                    {item.running ? (
                      <BadgePill label={m(msg("Running"))} color={theme.warning} />
                    ) : null}
                  </View>
                  <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
                    {item.jobName.trim() || item.jobId || m(msg("Inbox delivery"))}
                  </Text>
                  {item.preview.trim() ? (
                    <Text fontSize={13} color={theme.secondary} numberOfLines={3}>
                      {item.preview}
                    </Text>
                  ) : null}
                  {deliveredText !== null ? (
                    <Text fontSize={11} color={theme.muted}>
                      {deliveredText}
                    </Text>
                  ) : null}
                  {canOperate ? (
                    <View layout={{ gap: 8 }}>
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View
                          layout={{
                            flex: 1,
                            paddingLeft: 12,
                            paddingRight: 12,
                            paddingTop: 6,
                            paddingBottom: 6,
                          }}
                          style={{ background: theme.inputBackground, cornerRadius: 10 }}
                        >
                          <TextInput
                            key={`ct-inbox-${item.sessionId}-${replyRevisions[item.sessionId] ?? 0}`}
                            defaultValue={draft}
                            placeholder={m(msg("Reply to continue…"))}
                            onTextChanged={(event) =>
                              setReplyDrafts((current) => ({
                                ...current,
                                [item.sessionId]: event.text,
                              }))
                            }
                            layout={{ height: 32 }}
                          />
                        </View>
                        <Button
                          label={isContinuing ? m(msg("Opening…")) : m(msg("Reply"))}
                          tone="primary"
                          compact
                          disabled={isContinuing || !draft.trim()}
                          onPress={() => handleContinueInbox(item)}
                        />
                      </View>
                      <Button
                        label={item.unread ? m(msg("Mark read")) : m(msg("Mark unread"))}
                        tone="secondary"
                        compact
                        disabled={isMarking}
                        onPress={() => handleToggleInboxRead(item)}
                      />
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </GroupedSection>

      <GroupedSection title={`${m(msg("External CLI sessions"))} (${externalSessions.length})`}>
        {externalSessions.length === 0 ? (
          <View layout={{ padding: 16 }}>
            <Text fontSize={13} color={theme.secondary}>
              {m(msg("No external CLI sessions discovered on this host."))}
            </Text>
          </View>
        ) : (
          externalSessions.map((session, index) => {
            const state = externalSessionAdoptionState(session);
            const isAdopting = adoptingId === session.id;
            const updatedLabel = formatCTTimestamp(session.updatedAt);
            return (
              <View key={session.id}>
                {index > 0 ? <Hairline /> : null}
                <View layout={{ padding: 14, gap: 8 }}>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <BadgePill
                      label={formatExternalSessionSourceLabel(session.source)}
                      color={theme.secondary}
                    />
                    {session.running ? (
                      <BadgePill label={m(msg("Running"))} color={theme.working} />
                    ) : null}
                    {isExternalSessionReadOnly(session) ? (
                      <BadgePill label={m(msg("Read-only while running"))} color={theme.warning} />
                    ) : null}
                    {session.livenessBadges.map((badge) => (
                      <BadgePill
                        key={`${badge.kind}:${badge.id}`}
                        label={`${badge.kind}: ${badge.label}`}
                        color={theme.primaryText}
                      />
                    ))}
                  </View>
                  <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
                    {session.title.trim() || session.sessionId}
                  </Text>
                  {session.cwd ? (
                    <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                      {session.cwd}
                    </Text>
                  ) : null}
                  {updatedLabel !== null ? (
                    <Text fontSize={11} color={theme.muted}>
                      {updatedLabel}
                    </Text>
                  ) : null}
                  <Button
                    label={
                      isAdopting
                        ? m(msg("Opening…"))
                        : state === "adopted"
                          ? m(msg("Open thread"))
                          : state === "read_only_live"
                            ? m(msg("Open read-only"))
                            : m(msg("Open in T3"))
                    }
                    tone={state === "adoptable" ? "primary" : "secondary"}
                    compact
                    disabled={state !== "adopted" && (!canOperate || adoptingId !== null)}
                    onPress={() => handleAdopt(session)}
                  />
                </View>
              </View>
            );
          })
        )}
      </GroupedSection>
    </View>
  );
}

function EnvironmentAutomationsPane(props: { readonly environmentId: EnvironmentId }) {
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  return (
    <PersonalAgentAutomationsTab environmentId={props.environmentId} canOperate={canOperate} />
  );
}

export function AgentsTabScreen() {
  const theme = useTheme();
  const m = useMessages();
  const insets = useSafeArea(...(Platform.OS === "android" ? (["bottom"] as const) : []));
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const [section, setSection] = useState<AgentsSection>("overview");
  const [pickedEnvId, setPickedEnvId] = useState<EnvironmentId | null>(null);

  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const environments = [...presentations.values()];
  const connectedEnvs = environments.filter((entry) => entry.connection.phase === "connected");
  const selectedEnv =
    (pickedEnvId !== null ? presentations.get(pickedEnvId) : undefined) ??
    connectedEnvs[0] ??
    environments[0] ??
    null;
  const selectedEnvId = selectedEnv?.entry.target.environmentId ?? null;

  const openThread = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    title: string,
    subtitle: string,
    readOnlyWhileRunning?: boolean,
  ) => {
    selectSplitDetail<DetailRoutes, "Thread">(navigation, splitRole, "Thread", {
      environmentId,
      threadId,
      title,
      subtitle,
      ...(readOnlyWhileRunning ? { readOnlyWhileRunning: true } : {}),
    });
  };

  const openTail = (environmentId: EnvironmentId, node: ControlTowerSubagentNode) => {
    selectSplitDetail<DetailRoutes, "SubagentTail">(navigation, splitRole, "SubagentTail", {
      environmentId,
      node,
    });
  };

  const titleMenu =
    environments.length > 1
      ? {
          items: environments.map((entry) => ({
            id: entry.entry.target.environmentId,
            title: entry.entry.target.label,
            group: m(msg("Environment")),
            on: entry.entry.target.environmentId === selectedEnvId,
          })),
          onSelect: (id: string) => setPickedEnvId(id as EnvironmentId),
        }
      : undefined;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text: m(
            msg({ context: "navigation tab, control tower for agents and automations" })`Agents`,
          ),
          ...(environments.length > 1 && selectedEnv !== null
            ? { subtitle: selectedEnv.entry.target.label }
            : {}),
          ...(titleMenu === undefined ? {} : { menu: titleMenu }),
        }}
        railCompose
      />
      <View
        layout={{
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 8,
          paddingBottom: 8,
        }}
      >
        <SegmentedControl
          compact
          options={[
            { value: "overview" as const, label: m(msg("Control Tower")) },
            { value: "automations" as const, label: m(msg("Automations")) },
          ]}
          selected={section}
          onSelect={setSection}
        />
      </View>

      {section === "automations" ? (
        selectedEnvId === null ? (
          <ScrollPage
            gap={16}
            paddingTop={16}
            paddingBottom={Platform.OS === "android" ? insets.bottom + 96 : 24}
            paddingHorizontal={16}
            background={theme.screen}
          >
            <GroupedSection title={m(msg("Automations"))}>
              <View layout={{ padding: 18 }}>
                <Text fontSize={14} color={theme.secondary}>
                  {m(msg("Connect an environment to view automations and briefings."))}
                </Text>
              </View>
            </GroupedSection>
          </ScrollPage>
        ) : (
          <EnvironmentAutomationsPane environmentId={selectedEnvId} />
        )
      ) : (
        <ScrollPage
          gap={20}
          paddingTop={8}
          paddingBottom={Platform.OS === "android" ? insets.bottom + 96 : 24}
          paddingHorizontal={16}
          background={theme.screen}
        >
          {selectedEnvId !== null ? (
            <EnvironmentControlTowerPane
              key={selectedEnvId}
              environmentId={selectedEnvId}
              onOpenThread={openThread}
              onOpenTail={openTail}
            />
          ) : (
            <GroupedSection title={m(msg("Control Tower"))}>
              <View layout={{ padding: 16 }}>
                <Text fontSize={13} color={theme.secondary}>
                  {m(
                    msg(
                      "Connect an environment to inspect active agents, approvals, and external sessions.",
                    ),
                  )}
                </Text>
              </View>
            </GroupedSection>
          )}
        </ScrollPage>
      )}
    </View>
  );
}

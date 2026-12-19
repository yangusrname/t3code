import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PersonalAutomationItem,
  PersonalAutomationSource,
  PersonalBriefingItem,
  PersonalInboxItem,
} from "@t3tools/contracts";
import { normalizeRoomTimestampMs, sortInboxItems } from "@t3tools/shared/hermesRoom";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
import { Note, SettingsPage, Switch } from "../settings/controls.tsx";
import {
  BadgePill,
  formatHubTimestamp,
  Hairline,
  HubErrorCard,
  HubLoadingCard,
} from "./PersonalAgentHubShared.tsx";

function automationSourceLabel(
  source: PersonalAutomationSource,
  m: ReturnType<typeof useMessages>,
): string {
  return source === "hermes" ? m(msg("Hermes Cron")) : m(msg("T3 Scheduler"));
}

function AutomationRow(props: {
  readonly item: PersonalAutomationItem;
  readonly canOperate: boolean;
  readonly busy: boolean;
  readonly onToggle: (item: PersonalAutomationItem, enabled: boolean) => void;
  readonly onRunNow: (item: PersonalAutomationItem) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const isHermes = props.item.source === "hermes";
  const nextRunText = formatHubTimestamp(props.item.nextRunAt);
  const lastRunText = formatHubTimestamp(props.item.lastRunAt);

  return (
    <View layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 14, paddingBottom: 14, gap: 8 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View layout={{ flex: 1, gap: 4 }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text
              fontSize={15}
              fontWeight="semibold"
              color={props.item.enabled ? theme.foreground : theme.muted}
              numberOfLines={1}
            >
              {props.item.name}
            </Text>
            <BadgePill
              label={automationSourceLabel(props.item.source, m)}
              color={isHermes ? theme.online : theme.primaryText}
            />
            {!isHermes ? (
              <BadgePill
                label={props.item.enabled ? m(msg("Enabled")) : m(msg("Paused"))}
                color={props.item.enabled ? theme.online : theme.muted}
                background={theme.subtle}
              />
            ) : null}
          </View>

          {props.item.schedule.trim() !== "" ? (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Icon name="clock" size={12} color={theme.muted} />
              <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                {props.item.schedule}
              </Text>
            </View>
          ) : null}
        </View>

        {isHermes ? (
          <Switch
            value={props.item.enabled}
            disabled={!props.canOperate || props.busy}
            onChange={(nextEnabled) => props.onToggle(props.item, nextEnabled)}
          />
        ) : null}
      </View>

      {props.item.prompt.trim() !== "" ? (
        <Text fontSize={13} color={theme.secondary} numberOfLines={2} lineHeight={18}>
          {props.item.prompt}
        </Text>
      ) : null}

      {nextRunText !== null || lastRunText !== null || props.item.lastStatus !== null ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          {nextRunText !== null ? (
            <Text fontSize={12} color={theme.muted}>
              {m(msg`Next: ${{ time: nextRunText }}`)}
            </Text>
          ) : null}
          {lastRunText !== null ? (
            <Text fontSize={12} color={theme.muted}>
              {m(msg`Last: ${{ time: lastRunText }}`)}
            </Text>
          ) : null}
          {props.item.lastStatus !== null && props.item.lastStatus.trim() !== "" ? (
            <Text fontSize={12} color={theme.secondary}>
              {props.item.lastStatus}
            </Text>
          ) : null}
        </View>
      ) : null}

      {isHermes && props.canOperate ? (
        <View layout={{ flexDirection: "row", alignItems: "center", paddingTop: 2 }}>
          <Pressable
            onPress={() => props.onRunNow(props.item)}
            disabled={props.busy}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 7,
              paddingBottom: 7,
            }}
            style={{
              background: themeColorWithAlpha(theme.primary, 0.14),
              cornerRadius: 999,
              ...(props.busy ? { opacity: 0.5 } : {}),
            }}
          >
            <Icon name="play.fill" size={12} color={theme.primaryText} />
            <Text fontSize={13} fontWeight="semibold" color={theme.primaryText}>
              {props.busy ? m(msg("Running…")) : m(msg("Run now"))}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function BriefingRow(props: {
  readonly item: PersonalBriefingItem;
  readonly onPress: (item: PersonalBriefingItem) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const createdText = formatHubTimestamp(props.item.createdAt);

  return (
    <Pressable
      onPress={() => props.onPress(props.item)}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingLeft: 16,
        paddingRight: 14,
        paddingTop: 14,
        paddingBottom: 14,
      }}
    >
      <View layout={{ flex: 1, gap: 6 }}>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text fontSize={15} fontWeight="semibold" color={theme.foreground} numberOfLines={1}>
            {props.item.title.trim() || m(msg("Briefing"))}
          </Text>
          <BadgePill
            label={props.item.source === "hermes" ? m(msg("Hermes")) : m(msg("T3"))}
            color={props.item.source === "hermes" ? theme.online : theme.primaryText}
          />
        </View>
        {props.item.summary.trim() !== "" ? (
          <Text fontSize={13} color={theme.secondary} numberOfLines={3} lineHeight={18}>
            {props.item.summary}
          </Text>
        ) : null}
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          {createdText !== null ? (
            <Text fontSize={12} color={theme.muted}>
              {createdText}
            </Text>
          ) : null}
          {props.item.deliverableCount > 0 ? (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Icon name="paperclip" size={12} color={theme.muted} />
              <Text fontSize={12} color={theme.muted}>
                {m(msg`${{ count: props.item.deliverableCount }} deliverables`)}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
      <Icon name="chevron.right" size={16} color={theme.chevron} />
    </Pressable>
  );
}

export function PersonalAgentAutomationsTab(props: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();

  const automationsAtom = serverEnvironment.personalAgentAutomations({
    environmentId: props.environmentId,
    input: props.profileId ? { profileId: props.profileId } : {},
  });
  const briefingsAtom = serverEnvironment.personalAgentBriefings({
    environmentId: props.environmentId,
    input: {},
  });
  const inboxAtom = serverEnvironment.personalAgentInbox({
    environmentId: props.environmentId,
    input: { ...(props.profileId ? { profileId: props.profileId } : {}), limit: 50 },
  });
  const automationsResult = useAtomValue(automationsAtom);
  const briefingsResult = useAtomValue(briefingsAtom);
  const inboxResult = useAtomValue(inboxAtom);

  const automationsData = AsyncResult.getOrElse(automationsResult, () => null);
  const briefingsData = AsyncResult.getOrElse(briefingsResult, () => null);
  const inboxData = AsyncResult.getOrElse(inboxResult, () => null);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyInboxId, setBusyInboxId] = useState<string | null>(null);
  const [continuingInboxId, setContinuingInboxId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [replyRevisions, setReplyRevisions] = useState<Readonly<Record<string, number>>>({});
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    appAtomRegistry.refresh(automationsAtom);
    appAtomRegistry.refresh(briefingsAtom);
    appAtomRegistry.refresh(inboxAtom);
  };

  const handleToggleHermes = (item: PersonalAutomationItem, enabled: boolean) => {
    if (!props.canOperate || item.source !== "hermes" || busyId !== null) return;
    setBusyId(item.id);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.togglePersonalAgentHermesCron,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          id: item.id,
          enabled,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setBusyId(null);
      const failure = commandError(result, m);
      if (failure !== null) {
        setError(failure);
        return;
      }
      impactHaptic();
      appAtomRegistry.refresh(automationsAtom);
    });
  };

  const handleRunNow = (item: PersonalAutomationItem) => {
    if (!props.canOperate || item.source !== "hermes" || busyId !== null) return;
    setBusyId(item.id);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.runPersonalAgentHermesCronNow,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          id: item.id,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setBusyId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setError(failure ?? m(msg("Could not run automation.")));
        return;
      }
      impactHaptic();
      alert(
        result.value.dispatched ? m(msg("Automation started")) : m(msg("Run result")),
        result.value.detail,
      );
      refresh();
    });
  };

  const handleToggleInboxRead = (item: PersonalInboxItem) => {
    if (!props.canOperate || busyInboxId !== null) return;
    setBusyInboxId(item.sessionId);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.markPersonalAgentInboxRead,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          sessionId: item.sessionId,
          read: item.unread,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setBusyInboxId(null);
      const failure = commandError(result, m);
      if (failure !== null) {
        setError(failure);
        return;
      }
      impactHaptic();
      appAtomRegistry.refresh(inboxAtom);
    });
  };

  const handleContinueInbox = (item: PersonalInboxItem) => {
    const replyText = (replyDrafts[item.sessionId] ?? "").trim();
    if (!props.canOperate || continuingInboxId !== null || !replyText) return;
    dismissKeyboard();
    setContinuingInboxId(item.sessionId);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.continuePersonalAgentInboxItem,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          sessionId: item.sessionId,
          replyText,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setContinuingInboxId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setError(failure ?? m(msg("Could not continue inbox item.")));
        return;
      }
      impactHaptic();
      setReplyDrafts((current) => ({ ...current, [item.sessionId]: "" }));
      setReplyRevisions((current) => ({
        ...current,
        [item.sessionId]: (current[item.sessionId] ?? 0) + 1,
      }));
      appAtomRegistry.refresh(inboxAtom);
      navigation.push("Thread", {
        environmentId: props.environmentId,
        threadId: result.value.threadId,
        title: item.jobName.trim() || item.jobId || m(msg("Inbox delivery")),
        subtitle: "",
      });
    });
  };

  const handleOpenBriefing = (item: PersonalBriefingItem) => {
    navigation.push("Thread", {
      environmentId: props.environmentId,
      threadId: item.threadId,
      title: item.title.trim() || m(msg("Briefing")),
      subtitle: "",
    });
  };

  const initialFailure =
    automationsResult._tag === "Failure" &&
    automationsData === null &&
    briefingsResult._tag === "Failure" &&
    briefingsData === null;

  if (initialFailure) {
    return (
      <SettingsPage>
        <HubErrorCard
          title={m(msg("Could not load automations"))}
          detail={formatQueryError(automationsResult.cause, m)}
          onRetry={refresh}
        />
      </SettingsPage>
    );
  }

  if (automationsData === null && briefingsData === null) {
    return (
      <SettingsPage>
        <HubLoadingCard label={m(msg("Loading automations…"))} />
      </SettingsPage>
    );
  }

  const automations = automationsData?.items ?? [];
  const briefings = briefingsData?.items ?? [];
  const inboxItems = sortInboxItems(inboxData?.items ?? []);
  const unreadInboxCount = inboxData?.unreadCount ?? 0;
  const refreshing = automationsResult.waiting || briefingsResult.waiting || inboxResult.waiting;

  return (
    <SettingsPage lazy refreshControl={{ refreshing, onRefresh: refresh }}>
      {error === null ? null : (
        <Note key="error" tone="danger">
          {error}
        </Note>
      )}

      {automationsResult._tag === "Failure" && automationsData === null ? (
        <HubErrorCard
          key="automations-error"
          title={m(msg("Could not load automations"))}
          detail={formatQueryError(automationsResult.cause, m)}
          onRetry={() => appAtomRegistry.refresh(automationsAtom)}
        />
      ) : (
        <GroupedSection
          key="automations"
          title={`${m(msg("Automations"))} (${automations.length})`}
        >
          {automationsData === null ? (
            <HubLoadingCard label={m(msg("Loading automations…"))} />
          ) : automations.length === 0 ? (
            <View layout={{ padding: 18 }}>
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No scheduled automations configured."))}
              </Text>
            </View>
          ) : (
            automations.map((item, index) => (
              <View key={`${item.source}:${item.id}`}>
                {index > 0 ? <Hairline /> : null}
                <AutomationRow
                  item={item}
                  canOperate={props.canOperate}
                  busy={busyId === item.id}
                  onToggle={handleToggleHermes}
                  onRunNow={handleRunNow}
                />
              </View>
            ))
          )}
        </GroupedSection>
      )}

      {inboxResult._tag === "Failure" && inboxData === null ? (
        <HubErrorCard
          key="inbox-error"
          title={m(msg("Could not load inbox"))}
          detail={formatQueryError(inboxResult.cause, m)}
          onRetry={() => appAtomRegistry.refresh(inboxAtom)}
        />
      ) : (
        <GroupedSection
          key="inbox"
          title={
            unreadInboxCount > 0
              ? `${m(msg("Inbox"))} (${m(msg`${{ count: unreadInboxCount }} unread`)})`
              : `${m(msg("Inbox"))} (${inboxItems.length})`
          }
        >
          {inboxData === null ? (
            <HubLoadingCard label={m(msg("Loading inbox…"))} />
          ) : inboxItems.length === 0 ? (
            <View layout={{ padding: 18 }}>
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("Inbox is empty."))}
              </Text>
            </View>
          ) : (
            inboxItems.map((item, index) => {
              const deliveredMs = normalizeRoomTimestampMs(item.deliveredAt);
              const deliveredText =
                deliveredMs !== null
                  ? formatHubTimestamp(new Date(deliveredMs).toISOString())
                  : null;
              const draft = replyDrafts[item.sessionId] ?? "";
              const isMarking = busyInboxId === item.sessionId;
              const isContinuing = continuingInboxId === item.sessionId;
              return (
                <View key={item.sessionId}>
                  {index > 0 ? <Hairline /> : null}
                  <View
                    layout={{
                      paddingLeft: 16,
                      paddingRight: 16,
                      paddingTop: 14,
                      paddingBottom: 14,
                      gap: 8,
                    }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View
                        layout={{
                          flex: 1,
                          flexDirection: "row",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <Text
                          fontSize={15}
                          fontWeight="semibold"
                          color={theme.foreground}
                          numberOfLines={1}
                        >
                          {item.jobName.trim() || item.jobId || m(msg("Inbox delivery"))}
                        </Text>
                        {item.unread ? (
                          <BadgePill label={m(msg("Unread"))} color={theme.primaryText} />
                        ) : null}
                        {item.running ? (
                          <BadgePill label={m(msg("Running"))} color={theme.warning} />
                        ) : null}
                      </View>
                      {props.canOperate ? (
                        <Pressable
                          disabled={isMarking}
                          onPress={() => handleToggleInboxRead(item)}
                          layout={{
                            paddingLeft: 10,
                            paddingRight: 10,
                            paddingTop: 5,
                            paddingBottom: 5,
                          }}
                          style={{ background: theme.subtle, cornerRadius: 999 }}
                        >
                          <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                            {item.unread ? m(msg("Mark read")) : m(msg("Mark unread"))}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                    {deliveredText !== null ? (
                      <Text fontSize={12} color={theme.muted}>
                        {deliveredText}
                      </Text>
                    ) : null}
                    {item.preview.trim() !== "" ? (
                      <Text fontSize={13} color={theme.secondary} lineHeight={18} numberOfLines={4}>
                        {item.preview}
                      </Text>
                    ) : null}
                    {props.canOperate ? (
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
                            key={`reply-${item.sessionId}-${replyRevisions[item.sessionId] ?? 0}`}
                            defaultValue={draft}
                            placeholder={m(msg("Reply to continue…"))}
                            onTextChanged={(c) =>
                              setReplyDrafts((current) => ({
                                ...current,
                                [item.sessionId]: c.text,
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
                    ) : null}
                  </View>
                </View>
              );
            })
          )}
        </GroupedSection>
      )}

      {briefingsResult._tag === "Failure" && briefingsData === null ? (
        <HubErrorCard
          key="briefings-error"
          title={m(msg("Could not load briefings"))}
          detail={formatQueryError(briefingsResult.cause, m)}
          onRetry={() => appAtomRegistry.refresh(briefingsAtom)}
        />
      ) : (
        <GroupedSection key="briefings" title={`${m(msg("Briefings"))} (${briefings.length})`}>
          {briefingsData === null ? (
            <HubLoadingCard label={m(msg("Loading briefings…"))} />
          ) : briefings.length === 0 ? (
            <View layout={{ padding: 18 }}>
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No recent briefings yet."))}
              </Text>
            </View>
          ) : (
            briefings.map((item, index) => (
              <View key={item.id}>
                {index > 0 ? <Hairline /> : null}
                <BriefingRow item={item} onPress={handleOpenBriefing} />
              </View>
            ))
          )}
        </GroupedSection>
      )}

      {props.canOperate ? null : (
        <Note key="readonly">{m(msg("You have read-only access on this environment."))}</Note>
      )}
    </SettingsPage>
  );
}

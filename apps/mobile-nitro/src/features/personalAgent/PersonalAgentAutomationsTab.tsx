import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PersonalAutomationItem,
  PersonalAutomationSource,
  PersonalBriefingItem,
} from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic } from "../../ui/uikit.ts";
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
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();

  const automationsAtom = serverEnvironment.personalAgentAutomations({
    environmentId: props.environmentId,
    input: {},
  });
  const briefingsAtom = serverEnvironment.personalAgentBriefings({
    environmentId: props.environmentId,
    input: {},
  });
  const automationsResult = useAtomValue(automationsAtom);
  const briefingsResult = useAtomValue(briefingsAtom);

  const automationsData = AsyncResult.getOrElse(automationsResult, () => null);
  const briefingsData = AsyncResult.getOrElse(briefingsResult, () => null);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    appAtomRegistry.refresh(automationsAtom);
    appAtomRegistry.refresh(briefingsAtom);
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
        input: { id: item.id, enabled },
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
        input: { id: item.id },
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
  const refreshing = automationsResult.waiting || briefingsResult.waiting;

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

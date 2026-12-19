import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, part, plural } from "gt-i18n";
import { useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { selectSplitDetail, useSplitRole } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { PersonalAgentAutomationsTab } from "../personalAgent/PersonalAgentAutomationsTab.tsx";
import { ControlTowerSection } from "../personalAgent/PersonalAgentHubScreen.tsx";
import {
  BadgePill,
  formatHubTimestamp,
  Hairline,
  HubLoadingCard,
} from "../personalAgent/PersonalAgentHubShared.tsx";

type AgentsSection = "overview" | "automations";

function isNeedsAttention(thread: {
  readonly archivedAt: string | null;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly pendingSubagentRequest?: string | null;
}): boolean {
  if (thread.archivedAt !== null) return false;
  return (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest === "approval" ||
    thread.pendingSubagentRequest === "user_input"
  );
}

function isThreadWorking(thread: {
  readonly archivedAt: string | null;
  readonly remoteWorking?: boolean | undefined;
  readonly runtime: { readonly status: string } | null;
}): boolean {
  if (thread.archivedAt !== null) return false;
  return (
    thread.remoteWorking === true ||
    thread.runtime?.status === "running" ||
    thread.runtime?.status === "waiting" ||
    thread.runtime?.status === "preparing"
  );
}

function EnvironmentHostTasksCard(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpenThread: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    title: string,
    subtitle: string,
  ) => void;
}) {
  const m = useMessages();
  const hostTasksAtom = serverEnvironment.personalAgentHostTasks({
    environmentId: props.environmentId,
    input: {},
  });
  const hostTasksResult = useAtomValue(hostTasksAtom);
  const hostTasks = AsyncResult.getOrElse(hostTasksResult, () => null);
  const errorDetail =
    hostTasksResult._tag === "Failure" ? formatQueryError(hostTasksResult.cause, m) : null;

  return (
    <ControlTowerSection
      hostTasks={hostTasks}
      waiting={hostTasksResult.waiting}
      errorDetail={errorDetail}
      onRefresh={() => appAtomRegistry.refresh(hostTasksAtom)}
      onOpenThread={(threadId, title, subtitle) =>
        props.onOpenThread(props.environmentId, threadId, title, subtitle)
      }
    />
  );
}

function EnvironmentAutomationsSummary(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpenAll: () => void;
  readonly onOpenBriefingThread: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    title: string,
  ) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const automationsAtom = serverEnvironment.personalAgentAutomations({
    environmentId: props.environmentId,
    input: {},
  });
  const briefingsAtom = serverEnvironment.personalAgentBriefings({
    environmentId: props.environmentId,
    input: {},
  });
  const inboxAtom = serverEnvironment.personalAgentInbox({
    environmentId: props.environmentId,
    input: { limit: 20 },
  });
  const automationsResult = useAtomValue(automationsAtom);
  const briefingsResult = useAtomValue(briefingsAtom);
  const inboxResult = useAtomValue(inboxAtom);
  const automationsData = AsyncResult.getOrElse(automationsResult, () => null);
  const briefingsData = AsyncResult.getOrElse(briefingsResult, () => null);
  const inboxData = AsyncResult.getOrElse(inboxResult, () => null);
  const automations = automationsData?.items ?? [];
  const briefings = briefingsData?.items ?? [];
  const unreadInboxCount = inboxData?.unreadCount ?? 0;
  const enabledCount = automations.filter((item) => item.enabled).length;

  return (
    <GroupedSection title={m(msg("Automations & briefings"))}>
      {automationsData === null && briefingsData === null ? (
        <HubLoadingCard label={m(msg("Loading automations…"))} />
      ) : (
        <>
          <GroupedRow
            icon="clock"
            title={m(msg("Automations"))}
            subtitle={m(
              msg`${plural({ count: enabledCount }, { one: part`${{ count: enabledCount }} active`, other: part`${{ count: enabledCount }} active` })}`,
            )}
            detail={String(automations.length)}
            chevron
            onPress={props.onOpenAll}
          />
          <Hairline />
          <GroupedRow
            icon="tray"
            title={m(msg("Inbox"))}
            subtitle={
              unreadInboxCount > 0
                ? m(msg`${{ count: unreadInboxCount }} unread`)
                : m(msg("Reply to continue scheduled deliveries"))
            }
            detail={String(inboxData?.items.length ?? 0)}
            chevron
            onPress={props.onOpenAll}
          />
          {briefings.slice(0, 3).map((item) => {
            const title = item.title.trim() || m(msg("Briefing"));
            const createdText = formatHubTimestamp(item.createdAt);
            return (
              <View key={item.id}>
                <Hairline />
                <GroupedRow
                  icon="doc.text"
                  title={title}
                  {...(item.summary.trim() !== ""
                    ? { subtitle: item.summary.trim() }
                    : createdText !== null
                      ? { subtitle: createdText }
                      : {})}
                  chevron
                  onPress={() =>
                    props.onOpenBriefingThread(props.environmentId, item.threadId, title)
                  }
                />
              </View>
            );
          })}
          {briefings.length === 0 ? (
            <>
              <Hairline />
              <View
                layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 12, paddingBottom: 12 }}
              >
                <Text fontSize={13} color={theme.secondary}>
                  {m(msg("No recent briefings yet."))}
                </Text>
              </View>
            </>
          ) : null}
        </>
      )}
    </GroupedSection>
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
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);

  const environments = [...presentations.values()];
  const connectedEnvs = environments.filter((entry) => entry.connection.phase === "connected");
  const selectedEnv =
    (pickedEnvId !== null ? presentations.get(pickedEnvId) : undefined) ??
    connectedEnvs[0] ??
    environments[0] ??
    null;
  const selectedEnvId = selectedEnv?.entry.target.environmentId ?? null;

  const projectTitleByKey = new Map<string, string>();
  for (const project of projects) {
    projectTitleByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }
  const envLabelById = new Map<string, string>();
  for (const entry of environments) {
    envLabelById.set(entry.entry.target.environmentId, entry.entry.target.label);
  }

  const needsYouThreads = threads
    .filter(isNeedsAttention)
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const runningThreads = threads
    .filter((thread) => isThreadWorking(thread) && !isNeedsAttention(thread))
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  const openThread = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    title: string,
    subtitle: string,
  ) => {
    selectSplitDetail<DetailRoutes, "Thread">(navigation, splitRole, "Thread", {
      environmentId,
      threadId,
      title,
      subtitle,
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
          <GroupedSection title={`${m(msg("Needs you"))} (${needsYouThreads.length})`}>
            {needsYouThreads.length === 0 ? (
              <View layout={{ padding: 16 }}>
                <Text fontSize={13} color={theme.secondary}>
                  {m(msg("No pending approvals or questions right now."))}
                </Text>
              </View>
            ) : (
              needsYouThreads.map((thread, index) => {
                const title = thread.title.trim() || m(msg("Untitled thread"));
                const projectTitle =
                  projectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? "";
                const envLabel = envLabelById.get(thread.environmentId) ?? "";
                const subtitle = [projectTitle, environments.length > 1 ? envLabel : ""]
                  .filter(Boolean)
                  .join(" · ");
                const badge =
                  thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval"
                    ? m(msg("Approval"))
                    : m(msg("Input"));
                return (
                  <View key={`${thread.environmentId}:${thread.id}`}>
                    {index > 0 ? <Hairline /> : null}
                    <Pressable
                      onPress={() =>
                        openThread(thread.environmentId, thread.id, title, projectTitle)
                      }
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        paddingLeft: 16,
                        paddingRight: 14,
                        paddingTop: 12,
                        paddingBottom: 12,
                      }}
                    >
                      <View layout={{ flex: 1, gap: 4 }}>
                        <Text
                          fontSize={15}
                          fontWeight="semibold"
                          color={theme.foreground}
                          numberOfLines={1}
                        >
                          {title}
                        </Text>
                        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <BadgePill label={badge} color={theme.warning} />
                          {subtitle !== "" ? (
                            <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                              {subtitle}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                      <Icon name="chevron.right" size={16} color={theme.chevron} />
                    </Pressable>
                  </View>
                );
              })
            )}
          </GroupedSection>

          <GroupedSection title={`${m(msg("Active threads"))} (${runningThreads.length})`}>
            {runningThreads.length === 0 ? (
              <View layout={{ padding: 16 }}>
                <Text fontSize={13} color={theme.secondary}>
                  {m(msg("No agents are actively running."))}
                </Text>
              </View>
            ) : (
              runningThreads.map((thread, index) => {
                const title = thread.title.trim() || m(msg("Untitled thread"));
                const projectTitle =
                  projectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? "";
                const status = thread.runtime?.status ?? m(msg("Running"));
                return (
                  <View key={`${thread.environmentId}:${thread.id}`}>
                    {index > 0 ? <Hairline /> : null}
                    <GroupedRow
                      icon="cpu"
                      iconColor={theme.working}
                      title={title}
                      {...(projectTitle !== "" ? { subtitle: projectTitle } : {})}
                      accessory={<BadgePill label={status} color={theme.working} />}
                      chevron
                      onPress={() =>
                        openThread(thread.environmentId, thread.id, title, projectTitle)
                      }
                    />
                  </View>
                );
              })
            )}
          </GroupedSection>

          {selectedEnvId !== null ? (
            <>
              <EnvironmentHostTasksCard environmentId={selectedEnvId} onOpenThread={openThread} />
              <EnvironmentAutomationsSummary
                environmentId={selectedEnvId}
                onOpenAll={() => setSection("automations")}
                onOpenBriefingThread={(environmentId, threadId, title) =>
                  openThread(environmentId, threadId, title, "")
                }
              />
            </>
          ) : (
            <GroupedSection title={m(msg("Control Tower"))}>
              <View layout={{ padding: 16 }}>
                <Text fontSize={13} color={theme.secondary}>
                  {m(msg("Connect an environment to inspect host tasks and automations."))}
                </Text>
              </View>
            </GroupedSection>
          )}
        </ScrollPage>
      )}
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import {
  pickableProjectGroups,
  type ProjectGroup,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { msg, part, plural } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { beginNewChat, selectNewChatProject } from "../../state/newChat.ts";
import { projectGroupsAtom } from "../../state/projects.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { forgeListAtom, selectForgeList, useForgeListTitle } from "../forge/forgeList.tsx";
import { IssuesScreen } from "../issues/IssuesScreen.tsx";
import { Hairline } from "../personalAgent/PersonalAgentHubShared.tsx";
import { PullRequestsScreen } from "../pull-requests/PullRequestsScreen.tsx";
import { WorkflowsScreen } from "../workflows/WorkflowsScreen.tsx";

function ProjectsSectionView() {
  const theme = useTheme();
  const m = useMessages();
  const forgeTitle = useForgeListTitle("projects");
  const insets = useSafeArea(...(Platform.OS === "android" ? (["bottom"] as const) : []));
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const groups = useAtomValue(projectGroupsAtom);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);

  const openGroups = pickableProjectGroups(groups);
  const worktreesByProject = new Map<string, Set<string>>();
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.worktreePath === null) continue;
    const key = `${thread.environmentId}:${thread.projectId}`;
    let set = worktreesByProject.get(key);
    if (set === undefined) {
      set = new Set();
      worktreesByProject.set(key, set);
    }
    set.add(thread.worktreePath);
  }

  const startCodingChat = (group?: ProjectGroup<EnvironmentProject>) => {
    const primary = group?.members[0]?.project;
    if (primary !== undefined) {
      selectNewChatProject(primary.environmentId, primary.id, "coding");
    } else {
      beginNewChat({ domain: "coding" });
    }
    navigation.push("NewChat", undefined);
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={forgeTitle} railCompose />
      <ScrollPage
        gap={20}
        paddingTop={8}
        paddingBottom={Platform.OS === "android" ? insets.bottom + 96 : 24}
        paddingHorizontal={16}
        background={theme.screen}
      >
        <View layout={{ flexDirection: "row", gap: 10 }}>
          <View layout={{ flex: 1 }}>
            <Button
              label={m(msg("New coding chat"))}
              icon="plus"
              tone="primary"
              fullWidth
              onPress={() => startCodingChat(openGroups[0])}
            />
          </View>
          <View layout={{ flex: 1 }}>
            <Button
              label={m(msg("Add project"))}
              icon="folder.badge.plus"
              tone="secondary"
              fullWidth
              onPress={() => navigation.push("AddProject", undefined)}
            />
          </View>
        </View>

        <GroupedSection title={`${m(msg("Projects"))} (${openGroups.length})`}>
          {openGroups.length === 0 ? (
            <View layout={{ padding: 18 }}>
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("Connect an environment with repositories to start coding."))}
              </Text>
            </View>
          ) : (
            openGroups.map((group, index) => {
              const member = group.members[0]?.project;
              const worktreeCount = group.members.reduce((sum, entry) => {
                const key = `${entry.project.environmentId}:${entry.project.id}`;
                return sum + (worktreesByProject.get(key)?.size ?? 0);
              }, 0);
              const envLabel =
                member !== undefined
                  ? (presentations.get(member.environmentId)?.entry.target.label ?? "")
                  : "";
              const checkoutSummary = m(
                msg`${plural({ count: group.members.length }, { one: part`${{ count: group.members.length }} checkout`, other: part`${{ count: group.members.length }} checkouts` })}`,
              );
              const worktreeSummary =
                worktreeCount > 0
                  ? m(
                      msg`${plural({ count: worktreeCount }, { one: part`${{ count: worktreeCount }} worktree`, other: part`${{ count: worktreeCount }} worktrees` })}`,
                    )
                  : "";
              const subtitle = [envLabel, checkoutSummary, worktreeSummary]
                .filter(Boolean)
                .join(" · ");
              return (
                <View key={group.key}>
                  {index > 0 ? <Hairline /> : null}
                  <GroupedRow
                    icon={group.pinned ? "pin" : "folder"}
                    title={group.label}
                    subtitle={subtitle}
                    chevron
                    onPress={() => startCodingChat(group)}
                  />
                </View>
              );
            })
          )}
        </GroupedSection>
      </ScrollPage>
    </View>
  );
}

export function CodeTabScreen() {
  const theme = useTheme();
  const m = useMessages();
  const section = useAtomValue(forgeListAtom);

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <View
        layout={{
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 8,
          paddingBottom: 8,
        }}
        style={{ background: theme.screen }}
      >
        <SegmentedControl
          compact
          options={[
            { value: "projects" as const, label: m(msg("Projects")) },
            {
              value: "pulls" as const,
              label: m(msg({ context: "navigation tab, pull requests" })`PRs`),
            },
            {
              value: "issues" as const,
              label: m(msg({ context: "screen title, list of issues" })`Issues`),
            },
            {
              value: "workflows" as const,
              label: m(msg({ context: "navigation tab, durable workflow runs" })`Workflows`),
            },
          ]}
          selected={section}
          onSelect={selectForgeList}
        />
      </View>
      <View layout={{ flex: 1 }}>
        {section === "projects" ? (
          <ProjectsSectionView />
        ) : section === "pulls" ? (
          <PullRequestsScreen />
        ) : section === "issues" ? (
          <IssuesScreen />
        ) : (
          <WorkflowsScreen />
        )}
      </View>
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes, UsageRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { PersonalAgentHubContent } from "../personalAgent/PersonalAgentHubScreen.tsx";
import { Hairline } from "../personalAgent/PersonalAgentHubShared.tsx";

export function HubTabScreen() {
  const theme = useTheme();
  const m = useMessages();
  const insets = useSafeArea(...(Platform.OS === "android" ? (["bottom"] as const) : []));
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes & UsageRoutes>>();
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

  const openUsage = () => navigation.push("Usage", undefined);
  const openSettings = () => navigation.push("Settings", undefined);

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text: m(msg({ context: "navigation tab, personal agent hub, usage, and settings" })`Hub`),
          ...(environments.length > 1 && selectedEnv !== null
            ? { subtitle: selectedEnv.entry.target.label }
            : {}),
          ...(titleMenu === undefined ? {} : { menu: titleMenu }),
        }}
        actions={{
          items: [
            {
              id: "usage",
              title: m(msg({ context: "navigation tab, provider usage limits" })`Usage`),
              systemImage: "chart.bar.xaxis",
            },
            {
              id: "settings",
              title: m(msg("Settings")),
              systemImage: "gearshape",
            },
          ],
          onSelect: (id) => {
            if (id === "usage") openUsage();
            else if (id === "settings") openSettings();
          },
        }}
        railCompose
      />

      {selectedEnvId !== null ? (
        <View layout={{ flex: 1 }}>
          <PersonalAgentHubContent
            environmentId={selectedEnvId}
            onOpenUsage={openUsage}
            onOpenSettings={openSettings}
          />
        </View>
      ) : (
        <ScrollPage
          gap={20}
          paddingTop={8}
          paddingBottom={Platform.OS === "android" ? insets.bottom + 96 : 24}
          paddingHorizontal={16}
          background={theme.screen}
        >
          <GroupedSection>
            <GroupedRow
              icon="chart.bar.xaxis"
              title={m(msg({ context: "navigation tab, provider usage limits" })`Usage`)}
              chevron
              onPress={openUsage}
            />
            <Hairline />
            <GroupedRow
              icon="gearshape"
              title={m(msg("Settings"))}
              chevron
              onPress={openSettings}
            />
          </GroupedSection>
          <GroupedSection title={m(msg("Personal Agent"))}>
            <View layout={{ padding: 16 }}>
              <Text fontSize={14} color={theme.secondary}>
                {m(
                  msg(
                    "Connect an environment to configure your personal agent, memory, skills, and devices.",
                  ),
                )}
              </Text>
            </View>
            <Hairline />
            <GroupedRow
              icon="desktopcomputer"
              title={m(msg("Add Environment"))}
              chevron
              onPress={() => navigation.push("AddEnvironment", undefined)}
            />
          </GroupedSection>
        </ScrollPage>
      )}
    </View>
  );
}

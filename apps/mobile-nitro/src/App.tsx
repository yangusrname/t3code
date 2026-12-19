import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useLayoutEffect, useState } from "react";
import { Platform } from "nitro-ui-core";
import {
  createBottomTabNavigator,
  createStackNavigator,
  NavigationContainer,
} from "nitro-ui-navigation";

import codeIcon from "./ui/icons/pierre-android/code.svg";
import commentFillIcon from "./ui/icons/pierre/comment-fill.svg";
import commentIcon from "./ui/icons/pierre/comment.svg";
import cpuIcon from "./ui/icons/pierre-android/cpu.svg";
import sparklesIcon from "./ui/icons/pierre-android/sparkles.svg";
import { AgentsTabScreen } from "./features/agents/AgentsTabScreen.tsx";
import { useAgentsTabBadge } from "./features/agents/controlTowerBadge.ts";
import { CodeTabScreen } from "./features/code/CodeTabScreen.tsx";
import { WelcomeCoordinator } from "./features/connection/WelcomeCoordinator.tsx";
import { HomeScreen } from "./features/home/HomeScreen.tsx";
import { syncPhoneDeviceBridgeEnvironments } from "./features/devices/phoneDeviceBridge.ts";
import { LocalNotificationCoordinator } from "./features/notifications/LocalNotificationCoordinator.tsx";
import { syncDirectPushEnvironments } from "./features/notifications/pushRegistration.ts";
import { connectedEnvironmentIdsAtom } from "./state/threadList.ts";
import { HardwareKeyboardCommandProvider } from "./features/keyboard/HardwareKeyboardCommandProvider.tsx";
import { SettingsTab } from "./features/settings/SettingsTab.tsx";
import { installIncomingShareRuntime } from "./features/sharing/incomingShareRuntime.ts";
import { installAgentThreadRowLayout } from "./features/home/agentThreadRowLayout.ts";
import { installAppShortcuts } from "./features/shortcuts/appShortcutsRuntime.ts";
import { installAppIntents } from "./features/intents/intentsRuntime.ts";
import { GlobalVoiceInputControl } from "./features/voice/GlobalVoiceInputControl.tsx";
import { WidgetSyncCoordinator } from "./widgets/WidgetSyncCoordinator.tsx";
import { useMessages } from "./i18n/messages.ts";
import { createSheetSplitNavigator } from "./navigation/createSheetSplitNavigator.tsx";
import { detailScreens } from "./navigation/detailScreens.tsx";
import {
  NAVIGATION_TAB_LABELS,
  type NavigationTab,
  visibleNavigationTabs,
} from "./navigation/navigationTabs.ts";
import { routePresentation } from "./navigation/routePresentations.ts";
import {
  attachRootNavigation,
  flushRootNavigation,
  installAppLinks,
  openNewChatWithDraft,
  recordRootNavigationState,
  syncComposeTabVisibility,
} from "./navigation/rootNavigation.ts";
import { SplitEmptyDetail } from "./navigation/SplitEmptyDetail.tsx";
import { subscribeTabSplitLayout } from "./navigation/splitView.ts";
import type { RootRoutes, TabRoutes, TabStackRoutes } from "./routes.ts";
import { beginNewChat, restoreUnsentNewChats } from "./state/newChat.ts";
import { preferencesAtom, preferencesLoadedAtom } from "./state/preferences.ts";
import { appAtomRegistry } from "./state/registry.ts";
import { workspaceConnections } from "./state/threadList.ts";
import { onAppStateChange } from "./platform/deviceSignals.ts";
import { flushComposerDrafts } from "./state/composerDrafts.ts";
import { useAppearanceTypography } from "./ui/fonts.ts";
import { buildAndroidChromeConfigJson, useTheme } from "./ui/theme.ts";
import { installComposeTab, setAlertButtonTitles, setAndroidNavigationStyle } from "./ui/uikit.ts";

const Tabs = createBottomTabNavigator<TabRoutes>();
const RootStack = createStackNavigator<RootRoutes>();
// Tab roots sit in native split navigators (collapsing to a single stack on phones and expanding
// to sidebar + detail columns on iPad, iPhone Duo, foldables, and tablets).
const TabStack = createSheetSplitNavigator<TabStackRoutes>();

/** Selector-scoped visible tab list so unrelated preference changes never re-render TabsScreen. */
const visibleTabsKeyAtom = Atom.map(preferencesAtom, (prefs) =>
  visibleNavigationTabs(prefs.navigationTabOrder, prefs.hiddenNavigationTabs).join(","),
).pipe(Atom.keepAlive);

function ChatsTab() {
  const m = useMessages();
  return (
    <TabStack.Navigator
      tabName="Chats"
      initialRouteName="Chats"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="chats" />}
    >
      <TabStack.Screen
        name="Chats"
        component={HomeScreen}
        options={{ title: m(msg({ context: "navigation tab, list of chat threads" })`Chats`) }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

function AgentsTab() {
  const m = useMessages();
  return (
    <TabStack.Navigator
      tabName="AgentsTab"
      initialRouteName="Agents"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="agents" />}
    >
      <TabStack.Screen
        name="Agents"
        component={AgentsTabScreen}
        options={{
          title: m(
            msg({ context: "navigation tab, control tower for agents and automations" })`Agents`,
          ),
        }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

function CodeTab() {
  const m = useMessages();
  return (
    <TabStack.Navigator
      tabName="CodeTab"
      initialRouteName="Code"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="code" />}
    >
      <TabStack.Screen
        name="Code"
        component={CodeTabScreen}
        options={{
          title: m(msg({ context: "navigation tab, projects, pull requests, and issues" })`Code`),
        }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

const ROUTE_FOR_TAB: Readonly<Record<NavigationTab, keyof TabRoutes>> = {
  chats: "Chats",
  agents: "AgentsTab",
  code: "CodeTab",
  hub: "HubTab",
};

function DirectPushEnvironmentSync() {
  const connectedIds = useAtomValue(connectedEnvironmentIdsAtom);
  useEffect(() => {
    if (connectedIds.length === 0) return;
    void syncDirectPushEnvironments(connectedIds).catch(() => undefined);
    syncPhoneDeviceBridgeEnvironments(connectedIds);
  }, [connectedIds]);
  return null;
}

export function App() {
  // Restore unsent threads once navigation mounts.
  useEffect(() => {
    installAppLinks();
    void restoreUnsentNewChats();
    // iOS can suspend the app before a debounced draft save runs.
    const stopDraftFlush = onAppStateChange((state) => {
      if (state === "active") void restoreUnsentNewChats();
      else void flushComposerDrafts();
    });
    const stopShortcuts = installAppShortcuts();
    const stopIntents = installAppIntents();
    const stopShares = installIncomingShareRuntime();
    const stopSplitSync = subscribeTabSplitLayout(syncComposeTabVisibility);
    const stopAgentRowLayout = installAgentThreadRowLayout();
    return () => {
      stopDraftFlush();
      stopAgentRowLayout();
      stopShortcuts();
      stopIntents();
      stopShares();
      stopSplitSync();
    };
  }, []);

  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <WidgetSyncCoordinator />
      <NavigationContainer
        ref={attachRootNavigation}
        onReady={flushRootNavigation}
        // Compact stacks hide the tab bar over pushed screens; expanded split views keep it beside
        // the sidebar (hiding on iOS only when the user collapses the sidebar into detail-only).
        onStateChange={() => {
          syncComposeTabVisibility();
          recordRootNavigationState();
        }}
      >
        <RootStack.Navigator initialRouteName="Tabs">
          <RootStack.Screen name="Tabs" component={TabsScreen} options={{ headerShown: false }} />
        </RootStack.Navigator>
      </NavigationContainer>
      <WelcomeCoordinator />
      <GlobalVoiceInputControl />
      <HardwareKeyboardCommandProvider />
    </RegistryContext.Provider>
  );
}

function NativeChromeSync() {
  const theme = useTheme();
  const { uiFonts } = useAppearanceTypography();
  const hasConnections = useAtomValue(
    workspaceConnections.environmentsAtom,
    (envs) => envs.length > 0,
  );
  useEffect(() => {
    try {
      setAndroidNavigationStyle(
        buildAndroidChromeConfigJson({
          theme,
          hasConnections,
          uiFont: uiFonts.regular,
          uiFontMedium: uiFonts.medium,
        }),
      );
    } catch {
      // Non-fatal on stub runtimes.
    }
  }, [theme, hasConnections, uiFonts]);
  return null;
}

function TabsScreen() {
  const m = useMessages();
  const agentsTabBadge = useAgentsTabBadge();
  const visibleTabsKey = useAtomValue(visibleTabsKeyAtom);
  const parsedTabs = (
    visibleTabsKey ? visibleTabsKey.split(",") : []
  ) as ReadonlyArray<NavigationTab>;
  // Always keep Hub reachable so users can never hide their only path to Settings & Usage.
  const visibleTabs: ReadonlyArray<NavigationTab> = parsedTabs.includes("hub")
    ? parsedTabs
    : [...parsedTabs, "hub"];
  const effectiveTabsKey = visibleTabs.join(",");
  // Saved tabs arrive after the first render and remount the navigator. Only a change after that,
  // which the user makes in Settings, keeps them on Hub.
  const preferencesLoaded = useAtomValue(preferencesLoadedAtom);
  const [launchTabsKey, setLaunchTabsKey] = useState<string>();
  const [tabsEdited, setTabsEdited] = useState(false);
  if (preferencesLoaded && launchTabsKey === undefined) setLaunchTabsKey(effectiveTabsKey);
  else if (launchTabsKey !== undefined && launchTabsKey !== effectiveTabsKey && !tabsEdited)
    setTabsEdited(true);
  const homeTab = visibleTabs.includes("chats") ? "chats" : visibleTabs[0];
  const initialRouteName: keyof TabRoutes =
    tabsEdited || !homeTab ? "HubTab" : ROUTE_FOR_TAB[homeTab];

  const composeTitle = m(msg("New chat"));
  const cancelTitle = m(msg("Cancel"));
  const okTitle = m(msg("OK"));

  // The compose button floats beside the native tab bar (T3UIKit), like apps/mobile's. Installing
  // it decides whether the system tab bar shows, which has to be settled before UIKit first lays
  // the tabs out: decided later, the iPhone Duo's rail comes up without its tabs. A layout effect
  // is queued before that first pass; a passive effect lands on either side of it.
  useLayoutEffect(() => {
    const activeTabs = (
      effectiveTabsKey ? effectiveTabsKey.split(",") : []
    ) as ReadonlyArray<NavigationTab>;
    const selectedSymbols = activeTabs.map((tab) =>
      tab === "chats" ? "bubble.left.and.bubble.right.fill" : "",
    );
    installComposeTab(composeTitle, "square.and.pencil", selectedSymbols, () => {
      beginNewChat();
      openNewChatWithDraft();
    });
  }, [composeTitle, effectiveTabsKey]);

  useEffect(() => setAlertButtonTitles(cancelTitle, okTitle), [cancelTitle, okTitle]);

  return (
    <>
      {Platform.OS === "android" ? <NativeChromeSync /> : null}
      <DirectPushEnvironmentSync />
      <LocalNotificationCoordinator />
      <Tabs.Navigator key={effectiveTabsKey} initialRouteName={initialRouteName}>
        {visibleTabs.map((tab) => {
          switch (tab) {
            case "chats":
              return (
                <Tabs.Screen
                  key="Chats"
                  name="Chats"
                  component={ChatsTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.chats),
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "bubble.left.and.bubble.right" },
                      android: commentIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: commentFillIcon,
                    }),
                  }}
                />
              );
            case "agents":
              return (
                <Tabs.Screen
                  key="AgentsTab"
                  name="AgentsTab"
                  component={AgentsTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.agents),
                    ...(agentsTabBadge === undefined ? {} : { tabBarBadge: agentsTabBadge }),
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "cpu" },
                      android: cpuIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: cpuIcon,
                    }),
                  }}
                />
              );
            case "code":
              return (
                <Tabs.Screen
                  key="CodeTab"
                  name="CodeTab"
                  component={CodeTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.code),
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "chevron.left.forwardslash.chevron.right" },
                      android: codeIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: codeIcon,
                    }),
                  }}
                />
              );
            case "hub":
              return (
                <Tabs.Screen
                  key="HubTab"
                  name="HubTab"
                  component={SettingsTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.hub),
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "sparkles" },
                      android: sparklesIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: sparklesIcon,
                    }),
                  }}
                />
              );
          }
        })}
      </Tabs.Navigator>
    </>
  );
}

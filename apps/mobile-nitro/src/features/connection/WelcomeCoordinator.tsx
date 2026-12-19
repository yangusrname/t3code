import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { createStackNavigator, NavigationContainer } from "nitro-ui-navigation";

import { useMessages } from "../../i18n/messages.ts";
import { PresentedGroup } from "../../navigation/createSheetStackNavigator.tsx";
import { activeNavigationRouteAtom } from "../../navigation/rootNavigation.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentCatalog } from "../../state/environmentCatalog.ts";
import { AddEnvironmentScreen } from "../settings/AddEnvironmentScreen.tsx";

type WelcomeRoutes = { AddEnvironment: SettingsRoutes["AddEnvironment"] };
const Stack = createStackNavigator<WelcomeRoutes>();

const welcomeDecisionAtom = Atom.make((get) => {
  const route = get(activeNavigationRouteAtom).name;
  if (route === null) return undefined;
  if (route !== "Chats") return false;
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return undefined;
  return catalog.entries.size === 0;
});

export function WelcomeCoordinator() {
  const m = useMessages();
  const decision = useAtomValue(welcomeDecisionAtom);
  const [visible, setVisible] = useState<boolean>();
  // Once dismissed, a return from a link or removing the last computer must not reopen pairing.
  if (visible !== false && decision !== undefined && decision !== visible) setVisible(decision);
  if (!visible) return null;

  return (
    <PresentedGroup presentation="fullScreenModal" detents={[]} onDismiss={() => setVisible(false)}>
      <NavigationContainer>
        <Stack.Navigator initialRouteName="AddEnvironment">
          <Stack.Screen
            name="AddEnvironment"
            component={AddEnvironmentScreen}
            initialParams={{ mode: "direct" }}
            options={{ title: m(msg("Add Environment")) }}
          />
        </Stack.Navigator>
      </NavigationContainer>
    </PresentedGroup>
  );
}

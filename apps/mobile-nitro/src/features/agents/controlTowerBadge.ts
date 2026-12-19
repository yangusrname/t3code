import { useAtomValue } from "@effect/atom-react";
import {
  countNeedsYouAcrossEnvironments,
  formatControlTowerBadgeCount,
} from "@t3tools/shared/controlTower";
import { AsyncResult, Atom } from "effect/reactivity";

import { serverEnvironment } from "../../state/server.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";

export const totalNeedsYouCountAtom = Atom.make((get) => {
  const connectedIds = get(connectedEnvironmentIdsAtom);
  if (connectedIds.length === 0) return 0;
  const snapshots = connectedIds.map((environmentId) => {
    const result = get(
      serverEnvironment.controlTowerSnapshot({
        environmentId,
        input: { includeExternal: false },
      }),
    );
    return AsyncResult.getOrElse(result, () => null);
  });
  return countNeedsYouAcrossEnvironments(snapshots);
}).pipe(Atom.withLabel("mobile-nitro:control-tower:needs-you-badge"));

export function useAgentsTabBadge(): string | undefined {
  const count = useAtomValue(totalNeedsYouCountAtom);
  return formatControlTowerBadgeCount(count);
}

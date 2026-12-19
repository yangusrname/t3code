import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentSummaries } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { Badge } from "../ui/badge";
import {
  countNeedsYouAcrossEnvironments,
  formatControlTowerBadgeCount,
} from "./controlTower.logic";

const totalNeedsYouCountAtom = Atom.make((get) => {
  const connectedIds = get(environmentSummaries.connectedEnvironmentIdsAtom);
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
}).pipe(Atom.withLabel("web:control-tower:needs-you-badge"));

export function NeedsYouBadge() {
  const count = useAtomValue(totalNeedsYouCountAtom);
  const label = formatControlTowerBadgeCount(count);
  if (!label) return null;
  return (
    <Badge size="sm" variant="warning">
      {label}
    </Badge>
  );
}

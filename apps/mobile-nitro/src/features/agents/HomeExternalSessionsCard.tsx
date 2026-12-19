import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ControlTowerExternalSessionItem,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  buildAdoptSessionInput,
  externalSessionAdoptionState,
  formatExternalSessionSourceLabel,
  isExternalSessionReadOnly,
  sortExternalSessions,
} from "@t3tools/shared/controlTower";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { commandError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic } from "../../ui/uikit.ts";
import { BadgePill, Hairline } from "../personalAgent/PersonalAgentHubShared.tsx";

export function HomeExternalSessionsCard(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpenThread: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    title: string,
    subtitle: string,
    readOnlyWhileRunning?: boolean,
  ) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);

  const snapshotAtom = serverEnvironment.controlTowerSnapshot({
    environmentId: props.environmentId,
    input: { includeExternal: true },
  });
  const snapshotResult = useAtomValue(snapshotAtom);
  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const sessions = sortExternalSessions(snapshot?.externalSessions ?? []);
  const [adoptingId, setAdoptingId] = useState<string | null>(null);

  if (snapshot === null && !snapshotResult.waiting) return null;
  if (snapshot !== null && sessions.length === 0) return null;

  const handleOpen = (session: ControlTowerExternalSessionItem) => {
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
      {
        environmentId: props.environmentId,
        input: buildAdoptSessionInput(session),
      },
      { reportFailure: false },
    ).then((result) => {
      setAdoptingId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Could not open session in T3")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      appAtomRegistry.refresh(snapshotAtom);
      props.onOpenThread(
        props.environmentId,
        result.value.threadId,
        title,
        "",
        result.value.readOnlyWhileRunning,
      );
    });
  };

  return (
    <View
      layout={{ marginLeft: 16, marginRight: 16, marginTop: 6, marginBottom: 6, borderWidth: 1 }}
      style={{
        background: theme.card,
        cornerRadius: 12,
        borderColor: theme.borderSubtle,
      }}
    >
      <View layout={{ paddingLeft: 14, paddingRight: 14, paddingTop: 10, paddingBottom: 8 }}>
        <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
          {m(msg("Discovered CLI sessions"))}
        </Text>
      </View>
      {sessions.slice(0, 8).map((session, index) => {
        const state = externalSessionAdoptionState(session);
        const isAdopting = adoptingId === session.id;
        return (
          <View key={session.id}>
            {index > 0 ? <Hairline /> : null}
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                paddingLeft: 14,
                paddingRight: 12,
                paddingTop: 10,
                paddingBottom: 10,
              }}
            >
              <View layout={{ flex: 1, gap: 4 }}>
                <Text
                  fontSize={14}
                  fontWeight="semibold"
                  color={theme.foreground}
                  numberOfLines={1}
                >
                  {session.title.trim() || session.sessionId}
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <BadgePill
                    label={formatExternalSessionSourceLabel(session.source)}
                    color={theme.secondary}
                  />
                  {isExternalSessionReadOnly(session) ? (
                    <BadgePill label={m(msg("Read-only"))} color={theme.warning} />
                  ) : null}
                </View>
              </View>
              <Button
                label={
                  isAdopting
                    ? m(msg("Opening…"))
                    : state === "adopted"
                      ? m(msg("Open"))
                      : state === "read_only_live"
                        ? m(msg("Read-only"))
                        : m(msg("Open in T3"))
                }
                tone={state === "adoptable" ? "primary" : "secondary"}
                compact
                disabled={state !== "adopted" && (!canOperate || adoptingId !== null)}
                onPress={() => handleOpen(session)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

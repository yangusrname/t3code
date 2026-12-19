import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ControlTowerSubagentTailResult,
} from "@t3tools/contracts";
import {
  buildSubagentInterruptInput,
  buildSubagentSteerInput,
  isControlTowerFailedStatus,
  isControlTowerRunningStatus,
  isControlTowerWaitingStatus,
  normalizeControlTowerTimestampMs,
} from "@t3tools/shared/controlTower";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";
import { useEffect, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { commandError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
import {
  BadgePill,
  formatHubTimestamp,
  Hairline,
  HubErrorCard,
  HubLoadingCard,
} from "../personalAgent/PersonalAgentHubShared.tsx";

export function SubagentTailScreen({
  route,
}: {
  readonly route: { readonly params: DetailRoutes["SubagentTail"] };
}) {
  const { environmentId, node } = route.params;
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const insets = useSafeArea(...(Platform.OS === "android" ? (["bottom"] as const) : []));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const isHermesTailSupported =
    node.source === "hermes_subagent" && !!node.sessionId && !!node.subagentId;
  const canSteer =
    canOperate &&
    node.acceptingSteer &&
    ((node.source === "t3_thread" && node.threadId !== null) || isHermesTailSupported);
  const interruptInput = buildSubagentInterruptInput(node);

  const [tail, setTail] = useState<ControlTowerSubagentTailResult | null>(null);
  const [loading, setLoading] = useState(isHermesTailSupported);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [steerDraft, setSteerDraft] = useState("");
  const [steerRevision, setSteerRevision] = useState(0);
  const [steering, setSteering] = useState(false);
  const [interrupting, setInterrupting] = useState(false);
  const inputRef = useRef<TextInputRef | null>(null);

  const fetchTail = () => {
    if (!isHermesTailSupported || !node.sessionId || !node.subagentId) return;
    setLoading(true);
    setErrorDetail(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.getControlTowerSubagentTail,
      {
        environmentId,
        input: {
          ...(node.profileId ? { profileId: node.profileId } : {}),
          sessionId: node.sessionId,
          subagentId: node.subagentId,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setLoading(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setErrorDetail(failure ?? m(msg("Could not load output tail.")));
        return;
      }
      setTail(result.value);
    });
  };

  useEffect(() => {
    if (!isHermesTailSupported || !node.sessionId || !node.subagentId) return;
    let cancelled = false;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.getControlTowerSubagentTail,
      {
        environmentId,
        input: {
          ...(node.profileId ? { profileId: node.profileId } : {}),
          sessionId: node.sessionId,
          subagentId: node.subagentId,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      if (cancelled) return;
      setLoading(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setErrorDetail(failure ?? m(msg("Could not load output tail.")));
        return;
      }
      setTail(result.value);
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, isHermesTailSupported, m, node.profileId, node.sessionId, node.subagentId]);

  const handleSteer = () => {
    const input = buildSubagentSteerInput(node, steerDraft);
    if (!canSteer || steering || input === null) return;
    dismissKeyboard();
    setSteering(true);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.steerControlTowerAgent,
      { environmentId, input },
      { reportFailure: false },
    ).then((result) => {
      setSteering(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Could not steer agent")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      setSteerDraft("");
      inputRef.current?.setText("");
      setSteerRevision((value) => value + 1);
      appAtomRegistry.refresh(
        serverEnvironment.controlTowerSnapshot({
          environmentId,
          input: { includeExternal: true },
        }),
      );
      if (isHermesTailSupported) {
        fetchTail();
      }
    });
  };

  const handleInterrupt = () => {
    if (!canOperate || interrupting || interruptInput === null) return;
    dismissKeyboard();
    setInterrupting(true);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.interruptControlTowerAgent,
      { environmentId, input: interruptInput },
      { reportFailure: false },
    ).then((result) => {
      setInterrupting(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Could not stop agent")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      appAtomRegistry.refresh(
        serverEnvironment.controlTowerSnapshot({
          environmentId,
          input: { includeExternal: true },
        }),
      );
      appAtomRegistry.refresh(
        serverEnvironment.controlTowerSnapshot({
          environmentId,
          input: { includeExternal: false },
        }),
      );
      navigation.goBack();
    });
  };

  const statusColor = isControlTowerFailedStatus(node.status)
    ? theme.danger
    : node.needsAttention || isControlTowerWaitingStatus(node.status)
      ? theme.warning
      : isControlTowerRunningStatus(node.status)
        ? theme.working
        : theme.secondary;
  const updatedMs = normalizeControlTowerTimestampMs(node.updatedAt);
  const updatedLabel =
    updatedMs !== null ? formatHubTimestamp(new Date(updatedMs).toISOString()) : null;
  const title = node.title.trim() || node.subagentId || node.processId || node.id;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: title }}
        {...(isHermesTailSupported
          ? {
              actions: {
                items: [
                  {
                    id: "refresh",
                    title: m(msg("Refresh")),
                    systemImage: "arrow.clockwise",
                  },
                ],
                onSelect: () => fetchTail(),
              },
            }
          : {})}
      />
      <ScrollPage
        gap={16}
        paddingTop={12}
        paddingBottom={Platform.OS === "android" ? insets.bottom + 32 : 32}
        paddingHorizontal={16}
        background={theme.screen}
      >
        <GroupedSection title={m(msg("Details"))}>
          <View layout={{ padding: 14, gap: 8 }}>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <BadgePill label={node.status} color={statusColor} />
              {node.model ? <BadgePill label={node.model} color={theme.secondary} /> : null}
              {node.profileId ? (
                <BadgePill label={node.profileId} color={theme.primaryText} />
              ) : null}
              <BadgePill
                label={m(msg`${{ count: node.toolCount }} tools`)}
                color={theme.secondary}
              />
            </View>
            {node.lastTool ? (
              <Text fontSize={12} color={theme.muted}>
                {m(msg`Last tool: ${{ tool: node.lastTool }}`)}
              </Text>
            ) : null}
            {updatedLabel !== null ? (
              <Text fontSize={12} color={theme.muted}>
                {m(msg`Updated ${{ time: updatedLabel }}`)}
              </Text>
            ) : null}
            {node.threadId !== null ? (
              <View layout={{ paddingTop: 4 }}>
                <Button
                  label={m(msg("Open thread"))}
                  tone="secondary"
                  compact
                  onPress={() =>
                    navigation.navigate("Thread", {
                      environmentId,
                      threadId: node.threadId!,
                      title,
                      subtitle: "",
                    })
                  }
                />
              </View>
            ) : null}
          </View>
        </GroupedSection>

        {isHermesTailSupported ? (
          errorDetail !== null ? (
            <HubErrorCard
              title={m(msg("Could not load tail"))}
              detail={errorDetail}
              onRetry={fetchTail}
            />
          ) : (
            <GroupedSection
              title={
                tail?.truncated
                  ? `${m(msg("Output tail"))} (${m(msg("Truncated"))})`
                  : m(msg("Output tail"))
              }
            >
              {loading && tail === null ? (
                <HubLoadingCard label={m(msg("Fetching output on demand…"))} />
              ) : tail !== null && !tail.available ? (
                <View layout={{ padding: 16 }}>
                  <Text fontSize={13} color={theme.secondary}>
                    {m(msg("Output tail is not currently available for this subagent."))}
                  </Text>
                </View>
              ) : (
                <View layout={{ padding: 14 }}>
                  <Text fontSize={12} color={theme.foreground}>
                    {tail?.text || m(msg("No output captured yet."))}
                  </Text>
                </View>
              )}
            </GroupedSection>
          )
        ) : (
          <GroupedSection title={m(msg("Output tail"))}>
            <View layout={{ padding: 16 }}>
              <Text fontSize={13} color={theme.secondary}>
                {node.source === "hermes_process"
                  ? m(msg("Background process node. Use Kill process to terminate it."))
                  : m(msg("Open the linked thread to inspect its full timeline."))}
              </Text>
            </View>
          </GroupedSection>
        )}

        {canSteer ? (
          <GroupedSection title={m(msg("Steer agent"))}>
            <View layout={{ padding: 14, gap: 10 }}>
              <View
                layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                style={{ background: theme.inputBackground, cornerRadius: 10 }}
              >
                <TextInput
                  key={`steer-${node.id}-${steerRevision}`}
                  ref={inputRef}
                  defaultValue={steerDraft}
                  placeholder={m(msg("Send a steering instruction…"))}
                  onTextChanged={(event) => setSteerDraft(event.text)}
                  layout={{ height: 36 }}
                />
              </View>
              <Button
                label={steering ? m(msg("Sending…")) : m(msg("Send steer instruction"))}
                tone="primary"
                compact
                fullWidth
                disabled={steering || !steerDraft.trim()}
                onPress={handleSteer}
              />
            </View>
          </GroupedSection>
        ) : null}

        {interruptInput !== null ? (
          <GroupedSection title={m(msg("Controls"))}>
            <Hairline />
            <View layout={{ padding: 14 }}>
              <Button
                label={
                  interrupting
                    ? m(msg("Stopping…"))
                    : node.source === "hermes_process"
                      ? m(msg("Kill process"))
                      : m(msg("Interrupt"))
                }
                tone="danger"
                fullWidth
                disabled={!canOperate || interrupting}
                onPress={handleInterrupt}
              />
            </View>
          </GroupedSection>
        ) : null}
      </ScrollPage>
    </View>
  );
}

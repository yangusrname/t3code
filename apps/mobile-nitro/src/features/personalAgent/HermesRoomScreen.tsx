import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type HermesRoomMember } from "@t3tools/contracts";
import {
  insertProfileMention,
  normalizeRoomTimelineEvent,
  type RoomApprovalTimelineEvent,
} from "@t3tools/shared/hermesRoom";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  type TextInputRef,
  View,
} from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
import {
  BadgePill,
  formatHubTimestamp,
  Hairline,
  HubErrorCard,
  HubLoadingCard,
} from "./PersonalAgentHubShared.tsx";

export function HermesRoomScreen() {
  const theme = useTheme();
  const m = useMessages();
  const params = useRoute().params as DetailRoutes["HermesRoom"];
  const { environmentId, roomId } = params;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const roomsAtom = serverEnvironment.hermesRooms({
    environmentId,
    input: { includeDisbanded: true },
  });
  const logAtom = serverEnvironment.hermesRoomLog({
    environmentId,
    input: { roomId, includeDisbanded: true, limit: 200 },
  });
  const roomsResult = useAtomValue(roomsAtom);
  const logResult = useAtomValue(logAtom);

  const roomsData = AsyncResult.getOrElse(roomsResult, () => null);
  const logData = AsyncResult.getOrElse(logResult, () => null);

  const room = roomsData?.rooms.find((entry) => entry.roomId === roomId) ?? null;
  const members: ReadonlyArray<HermesRoomMember> = room?.members ?? [];
  const events = (logData?.events ?? []).map((raw, index) =>
    normalizeRoomTimelineEvent(raw, index, members),
  );
  const roomTitle = room?.name.trim() || params.title || roomId;
  const isLeadRouting = room?.routing === "lead";

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [resolvedApprovals, setResolvedApprovals] = useState<
    Readonly<Record<string, "once" | "deny">>
  >({});
  const inputRef = useRef<TextInputRef | null>(null);

  const refresh = () => {
    appAtomRegistry.refresh(roomsAtom);
    appAtomRegistry.refresh(logAtom);
  };

  const handleInsertMention = (handle: string) => {
    const next = insertProfileMention(draft, handle);
    setDraft(next);
    inputRef.current?.setText(next);
  };

  const handleSend = () => {
    const text = draft.trim();
    if (!canOperate || sending || !text) return;
    dismissKeyboard();
    setSending(true);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.sendHermesRoomMessage,
      {
        environmentId,
        input: { roomId, text },
      },
      { reportFailure: false },
    ).then((result) => {
      setSending(false);
      const failure = commandError(result, m);
      if (failure !== null) {
        alert(m(msg("Could not send message")), failure);
        return;
      }
      impactHaptic();
      setDraft("");
      inputRef.current?.setText("");
      appAtomRegistry.refresh(logAtom);
    });
  };

  const handleStop = () => {
    if (!canOperate || stopping) return;
    setStopping(true);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.stopHermesRoom,
      {
        environmentId,
        input: { roomId },
      },
      { reportFailure: false },
    ).then((result) => {
      setStopping(false);
      const failure = commandError(result, m);
      if (failure !== null) {
        alert(m(msg("Could not stop room")), failure);
        return;
      }
      impactHaptic();
      appAtomRegistry.refresh(logAtom);
    });
  };

  const handleApprove = (event: RoomApprovalTimelineEvent, choice: "once" | "deny") => {
    if (!canOperate || busyApprovalId !== null) return;
    setBusyApprovalId(event.requestId);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.approveHermesRoom,
      {
        environmentId,
        input: {
          roomId,
          memberId: event.memberId,
          taskId: event.taskId,
          executionGeneration: event.executionGeneration,
          choice,
          requestId: event.requestId,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setBusyApprovalId(null);
      const failure = commandError(result, m);
      if (failure !== null) {
        alert(m(msg("Could not submit approval")), failure);
        return;
      }
      impactHaptic();
      setResolvedApprovals((current) => ({ ...current, [event.requestId]: choice }));
      appAtomRegistry.refresh(logAtom);
    });
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text: roomTitle,
          subtitle: isLeadRouting ? m(msg("Lead routing")) : m(msg("Everyone")),
        }}
        actions={{
          items: [
            {
              id: "refresh",
              title: m(msg("Refresh")),
              systemImage: "arrow.clockwise",
            },
            ...(canOperate
              ? [
                  {
                    id: "stop",
                    title: stopping ? m(msg("Stopping…")) : m(msg("Stop")),
                    systemImage: "stop.fill",
                  },
                ]
              : []),
          ],
          onSelect: (id) => {
            if (id === "refresh") refresh();
            else if (id === "stop") handleStop();
          },
        }}
      />

      {members.length > 0 ? (
        <ScrollView
          showsHorizontalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          layout={{ flex: undefined, flexDirection: "row", height: 42 }}
        >
          <ScrollViewContent
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 6,
              paddingBottom: 6,
            }}
          >
            {members.map((member) => {
              const isLead = room?.leadMemberId === member.memberId;
              return (
                <Pressable
                  key={member.memberId}
                  disabled={!canOperate}
                  onPress={() => handleInsertMention(member.handle)}
                  layout={{
                    paddingLeft: 10,
                    paddingRight: 10,
                    paddingTop: 5,
                    paddingBottom: 5,
                  }}
                  style={{
                    background: isLead
                      ? themeColorWithAlpha(theme.primary, 0.16)
                      : theme.groupedCard,
                    cornerRadius: 999,
                  }}
                >
                  <Text
                    fontSize={12}
                    fontWeight="semibold"
                    color={isLead ? theme.primaryText : theme.foreground}
                  >
                    {isLead ? `@${member.handle} · ${m(msg("Lead"))}` : `@${member.handle}`}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollViewContent>
        </ScrollView>
      ) : null}

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 12,
            paddingBottom: 16,
            gap: 10,
          }}
        >
          {logResult._tag === "Failure" && logData === null ? (
            <HubErrorCard
              title={m(msg("Could not load room log"))}
              detail={formatQueryError(logResult.cause, m)}
              onRetry={refresh}
            />
          ) : logData === null ? (
            <HubLoadingCard label={m(msg("Loading room timeline…"))} />
          ) : events.length === 0 ? (
            <View
              layout={{ padding: 20, alignItems: "center" }}
              style={{ background: theme.groupedCard, cornerRadius: 14 }}
            >
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No messages in this room yet. Mention a @profile below to begin."))}
              </Text>
            </View>
          ) : (
            events.map((event) => {
              const timeLabel =
                event.timestampMs !== null
                  ? formatHubTimestamp(new Date(event.timestampMs).toISOString())
                  : null;

              if (event.kind === "assignment") {
                return (
                  <View
                    key={event.id}
                    layout={{ padding: 12, gap: 6, borderWidth: 1 }}
                    style={{
                      background: themeColorWithAlpha(theme.primary, 0.1),
                      borderColor: themeColorWithAlpha(theme.primary, 0.28),
                      cornerRadius: 12,
                    }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <Text fontSize={12} fontWeight="semibold" color={theme.primaryText}>
                        {event.fromHandle
                          ? m(msg`${{ lead: `@${event.fromHandle}` }} assigned`)
                          : m(msg("Lead assigned"))}
                      </Text>
                      {event.assigned.map((name) => (
                        <BadgePill key={name} label={`@${name}`} color={theme.primaryText} />
                      ))}
                      {timeLabel !== null ? (
                        <Text fontSize={11} color={theme.muted}>
                          {timeLabel}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                );
              }

              if (event.kind === "approval") {
                const resolved = resolvedApprovals[event.requestId];
                const isBusy = busyApprovalId === event.requestId;
                return (
                  <View
                    key={event.id}
                    layout={{ padding: 14, gap: 10, borderWidth: 1 }}
                    style={{
                      background: themeColorWithAlpha(theme.warning, 0.12),
                      borderColor: themeColorWithAlpha(theme.warning, 0.35),
                      cornerRadius: 12,
                    }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <Text fontSize={13} fontWeight="semibold" color={theme.warning}>
                        {m(msg("Approval required"))}
                      </Text>
                      {event.toolName !== null ? (
                        <BadgePill
                          label={event.toolName}
                          color={theme.secondary}
                          background={theme.subtle}
                        />
                      ) : null}
                    </View>
                    <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                      {event.prompt}
                    </Text>
                    {resolved !== undefined ? (
                      <BadgePill
                        label={resolved === "once" ? m(msg("Approved once")) : m(msg("Denied"))}
                        color={resolved === "once" ? theme.online : theme.muted}
                      />
                    ) : canOperate ? (
                      <View layout={{ flexDirection: "row", gap: 8 }}>
                        <View layout={{ flex: 1 }}>
                          <Button
                            label={isBusy ? m(msg("Approving…")) : m(msg("Approve once"))}
                            tone="primary"
                            compact
                            fullWidth
                            disabled={busyApprovalId !== null}
                            onPress={() => handleApprove(event, "once")}
                          />
                        </View>
                        <View layout={{ flex: 1 }}>
                          <Button
                            label={m(msg("Deny"))}
                            tone="secondary"
                            compact
                            fullWidth
                            disabled={busyApprovalId !== null}
                            onPress={() => handleApprove(event, "deny")}
                          />
                        </View>
                      </View>
                    ) : null}
                  </View>
                );
              }

              if (event.kind === "message") {
                const isUser = event.role === "user";
                return (
                  <View
                    key={event.id}
                    layout={{ padding: 14, gap: 6, borderWidth: 1 }}
                    style={{
                      background: isUser
                        ? themeColorWithAlpha(theme.primary, 0.1)
                        : theme.groupedCard,
                      borderColor: isUser
                        ? themeColorWithAlpha(theme.primary, 0.24)
                        : theme.borderSubtle,
                      cornerRadius: 14,
                    }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                          {event.sender ??
                            (isUser
                              ? m(msg("You"))
                              : event.role === "system"
                                ? m(msg("System"))
                                : m(msg("Agent")))}
                        </Text>
                        {event.handle !== null && !isUser ? (
                          <Text fontSize={11} color={theme.muted}>
                            @{event.handle}
                          </Text>
                        ) : null}
                      </View>
                      {timeLabel !== null ? (
                        <Text fontSize={11} color={theme.muted}>
                          {timeLabel}
                        </Text>
                      ) : null}
                    </View>
                    <Text fontSize={14} color={theme.foreground} lineHeight={20} numberOfLines={0}>
                      {event.text}
                    </Text>
                  </View>
                );
              }

              return (
                <View
                  key={event.id}
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
                  style={{ background: theme.subtle, cornerRadius: 8 }}
                >
                  <Text fontSize={11} color={theme.muted} numberOfLines={2}>
                    {`${event.eventType}: ${event.text}`}
                  </Text>
                </View>
              );
            })
          )}
        </ScrollViewContent>
      </ScrollView>

      {canOperate ? (
        <View style={{ background: theme.card }}>
          <Hairline />
          <View
            layout={{
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 10,
              paddingBottom: 14,
              gap: 8,
            }}
          >
            <View layout={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
              <View
                layout={{
                  flex: 1,
                  paddingLeft: 12,
                  paddingRight: 12,
                  paddingTop: 8,
                  paddingBottom: 8,
                }}
                style={{ background: theme.inputBackground, cornerRadius: 12 }}
              >
                <TextInput
                  ref={inputRef}
                  defaultValue={draft}
                  multiline
                  placeholder={
                    isLeadRouting
                      ? m(msg("Message the lead agent or @mention a member…"))
                      : m(msg("Message all members or @mention a profile…"))
                  }
                  onTextChanged={(c) => setDraft(c.text)}
                  layout={{ minHeight: 36, maxHeight: 110 }}
                />
              </View>
              <Button
                label={sending ? m(msg("Sending…")) : m(msg("Send"))}
                tone="primary"
                compact
                disabled={sending || !draft.trim()}
                onPress={handleSend}
              />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}
